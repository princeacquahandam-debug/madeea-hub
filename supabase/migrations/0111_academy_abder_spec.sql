-- 0111 · Academy: Abder's sign-in and public spec (PRD 1, 16 Nov 2026) and the
-- roadmap's "modules unlock in order, every answer graded on the server".
--
--   1. Certificate codes in the form MA-XXXX-XXXX (PRD 1, business rules).
--      Existing certificates keep their codes; only new ones use the format.
--   2. acad_verify_certificate(code): the public Verify page (SI-4). Anyone,
--      signed in or not, gets exactly five facts for a real code (awarded to,
--      learning path, date, final score, verification ID) and nothing at all
--      for an unknown one.
--   3. A module counts as passed when it has no knowledge check, or the person
--      has a passing attempt. The certificate for a path without a final
--      assessment now needs every module check passed as well as every lesson
--      read (27 Nov finding: it used to unlock by reading alone).
--
-- Plain ASCII on purpose. Safe to run twice.

-- 1. MA-XXXX-XXXX codes ------------------------------------------------------
create or replace function public.acad_new_cert_code()
returns text language plpgsql volatile set search_path = public, pg_temp as $$
declare
  -- no 0/O or 1/I, so a code read aloud or typed from paper can't be mistaken
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v text;
begin
  loop
    v := 'MA-';
    for i in 1..8 loop
      v := v || substr(alphabet, 1 + floor(random() * length(alphabet))::int, 1);
      if i = 4 then v := v || '-'; end if;
    end loop;
    exit when not exists (select 1 from public.acad_certificates where code = v);
  end loop;
  return v;
end $$;

alter table public.acad_certificates alter column code set default public.acad_new_cert_code();

-- 2. Public verification -------------------------------------------------------
create or replace function public.acad_verify_certificate(p_code text)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'code', c.code,
    'awarded_to', coalesce(nullif(pr.full_name, ''), split_part(u.email, '@', 1)),
    'path', p.title,
    'issued_at', c.issued_at,
    'score', c.score,
    'academy', coalesce(s.academy_name, 'MadeEA Academy'))
    from public.acad_certificates c
    join public.acad_paths p on p.id = c.path_id
    join auth.users u on u.id = c.user_id
    left join public.profiles pr on pr.id = c.user_id
    left join public.acad_settings s on s.workspace_id = p.workspace_id
   where c.code = upper(regexp_replace(coalesce(p_code, ''), '\s', '', 'g'))
$$;
revoke execute on function public.acad_verify_certificate(text) from public;
grant execute on function public.acad_verify_certificate(text) to anon, authenticated;

-- 3. Module checks -------------------------------------------------------------
create or replace function public.acad_module_passed(p_user uuid, p_module uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select not exists (select 1 from public.acad_questions q where q.module_id = p_module and q.kind = 'choice')
      or exists (select 1 from public.acad_quiz_attempts a where a.user_id = p_user and a.module_id = p_module and a.passed)
$$;
revoke execute on function public.acad_module_passed(uuid, uuid) from public, anon;

-- A path without a final assessment: certificate once every lesson is done
-- AND every module's knowledge check is passed.
create or replace function public.acad_claim_certificate(p_path uuid)
returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_prog record;
  v_code text;
  v_open int;
begin
  if not public.acad_path_visible(p_path)
     or exists (select 1 from public.acad_paths where id = p_path and has_final) then
    raise exception 'not allowed';
  end if;
  select * into v_prog from public.acad_path_progress(p_path);
  if v_prog.lessons_total = 0 or v_prog.lessons_done < v_prog.lessons_total then
    raise exception 'finish every lesson first';
  end if;
  select count(*) into v_open
    from public.acad_path_courses pc
    join public.acad_courses co on co.id = pc.course_id and co.status = 'published'
    join public.acad_modules m on m.course_id = co.id
   where pc.path_id = p_path and not public.acad_module_passed(auth.uid(), m.id);
  if v_open > 0 then
    raise exception 'pass every module knowledge check first (% still to pass)', v_open;
  end if;
  insert into public.acad_certificates (user_id, path_id) values (auth.uid(), p_path)
  on conflict (user_id, path_id) do nothing;
  select code into v_code from public.acad_certificates where user_id = auth.uid() and path_id = p_path;
  return v_code;
end $$;
revoke execute on function public.acad_claim_certificate(uuid) from public, anon;
grant execute on function public.acad_claim_certificate(uuid) to authenticated;
