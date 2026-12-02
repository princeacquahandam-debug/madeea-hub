-- 0115 . Task details and a fuller activity log (1 Dec 2026 call with Abder).
--
-- Abder: "we need to keep the activity logs of each task", and "while we are
-- creating the task we need to add more details, optional but there: timelines,
-- who is responsible, I need support from this person, dependencies". The log
-- and the details feed the Delegation Coach (who is blocking, who is involved)
-- and the task reporting and KPIs Prince asked for.
--
-- 1. New optional task fields:
--      start_at        when the work should start (due_at is when it ends)
--      estimate_hours  how long it should take, to compare with the real time
--      support_ids     people whose help is needed (up to 10)
--      waiting_on_id   the person currently holding it up
--    Who is responsible is the existing assignee_id; the task it depends on is
--    the existing depends_on.
-- 2. The 0029 log already records creation, every stage move with its time,
--    priority, due date and blocked/unblocked; 0030 and 0110 add approved and
--    sent back. Now it also records: reassignment, renames, client, start
--    date, estimate, support, waiting on, dependency, checklist progress,
--    the "needs approval" switch and notes edits.
--    The new entries are wrapped so a logging problem can never block saving
--    a task. The log stays append-only: it is written only by triggers.
--
-- Plain ASCII on purpose. Safe to run twice.

alter table public.tasks add column if not exists start_at timestamptz;
alter table public.tasks add column if not exists estimate_hours numeric(6,2);
alter table public.tasks add column if not exists support_ids uuid[] not null default '{}';
alter table public.tasks add column if not exists waiting_on_id uuid references auth.users (id) on delete set null;

alter table public.tasks drop constraint if exists tasks_estimate_hours_range;
alter table public.tasks add constraint tasks_estimate_hours_range
  check (estimate_hours is null or (estimate_hours > 0 and estimate_hours <= 999));
alter table public.tasks drop constraint if exists tasks_support_ids_max;
alter table public.tasks add constraint tasks_support_ids_max
  check (coalesce(array_length(support_ids, 1), 0) <= 10);

-- Checklist items done, as "done/total", for the log.
create or replace function public.task_checklist_count(p jsonb)
returns text language sql immutable as $$
  select coalesce((select count(*) from jsonb_array_elements(case when jsonb_typeof(p) = 'array' then p else '[]'::jsonb end) e
                   where (e ->> 'done')::boolean is true), 0)::text
      || '/'
      || coalesce(jsonb_array_length(case when jsonb_typeof(p) = 'array' then p else '[]'::jsonb end), 0)::text
$$;

create or replace function public.log_task_activity() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $act$
declare
  old_client text;
  new_client text;
begin
  if TG_OP = 'INSERT' then
    insert into task_activity (task_id, workspace_id, verb, to_value)
    values (new.id, new.workspace_id, 'created', new.status);
    return new;
  end if;

  -- As in 0029.
  if new.status is distinct from old.status then
    insert into task_activity (task_id, workspace_id, verb, from_value, to_value)
    values (new.id, new.workspace_id, 'status', old.status, new.status);
  end if;

  if new.priority is distinct from old.priority then
    insert into task_activity (task_id, workspace_id, verb, from_value, to_value)
    values (new.id, new.workspace_id, 'priority', old.priority, new.priority);
  end if;

  if new.due_at is distinct from old.due_at then
    insert into task_activity (task_id, workspace_id, verb, from_value, to_value)
    values (new.id, new.workspace_id, 'due', old.due_at::text, new.due_at::text);
  end if;

  if new.blocked is distinct from old.blocked then
    insert into task_activity (task_id, workspace_id, verb, from_value, to_value)
    values (new.id, new.workspace_id, case when new.blocked then 'blocked' else 'unblocked' end,
            old.blocker_note, new.blocker_note);
  end if;

  -- New in 0115. Never blocks the save.
  begin
    if new.assignee_id is distinct from old.assignee_id then
      insert into task_activity (task_id, workspace_id, verb, from_value, to_value)
      values (new.id, new.workspace_id, 'assigned', old.assignee_id::text, new.assignee_id::text);
    end if;

    if new.title is distinct from old.title then
      insert into task_activity (task_id, workspace_id, verb, from_value, to_value)
      values (new.id, new.workspace_id, 'renamed', left(old.title, 120), left(new.title, 120));
    end if;

    if new.client_id is distinct from old.client_id then
      select name into old_client from clients where id = old.client_id;
      select name into new_client from clients where id = new.client_id;
      insert into task_activity (task_id, workspace_id, verb, from_value, to_value)
      values (new.id, new.workspace_id, 'client', old_client, new_client);
    end if;

    if new.start_at is distinct from old.start_at then
      insert into task_activity (task_id, workspace_id, verb, from_value, to_value)
      values (new.id, new.workspace_id, 'start', old.start_at::text, new.start_at::text);
    end if;

    if new.estimate_hours is distinct from old.estimate_hours then
      insert into task_activity (task_id, workspace_id, verb, from_value, to_value)
      values (new.id, new.workspace_id, 'estimate', old.estimate_hours::text, new.estimate_hours::text);
    end if;

    if new.support_ids is distinct from old.support_ids then
      insert into task_activity (task_id, workspace_id, verb, from_value, to_value)
      values (new.id, new.workspace_id, 'support', array_to_string(old.support_ids, ','), array_to_string(new.support_ids, ','));
    end if;

    if new.waiting_on_id is distinct from old.waiting_on_id then
      insert into task_activity (task_id, workspace_id, verb, from_value, to_value)
      values (new.id, new.workspace_id, 'waiting_on', old.waiting_on_id::text, new.waiting_on_id::text);
    end if;

    if new.depends_on is distinct from old.depends_on then
      insert into task_activity (task_id, workspace_id, verb, from_value, to_value)
      values (new.id, new.workspace_id, 'depends_on',
              (select left(title, 120) from tasks where id = old.depends_on),
              (select left(title, 120) from tasks where id = new.depends_on));
    end if;

    if task_checklist_count(new.subtasks) is distinct from task_checklist_count(old.subtasks) then
      insert into task_activity (task_id, workspace_id, verb, from_value, to_value)
      values (new.id, new.workspace_id, 'checklist', task_checklist_count(old.subtasks), task_checklist_count(new.subtasks));
    end if;

    if new.requires_approval is distinct from old.requires_approval then
      insert into task_activity (task_id, workspace_id, verb, from_value, to_value)
      values (new.id, new.workspace_id, 'needs_approval',
              case when old.requires_approval then 'yes' else 'no' end,
              case when new.requires_approval then 'yes' else 'no' end);
    end if;

    if new.notes is distinct from old.notes then
      insert into task_activity (task_id, workspace_id, verb, from_value, to_value)
      values (new.id, new.workspace_id, 'notes', null, null);
    end if;
  exception when others then
    null;
  end;

  return new;
end $act$;

drop trigger if exists log_task_activity_trigger on public.tasks;
create trigger log_task_activity_trigger
  after insert or update on public.tasks
  for each row execute function public.log_task_activity();
