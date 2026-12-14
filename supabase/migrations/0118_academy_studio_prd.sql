-- 0118 . Academy Studio, per Abder's PRD 3 "Academy Studio (Admin)" (11 Dec 2026).
--
-- What the Studio screens need from the database:
--   ST-2.1/2.2  course stats (modules, lessons, rating) and an "AI drafted" flag
--   ST-4.1      course audience and learning objectives
--   ST-5.2      Preview grades a knowledge check without saving anything
--   ST-6.2      enrolled and certificates per path (acad_path_report already)
--   ST-7.6/7.8  enrollment date on each enrolled person, list and remove them
--   ST-8.1/8.4  people with department, scores, last activity and the
--               "stalled" rule: enrolled on an unfinished path and inactive for
--               over 7 days, or not started 3 days after enrolling
--   ST-9.1-9.3  per path: not started / in progress / completed, invites
--               pending, completion per course, one row per learner
--   ST-10.3     admins can remove an inappropriate review
--
-- Progress follows the Learner PRD rules: course progress = lessons done plus
-- checks passed, out of all lessons and checks; path progress = the average of
-- its courses, with the final assessment as one more item (0 or 100).
--
-- Plain ASCII on purpose. Safe to run twice.

-- 1. New columns -------------------------------------------------------------------------
alter table public.acad_courses add column if not exists audience text;
alter table public.acad_courses add column if not exists objectives text;
alter table public.acad_courses add column if not exists ai_generated boolean not null default false;
alter table public.acad_path_audience add column if not exists enrolled_at timestamptz not null default now();

-- 2. Helpers (internal) ------------------------------------------------------------------
-- One learner's progress on one course, 0 to 100.
create or replace function public.acad_course_pct(p_user uuid, p_course uuid)
returns int language sql stable security definer set search_path = public, pg_temp as $cp$
  select coalesce(round(100.0 * count(*) filter (where done) / nullif(count(*), 0)), 0)::int from (
    select exists (select 1 from public.acad_progress pr where pr.user_id = p_user and pr.lesson_id = l.id) as done
      from public.acad_lessons l join public.acad_modules m on m.id = l.module_id
     where m.course_id = p_course
    union all
    select exists (select 1 from public.acad_quiz_attempts a where a.user_id = p_user and a.module_id = m.id and a.passed)
      from public.acad_modules m
     where m.course_id = p_course
       and exists (select 1 from public.acad_questions q where q.module_id = m.id and q.kind = 'choice')
  ) x
$cp$;

-- Last time someone did anything in the Academy: a lesson, a check or an assessment.
create or replace function public.acad_last_active(p_user uuid)
returns timestamptz language sql stable security definer set search_path = public, pg_temp as $la$
  select greatest(
    (select max(completed_at) from public.acad_progress where user_id = p_user),
    (select max(created_at) from public.acad_quiz_attempts where user_id = p_user),
    (select max(coalesce(submitted_at, started_at)) from public.acad_exams where user_id = p_user))
$la$;

-- The published paths a person is on, when they were enrolled and how.
create or replace function public.acad_user_paths(p_user uuid)
returns table (path_id uuid, enrolled_at timestamptz, how text)
language sql stable security definer set search_path = public, pg_temp as $up$
  select p.id,
         case when p.audience = 'all' then coalesce(p.published_at, p.created_at)
              else (select min(a.enrolled_at) from public.acad_path_audience a
                     where a.path_id = p.id and (
                       (a.kind = 'user' and a.value = p_user::text)
                       or (a.kind = 'region' and lower(a.value) = lower(coalesce(am.region, '')))
                       or (a.kind = 'team' and lower(a.value) = lower(coalesce(am.team, ''))))) end,
         case when p.audience = 'all' then 'all'
              else (select a.kind from public.acad_path_audience a
                     where a.path_id = p.id and (
                       (a.kind = 'user' and a.value = p_user::text)
                       or (a.kind = 'region' and lower(a.value) = lower(coalesce(am.region, '')))
                       or (a.kind = 'team' and lower(a.value) = lower(coalesce(am.team, ''))))
                     order by case a.kind when 'user' then 0 when 'team' then 1 else 2 end limit 1) end
    from public.acad_paths p
    join public.memberships m on m.user_id = p_user and m.workspace_id = p.workspace_id
    left join public.acad_members am on am.user_id = p_user and am.workspace_id = p.workspace_id
   where p.workspace_id = public.my_workspace() and p.status = 'published'
     and (p.audience = 'all' or exists (
       select 1 from public.acad_path_audience a
        where a.path_id = p.id and (
          (a.kind = 'user' and a.value = p_user::text)
          or (a.kind = 'region' and lower(a.value) = lower(coalesce(am.region, '')))
          or (a.kind = 'team' and lower(a.value) = lower(coalesce(am.team, ''))))))
