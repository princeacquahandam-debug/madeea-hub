-- 0119: account deletion requests (22 Dec 2026, call with Abder: App Store
-- and Google Play submission on 28 Dec).
--
-- Apple (guideline 5.1.1(v)) and Google Play both require that anyone with an
-- account can start deleting it from inside the app, and Google also wants a
-- web page for it. Executive OS and the Academy share one sign-in, so one table
-- covers both apps.
--
-- The person asks from Settings (Executive OS) or Profile (Academy). An admin
-- sees the request on the Admin page, removes the user, then marks it done.
-- Requests are completed within 30 days, as the privacy policy already says.
--
-- ASCII only, safe to run twice.

create table if not exists public.account_deletion_requests (
  id           uuid primary key default gen_random_uuid(),
  -- set null, not cascade: the record that we did delete someone outlives them.
  user_id      uuid references auth.users(id) on delete set null,
  email        text,
  app          text not null default 'hub' check (app in ('hub', 'academy', 'web')),
  reason       text,
  status       text not null default 'pending' check (status in ('pending', 'done', 'cancelled')),
  requested_at timestamptz not null default now(),
  handled_at   timestamptz,
  handled_by   uuid references auth.users(id) on delete set null
);

-- One open request per person.
create unique index if not exists account_deletion_one_pending
  on public.account_deletion_requests (user_id) where status = 'pending';

alter table public.account_deletion_requests enable row level security;

drop policy if exists adr_read_own on public.account_deletion_requests;
create policy adr_read_own on public.account_deletion_requests
  for select using (user_id = auth.uid());

drop policy if exists adr_admin_read on public.account_deletion_requests;
create policy adr_admin_read on public.account_deletion_requests
  for select using (public.is_admin());

-- No direct insert/update/delete: everything goes through the functions below.
revoke insert, update, delete on public.account_deletion_requests from anon, authenticated;
grant select on public.account_deletion_requests to authenticated;

-- Ask for my account to be deleted. Returns the open request (an existing one
-- if I already asked).
create or replace function public.request_account_deletion(p_app text default 'hub', p_reason text default null)
returns public.account_deletion_requests
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r public.account_deletion_requests;
begin
  if auth.uid() is null then
    raise exception 'Sign in first';
  end if;
  select * into r from public.account_deletion_requests
   where user_id = auth.uid() and status = 'pending';
  if found then
    return r;
  end if;
  insert into public.account_deletion_requests (user_id, email, app, reason)
  values (
    auth.uid(),
    (select email from auth.users where id = auth.uid()),
    case when p_app in ('hub', 'academy', 'web') then p_app else 'hub' end,
    nullif(left(trim(coalesce(p_reason, '')), 1000), '')
  )
  returning * into r;
  return r;
end $$;

-- Changed my mind.
create or replace function public.cancel_account_deletion()
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.account_deletion_requests
     set status = 'cancelled', handled_at = now()
   where user_id = auth.uid() and status = 'pending';
end $$;

-- Admin: mark a request done after removing the user.
create or replace function public.complete_account_deletion(p_id uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_admin() then
    raise exception 'Only an admin can do this';
  end if;
  update public.account_deletion_requests
     set status = 'done', handled_at = now(), handled_by = auth.uid()
   where id = p_id and status = 'pending';
end $$;

revoke all on function public.request_account_deletion(text, text) from public, anon;
revoke all on function public.cancel_account_deletion() from public, anon;
revoke all on function public.complete_account_deletion(uuid) from public, anon;
grant execute on function public.request_account_deletion(text, text) to authenticated;
grant execute on function public.cancel_account_deletion() to authenticated;
grant execute on function public.complete_account_deletion(uuid) to authenticated;
