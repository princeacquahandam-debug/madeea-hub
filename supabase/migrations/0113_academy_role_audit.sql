-- 0113 . Academy: role changes logged (Abder's roadmap, "Security and access":
-- "Audit trail. Sign-ins, role changes and API calls are logged for review").
-- Sign-ins are logged since 0112; API calls arrive with Phase 2's read API.
--
-- Every change that can change someone's Academy role is recorded, with who
-- made it and the Academy role before and after:
--   - in the Academy: a role set or cleared in Learners, or by an invitation
--   - in Executive OS: a member's role changed, Partner ticked or unticked,
--     someone added to the team or removed from it
-- Logging never blocks the change itself: if writing the log fails, the
-- change still goes through.
--
-- Plain ASCII on purpose. Safe to run twice.

create table if not exists public.acad_role_changes (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid not null,
  changed_by uuid,
  source text not null check (source in ('academy', 'executive_os')),
  what text not null,
  old_value text,
  new_value text,
  old_academy_role text,
  new_academy_role text,
  created_at timestamptz not null default now()
);
create index if not exists acad_role_changes_recent on public.acad_role_changes (workspace_id, created_at desc);
alter table public.acad_role_changes enable row level security;
-- Admins read; only the triggers below write.
drop policy if exists "acad role changes admin read" on public.acad_role_changes;
create policy "acad role changes admin read" on public.acad_role_changes for select to authenticated
  using (workspace_id = public.my_workspace() and public.acad_is_admin());

-- The Academy role the mapping gives (same rule as acad_role_of, 0112).
create or replace function public.acad_mapped_role(p_hub_role text, p_partner boolean, p_override text)
returns text language sql immutable as $$
  select case
    when p_hub_role is null then null
    when p_override is not null then p_override
    when public.role_rank(p_hub_role) >= public.role_rank('admin') then 'admin'
    when coalesce(p_partner, false) then 'admin'
    else 'learner'
  end
$$;

-- Academy side: acad_members.role (Learners, invitations).
create or replace function public.acad_log_member_role()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  hub text;
  partner boolean;
  old_role text := case when tg_op = 'INSERT' then null else old.role end;
begin
  if old_role is not distinct from new.role then return new; end if;
  begin
    select m.role::text, m.is_partner into hub, partner
      from public.memberships m where m.user_id = new.user_id and m.workspace_id = new.workspace_id;
    insert into public.acad_role_changes (workspace_id, user_id, changed_by, source, what, old_value, new_value, old_academy_role, new_academy_role)
    values (new.workspace_id, new.user_id, auth.uid(), 'academy', 'academy_role',
            coalesce(old_role, 'default'), coalesce(new.role, 'default'),
            public.acad_mapped_role(hub, partner, old_role), public.acad_mapped_role(hub, partner, new.role));
  exception when others then
    null;
  end;
  return new;
end;
$$;
drop trigger if exists acad_members_role_log on public.acad_members;
create trigger acad_members_role_log
  after insert or update of role on public.acad_members
  for each row execute function public.acad_log_member_role();

-- Executive OS side: memberships role, Partner, joined, removed.
create or replace function public.acad_log_membership()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  ws uuid := coalesce(new.workspace_id, old.workspace_id);
  uid uuid := coalesce(new.user_id, old.user_id);
  ovr text;
begin
  begin
    select am.role into ovr from public.acad_members am where am.workspace_id = ws and am.user_id = uid;
    if tg_op = 'INSERT' then
      insert into public.acad_role_changes (workspace_id, user_id, changed_by, source, what, old_value, new_value, old_academy_role, new_academy_role)
      values (ws, uid, auth.uid(), 'executive_os', 'joined', null, new.role::text,
              null, public.acad_mapped_role(new.role::text, new.is_partner, ovr));
    elsif tg_op = 'DELETE' then
      insert into public.acad_role_changes (workspace_id, user_id, changed_by, source, what, old_value, new_value, old_academy_role, new_academy_role)
      values (ws, uid, auth.uid(), 'executive_os', 'removed', old.role::text, null,
              public.acad_mapped_role(old.role::text, old.is_partner, ovr), null);
    else
      if old.role is distinct from new.role then
        insert into public.acad_role_changes (workspace_id, user_id, changed_by, source, what, old_value, new_value, old_academy_role, new_academy_role)
        values (ws, uid, auth.uid(), 'executive_os', 'role', old.role::text, new.role::text,
                public.acad_mapped_role(old.role::text, old.is_partner, ovr), public.acad_mapped_role(new.role::text, new.is_partner, ovr));
      end if;
      if old.is_partner is distinct from new.is_partner then
        insert into public.acad_role_changes (workspace_id, user_id, changed_by, source, what, old_value, new_value, old_academy_role, new_academy_role)
        values (ws, uid, auth.uid(), 'executive_os', 'partner',
                case when old.is_partner then 'yes' else 'no' end, case when new.is_partner then 'yes' else 'no' end,
                public.acad_mapped_role(new.role::text, old.is_partner, ovr), public.acad_mapped_role(new.role::text, new.is_partner, ovr));
      end if;
    end if;
  exception when others then
    null;
  end;
  return coalesce(new, old);
end;
$$;
drop trigger if exists memberships_acad_role_log on public.memberships;
create trigger memberships_acad_role_log
  after insert or update of role, is_partner or delete on public.memberships
  for each row execute function public.acad_log_membership();

-- Studio Settings: recent role changes (admins only).
create or replace function public.acad_role_change_log(p_limit int default 15)
returns table (name text, email text, changed_by_name text, source text, what text, old_value text, new_value text,
               old_academy_role text, new_academy_role text, at timestamptz)
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(nullif(pr.full_name, ''), split_part(u.email, '@', 1), 'Removed account'),
         u.email::text,
         case when c.changed_by is null then null
              else coalesce(nullif(bp.full_name, ''), split_part(bu.email, '@', 1)) end,
         c.source, c.what, c.old_value, c.new_value, c.old_academy_role, c.new_academy_role, c.created_at
    from public.acad_role_changes c
    left join auth.users u on u.id = c.user_id
    left join public.profiles pr on pr.id = c.user_id
    left join auth.users bu on bu.id = c.changed_by
    left join public.profiles bp on bp.id = c.changed_by
   where c.workspace_id = public.my_workspace() and public.acad_is_admin()
   order by c.created_at desc
   limit least(greatest(coalesce(p_limit, 15), 1), 100)
$$;
grant execute on function public.acad_role_change_log(int) to authenticated;
