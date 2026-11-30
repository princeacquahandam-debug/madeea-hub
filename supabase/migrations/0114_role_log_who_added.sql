-- 0114 . Role log: say WHO added someone (fix to 0113, 30 Nov 2026).
--
-- People are added to Executive OS by the invite-member function, and to the
-- Academy by academy-invite. Both write with the server key, so the database
-- sees no signed-in person and 0113 logged "System". Both functions also
-- record who did it:
--   - invite-member writes invites.invited_by. For someone new it is written
--     just BEFORE the membership; for someone added back it is written just
--     AFTER (removing a member deletes their old invite row, 0047).
--   - academy-invite writes acad_invites.created_by, AFTER the membership and
--     any Academy role it sets.
-- So the name is taken from the invite at the moment the person joins when
-- it is already there, and filled in when the invite row arrives a moment
-- later otherwise. Only entries with no name, for that person, from the last
-- 10 minutes are filled in. As before, logging never blocks the change.
--
-- Plain ASCII on purpose. Safe to run twice.

-- 1. When someone joins: use a fresh invite's sender if there is one.
create or replace function public.acad_log_membership()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  ws uuid := coalesce(new.workspace_id, old.workspace_id);
  uid uuid := coalesce(new.user_id, old.user_id);
  ovr text;
  actor uuid := auth.uid();
begin
  begin
    select am.role into ovr from public.acad_members am where am.workspace_id = ws and am.user_id = uid;
    if tg_op = 'INSERT' then
      if actor is null then
        select i.invited_by into actor
          from public.invites i
          join auth.users u on lower(u.email) = lower(i.email)
         where u.id = uid and i.workspace_id = ws and i.created_at > now() - interval '10 minutes';
      end if;
      insert into public.acad_role_changes (workspace_id, user_id, changed_by, source, what, old_value, new_value, old_academy_role, new_academy_role)
      values (ws, uid, actor, 'executive_os', 'joined', null, new.role::text,
              null, public.acad_mapped_role(new.role::text, new.is_partner, ovr));
    elsif tg_op = 'DELETE' then
      insert into public.acad_role_changes (workspace_id, user_id, changed_by, source, what, old_value, new_value, old_academy_role, new_academy_role)
      values (ws, uid, actor, 'executive_os', 'removed', old.role::text, null,
              public.acad_mapped_role(old.role::text, old.is_partner, ovr), null);
    else
      if old.role is distinct from new.role then
        insert into public.acad_role_changes (workspace_id, user_id, changed_by, source, what, old_value, new_value, old_academy_role, new_academy_role)
        values (ws, uid, actor, 'executive_os', 'role', old.role::text, new.role::text,
                public.acad_mapped_role(old.role::text, old.is_partner, ovr), public.acad_mapped_role(new.role::text, new.is_partner, ovr));
      end if;
      if old.is_partner is distinct from new.is_partner then
        insert into public.acad_role_changes (workspace_id, user_id, changed_by, source, what, old_value, new_value, old_academy_role, new_academy_role)
        values (ws, uid, actor, 'executive_os', 'partner',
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

-- 2. Executive OS invite written after the membership (someone added back).
create or replace function public.acad_log_fill_from_invite()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.invited_by is null then return new; end if;
  begin
    update public.acad_role_changes c
       set changed_by = new.invited_by
      from auth.users u
     where lower(u.email) = lower(new.email)
       and c.user_id = u.id
       and c.workspace_id = new.workspace_id
       and c.changed_by is null
       and c.what = 'joined'
       and c.created_at > now() - interval '10 minutes';
  exception when others then
    null;
  end;
  return new;
end;
$$;
drop trigger if exists invites_acad_role_log on public.invites;
create trigger invites_acad_role_log
  after insert or update on public.invites
  for each row execute function public.acad_log_fill_from_invite();

-- 3. Academy invitation: the admin who sent it added the person and set their role.
create or replace function public.acad_log_fill_from_acad_invite()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.created_by is null or new.user_id is null then return new; end if;
  begin
    update public.acad_role_changes c
       set changed_by = new.created_by
     where c.user_id = new.user_id
       and c.workspace_id = new.workspace_id
       and c.changed_by is null
       and c.what in ('joined', 'academy_role')
       and c.created_at > now() - interval '10 minutes';
  exception when others then
    null;
  end;
  return new;
end;
$$;
drop trigger if exists acad_invites_role_log on public.acad_invites;
create trigger acad_invites_role_log
  after insert on public.acad_invites
  for each row execute function public.acad_log_fill_from_acad_invite();

-- 4. Today's entries already logged as System: fill in from the invite rows
--    still on record (Executive OS adds keep their invite row until removal).
update public.acad_role_changes c
   set changed_by = i.invited_by
  from public.invites i
  join auth.users u on lower(u.email) = lower(i.email)
 where c.changed_by is null and c.what = 'joined'
   and c.user_id = u.id and c.workspace_id = i.workspace_id
   and i.invited_by is not null;
