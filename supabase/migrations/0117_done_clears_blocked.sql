-- 0117 . A finished task is no longer blocked (3 Dec 2026).
--
-- "staff panel enhancement" was moved to Done and still showed Blocked, and
-- a blocked task feeds the end-of-day blockers list. Finishing a task now
-- clears the blocked flag and both blocker texts, however it gets to Done:
-- dragging, the tick, the edit form or an admin approving it. The 0029/0115
-- activity trigger then logs "unblocked it", and the earlier "flagged it
-- blocked: <reason>" entry keeps the reason in the task's history.
--
-- Also clears the flag on tasks that are already done (tasks that still need
-- an approval they never got are left alone, as the 0030 rule would refuse
-- to save them).
--
-- Plain ASCII on purpose. Safe to run twice.

create or replace function public.task_done_clears_blocked() returns trigger
language plpgsql set search_path = public, pg_temp as $dcb$
begin
  if new.status = 'done' and coalesce(new.blocked, false) then
    new.blocked := false;
    new.blocker_note := null;
    new.client_visible_blocker := null;
  end if;
  return new;
end $dcb$;

drop trigger if exists task_done_clears_blocked_trigger on public.tasks;
create trigger task_done_clears_blocked_trigger
  before insert or update on public.tasks
  for each row execute function public.task_done_clears_blocked();

update public.tasks
   set blocked = false, blocker_note = null, client_visible_blocker = null
 where status = 'done'
   and blocked
   and not (coalesce(requires_approval, false) and approved_at is null);