$up$;

-- One learner's progress on one path, 0 to 100 (final assessment counts as one item).
create or replace function public.acad_path_pct(p_user uuid, p_path uuid)
returns int language sql stable security definer set search_path = public, pg_temp as $pp$
  with items as (
    select public.acad_course_pct(p_user, pc.course_id)::numeric as pct
      from public.acad_path_courses pc
      join public.acad_courses c on c.id = pc.course_id and c.status = 'published'
     where pc.path_id = p_path
    union all
    select case when exists (select 1 from public.acad_certificates ce where ce.user_id = p_user and ce.path_id = p_path)
                  or exists (select 1 from public.acad_exams e where e.user_id = p_user and e.path_id = p_path and e.passed)
                then 100 else 0 end
      from public.acad_paths p where p.id = p_path and p.has_final
  )
  select coalesce(round(avg(pct)), 0)::int from items
$pp$;

-- Has the person done anything inside this path's courses yet?
create or replace function public.acad_path_started(p_user uuid, p_path uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $ps$
  select exists (
      select 1 from public.acad_progress pr
        join public.acad_lessons l on l.id = pr.lesson_id
        join public.acad_modules m on m.id = l.module_id
        join public.acad_path_courses pc on pc.course_id = m.course_id
       where pr.user_id = p_user and pc.path_id = p_path)
    or exists (
      select 1 from public.acad_quiz_attempts a
        join public.acad_modules m on m.id = a.module_id
        join public.acad_path_courses pc on pc.course_id = m.course_id
       where a.user_id = p_user and pc.path_id = p_path)
    or exists (select 1 from public.acad_exams e where e.user_id = p_user and e.path_id = p_path)
$ps$;

-- 3. Studio: courses (ST-1, ST-2) ---------------------------------------------------------
create or replace function public.acad_course_stats()
returns table (course_id uuid, modules int, lessons int, rating numeric, reviews int, paths int, live_paths int)
language sql stable security definer set search_path = public, pg_temp as $cs$
  select c.id,
         (select count(*) from public.acad_modules m where m.course_id = c.id)::int,
         (select count(*) from public.acad_lessons l join public.acad_modules m on m.id = l.module_id where m.course_id = c.id)::int,
         (select round(avg(r.rating), 1) from public.acad_reviews r where r.course_id = c.id),
         (select count(*) from public.acad_reviews r where r.course_id = c.id)::int,
         (select count(*) from public.acad_path_courses pc where pc.course_id = c.id)::int,
         (select count(*) from public.acad_path_courses pc join public.acad_paths p on p.id = pc.path_id and p.status = 'published'
           where pc.course_id = c.id)::int
    from public.acad_courses c
   where c.workspace_id = public.my_workspace() and public.acad_is_staff()
$cs$;

-- 4. Studio: people (ST-8) ---------------------------------------------------------------
create or replace function public.acad_studio_people()
returns table (user_id uuid, name text, email text, hub_role text, role text, department text, job_title text,
               region text, team text, paths_assigned int, paths_completed int, avg_progress int,
               lessons_done int, avg_check_pct int, certificates int, last_active timestamptz,
               stalled boolean, stalled_reason text, invite_pending boolean)
language sql stable security definer set search_path = public, pg_temp as $sp$
  with ws as (select public.my_workspace() as id),
  base as (
    select m.user_id, coalesce(pr.full_name, split_part(u.email, '@', 1)) as name, u.email::text as email,
           m.role::text as hub_role, public.acad_role_of(m.user_id) as role,
           am.department, am.job_title, am.region, am.team,
           public.acad_last_active(m.user_id) as last_active
      from public.memberships m
      join ws on m.workspace_id = ws.id
      join auth.users u on u.id = m.user_id
      left join public.profiles pr on pr.id = m.user_id
      left join public.acad_members am on am.user_id = m.user_id and am.workspace_id = ws.id
     where public.acad_is_staff()
  ),
  paths as (
    select b.user_id, up.path_id, up.enrolled_at,
           exists (select 1 from public.acad_certificates ce where ce.user_id = b.user_id and ce.path_id = up.path_id) as done,
           public.acad_path_pct(b.user_id, up.path_id) as pct,
           public.acad_path_started(b.user_id, up.path_id) as started
      from base b cross join lateral public.acad_user_paths(b.user_id) up
  ),
  stall as (
    select p.user_id,
           bool_or(not p.done and (
             (p.started and (b.last_active is null or b.last_active < now() - interval '7 days'))
             or (not p.started and p.enrolled_at < now() - interval '3 days'))) as stalled,
           bool_or(not p.done and p.started and (b.last_active is null or b.last_active < now() - interval '7 days')) as inactive,
           bool_or(not p.done and not p.started and p.enrolled_at < now() - interval '3 days') as not_started
      from paths p join base b on b.user_id = p.user_id
     group by p.user_id
  )
  select b.user_id, b.name, b.email, b.hub_role, b.role, b.department, b.job_title, b.region, b.team,
         (select count(*) from paths p where p.user_id = b.user_id)::int,
         (select count(*) from paths p where p.user_id = b.user_id and p.done)::int,
         (select coalesce(round(avg(p.pct)), 0) from paths p where p.user_id = b.user_id)::int,
         (select count(*) from public.acad_progress x join public.acad_lessons l on l.id = x.lesson_id
            join public.acad_modules md on md.id = l.module_id join public.acad_courses c on c.id = md.course_id, ws
           where x.user_id = b.user_id and c.workspace_id = ws.id)::int,
         (select round(avg(best))::int from (
            select max(case when a.total > 0 then a.score * 100.0 / a.total end) as best
              from public.acad_quiz_attempts a where a.user_id = b.user_id group by a.module_id) bb),
         (select count(*) from public.acad_certificates ce join public.acad_paths p on p.id = ce.path_id, ws
           where ce.user_id = b.user_id and p.workspace_id = ws.id)::int,
         b.last_active,
         coalesce(s.stalled, false),
         case when s.inactive then 'Inactive for over 7 days'
              when s.not_started then 'Not started 3 days after enrolling' end,
         exists (select 1 from public.acad_invites i
                  where i.user_id = b.user_id and i.used_at is null and i.revoked_at is null and i.expires_at > now())
    from base b left join stall s on s.user_id = b.user_id
   order by b.name
$sp$;

-- 5. Studio: one path, one row per enrolled learner (ST-7.8, ST-9.1, ST-9.3) -------------
create or replace function public.acad_path_learners(p_path uuid)
returns table (user_id uuid, name text, email text, department text, job_title text, enrolled_at timestamptz, how text,
               progress int, checks_passed int, checks_total int, best_exam_pct int, exam_passed boolean,
               status text, last_active timestamptz, invite_pending boolean)
language sql stable security definer set search_path = public, pg_temp as $pl$
  with checks as (
    select m.id as module_id from public.acad_path_courses pc
      join public.acad_courses c on c.id = pc.course_id and c.status = 'published'
      join public.acad_modules m on m.course_id = c.id
     where pc.path_id = p_path
       and exists (select 1 from public.acad_questions q where q.module_id = m.id and q.kind = 'choice')
  ),
  people as (
    select m.user_id, up.enrolled_at, up.how
      from public.memberships m
      cross join lateral public.acad_user_paths(m.user_id) up
     where m.workspace_id = public.my_workspace() and up.path_id = p_path
  )
  select pe.user_id, coalesce(pr.full_name, split_part(u.email, '@', 1)), u.email::text, am.department, am.job_title,
         pe.enrolled_at, pe.how,
         public.acad_path_pct(pe.user_id, p_path),
         (select count(*) from checks ch where exists (select 1 from public.acad_quiz_attempts a
            where a.user_id = pe.user_id and a.module_id = ch.module_id and a.passed))::int,
         (select count(*) from checks)::int,
         (select max(round(e.score * 100.0 / nullif(e.total, 0)))::int from public.acad_exams e
           where e.user_id = pe.user_id and e.path_id = p_path and e.submitted_at is not null),
         exists (select 1 from public.acad_exams e where e.user_id = pe.user_id and e.path_id = p_path and e.passed),
         case when exists (select 1 from public.acad_certificates ce where ce.user_id = pe.user_id and ce.path_id = p_path) then 'completed'
              when public.acad_path_started(pe.user_id, p_path) then 'in_progress'
              else 'not_started' end,
         public.acad_last_active(pe.user_id),
         exists (select 1 from public.acad_invites i
                  where i.user_id = pe.user_id and i.used_at is null and i.revoked_at is null and i.expires_at > now())
    from people pe
    join auth.users u on u.id = pe.user_id
    left join public.profiles pr on pr.id = pe.user_id
    left join public.acad_members am on am.user_id = pe.user_id and am.workspace_id = public.my_workspace()
   where public.acad_staff_owns_path(p_path)
   order by 2
$pl$;

-- Completion of each course in a path, among the people on it (ST-9.2).
create or replace function public.acad_path_course_completion(p_path uuid)
returns table (course_id uuid, title text, sort_order int, completed int, enrolled int)
language sql stable security definer set search_path = public, pg_temp as $cc$
  with people as (
    select m.user_id from public.memberships m
      cross join lateral public.acad_user_paths(m.user_id) up
     where m.workspace_id = public.my_workspace() and up.path_id = p_path
  )
  select c.id, c.title, pc.position,
         (select count(*) from people pe where public.acad_course_complete(pe.user_id, c.id))::int,
         (select count(*) from people)::int
    from public.acad_path_courses pc
    join public.acad_courses c on c.id = pc.course_id and c.status = 'published'
   where pc.path_id = p_path and public.acad_staff_owns_path(p_path)
   order by pc.position
$cc$;

-- 6. Preview: grade a knowledge check without saving it (ST-5.2) -------------------------
create or replace function public.acad_preview_grade_quiz(p_module uuid, p_answers jsonb)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $pg$
declare
  v_results jsonb := '[]'::jsonb;
  v_score int := 0;
  v_total int := 0;
  v_pass int;
  rq record;
  v_given jsonb;
  v_ok boolean;
begin
  if not public.acad_staff_owns_course(public.acad_module_course(p_module)) then
    raise exception 'not allowed';
  end if;
  if exists (select 1 from public.acad_questions q where q.module_id = p_module and q.kind = 'choice'
              and jsonb_typeof(p_answers -> q.id::text) is distinct from 'number') then
    raise exception 'answer every question first';
  end if;
  select coalesce(s.check_pass_pct, 70) into v_pass from public.acad_settings s where s.workspace_id = public.my_workspace();
  v_pass := coalesce(v_pass, 70);
  for rq in
    select q.id, q.kind, q.explanation, k.correct_index, k.model_answer
      from public.acad_questions q left join public.acad_answer_keys k on k.question_id = q.id
     where q.module_id = p_module order by q.position
  loop
    v_given := p_answers -> rq.id::text;
    if rq.kind = 'choice' then
      v_total := v_total + 1;
      v_ok := v_given is not null and jsonb_typeof(v_given) = 'number'
              and rq.correct_index is not null and (v_given)::text::int = rq.correct_index;
      if v_ok then v_score := v_score + 1; end if;
      v_results := v_results || jsonb_build_object('id', rq.id, 'correct', v_ok, 'correct_index', rq.correct_index, 'explanation', rq.explanation);
    else
      v_results := v_results || jsonb_build_object('id', rq.id, 'correct', null, 'model_answer', rq.model_answer, 'explanation', rq.explanation);
    end if;
  end loop;
  return jsonb_build_object('score', v_score, 'total', v_total,
    'passed', v_total = 0 or (v_score * 100) >= (v_pass * v_total), 'pass_pct', v_pass,
    'best_pct', case when v_total > 0 then round(v_score * 100.0 / v_total)::int end,
    'ever_passed', false, 'preview', true, 'results', v_results);
end $pg$;

-- 7. Reviews: admins can remove one (ST-10.3) ---------------------------------------------
drop policy if exists "acad reviews admin delete" on public.acad_reviews;
create policy "acad reviews admin delete" on public.acad_reviews for delete to authenticated
  using (public.acad_is_admin() and public.acad_staff_owns_course(course_id));

-- 7b. Duplicate keeps the new course fields too.
create or replace function public.acad_duplicate_course(p_course uuid)
returns uuid language plpgsql security invoker set search_path = public, pg_temp as $dup$
declare v_new uuid; m record; v_m uuid; rq record; v_q uuid;
begin
  insert into public.acad_courses (title, description, level, icon, cover_path, status, audience, objectives, ai_generated)
  select title || ' (copy)', description, level, icon, cover_path, 'draft', audience, objectives, ai_generated
    from public.acad_courses where id = p_course
  returning id into v_new;
  if v_new is null then raise exception 'not allowed'; end if;
  for m in select * from public.acad_modules where course_id = p_course order by position loop
    insert into public.acad_modules (course_id, title, position, pass_pct) values (v_new, m.title, m.position, m.pass_pct)
    returning id into v_m;
    insert into public.acad_lessons (module_id, title, minutes, blocks, position)
      select v_m, title, minutes, blocks, position from public.acad_lessons where module_id = m.id;
    insert into public.acad_flashcards (module_id, front, back, position)
      select v_m, front, back, position from public.acad_flashcards where module_id = m.id;
    for rq in select q.*, k.correct_index, k.model_answer from public.acad_questions q
               left join public.acad_answer_keys k on k.question_id = q.id where q.module_id = m.id loop
      insert into public.acad_questions (module_id, kind, prompt, choices, explanation, difficulty, position)
      values (v_m, rq.kind, rq.prompt, rq.choices, rq.explanation, rq.difficulty, rq.position) returning id into v_q;
      insert into public.acad_answer_keys (question_id, correct_index, model_answer) values (v_q, rq.correct_index, rq.model_answer);
    end loop;
  end loop;
  return v_new;
end $dup$;

-- 8. Who can call what -------------------------------------------------------------------
revoke execute on function public.acad_course_pct(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.acad_last_active(uuid) from public, anon, authenticated;
revoke execute on function public.acad_user_paths(uuid) from public, anon, authenticated;
revoke execute on function public.acad_path_pct(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.acad_path_started(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.acad_course_stats() from public, anon;
revoke execute on function public.acad_studio_people() from public, anon;
revoke execute on function public.acad_path_learners(uuid) from public, anon;
revoke execute on function public.acad_path_course_completion(uuid) from public, anon;
revoke execute on function public.acad_preview_grade_quiz(uuid, jsonb) from public, anon;
grant execute on function public.acad_course_stats(), public.acad_studio_people(), public.acad_path_learners(uuid),
  public.acad_path_course_completion(uuid), public.acad_preview_grade_quiz(uuid, jsonb) to authenticated;
