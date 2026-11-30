-- 0112 . Academy Phase 1: single sign-on with Executive OS, closed out
-- (Abder's roadmap, Phase 1, and PRD 1 "Sign-in and Public", 30 Nov 2026).
--
--   1. Executive OS (the Hub) gets a job title per person and a Partner flag.
--      Department is the person's job function (0098).
--   2. Partners become Academy admins, alongside Owners and Admins.
--   3. Name, role, job title and department are copied into the Academy at
--      each sign-in (acad_members), with the time of the last sync.
--   4. Every sign-in is logged (acad_sign_ins) so Studio Settings can show
--      recent sign-ins.
--   5. Sign-in rules become real settings: who may still use a password
--      (everyone, or Academy admins only as a backup) and how long a session
--      lasts. acad_session_check() enforces both, and also notices a session
--      that was signed out elsewhere or a person removed from Executive OS.
--   6. Invitations with their own one-time link, valid 14 days (acad_invites).
--      Supabase's own email links can't last that long, so the Academy keeps
--      the link itself; the academy-invite function creates and accepts them.
--   7. acad_reset_allowed(email): reset emails only go to accounts that have
--      already set a password (only the academy-reset function may call it).
--
-- Plain ASCII on purpose. Safe to run twice.

-- 1. Executive OS: job title and Partner ---------------------------------------
alter table public.memberships add column if not exists job_title text;
alter table public.memberships add column if not exists is_partner boolean not null default false;
alter table public.memberships drop constraint if exists memberships_job_title_len;
alter table public.memberships add constraint memberships_job_title_len
  check (job_title is null or char_length(job_title) <= 80);

-- 2. Role mapping: Owners, Admins and Partners are Academy admins ---------------
create or replace function public.acad_role_of(p_user uuid)
returns text language sql stable security definer set search_path = public, pg_temp as $$
  select case
    when m.user_id is null then null
    when am.role is not null then am.role
    when public.role_rank(m.role::text) >= public.role_rank('admin') then 'admin'
    when coalesce(m.is_partner, false) then 'admin'
    else 'learner'
  end
  from (select 1) one
  left join public.memberships m on m.user_id = p_user and m.workspace_id = public.my_workspace()
  left join public.acad_members am on am.user_id = p_user and am.workspace_id = public.my_workspace()
$$;

-- 3. What the Academy last received from Executive OS --------------------------
alter table public.acad_members add column if not exists hub_role text;
alter table public.acad_members add column if not exists job_title text;
alter table public.acad_members add column if not exists department text;
alter table public.acad_members add column if not exists synced_at timestamptz;

-- 5. Sign-in rules ---------------------------------------------------------------
alter table public.acad_settings add column if not exists password_signin text not null default 'everyone';
alter table public.acad_settings drop constraint if exists acad_settings_password_signin_check;
alter table public.acad_settings add constraint acad_settings_password_signin_check
  check (password_signin in ('everyone', 'admins'));
-- 720 hours = 30 days (PRD 1, business rules); 8 hours = a workday (roadmap).
alter table public.acad_settings add column if not exists session_hours int not null default 720;
alter table public.acad_settings drop constraint if exists acad_settings_session_hours_check;
alter table public.acad_settings add constraint acad_settings_session_hours_check
  check (session_hours in (8, 24, 168, 720));

-- 4. Sign-in log -------------------------------------------------------------------
create table if not exists public.acad_sign_ins (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  session_id uuid,
  method text not null,
  created_at timestamptz not null default now()
);
create unique index if not exists acad_sign_ins_session on public.acad_sign_ins (session_id) where session_id is not null;
create index if not exists acad_sign_ins_recent on public.acad_sign_ins (workspace_id, created_at desc);
alter table public.acad_sign_ins enable row level security;
-- Admins read; rows are only ever written by acad_session_check().
drop policy if exists "acad sign-ins admin read" on public.acad_sign_ins;
create policy "acad sign-ins admin read" on public.acad_sign_ins for select to authenticated
  using (workspace_id = public.my_workspace() and public.acad_is_admin());

create or replace function public.acad_department(p_fn text)
returns text language sql immutable as $$
  select case p_fn
    when 'ea' then 'Executive Assistant'
    when 'ai_specialist' then 'AI Specialist'
    when 'marketing_specialist' then 'Marketing Specialist'
    when 'operations' then 'Operations'
    when 'other' then 'Support'
    else null
  end
$$;

/* Called by the Academy when it opens, every few minutes and whenever the tab
   comes back into view. Returns { ok: true, ... } or { ok: false, reason }:
     signed_out      no session at all
     not_member      removed from Executive OS (or never a member)
     ended           this session was signed out (from Executive OS, another
                     tab, or "sign out everywhere")
     password_off    signed in with a password, but passwords are for Academy
                     admins only
     expired         older than the session length set in Studio
   The first call of a new session also logs the sign-in and copies name, role,
   job title and department from Executive OS (p_hint 'invite' labels the
   sign-in that follows accepting an invitation). */
create or replace function public.acad_session_check(p_hint text default null)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  uid uuid := auth.uid();
  claims jsonb := coalesce(auth.jwt(), '{}'::jsonb);
  ws uuid;
  arole text;
  sid uuid;
  amr_method text;
  amr_at timestamptz;
  how text;
  alive boolean := true;
  pw_rule text := 'everyone';
  hours int := 720;
  mem record;
begin
  if uid is null then
    return jsonb_build_object('ok', false, 'reason', 'signed_out');
  end if;
  ws := public.my_workspace();
  arole := public.acad_role_of(uid);
  if ws is null or arole is null then
    return jsonb_build_object('ok', false, 'reason', 'not_member');
  end if;

  begin
    sid := nullif(claims ->> 'session_id', '')::uuid;
  exception when others then
    sid := null;
  end;

  -- The most recent way this session proved who it is, and when.
  select e ->> 'method', to_timestamp((e ->> 'timestamp')::double precision)
    into amr_method, amr_at
    from jsonb_array_elements(case when jsonb_typeof(claims -> 'amr') = 'array' then claims -> 'amr' else '[]'::jsonb end) e
   order by (e ->> 'timestamp')::double precision desc nulls last
   limit 1;
  how := case
    when amr_method = 'password' then 'password'
    when amr_method = 'recovery' then 'reset'
    when amr_method = 'invite' then 'invite'
    when amr_method in ('otp', 'magiclink', 'email') and p_hint = 'invite' then 'invite'
    when amr_method in ('otp', 'magiclink', 'email') then 'made_ea'
    else coalesce(amr_method, 'unknown')
  end;

  -- Signed out elsewhere: the session row is gone even though this token is
  -- still within its hour.
  if sid is not null then
    begin
      perform 1 from auth.sessions where id = sid and user_id = uid;
      alive := found;
    exception when others then
      alive := true;
    end;
  end if;
  if not alive then
    return jsonb_build_object('ok', false, 'reason', 'ended');
  end if;

  select coalesce(s.password_signin, 'everyone'), coalesce(s.session_hours, 720)
    into pw_rule, hours
    from public.acad_settings s where s.workspace_id = ws;
  pw_rule := coalesce(pw_rule, 'everyone');
  hours := coalesce(hours, 720);

  if how = 'password' and pw_rule = 'admins' and arole <> 'admin' then
    return jsonb_build_object('ok', false, 'reason', 'password_off');
  end if;
  if amr_at is not null and now() > amr_at + make_interval(hours => hours) then
    return jsonb_build_object('ok', false, 'reason', 'expired');
  end if;

  -- New session: log it and copy the person's details from Executive OS.
  if sid is not null and not exists (select 1 from public.acad_sign_ins where session_id = sid) then
    insert into public.acad_sign_ins (workspace_id, user_id, session_id, method)
    values (ws, uid, sid, how)
    on conflict do nothing;

    select m.role::text as role, m.job_title, m.job_function::text as job_function
      into mem
      from public.memberships m where m.user_id = uid and m.workspace_id = ws;
    insert into public.acad_members (workspace_id, user_id, hub_role, job_title, department, synced_at)
    values (ws, uid, mem.role, mem.job_title, public.acad_department(mem.job_function), now())
    on conflict (workspace_id, user_id) do update
      set hub_role = excluded.hub_role, job_title = excluded.job_title,
          department = excluded.department, synced_at = excluded.synced_at;
  end if;

  return jsonb_build_object(
    'ok', true, 'role', arole, 'method', how,
    'session_hours', hours,
    'expires_at', case when amr_at is null then null else amr_at + make_interval(hours => hours) end
  );
end;
$$;
grant execute on function public.acad_session_check(text) to authenticated;

-- Studio Settings: recent sign-ins (admins only).
create or replace function public.acad_sign_in_log(p_limit int default 15)
returns table (name text, email text, method text, at timestamptz, job_title text, department text, hub_role text)
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(nullif(pr.full_name, ''), split_part(u.email, '@', 1)),
         u.email::text, s.method, s.created_at, am.job_title, am.department, am.hub_role
    from public.acad_sign_ins s
    join auth.users u on u.id = s.user_id
    left join public.profiles pr on pr.id = s.user_id
    left join public.acad_members am on am.user_id = s.user_id and am.workspace_id = s.workspace_id
   where s.workspace_id = public.my_workspace() and public.acad_is_admin()
   order by s.created_at desc
   limit least(greatest(coalesce(p_limit, 15), 1), 100)
$$;
grant execute on function public.acad_sign_in_log(int) to authenticated;

-- 6. Invitations -------------------------------------------------------------------
create table if not exists public.acad_invites (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid references auth.users (id) on delete cascade,
  email text not null,
  full_name text,
  role text not null default 'learner' check (role in ('learner', 'trainer', 'admin')),
  token text not null unique,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '14 days',
  emailed_at timestamptz,
  used_at timestamptz,
  revoked_at timestamptz
);
create index if not exists acad_invites_ws on public.acad_invites (workspace_id, created_at desc);
alter table public.acad_invites enable row level security;
-- Admins see their workspace's invitations (to copy a link); only the
-- academy-invite function (service role) creates or accepts them.
drop policy if exists "acad invites admin read" on public.acad_invites;
create policy "acad invites admin read" on public.acad_invites for select to authenticated
  using (workspace_id = public.my_workspace() and public.acad_is_admin());

-- Cancel an invitation that hasn't been used yet.
create or replace function public.acad_invite_revoke(p_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.acad_is_admin() then raise exception 'Only academy admins can cancel invitations.'; end if;
  update public.acad_invites set revoked_at = now()
   where id = p_id and workspace_id = public.my_workspace() and used_at is null and revoked_at is null;
end;
$$;
grant execute on function public.acad_invite_revoke(uuid) to authenticated;

-- 7. Reset only for accounts that have set a password ---------------------------
create or replace function public.acad_reset_allowed(p_email text)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from auth.users u
     where lower(u.email) = lower(trim(p_email))
       and coalesce(u.encrypted_password, '') <> ''
       and exists (select 1 from public.memberships m where m.user_id = u.id)
  )
$$;
revoke all on function public.acad_reset_allowed(text) from public;
revoke all on function public.acad_reset_allowed(text) from anon, authenticated;
grant execute on function public.acad_reset_allowed(text) to service_role;
