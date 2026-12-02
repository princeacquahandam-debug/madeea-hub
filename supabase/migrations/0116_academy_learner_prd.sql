-- 0116 . Academy: Abder's Learner PRD (PRD 2 of 3, "Learner Experience",
-- 16 Nov 2026) and the Learner screen designs.
--
--   1. Studio Settings gain the welcome message on Overview (LE-1.6), the
--      knowledge-check pass mark for every check (LE-5.3, default 70%) and a
--      switch for course reviews (LE-3.6).
--   2. New learning paths default to the PRD's final assessment: pass mark
--      70%, 20 minutes, 3 attempts (LE-6.2 to 6.4). Existing paths keep theirs.
--   3. Learner preferences (LE-1.4, LE-9.1, LE-9.2): weekly goal (default 5
--      lessons), theme saved to the account, short bio, and a job title and
--      department for people whose Executive OS record has none. Executive OS
--      stays the source when it has a value.
--   4. Unlocking on the server (LE-2.2, LE-3.4, business rules, acceptance
--      "a locked module or course cannot be opened, even by typing its
--      address"):
--        a module is done when its knowledge check is passed or, when it has
--        no check, every lesson in it is finished;
--        a course is complete when every lesson is finished and every check
--        passed;
--        modules unlock in order within a course, courses in order within a
--        path. A lesson in a locked module can't be marked finished and a
--        locked check can't be submitted.
--   5. Final assessment (LE-6.1 to 6.7): opens only when every course is
--      complete; answers are saved on the server as the learner goes, so a
--      refresh or another device resumes them and time running out submits
--      them; 15 seconds' grace after the timer; the right answers and
--      explanations are shown only after a pass (acad_exam_review).
--   6. The certificate lists the courses completed (LE-8.1).
--   7. "What learners say" on the path page (acad_path_reviews).
--   8. Changing a password needs the current one (LE-9.3): acad_check_password
--      checks it, five wrong tries lock it for 15 minutes.
--
-- Plain ASCII on purpose. Safe to run twice.

-- 1. Settings ----------------------------------------------------------------------
alter table public.acad_settings add column if not exists welcome_message text;
alter table public.acad_settings drop constraint if exists acad_settings_welcome_len;
alter table public.acad_settings add constraint acad_settings_welcome_len
  check (welcome_message is null or char_length(welcome_message) <= 500);
alter table public.acad_settings add column if not exists check_pass_pct int not null default 70;
alter table public.acad_settings drop constraint if exists acad_settings_check_pass_pct_range;
alter table public.acad_settings add constraint acad_settings_check_pass_pct_range
  check (check_pass_pct between 1 and 100);
alter table public.acad_settings add column if not exists reviews_enabled boolean not null default true;

-- 2. Defaults for new paths -----------------------------------------------------------
alter table public.acad_paths alter column pass_pct set default 70;
alter table public.acad_paths alter column time_limit_min set default 20;
alter table public.acad_paths alter column attempts_allowed set default 3;

-- 3. Learner preferences --------------------------------------------------------------
create table if not exists public.acad_learner_prefs (
  workspace_id uuid not null default public.my_workspace() references public.workspaces (id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  weekly_goal int not null default 5 check (weekly_goal between 1 and 50),
  theme text not null default 'system' check (theme in ('system', 'light', 'dark')),
  bio text check (bio is null or char_length(bio) <= 300),
  job_title text check (job_title is null or char_length(job_title) <= 80),
  department text check (department is null or char_length(department) <= 80),
  updated_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);
alter table public.acad_learner_prefs enable row level security;
drop policy if exists "acad prefs own" on public.acad_learner_prefs;
create policy "acad prefs own" on public.acad_learner_prefs for select to authenticated
  using (user_id = auth.uid() and workspace_id = public.my_workspace());
drop policy if exists "acad prefs staff read" on public.acad_learner_prefs;
create policy "acad prefs staff read" on public.acad_learner_prefs for select to authenticated
  using (workspace_id = public.my_workspace() and public.acad_is_staff());
-- Written only through acad_save_profile().

-- A job title or department the learner typed fills the gap when Executive OS
-- has none, including at each sign-in's sync (0112), so admins see it.
create or replace function public.acad_members_keep_own()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  own record;
begin
  if new.job_title is null or new.department is null then
    select lp.job_title, lp.department into own
      from public.acad_learner_prefs lp
     where lp.workspace_id = new.workspace_id and lp.user_id = new.user_id;
    if found then
      new.job_title := coalesce(new.job_title, own.job_title);
      new.department := coalesce(new.department, own.department);
    end if;
  end if;
  return new;
end $$;
drop trigger if exists acad_members_keep_own on public.acad_members;
create trigger acad_members_keep_own before insert or update on public.acad_members
  for each row execute function public.acad_members_keep_own();

create or replace function public.acad_my_profile()
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'name', (select full_name from public.profiles where id = auth.uid()),
    'email', (select email from auth.users where id = auth.uid()),
    'hub_job_title', nullif(btrim(coalesce(m.job_title, '')), ''),
    'hub_department', public.acad_department(m.job_function::text),
    'job_title', lp.job_title,
    'department', lp.department,
    'bio', lp.bio,
    'weekly_goal', coalesce(lp.weekly_goal, 5),
    'theme', coalesce(lp.theme, 'system'),
    'member_since', m.created_at,
    'has_password', coalesce((select u.encrypted_password is not null and u.encrypted_password <> ''
                                from auth.users u where u.id = auth.uid()), false))
    from (select 1) one
    left join public.memberships m on m.user_id = auth.uid() and m.workspace_id = public.my_workspace()
    left join public.acad_learner_prefs lp on lp.user_id = auth.uid() and lp.workspace_id = public.my_workspace()
$$;

-- Saves only the keys it is given, so the theme can be saved on its own.
create or replace function public.acad_save_profile(p jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  ws uuid := public.my_workspace();
  uid uuid := auth.uid();
  hub record;
begin
  if uid is null or ws is null or public.acad_role_of(uid) is null then
    raise exception 'not allowed';
  end if;
  if jsonb_typeof(p) is distinct from 'object' then
    raise exception 'nothing to save';
  end if;
  insert into public.acad_learner_prefs (workspace_id, user_id) values (ws, uid)
  on conflict (workspace_id, user_id) do nothing;
  update public.acad_learner_prefs set
    weekly_goal = case when p ? 'weekly_goal' then (p ->> 'weekly_goal')::int else weekly_goal end,
    theme = case when p ? 'theme' then p ->> 'theme' else theme end,
    bio = case when p ? 'bio' then nullif(btrim(coalesce(p ->> 'bio', '')), '') else bio end,
    job_title = case when p ? 'job_title' then nullif(btrim(coalesce(p ->> 'job_title', '')), '') else job_title end,
    department = case when p ? 'department' then nullif(btrim(coalesce(p ->> 'department', '')), '') else department end,
    updated_at = now()
   where workspace_id = ws and user_id = uid;

  -- What admins see: Executive OS first, then what the learner typed.
  if p ? 'job_title' or p ? 'department' then
    select nullif(btrim(coalesce(m.job_title, '')), '') as job_title, public.acad_department(m.job_function::text) as department
      into hub
      from public.memberships m where m.user_id = uid and m.workspace_id = ws;
    update public.acad_members am set
      job_title = coalesce(hub.job_title, (select job_title from public.acad_learner_prefs where workspace_id = ws and user_id = uid)),
      department = coalesce(hub.department, (select department from public.acad_learner_prefs where workspace_id = ws and user_id = uid))
     where am.workspace_id = ws and am.user_id = uid;
  end if;
  return public.acad_my_profile();
end $$;

-- 4. Unlocking -------------------------------------------------------------------------
create or replace function public.acad_module_done(p_user uuid, p_module uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select case
    when exists (select 1 from public.acad_questions q where q.module_id = p_module and q.kind = 'choice')
      then exists (select 1 from public.acad_quiz_attempts a where a.user_id = p_user and a.module_id = p_module and a.passed)
    else not exists (
      select 1 from public.acad_lessons l
       where l.module_id = p_module
         and not exists (select 1 from public.acad_progress pr where pr.user_id = p_user and pr.lesson_id = l.id))
  end
$$;

create or replace function public.acad_course_complete(p_user uuid, p_course uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(count(*) > 0 and bool_and(done), false) from (
    select exists (select 1 from public.acad_progress pr where pr.user_id = p_user and pr.lesson_id = l.id) as done
      from public.acad_lessons l join public.acad_modules m on m.id = l.module_id
     where m.course_id = p_course
    union all
    select exists (select 1 from public.acad_quiz_attempts a where a.user_id = p_user and a.module_id = m.id and a.passed)
      from public.acad_modules m
     where m.course_id = p_course
       and exists (select 1 from public.acad_questions q where q.module_id = m.id and q.kind = 'choice')
  ) x
$$;

-- Open when, in at least one path the person can see, every published course
-- before it is complete.
create or replace function public.acad_course_unlocked(p_user uuid, p_course uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.acad_path_courses pc
     where pc.course_id = p_course
       and public.acad_path_visible(pc.path_id)
       and not exists (
         select 1 from public.acad_path_courses pc2
           join public.acad_courses c2 on c2.id = pc2.course_id and c2.status = 'published'
          where pc2.path_id = pc.path_id and pc2.position < pc.position
            and not public.acad_course_complete(p_user, pc2.course_id)))
$$;

create or replace function public.acad_module_unlocked(p_user uuid, p_module uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((
    select public.acad_is_staff() or (
      public.acad_course_unlocked(p_user, m.course_id)
      and not exists (
        select 1 from public.acad_modules m2
         where m2.course_id = m.course_id and m2.position < m.position
           and not public.acad_module_done(p_user, m2.id)))
      from public.acad_modules m where m.id = p_module), false)
$$;

create or replace function public.acad_progress_guard()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  -- the SQL editor and staff (Studio preview) are never blocked
  if auth.uid() is null or public.acad_is_staff() then
    return new;
  end if;
  if not public.acad_module_unlocked(new.user_id,
       (select l.module_id from public.acad_lessons l where l.id = new.lesson_id)) then
    raise exception 'this lesson is still locked';
  end if;
  return new;
end $$;
drop trigger if exists acad_progress_guard on public.acad_progress;
create trigger acad_progress_guard before insert on public.acad_progress
  for each row execute function public.acad_progress_guard();

-- Knowledge check: graded here, pass mark from Settings, only when unlocked.
create or replace function public.acad_grade_quiz(p_module uuid, p_answers jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_results jsonb := '[]'::jsonb;
  v_score int := 0;
  v_total int := 0;
  v_pass int;
  v_passed boolean;
  v_best int;
  rq record;
  v_given jsonb;
  v_ok boolean;
begin
  if not public.acad_course_visible(public.acad_module_course(p_module)) then
    raise exception 'not allowed';
  end if;
  if not public.acad_module_unlocked(auth.uid(), p_module) then
    raise exception 'this knowledge check is still locked';
  end if;
  select coalesce(s.check_pass_pct, 70) into v_pass
    from public.acad_settings s where s.workspace_id = public.my_workspace();
  v_pass := coalesce(v_pass, 70);

  for rq in
    select q.id, q.kind, q.explanation, k.correct_index, k.model_answer
      from public.acad_questions q
      left join public.acad_answer_keys k on k.question_id = q.id
     where q.module_id = p_module
     order by q.position
  loop
    v_given := p_answers -> rq.id::text;
    if rq.kind = 'choice' then
      v_total := v_total + 1;
      v_ok := v_given is not null and jsonb_typeof(v_given) = 'number'
              and rq.correct_index is not null and (v_given)::text::int = rq.correct_index;
      if v_ok then v_score := v_score + 1; end if;
      v_results := v_results || jsonb_build_object('id', rq.id, 'correct', v_ok,
        'correct_index', rq.correct_index, 'explanation', rq.explanation);
    else
      v_results := v_results || jsonb_build_object('id', rq.id, 'correct', null,
        'model_answer', rq.model_answer, 'explanation', rq.explanation);
    end if;
  end loop;

  -- LE-5.1: every question answered
  if exists (select 1 from public.acad_questions q where q.module_id = p_module and q.kind = 'choice'
              and jsonb_typeof(p_answers -> q.id::text) is distinct from 'number') then
    raise exception 'answer every question first';
  end if;

  v_passed := v_total = 0 or (v_score * 100) >= (v_pass * v_total);
  insert into public.acad_quiz_attempts (user_id, module_id, score, total, passed)
  values (auth.uid(), p_module, v_score, v_total, v_passed);

  select max(case when a.total > 0 then round(a.score * 100.0 / a.total) end)::int into v_best
    from public.acad_quiz_attempts a where a.user_id = auth.uid() and a.module_id = p_module;

  return jsonb_build_object('score', v_score, 'total', v_total, 'passed', v_passed, 'pass_pct', v_pass,
    'best_pct', v_best,
    'ever_passed', exists (select 1 from public.acad_quiz_attempts a where a.user_id = auth.uid() and a.module_id = p_module and a.passed),
    'results', v_results);
end $$;

-- 5. Final assessment --------------------------------------------------------------------
alter table public.acad_exams add column if not exists answers jsonb not null default '{}'::jsonb;
alter table public.acad_exams add column if not exists timed_out boolean not null default false;

-- Marks one attempt and issues the certificate on a pass. Internal: called by
-- acad_submit_exam and acad_start_exam only.
create or replace function public.acad_mark_exam(p_exam uuid, p_answers jsonb, p_timed_out boolean)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  e public.acad_exams;
  p public.acad_paths;
  v_score int := 0;
  v_total int;
  v_passed boolean;
  v_cert text;
  v_answers jsonb := case when jsonb_typeof(p_answers) = 'object' then p_answers else '{}'::jsonb end;
begin
  select * into e from public.acad_exams where id = p_exam for update;
  if e.id is null or e.submitted_at is not null then
    return null;
  end if;
  select * into p from public.acad_paths where id = e.path_id;
  v_total := coalesce(array_length(e.question_ids, 1), 0);
  select count(*) into v_score
    from public.acad_answer_keys k
   where k.question_id = any (e.question_ids)
     and jsonb_typeof(v_answers -> k.question_id::text) = 'number'
     and (v_answers ->> k.question_id::text)::int = k.correct_index;
  v_passed := v_total > 0 and (v_score * 100) >= (p.pass_pct * v_total);

  update public.acad_exams
     set submitted_at = now(), score = v_score, total = v_total, passed = v_passed,
         answers = v_answers, timed_out = coalesce(p_timed_out, false)
   where id = e.id;

  if v_passed then
    -- LE-8.4: one certificate per learner per path, with the best score
    insert into public.acad_certificates (user_id, path_id, score)
    values (e.user_id, e.path_id, round(v_score * 100.0 / v_total))
    on conflict (user_id, path_id) do update
      set score = greatest(coalesce(public.acad_certificates.score, 0), excluded.score);
    select code into v_cert from public.acad_certificates where user_id = e.user_id and path_id = e.path_id;
  end if;

  return jsonb_build_object('exam_id', e.id, 'score', v_score, 'total', v_total, 'passed', v_passed,
    'pass_pct', p.pass_pct, 'certificate', v_cert, 'timed_out', coalesce(p_timed_out, false),
    'attempts_left', case when p.attempts_allowed is null then null
      else greatest(p.attempts_allowed - (select count(*) from public.acad_exams x where x.user_id = e.user_id and x.path_id = e.path_id), 0) end);
end $$;
revoke execute on function public.acad_mark_exam(uuid, jsonb, boolean) from public, anon, authenticated;

create or replace function public.acad_start_exam(p_path uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  p public.acad_paths;
  v_used int;
  v_ids uuid[];
  v_exam uuid;
  v_deadline timestamptz;
  v_answers jsonb := '{}'::jsonb;
  v_per int;
  v_open public.acad_exams;
  v_prog record;
  stale record;
begin
  select * into p from public.acad_paths where id = p_path;
  if p.id is null or not public.acad_path_visible(p_path) or not p.has_final then
    raise exception 'not allowed';
  end if;

  -- LE-6.1: every course complete (every lesson finished, every check passed)
  select * into v_prog from public.acad_path_progress(p_path);
  if v_prog.lessons_done < v_prog.lessons_total or exists (
       select 1 from public.acad_path_courses pc
         join public.acad_courses c on c.id = pc.course_id and c.status = 'published'
        where pc.path_id = p_path and not public.acad_course_complete(auth.uid(), pc.course_id)) then
    raise exception 'finish every course before the final assessment';
  end if;

  -- Time ran out while away: submit what was saved (LE-6.2).
  for stale in
    select id, answers from public.acad_exams
     where user_id = auth.uid() and path_id = p_path and submitted_at is null
       and deadline is not null and now() > deadline + interval '15 seconds'
  loop
    perform public.acad_mark_exam(stale.id, stale.answers, true);
  end loop;

  -- An unfinished attempt still in time is resumed, not restarted (LE-6.3).
  select * into v_open from public.acad_exams
   where user_id = auth.uid() and path_id = p_path and submitted_at is null
   order by started_at desc limit 1;
  if v_open.id is not null then
    v_exam := v_open.id; v_ids := v_open.question_ids; v_deadline := v_open.deadline; v_answers := v_open.answers;
  else
    if exists (select 1 from public.acad_certificates where user_id = auth.uid() and path_id = p_path) then
      raise exception 'already passed';
    end if;
    select count(*) into v_used from public.acad_exams where user_id = auth.uid() and path_id = p_path;
    if p.attempts_allowed is not null and v_used >= p.attempts_allowed then
      raise exception 'no attempts left. Contact your academy admin';
    end if;

    v_per := ceil(p.exam_size / 3.0);
    with ranked as (
      select q.id, q.difficulty,
             row_number() over (partition by q.difficulty order by random()) as rn
        from public.acad_questions q where q.path_id = p_path
    ), first_pick as (
      select id from ranked where rn <= v_per
    ), rest as (
      select id from ranked where id not in (select id from first_pick) order by random()
    )
    select array_agg(id) into v_ids from (
      select id from (select id, 0 as pri, random() r from first_pick
                      union all select id, 1, random() from rest) x
       order by pri, r limit p.exam_size
    ) y;

    if v_ids is null or array_length(v_ids, 1) = 0 then
      raise exception 'this path has no exam questions yet';
    end if;

    v_deadline := case when p.time_limit_min is not null then now() + make_interval(mins => p.time_limit_min) end;
    insert into public.acad_exams (user_id, path_id, question_ids, deadline)
    values (auth.uid(), p_path, v_ids, v_deadline) returning id into v_exam;
  end if;

  return jsonb_build_object(
    'exam_id', v_exam,
    'deadline', v_deadline,
    'server_now', now(),
    'answers', v_answers,
    'questions', (select jsonb_agg(jsonb_build_object('id', q.id, 'prompt', q.prompt, 'choices', q.choices)
                                   order by array_position(v_ids, q.id))
                    from public.acad_questions q where q.id = any (v_ids))
  );
end $$;

-- Saves answers as the learner goes. Ignored once submitted or out of time.
create or replace function public.acad_save_exam_answers(p_exam uuid, p_answers jsonb)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if jsonb_typeof(p_answers) is distinct from 'object' or pg_column_size(p_answers) > 32000 then
    return false;
  end if;
  update public.acad_exams set answers = p_answers
   where id = p_exam and user_id = auth.uid() and submitted_at is null
     and (deadline is null or now() <= deadline + interval '15 seconds');
  return found;
end $$;

create or replace function public.acad_submit_exam(p_exam uuid, p_answers jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  e public.acad_exams;
  v_late boolean;
begin
  select * into e from public.acad_exams where id = p_exam and user_id = auth.uid();
  if e.id is null then raise exception 'not allowed'; end if;
  if e.submitted_at is not null then raise exception 'already submitted'; end if;
  -- 15 seconds' grace for a slow connection; after that, what was saved in time counts
  v_late := e.deadline is not null and now() > e.deadline + interval '15 seconds';
  return public.acad_mark_exam(e.id,
    case when v_late then e.answers else coalesce(p_answers, e.answers) end,
    e.deadline is not null and now() > e.deadline);
end $$;

-- LE-6.5: right answers and explanations, only for an attempt that passed.
create or replace function public.acad_exam_review(p_exam uuid)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('score', e.score, 'total', e.total, 'submitted_at', e.submitted_at,
    'questions', (select jsonb_agg(jsonb_build_object(
        'id', q.id, 'prompt', q.prompt, 'choices', q.choices,
        'given', e.answers -> q.id::text, 'correct_index', k.correct_index, 'explanation', q.explanation)
        order by array_position(e.question_ids, q.id))
      from public.acad_questions q left join public.acad_answer_keys k on k.question_id = q.id
     where q.id = any (e.question_ids)))
    from public.acad_exams e
   where e.id = p_exam and e.user_id = auth.uid() and e.passed
$$;

-- 6. Certificate with the courses completed ----------------------------------------------
create or replace function public.acad_certificate(p_code text)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'code', c.code, 'issued_at', c.issued_at, 'score', c.score,
    'learner', coalesce(nullif(pr.full_name, ''), u.email), 'path', p.title,
    'academy', coalesce(s.academy_name, 'MadeEA Academy'),
    'signer_name', s.signer_name, 'signer_title', s.signer_title, 'signature_path', s.signature_path,
    'courses', (select coalesce(jsonb_agg(co.title order by pc.position), '[]'::jsonb)
                  from public.acad_path_courses pc
                  join public.acad_courses co on co.id = pc.course_id and co.status = 'published'
                 where pc.path_id = p.id))
    from public.acad_certificates c
    join public.acad_paths p on p.id = c.path_id and p.workspace_id = public.my_workspace()
    join auth.users u on u.id = c.user_id
    left join public.profiles pr on pr.id = c.user_id
    left join public.acad_settings s on s.workspace_id = p.workspace_id
   where c.code = upper(p_code) and (c.user_id = auth.uid() or public.acad_is_staff())
$$;

-- 7. What learners say ---------------------------------------------------------------------
create or replace function public.acad_path_reviews(p_path uuid)
returns table (course_id uuid, course text, rating int, comment text, author text, created_at timestamptz)
language sql stable security definer set search_path = public, pg_temp as $$
  select r.course_id, c.title, r.rating, r.comment,
         split_part(coalesce(nullif(btrim(pr.full_name), ''), 'A learner'), ' ', 1), r.created_at
    from public.acad_reviews r
    join public.acad_path_courses pc on pc.course_id = r.course_id and pc.path_id = p_path
    join public.acad_courses c on c.id = r.course_id
    left join public.profiles pr on pr.id = r.user_id
   where public.acad_path_visible(p_path)
     and coalesce((select s.reviews_enabled from public.acad_settings s where s.workspace_id = public.my_workspace()), true)
   order by r.created_at desc
   limit 20
$$;

-- 8. Current-password check ------------------------------------------------------------------
create table if not exists public.acad_pw_checks (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  ok boolean not null,
  at timestamptz not null default now()
);
create index if not exists acad_pw_checks_recent on public.acad_pw_checks (user_id, at desc);
alter table public.acad_pw_checks enable row level security;
-- no policies: only acad_check_password() reads and writes it

create or replace function public.acad_check_password(p_current text)
returns text language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare
  h text;
  fails int;
begin
  if auth.uid() is null then raise exception 'not allowed'; end if;
  select count(*) into fails from public.acad_pw_checks
   where user_id = auth.uid() and not ok and at > now() - interval '15 minutes';
  if fails >= 5 then return 'locked'; end if;
  select encrypted_password into h from auth.users where id = auth.uid();
  if h is null or h = '' then return 'none'; end if;
  if crypt(coalesce(p_current, ''), h) = h then
    insert into public.acad_pw_checks (user_id, ok) values (auth.uid(), true);
    return 'ok';
  end if;
  insert into public.acad_pw_checks (user_id, ok) values (auth.uid(), false);
  return 'wrong';
end $$;

-- Grants ----------------------------------------------------------------------------------------
revoke execute on function public.acad_members_keep_own() from public, anon;
revoke execute on function public.acad_progress_guard() from public, anon;
revoke execute on function public.acad_module_done(uuid, uuid) from public, anon;
revoke execute on function public.acad_course_complete(uuid, uuid) from public, anon;
revoke execute on function public.acad_course_unlocked(uuid, uuid) from public, anon;
revoke execute on function public.acad_module_unlocked(uuid, uuid) from public, anon;
revoke execute on function public.acad_my_profile() from public, anon;
revoke execute on function public.acad_save_profile(jsonb) from public, anon;
revoke execute on function public.acad_save_exam_answers(uuid, jsonb) from public, anon;
revoke execute on function public.acad_exam_review(uuid) from public, anon;
revoke execute on function public.acad_path_reviews(uuid) from public, anon;
revoke execute on function public.acad_check_password(text) from public, anon;
grant execute on function public.acad_my_profile() to authenticated;
grant execute on function public.acad_save_profile(jsonb) to authenticated;
grant execute on function public.acad_save_exam_answers(uuid, jsonb) to authenticated;
grant execute on function public.acad_exam_review(uuid) to authenticated;
grant execute on function public.acad_path_reviews(uuid) to authenticated;
grant execute on function public.acad_check_password(text) to authenticated;
grant execute on function public.acad_start_exam(uuid) to authenticated;
grant execute on function public.acad_submit_exam(uuid, jsonb) to authenticated;
grant execute on function public.acad_grade_quiz(uuid, jsonb) to authenticated;
grant execute on function public.acad_certificate(text) to authenticated;
