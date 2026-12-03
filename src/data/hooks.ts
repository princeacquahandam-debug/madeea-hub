import { getSessionUser } from "@/lib/sessionUser";
import { useEffect, useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";
import { edgeFailure } from "@/lib/edgeError";
import * as seed from "@/data/seed";
import type { Task, TaskStatus, Client, Meeting, Message, MailboxSync, MailConnection, MailProvider, Integration, MeetingNote, MeetingDecision, FathomSyncState, Automation, Sop, SopRun, AutomationRun, Reminder, Snooze, TaskEvent, EodReport, TimeEntry, Recording, TaskComment, TaskActivity, WorkspaceFile, KbScope, SavedItem, Routine, Credential, AcademyModule, AcademyLesson, AcademyQuestion, AcademyAttempt, AcademyStatus, GradeResult, AcademySubmission, AcademyResource, SubmissionStatus, AcademyPlan } from "@/types/db";
import type { ClientDoc } from "@/lib/meetingPrep";
import type { MemoryEntry } from "@/lib/memory";
import type { Note } from "@/lib/notes";
import { IMPORTED_EOD } from "@/data/eodImport";
import { loadDemoEod, saveDemoEod, removeDemoEod } from "@/store/demoEod";
import { addDemoTask, loadDemoTasks, loadTaskPatches, removeDemoTask, updateDemoTask } from "@/store/demoTasks";
import { addDemoTime, loadDemoTime, removeDemoTime, updateDemoTime } from "@/store/demoTime";
import { addDemoRecording, loadDemoRecordings, removeDemoRecording } from "@/store/demoRecordings";
import { addDemoActivity, addDemoComment, loadDemoActivity, loadDemoComments, removeDemoComment } from "@/store/demoComments";
import { addDemoFile, addDemoSaved, loadDemoFiles, loadDemoSaved, removeDemoFile, removeDemoSaved } from "@/store/demoFiles";
import { addDemoRoutine, claimDemoRun, loadDemoRoutines, removeDemoRoutine, updateDemoRoutine } from "@/store/demoRoutines";
import { addDemoAttempt, loadDemoAttempts, loadDemoPlans, loadDemoProgress, loadDemoResourceLinks, loadDemoSubmissions, saveDemoPlan, saveDemoSubmission, setDemoProgress, setDemoResourceLink } from "@/store/demoAcademy";
import * as academy from "@/data/academySeed";
import { isoDate, nextOccurrences } from "@/lib/recurrence";
import type { Sealed } from "@/lib/vault";
import { loadSnoozes, saveSnooze } from "@/store/demoSnoozes";
import { loadAssignees, loadDemoTaskEvents, saveAssignee } from "@/store/demoAssignees";
import { applyDemo, demoCreate, demoDelete, demoId, demoPatch } from "@/store/demoWrites";

// Live Supabase data layer with a read-only seed fallback for demo mode
// (no creds). owner_id + workspace_id auto-fill via column defaults (migration
// 0003), so inserts only need the meaningful fields.

const live = () => Boolean(supabase);

// ---------------- tasks ----------------
type TaskRow = Omit<Task, "client_name"> & { client_id: string | null; clients: { name: string } | null };
const mapTask = (r: TaskRow): Task => ({
  id: r.id, title: r.title, due_label: r.due_label, due_at: r.due_at, priority: r.priority, status: r.status,
  subtasks: Array.isArray(r.subtasks) ? r.subtasks : [],
  recurrence: r.recurrence ?? "none",
  depends_on: r.depends_on ?? null,
  updated_at: (r as { updated_at?: string | null }).updated_at ?? null,
  created_at: (r as { created_at?: string | null }).created_at ?? null,
  completed_at: (r as { completed_at?: string | null }).completed_at ?? null,
  // Keep the FK, not just the joined name, the timeline needs to match on id.
  client_id: r.client_id ?? null,
  assignee_id: (r as { assignee_id?: string | null }).assignee_id ?? null,
  owner_id: (r as { owner_id?: string | null }).owner_id ?? null,
  /* blocked / blocker_note were being dropped here. The row carried them (the
     select is `*`) but this mapper never copied them across, so in LIVE mode
     every task arrived unblocked and the EOD draft's blockers section could
     never populate, the one place the board is supposed to feed it. Demo mode
     hid it, because the seed objects are used as-is and skip this function. */
  blocked: (r as { blocked?: boolean }).blocked ?? false,
  blocker_note: (r as { blocker_note?: string | null }).blocker_note ?? null,
  client_visible_blocker: (r as { client_visible_blocker?: string | null }).client_visible_blocker ?? null,
  // Migration 0030. Defaulted, so the board works before it is applied.
  requires_approval: (r as { requires_approval?: boolean }).requires_approval ?? false,
  /* Dropped here before, so the bell's "Client request" alert never fired
     (QA write re-test WA-16, 23 Nov 2026). */
  requested_by_client: (r as { requested_by_client?: boolean }).requested_by_client ?? false,
  returned_at: (r as { returned_at?: string | null }).returned_at ?? null,
  returned_by: (r as { returned_by?: string | null }).returned_by ?? null,
  return_reason: (r as { return_reason?: string | null }).return_reason ?? null,
  approved_by: (r as { approved_by?: string | null }).approved_by ?? null,
  approved_at: (r as { approved_at?: string | null }).approved_at ?? null,
  // Migration 0115. Defaulted, so the board works before it is applied.
  start_at: (r as { start_at?: string | null }).start_at ?? null,
  estimate_hours: (r as { estimate_hours?: number | string | null }).estimate_hours != null ? Number((r as { estimate_hours?: number | string }).estimate_hours) : null,
  support_ids: Array.isArray((r as { support_ids?: string[] }).support_ids) ? (r as { support_ids: string[] }).support_ids : [],
  waiting_on_id: (r as { waiting_on_id?: string | null }).waiting_on_id ?? null,
  // Migration 0026. Defaulted, so the app works before the migration is run.
  notes: (r as { notes?: string | null }).notes ?? null,
  progress: Array.isArray(r.progress) ? r.progress : [],
  attachments: Array.isArray(r.attachments) ? r.attachments : [],
  client_name: r.clients?.name ?? "Unassigned",
});

function nextDue(due_at: string | null, rec: string): string | null {
  if (!due_at) return null;
  const d = new Date(due_at);
  if (rec === "daily") d.setUTCDate(d.getUTCDate() + 1);
  else if (rec === "weekly") d.setUTCDate(d.getUTCDate() + 7);
  else if (rec === "monthly") d.setUTCMonth(d.getUTCMonth() + 1);
  else return due_at;
  return d.toISOString();
}

export function useTasks() {
  return useQuery<Task[]>({
    queryKey: ["tasks"],
    queryFn: async () => {
      if (!supabase) {
        // Demo mode has no DB, so edits live in localStorage and are layered
        // over the seed tasks here: reassignments, and any other field change
        // (status being the one that matters, that is the board).
        const overrides = loadAssignees();
        const patches = loadTaskPatches();
        return [...loadDemoTasks(), ...seed.TASKS].map((t) => {
          const merged = t.id in patches ? { ...t, ...patches[t.id] } : t;
          return t.id in overrides ? { ...merged, assignee_id: overrides[t.id] } : merged;
        });
      }
      const { data, error } = await supabase
        .from("tasks")
        // `*` rather than an explicit column list: migration 0013 adds updated_at, and
        // this way the new column flows through the moment it exists.
        .select("*,clients(name)")
        .order("created_at", { ascending: true });
      if (error) throw error;
      return (data as unknown as TaskRow[]).map(mapTask);
    },
  });
}

/**
 * A demo task as the APP sees it: the seed or created row with its overrides
 * applied.
 *
 * Reading the raw seed row is a trap that has bitten twice now. Every edit in
 * demo mode is stored as an override rather than written back into the seed
 * array, so `seed.TASKS.find(...)` returns the task as it shipped, not as it
 * is, which silently skipped the approval check on any task whose approval
 * flag had been set through the UI.
 */
function demoTask(id: string): Task | undefined {
  const base = [...loadDemoTasks(), ...seed.TASKS].find((t) => t.id === id);
  if (!base) return undefined;
  const patch = loadTaskPatches()[id];
  return patch ? { ...base, ...patch } : base;
}

/**
 * Details for a server-side PostHog event that only the app knows (how a task
 * was moved, how much of an EOD the draft wrote). Sent as a header on the one
 * request that makes the change; the trigger reads it (0094). Never content.
 */
export const PH_HINT = "x-madeea-ph";

export function useTaskMutations() {
  const qc = useQueryClient();
  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["tasks"] });
    // Any task write may have produced activity, a status move, a priority
    // change, a due date. Refreshing the feed here keeps it honest without each
    // mutation having to know which verbs it triggered.
    qc.invalidateQueries({ queryKey: ["task_activity"] });
  };

  /**
   * Sign off on client-facing work (migration 0030).
   *
   * Stamping approved_at is all this does; moving it to done stays a separate,
   * deliberate act. Approving and completing in one click would make "approved"
   * mean somebody pressed a button, not that somebody read the work.
   */
  const approve = useMutation({
    mutationFn: async (id: string) => {
      const approved_at = new Date().toISOString();
      if (!supabase) {
        updateDemoTask(id, { approved_at, approved_by: "demo" });
        addDemoActivity({
          id: `act-${Date.now()}-${Math.random().toString(36).slice(2)}`,
          task_id: id, actor_id: "demo", verb: "approved",
          from_value: null, to_value: null, created_at: approved_at,
        });
        return;
      }
      // approved_by is stamped by the trigger from auth.uid(), so it cannot be
      // set by hand to somebody who never looked at the work.
      const { error } = await supabase.from("tasks").update({ approved_at }).eq("id", id);
      if (error) throw error;
    },
    onSettled: invalidate,
  });

  const setStatus = useMutation({
    /* method: how the move was made, for PostHog's task_stage_changed (0094).
       Drag and AI say so; anything else is counted as the menu. */
    mutationFn: async ({ id, status, method }: { id: string; status: TaskStatus; method?: "drag" | "menu" | "ai" }) => {
      if (!supabase) {
        /* The same rule the 0030 trigger enforces, so dragging a card to Done in
           demo behaves the way it will in production rather than differing in
           silence. Reads through demoTask, because the approval flag lives in
           the overrides store and not in the seed row. */
        const current = demoTask(id);
        if (status === "done" && current?.requires_approval && !current.approved_at) {
          throw new Error("This task needs approval before it can be completed.");
        }
        // Live, DB triggers stamp completed_at (0014/0016) and write the move to
        // task_activity (0029). Demo has no triggers, so mirror both here, the
        // activity feed being empty in the one mode the team reviews in is how
        // the drag bug hid for a week.
        const before = current;
        updateDemoTask(id, { status, completed_at: status === "done" ? new Date().toISOString() : null });
        if (before && before.status !== status) {
          addDemoActivity({
            id: `act-${Date.now()}-${Math.random().toString(36).slice(2)}`,
            task_id: id, actor_id: "demo", verb: "status",
            from_value: before.status, to_value: status,
            created_at: new Date().toISOString(),
          });
        }
        return;
      }
      const q = supabase.from("tasks").update({ status }).eq("id", id);
      const { error } = await (method ? q.setHeader(PH_HINT, JSON.stringify({ method })) : q);
      if (error) throw error;
      // Recurring tasks spawn their next instance on completion.
      if (status === "done") {
        const { data: t } = await supabase
          .from("tasks").select("title,priority,due_at,client_id,recurrence,subtasks").eq("id", id).single();
        if (t && t.recurrence && t.recurrence !== "none") {
          const subtasks = Array.isArray(t.subtasks) ? t.subtasks.map((s: { id: string; label: string }) => ({ ...s, done: false })) : [];
          await supabase.from("tasks").insert({
            title: t.title, priority: t.priority, due_at: nextDue(t.due_at, t.recurrence),
            status: "todo", client_id: t.client_id, recurrence: t.recurrence, subtasks,
          });
        }
      }
    },
    onMutate: async ({ id, status }) => {
      await qc.cancelQueries({ queryKey: ["tasks"] });
      const prev = qc.getQueryData<Task[]>(["tasks"]);
      qc.setQueryData<Task[]>(["tasks"], (ts) => (ts ?? []).map((t) => (t.id === id ? { ...t, status } : t)));
      return { prev };
    },
    onError: (_e, _v, ctx) => ctx?.prev && qc.setQueryData(["tasks"], ctx.prev),
    onSettled: invalidate,
  });

  // client_id was always a column on `tasks`, but nothing ever set it, so every
  // task created in the app came out "Unassigned". Voice capture needs it, and so
  // does the manual form.
  type TaskInput = {
    title: string; priority?: Task["priority"]; due_at?: string | null;
    subtasks?: Task["subtasks"]; recurrence?: Task["recurrence"]; depends_on?: string | null;
    client_id?: string | null;
    assignee_id?: string | null;
    /** Declared blocker + reason (migration 0016). Feeds the EOD draft. */
    blocked?: boolean;
    blocker_note?: string | null;
    client_visible_blocker?: string | null;
    /* Migration 0026. Listed here as well as on the insert below: `update`
       spreads whatever it is given straight into Postgres, but `create` names
       its columns, so a field missing from that list is silently dropped and
       the form appears to save. */
    notes?: string | null;
    progress?: Task["progress"];
    attachments?: Task["attachments"];
    /* Which column it lands in. Defaults to todo, but the board's per-column
       "Add Task" needs to create it where it was asked for rather than making
       someone drag it across immediately. */
    status?: TaskStatus;
    /** Migration 0030. The DB refuses `done` while this is set and unapproved. */
    requires_approval?: boolean;
    /* Migration 0115. Sent only when given, so saving still works on a
       database where 0115 has not been run yet. */
    start_at?: string | null;
    estimate_hours?: number | null;
    support_ids?: string[];
    waiting_on_id?: string | null;
  };
  const DETAIL_KEYS = ["start_at", "estimate_hours", "support_ids", "waiting_on_id"] as const;
  const detailsOf = (input: Partial<TaskInput>) =>
    Object.fromEntries(DETAIL_KEYS.filter((k) => input[k] !== undefined).map((k) => [k, input[k]]));
  const create = useMutation({
    mutationFn: async (input: TaskInput) => {
      if (!supabase) {
        // The id is returned, not just written. A caller that needs to link
        // something to the new task (a workflow run, 0035) cannot do that if
        // create() reports nothing back.
        const id = `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        addDemoTask({
          id,
          title: input.title,
          client_name: seed.CLIENTS.find((c) => c.id === input.client_id)?.name ?? "Unassigned",
          due_label: input.due_at ? new Date(`${input.due_at}T12:00:00`).toLocaleDateString("en-GB", { weekday: "long" }) : "",
          due_at: input.due_at ?? null,
          priority: input.priority ?? "normal",
          status: input.status ?? "todo",
          subtasks: input.subtasks ?? [],
          recurrence: input.recurrence ?? "none",
          depends_on: input.depends_on ?? null,
          // Demo mode dropped these, so a task created here belonged to nobody
          // and its blocker vanished, which left the EOD draft empty.
          client_id: input.client_id ?? null,
          assignee_id: input.assignee_id ?? null,
          blocked: input.blocked ?? false,
          blocker_note: input.blocker_note ?? null,
          client_visible_blocker: input.client_visible_blocker ?? null,
          notes: input.notes ?? null,
          progress: input.progress ?? [],
          attachments: input.attachments ?? [],
          completed_at: null,
          ...(detailsOf(input) as Partial<Task>),
        });
        return { id };
      }
      const { data, error } = await supabase.from("tasks").insert({
        title: input.title, priority: input.priority ?? "normal", due_at: input.due_at ?? null, status: input.status ?? "todo",
        subtasks: input.subtasks ?? [], recurrence: input.recurrence ?? "none", depends_on: input.depends_on ?? null,
        client_id: input.client_id ?? null,
        assignee_id: input.assignee_id ?? null,
        blocked: input.blocked ?? false,
        blocker_note: input.blocker_note ?? null,
        client_visible_blocker: input.client_visible_blocker ?? null,
        notes: input.notes ?? null,
        progress: input.progress ?? [],
        attachments: input.attachments ?? [],
        requires_approval: input.requires_approval ?? false,
        ...detailsOf(input),
      }).select("id").single();
      if (error) throw error;
      return { id: data.id as string };
    },
    onSettled: invalidate,
  });

  const update = useMutation({
    mutationFn: async ({ id, ...fields }: Partial<TaskInput> & { id: string }) => {
      if (!supabase) {
        /* Mirror what the 0029 trigger does, which fires on ANY update, not
           just the board's. Editing a task in the modal changes status through
           HERE, not through setStatus, so logging only there left the feed
           silent for exactly the edits people make most. */
        const before = demoTask(id);
        updateDemoTask(id, fields as Partial<Task>);
        if (before) {
          const at = new Date().toISOString();
          const log = (verb: string, from: string | null, to: string | null) =>
            addDemoActivity({
              id: `act-${Date.now()}-${Math.random().toString(36).slice(2)}`,
              task_id: id, actor_id: "demo", verb, from_value: from, to_value: to, created_at: at,
            });
          if (fields.status !== undefined && fields.status !== before.status) log("status", before.status, fields.status);
          if (fields.priority !== undefined && fields.priority !== before.priority) log("priority", before.priority, fields.priority);
          /* Compare the DAY, not the timestamp. The form sends "2026-08-16"
             while the stored value is "2026-08-16T17:00:00Z", so a raw compare
             logged a due-date change on every single save. */
          const day = (v?: string | null) => (v ? v.slice(0, 10) : null);
          if (fields.due_at !== undefined && day(fields.due_at) !== day(before.due_at)) {
            log("due", day(before.due_at), day(fields.due_at));
          }
          /* Seed tasks have no `blocked` key at all, and undefined !== false, so
             every save on one reported that it had just been unblocked. */
          if (fields.blocked !== undefined && fields.blocked !== (before.blocked ?? false)) {
            log(fields.blocked ? "blocked" : "unblocked", before.blocker_note ?? null, fields.blocker_note ?? null);
          }
        }
        return;
      }
      const { error } = await supabase.from("tasks").update(fields).eq("id", id);
      if (error) throw error;
    },
    // Shown straight away (a checklist tick on a card mustn't wait for the round trip).
    onMutate: async ({ id, ...fields }) => {
      await qc.cancelQueries({ queryKey: ["tasks"] });
      const prev = qc.getQueryData<Task[]>(["tasks"]);
      qc.setQueryData<Task[]>(["tasks"], (ts) => (ts ?? []).map((t) => (t.id === id ? { ...t, ...(fields as Partial<Task>) } : t)));
      return { prev };
    },
    onError: (_e, _v, ctx) => ctx?.prev && qc.setQueryData(["tasks"], ctx.prev),
    onSettled: invalidate,
  });

  const remove = useMutation({
    mutationFn: async (id: string) => {
      if (!supabase) { removeDemoTask(id); return; }
      const { error } = await supabase.from("tasks").delete().eq("id", id);
      if (error) throw error;
    },
    onSettled: invalidate,
  });

  /* Not yet: back to In progress with a reason (0110). Owners and admins;
     the database checks again. */
  const sendBack = useMutation({
    mutationFn: async ({ id, reason }: { id: string; reason: string }) => {
      if (!supabase) {
        updateDemoTask(id, { status: "in_progress", approved_at: null, returned_at: new Date().toISOString(), return_reason: reason } as Partial<Task>);
        return;
      }
      const { error } = await supabase.rpc("return_task_for_changes", { p_task_id: id, p_reason: reason });
      if (error) throw error;
    },
    onSettled: invalidate,
  });

  return { setStatus, create, update, remove, approve, sendBack };
}

// ---------------- clients ----------------
export function useClients() {
  return useQuery<Client[]>({
    queryKey: ["clients"],
    queryFn: async () => {
      if (!supabase) return applyDemo("clients", seed.CLIENTS);
      const { data, error } = await supabase
        .from("clients")
        .select("*")
        .order("created_at", { ascending: true });
      if (error) throw error;
      // active_tasks / schedule are seed-only enrichments for now (Phase A.4 wires joins)
      return (data as Client[]).map((c) => ({ ...c, active_tasks: c.active_tasks ?? [], schedule: c.schedule ?? [] }));
    },
  });
}

export function useClientMutations() {
  const qc = useQueryClient();
  const invalidate = () => qc.invalidateQueries({ queryKey: ["clients"] });

  const create = useMutation({
    mutationFn: async (input: Partial<Client> & { name: string }) => {
      if (!supabase) {
        demoCreate("clients", {
          id: demoId(), tags: [], active_tasks: [], schedule: [], avatar_url: null, ...input,
        });
        return;
      }
      const { error } = await supabase.from("clients").insert({
        name: input.name, title: input.title, company: input.company,
        preferred_channel: input.preferred_channel, tone: input.tone,
        tags: input.tags ?? [], bio: input.bio, preferences_notes: input.preferences_notes,
        avatar_url: input.avatar_url ?? null,
        lead_ea_id: input.lead_ea_id ?? null,
        // Only when set, so adding a client still works before 0089 is applied.
        ...(input.timezone ? { timezone: input.timezone } : {}),
      });
      if (error) throw error;
    },
    onSettled: invalidate,
  });

  const update = useMutation({
    mutationFn: async ({ id, ...fields }: Partial<Client> & { id: string }) => {
      if (!supabase) { demoPatch("clients", id, fields); return; }
      const { error } = await supabase.from("clients").update(fields).eq("id", id);
      if (error) throw error;
    },
    onSettled: invalidate,
  });

  const remove = useMutation({
    mutationFn: async (id: string) => {
      if (!supabase) { demoDelete("clients", id); return; }
      const { error } = await supabase.from("clients").delete().eq("id", id);
      if (error) throw error;
    },
    onSettled: invalidate,
  });

  return { create, update, remove };
}

// ---------------- meetings ----------------
/**
 * Meetings. `mine` limits them to the signed-in person's own calendar.
 *
 * Synced events are readable across the workspace (a client's schedule in
 * Client Vault is everyone's business), so without `mine` somebody who never
 * connected Google saw a colleague's "Miracle Morning" on their own Dashboard
 * and Calendar. Personal views pass mine: true; client and team views don't.
 * A meeting belongs to whoever's calendar it was synced from (owner_id).
 */
export function useMeetings({ mine = false }: { mine?: boolean } = {}) {
  return useQuery<Meeting[]>({
    queryKey: ["meetings", mine ? "mine" : "all"],
    queryFn: async () => {
      if (!supabase) return seed.MEETINGS;
      let q = supabase
        .from("meetings")
        // `*` so attendee_emails (migration 0014) flows through on migration.
        .select("*,clients(name)")
        .order("starts_at", { ascending: true });
      if (mine) {
        const { data: s } = await supabase.auth.getSession();
        const uid = s.session?.user.id;
        if (!uid) return [];
        q = q.eq("owner_id", uid);
      }
      const { data, error } = await q;
      if (error) throw error;
      return (data as any[]).map((m) => ({
        id: m.id, title: m.title, status: m.status,
        starts_at: m.starts_at ?? null,
        time: m.starts_at ? new Date(m.starts_at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : "",
        with: m.clients?.name ?? "Internal",
        client_id: m.client_id ?? null,
        attendee_emails: m.attendee_emails ?? [],
      }));
    },
  });
}

// ---------------- calendar ----------------

export interface CalendarEvent {
  id: string;
  title: string;
  starts_at: string;
  ends_at: string | null;
  all_day: boolean;
  location: string | null;
  html_link: string | null;
  organizer_email: string | null;
  description: string | null;
  attendee_emails: string[];
  client_name: string | null;
  source: string | null;
  /** This account's own answer to the invitation, for the declined filter. */
  response_status: string | null;
  event_timezone: string | null;
}

/**
 * Events in a window, for the month or day being drawn.
 *
 * Scoped to the range on screen rather than fetching everything: a calendar
 * that loads the whole history to render one month gets slower every week it
 * is used.
 */
export function useCalendarEvents(from: string, to: string) {
  return useQuery<CalendarEvent[]>({
    queryKey: ["calendar", from, to],
    queryFn: async () => {
      if (!supabase) return [];
      /* Your own calendar only (see useMeetings). Not connected or not
         synced means nothing of yours exists yet, so it stays empty. */
      const { data: s } = await supabase.auth.getSession();
      const uid = s.session?.user.id;
      if (!uid) return [];
      /* Plus the own Google / Outlook calendars of the clients you are lead EA for
         (client portal, Connected accounts; 0083). Admins can read every
         client's, but their Calendar is for their own day, so it is the
         lead EA's clients here for everyone. */
      const { data: led } = await supabase.from("clients").select("id").eq("lead_ea_id", uid);
      const ledIds = (led ?? []).map((c) => String((c as { id: string }).id));
      const whose = ledIds.length
        ? `owner_id.eq.${uid},and(source.in.(gcal-client,outlook-client),client_id.in.(${ledIds.join(",")}))`
        : `owner_id.eq.${uid}`;
      const { data, error } = await supabase
        .from("meetings")
        .select("id,title,starts_at,ends_at,all_day,location,html_link,organizer_email,description,attendee_emails,source,response_status,event_timezone,clients(name)")
        .or(whose)
        .gte("starts_at", from)
        .lte("starts_at", to)
        .order("starts_at", { ascending: true });
      if (error) throw error;
      return (data as unknown as (Record<string, unknown> & { clients?: { name?: string } })[]).map((m) => ({
        id: String(m.id),
        // A client's own calendar says whose it is, in every view.
        title: m.source === "gcal-client" || m.source === "outlook-client"
          ? `${m.clients?.name ?? "Client"}: ${String(m.title ?? "(busy)")}`
          : String(m.title ?? "(busy)"),
        starts_at: String(m.starts_at),
        ends_at: (m.ends_at as string | null) ?? null,
        all_day: Boolean(m.all_day),
        location: (m.location as string | null) ?? null,
        html_link: (m.html_link as string | null) ?? null,
        organizer_email: (m.organizer_email as string | null) ?? null,
        description: (m.description as string | null) ?? null,
        attendee_emails: (m.attendee_emails as string[] | null) ?? [],
        client_name: m.clients?.name ?? null,
        source: (m.source as string | null) ?? null,
        response_status: (m.response_status as string | null) ?? null,
        event_timezone: (m.event_timezone as string | null) ?? null,
      }));
    },
  });
}

/** Whether this account has a Google connection, and whether it covers calendar. */
export function useGoogleConnection() {
  return useQuery({
    queryKey: ["google-connection"],
    queryFn: async () => {
      if (!supabase) return { connected: false, calendar: false };
      const { data: auth } = await getSessionUser();
      if (!auth.user) return { connected: false, calendar: false };
      /* refresh_token is revoked from `authenticated` (0016), so this reads the
         columns a browser is allowed to see and never the secret itself. */
      const { data, error } = await supabase
        .from("google_credentials").select("scopes,connected_at").eq("owner_id", auth.user.id).maybeSingle();
      if (error) throw error;
      const scopes = String(data?.scopes ?? "");
      return {
        connected: Boolean(data),
        /* Reading and writing are separate grants. A connection made when the
           app only asked for calendar.readonly is valid and simply cannot book
           anything, and the button has to know the difference before it is
           pressed rather than after Google refuses. */
        canCreate: scopes.includes("calendar.events") || /auth\/calendar(\s|$)/.test(scopes),
        /* Asked of the granted scopes, not assumed from the fact of a
           connection. An account linked before calendar access was requested
           has a perfectly valid token that cannot read a calendar, and the
           difference has to be visible or the page just looks empty. */
        calendar: scopes.includes("calendar"),
        connected_at: data?.connected_at ?? null,
      };
    },
  });
}

/**
 * The zone the calendar is kept in, on a STABLE key.
 *
 * The first version asked useCalendarEvents for "the last 30 days to the next
 * 120" and built those bounds with Date.now() in the component body. That is a
 * new query key on every render, so the query never settled, the answer was
 * never there when it was read, and the planner fell back to the browser's zone
 * and offered to book a Manila calendar in Mountain time.
 *
 * One row, no date arithmetic, cached.
 */
export function useCalendarTimezone() {
  return useQuery<string | null>({
    queryKey: ["calendar-timezone"],
    queryFn: async () => {
      if (!supabase) return null;
      const { data, error } = await supabase
        .from("meetings")
        .select("event_timezone")
        .not("event_timezone", "is", null)
        .or("source.is.null,source.not.in.(gcal-client,outlook-client)")
        .order("starts_at", { ascending: false })
        .limit(200);
      if (error) throw error;

      /* The MOST COMMON zone, not the most recent one. An event carries its own
         timeZone when it differs from the calendar's, so taking the newest row
         meant one meeting booked in Dubai relabelled the entire calendar as
         GMT+4 and would have booked every future block four hours out. Sixty-one
         of these rows are Manila; one is not. */
      const counts = new Map<string, number>();
      for (const r of data ?? []) {
        const z = (r as { event_timezone?: string | null }).event_timezone;
        if (z) counts.set(z, (counts.get(z) ?? 0) + 1);
      }
      let best: string | null = null;
      let bestN = 0;
      for (const [z, n] of counts) if (n > bestN) { best = z; bestN = n; }
      return best;
    },
    staleTime: 10 * 60_000,
  });
}

export interface NewEventInput {
  title: string;
  startsAt: string;
  endsAt: string;
  timeZone: string;
  description?: string;
  location?: string;
  attendees?: string[];
  /** Attach a Google Meet room. Off unless asked: not every event is a call. */
  addMeet?: boolean;
}

export interface CreatedEvent {
  ok: boolean;
  id: string;
  htmlLink: string | null;
  /** The room, when one was asked for and Google granted it. */
  hangoutLink?: string | null;
  meetRequested?: boolean;
  /** Asked for a room and did not get one — a Workspace policy can refuse. */
  meetMissing?: boolean;
  warning?: string;
}

export function useCreateCalendarEvent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: NewEventInput) => {
      if (!supabase) throw new Error("Creating events isn't available in demo mode.");
      const { data, error } = await supabase.functions.invoke("calendar-create-event", { body: input });
      if (error) {
        const f = await edgeFailure(error, "Could not create the event.");
        const err = new Error(f.message) as Error & { status?: number; needsScope?: boolean };
        err.status = f.status;
        err.needsScope = f.status === 403;
        throw err;
      }
      return data as CreatedEvent;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["calendar"] });
      qc.invalidateQueries({ queryKey: ["meetings"] });
    },
  });
}

export function useCalendarSync() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (range: { timeMin: string; timeMax: string }) => {
      if (!supabase) throw new Error("Calendar sync isn't available in demo mode.");
      const { data, error } = await supabase.functions.invoke("calendar-sync", { body: range });
      if (error) {
        const f = await edgeFailure(error, "Could not sync your calendar.");
        const err = new Error(f.message) as Error & { status?: number };
        err.status = f.status;
        throw err;
      }
      return data as { synced: number; scanned: number };
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["calendar"] });
      qc.invalidateQueries({ queryKey: ["meetings"] });
    },
  });
}

// ---------------- client docs ----------------
// The Vault has no file store, so a client's "documents" are the AI Suite outputs
// logged against them in ai_generations. Fetched lazily, per client, only when a
// prep packet opens. There's no need to hold every generation in memory.
export function useClientDocs(clientId: string | null | undefined) {
  return useQuery<ClientDoc[]>({
    queryKey: ["client-docs", clientId],
    enabled: Boolean(clientId),
    queryFn: async () => {
      if (!supabase || !clientId) return [];
      const { data, error } = await supabase
        .from("ai_generations")
        .select("id,tool,format,output,created_at")
        .eq("client_id", clientId)
        .order("created_at", { ascending: false })
        .limit(5);
      if (error) throw error;
      return data as ClientDoc[];
    },
    retry: false,
  });
}

// ---------------- messages ----------------
/** The newest N messages. Beyond this, the inbox needs paging, not a bigger N. */
export const MESSAGE_FETCH_LIMIT = 1000;

export function useMessages() {
  return useQuery<Message[]>({
    queryKey: ["messages"],
    queryFn: async () => {
      if (!supabase) return applyDemo("messages", seed.MESSAGES);
      const { data, error } = await supabase
        .from("messages")
        .select("*,clients(name,title,company)")
        /* Newest first. It was ascending, so a product whose whole premise is
           response time opened on the OLDEST message in the account: today's
           mail sat ~6000px down behind three-week-old onboarding spam, with no
           sort control anywhere to escape it. */
        .order("received_at", { ascending: false })
        /* Explicit, because there was already a cap and nothing said so.
           PostgREST applies a default maximum of 1000 rows, so a mailbox larger
           than that was being silently truncated: the screen showed the newest
           1000 and gave no sign the rest existed. Stating it here makes the
           limit a decision rather than a surprise, and the page can say when it
           has been reached. Going beyond this needs pagination, not a bigger
           number: the list is virtualized, but the fetch and the JSON parse are
           not. */
        .limit(MESSAGE_FETCH_LIMIT);
      if (error) throw error;
      return (data as any[]).map((m) => ({
        id: m.id, sender_name: m.sender_name, subject: m.subject, preview: m.preview, body: m.body,
        category: m.category,
        received_at: m.received_at ?? null,
        time: m.received_at ? new Date(m.received_at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : "",
        thread_id: m.thread_id ?? null,
        sender_email: m.sender_email ?? null,
        direction: m.direction ?? "inbound",
        first_reply_at: m.first_reply_at ?? null,
        reply_received_at: m.reply_received_at ?? null,
        client_id: m.client_id ?? null,
        client_name: m.clients?.name,
        client_title: m.clients ? `${m.clients.title}, ${m.clients.company}` : undefined,
        triage_reason: m.triage_reason ?? null,
        triage_source: m.triage_source ?? null,
        triage_confidence: m.triage_confidence ?? null,
        triaged_at: m.triaged_at ?? null,
        category_locked: m.category_locked ?? false,
        is_bulk: m.is_bulk ?? false,
        /* Which channel it arrived on. The mapper builds an explicit object, so
           anything not named here is dropped, and `source` being missing meant
           the channel rail counted zero for every channel and no row could show
           where it came from. Nothing errored: the filter just quietly matched
           nothing, which is the failure mode explicit mappers always have. */
        source: m.source ?? null,
        /* The rest of what a reply is built from, and every one of them was
           being dropped by this mapper for the same reason `source` was: the
           column existed, 0042 added it, gmail-sync wrote it, and nothing
           carried it past here.

           The damage was silent and provider-independent. Without
           rfc_message_id no reply could set In-Reply-To, so every reply this
           app sent arrived as a NEW conversation with "Re:" in the subject,
           which is precisely the bug 0042 was written to prevent. Without
           to_emails/cc_emails, Reply all had nobody to reply to and quietly
           degraded to a plain reply. outlook_id is the same shape of thing for
           Microsoft: it is what a threaded Outlook reply is created from.

           This is the failure mode explicit mappers always have, and it is why
           adding a column now means adding a line here as well. */
        rfc_message_id: m.rfc_message_id ?? null,
        outlook_id: m.outlook_id ?? null,
        to_emails: Array.isArray(m.to_emails) ? m.to_emails : [],
        cc_emails: Array.isArray(m.cc_emails) ? m.cc_emails : [],
        reply_target: m.reply_target ?? null,
      }));
    },
  });
}

// ---------------- Meeting Intelligence ----------------

export function useMeetingNotes() {
  return useQuery<MeetingNote[]>({
    queryKey: ["meeting-notes"],
    queryFn: async () => {
      if (!supabase) return [];
      const { data, error } = await supabase
        .from("meeting_notes")
        .select("id,fathom_recording_id,title,meeting_url,share_url,recorded_at,attendees,transcript_chars,summary,extracted,status,error,created_at")
        .order("recorded_at", { ascending: false, nullsFirst: false });
      if (error) return [];   // not migrated yet. Empty, never invented
      return (data as any[]).map((n) => ({
        ...n,
        attendees: Array.isArray(n.attendees) ? n.attendees : [],
        extracted: n.extracted && typeof n.extracted === "object" ? n.extracted : {},
      })) as MeetingNote[];
    },
    retry: false,
  });
}

export function useMeetingDecisions() {
  return useQuery<MeetingDecision[]>({
    queryKey: ["meeting-decisions"],
    queryFn: async () => {
      if (!supabase) return [];
      const { data, error } = await supabase
        .from("meeting_decisions")
        .select("id,meeting_note_id,decision,context,quote,timestamp_label,decided_at,created_at")
        .order("decided_at", { ascending: false, nullsFirst: false });
      if (error) return [];
      return data as MeetingDecision[];
    },
    retry: false,
  });
}

export function useFathomSync() {
  return useQuery<FathomSyncState | null>({
    queryKey: ["fathom-sync"],
    queryFn: async () => {
      if (!supabase) return null;
      const { data, error } = await supabase
        .from("fathom_sync_state")
        .select("last_created_at,last_synced_at,last_status,last_error,meetings_seen,tasks_created,decisions_logged,memories_written")
        .maybeSingle();
      if (error) return null;
      return (data as FathomSyncState) ?? null;
    },
    retry: false,
  });
}

/**
 * Which mailboxes the signed-in person has connected.
 *
 * ONE HOOK FOR BOTH PROVIDERS, because every question the app asks is about the
 * pair rather than about one: which button does Integrations show, can this
 * message be replied to, and which account does the composer send from. Two
 * hooks would mean two loading states for one answer, and a moment on every
 * render where the app believes it has no mailbox at all.
 *
 * WHAT COMES BACK AND WHAT CANNOT. Both credential tables grant the browser
 * select on the non-secret columns only (0016 for Google, 0048 for Microsoft),
 * so this can see THAT a connection exists and never the token behind it. RLS
 * scopes both to `owner_id = auth.uid()`, so "connected" here always means "you
 * connected it", never "somebody in this workspace did".
 */
export function useMailConnections() {
  return useQuery<Record<MailProvider, MailConnection>>({
    queryKey: ["mail-connections"],
    queryFn: async () => {
      const none = (provider: MailProvider): MailConnection =>
        ({ provider, connected: false, account_email: null, connected_at: null, scopes: null });
      if (!supabase) return { gmail: none("gmail"), outlook: none("outlook") };

      /* Both at once. Serially, the Outlook card would settle a beat after the
         Gmail one and the row would visibly reflow on every visit. */
      const [g, m] = await Promise.all([
        // owner_id and connected_at only: "*" is rejected by the column grants.
        supabase.from("google_credentials").select("owner_id,connected_at").maybeSingle(),
        supabase.from("microsoft_credentials").select("owner_id,connected_at,account_email,scopes").maybeSingle(),
      ]);

      return {
        gmail: g.data
          ? {
              provider: "gmail" as const,
              connected: true,
              /* Null, and not the login email dressed up as one. On Google the
                 two are the same by construction (the callback enforces it), so
                 an address here would be a copy of something the app already
                 knows, and copies drift. */
              account_email: null,
              connected_at: (g.data as { connected_at?: string }).connected_at ?? null,
              /* Not read for Google. The column exists, but nothing on screen
                 asks a question about it: Gmail is either connected or not, and
                 the one scope that can be missing (gmail.send) is reported by
                 gmail-send at the moment it matters, from Google rather than
                 from a record that can be stale. */
              scopes: null,
            }
          : none("gmail"),
        outlook: m.data
          ? {
              provider: "outlook" as const,
              connected: true,
              account_email: (m.data as { account_email?: string | null }).account_email ?? null,
              connected_at: (m.data as { connected_at?: string }).connected_at ?? null,
              /* What Microsoft actually granted, which the Teams card reads.
                 One consent covers mail and Teams, so "is Teams on" is not a
                 second connection but a question about this string: an account
                 connected before Teams shipped has the mail scopes and not
                 Chat.Read, and the honest answer is "reconnect once", not
                 "not connected". */
              scopes: (m.data as { scopes?: string | null }).scopes ?? null,
            }
          : none("outlook"),
      };
    },
  });
}

/**
 * The signed-in person's own connections, keyed by provider.
 *
 * ONLY THEIRS. RLS on `integrations` is `workspace_id = my_workspace() and
 * user_id = auth.uid()`, so this cannot return a colleague's row even if the
 * query asked for one. The filter is the database's, not this function's:
 * frontend filtering would be a suggestion.
 *
 * Keyed by provider because every caller asks "is my Slack connected", and a
 * list would make each card do its own find(). An array per provider, because
 * one person may hold two accounts with the same provider.
 */
export function useMyIntegrations() {
  return useQuery<Record<string, Integration[]>>({
    queryKey: ["my-integrations"],
    queryFn: async () => {
      if (!supabase) return {};
      const { data, error } = await supabase
        .from("integrations")
        .select("id,provider,provider_account_id,provider_account_name,provider_email,status,scopes,metadata,last_sync_at,last_error,created_at")
        .order("created_at", { ascending: true });
      /* Not migrated yet reads as nothing connected, which is exactly true
         until 0058 is applied, and is better than a red error on a page whose
         other half works. */
      if (error) return {};
      const out: Record<string, Integration[]> = {};
      for (const row of (data as Integration[]) ?? []) (out[row.provider] ??= []).push(row);
      return out;
    },
    retry: false,
  });
}

/**
 * Per-teammate health of the email organiser. Reads gmail_sync_state, which is
 * readable by any workspace member but writable only by the service role, so
 * this is a status view and never a control surface.
 */
export function useMailboxSync() {
  return useQuery<MailboxSync[]>({
    queryKey: ["mailbox-sync"],
    queryFn: async () => {
      if (!supabase) return [];
      const { data, error } = await supabase
        .from("gmail_sync_state")
        .select("owner_id,last_synced_at,last_status,last_error,messages_seen,messages_triaged")
        .order("last_synced_at", { ascending: false, nullsFirst: false });
      if (error) throw error;
      const rows = (data as any[]) ?? [];
      if (!rows.length) return [];

      // Names live in profiles; a missing profile must not hide a mailbox.
      const { data: profs } = await supabase
        .from("profiles").select("id,full_name").in("id", rows.map((r) => r.owner_id));
      const nameOf = new Map((profs ?? []).map((p: any) => [p.id, p.full_name]));

      return rows.map((r) => ({
        owner_id: r.owner_id,
        name: nameOf.get(r.owner_id) ?? "Team member",
        last_synced_at: r.last_synced_at ?? null,
        last_status: r.last_status ?? null,
        last_error: r.last_error ?? null,
        messages_seen: r.messages_seen ?? 0,
        messages_triaged: r.messages_triaged ?? 0,
      }));
    },
  });
}

// ---------------- automations ----------------
export function useAutomations() {
  return useQuery<Automation[]>({
    queryKey: ["automations"],
    queryFn: async () => {
      if (!supabase) return applyDemo("automations", seed.AUTOMATIONS);
      const { data, error } = await supabase
        .from("automations")
        .select("id,name,description,status,total_runs,last_run_at,trigger,action,is_custom")
        .order("is_custom", { ascending: true })
        .order("name", { ascending: true });
      if (error) throw error;
      return (data as any[]).map((a) => ({
        ...a, last_run: a.last_run_at ? new Date(a.last_run_at).toLocaleString() : "Never",
      }));
    },
  });
}

export function useAutomationMutations() {
  const qc = useQueryClient();
  const invalidate = () => qc.invalidateQueries({ queryKey: ["automations"] });

  const toggle = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: "active" | "paused" }) => {
      if (!supabase) { demoPatch("automations", id, { status }); return; }
      const { error } = await supabase.from("automations").update({ status }).eq("id", id);
      if (error) throw error;
    },
    onMutate: async ({ id, status }) => {
      await qc.cancelQueries({ queryKey: ["automations"] });
      const prev = qc.getQueryData<Automation[]>(["automations"]);
      qc.setQueryData<Automation[]>(["automations"], (old) => (old ?? []).map((a) => (a.id === id ? { ...a, status } : a)));
      return { prev };
    },
    onError: (_e, _v, ctx) => ctx?.prev && qc.setQueryData(["automations"], ctx.prev),
    onSettled: invalidate,
  });

  const runNow = useMutation({
    mutationFn: async ({ id, total_runs }: { id: string; total_runs: number }) => {
      if (!supabase) return;
      const { error } = await supabase
        .from("automations")
        .update({ total_runs: total_runs + 1, last_run_at: new Date().toISOString() })
        .eq("id", id);
      if (error) throw error;
    },
    onSettled: invalidate,
  });

  const create = useMutation({
    mutationFn: async (input: { name: string; description: string; trigger: string; action: string }) => {
      if (!supabase) {
        demoCreate("automations", { id: demoId(), ...input, status: "active", is_custom: true, total_runs: 0, last_run: "Never" });
        return;
      }
      const { error } = await supabase.from("automations").insert({ ...input, status: "active", is_custom: true, automation_key: "custom" });
      if (error) throw error;
    },
    onSettled: invalidate,
  });

  const remove = useMutation({
    mutationFn: async (id: string) => {
      if (!supabase) { demoDelete("automations", id); return; }
      const { error } = await supabase.from("automations").delete().eq("id", id);
      if (error) throw error;
    },
    onSettled: invalidate,
  });

  return { toggle, runNow, create, remove };
}

export function useAutomationRuns() {
  return useQuery<AutomationRun[]>({
    queryKey: ["automation_runs"],
    queryFn: async () => {
      if (!supabase) return [];
      const { data, error } = await supabase
        .from("automation_runs")
        .select("id,automation_id,ran_at,summary,output")
        .order("ran_at", { ascending: false })
        .limit(50);
      if (error) throw error;
      return data as AutomationRun[];
    },
  });
}

// ---------------- messages ----------------
export function useMessageMutations() {
  const qc = useQueryClient();
  const setCategory = useMutation({
    mutationFn: async ({ id, category }: { id: string; category: Message["category"] }) => {
      if (!supabase) { demoPatch("messages", id, { category }); return; }
      const { error } = await supabase.from("messages").update({ category }).eq("id", id);
      if (error) throw error;
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["messages"] }),
  });
  return { setCategory };
}

// ---------------- SOPs (Working Playbooks) ----------------
export function useSops() {
  return useQuery<Sop[]>({
    queryKey: ["sops"],
    queryFn: async () => {
      // applyDemo so a workflow authored in demo mode shows up beside the
      // seeded ones. Before this, "New workflow" appeared to do nothing.
      if (!supabase) return applyDemo("sops", seed.SOPS);
      const { data, error } = await supabase
        .from("sops")
        .select("id,title,description,category,steps,success_criteria")
        .eq("is_active", true)
        .order("created_at", { ascending: true });
      if (error) throw error;
      return data as Sop[];
    },
  });
}

export function useSopRuns() {
  return useQuery<SopRun[]>({
    queryKey: ["sop_runs"],
    queryFn: async () => {
      if (!supabase) return applyDemo<SopRun>("sop_runs", []);
      const { data, error } = await supabase
        .from("sop_runs")
        .select("id,sop_id,client_id,task_id,checked,status,started_at,completed_at")
        .order("started_at", { ascending: false });
      if (error) throw error;
      return data as SopRun[];
    },
  });
}

export function useSopMutations() {
  const qc = useQueryClient();
  const invalidate = () => qc.invalidateQueries({ queryKey: ["sop_runs"] });

  const start = useMutation({
    mutationFn: async ({ sop_id, client_id, task_id }: { sop_id: string; client_id?: string | null; task_id?: string | null }) => {
      if (!supabase) {
        const run: SopRun = {
          id: demoId(), sop_id, client_id: client_id ?? null, task_id: task_id ?? null, checked: [],
          status: "in_progress", started_at: new Date().toISOString(), completed_at: null,
        };
        demoCreate("sop_runs", run);
        return run;
      }
      const { data, error } = await supabase
        .from("sop_runs")
        .insert({ sop_id, client_id: client_id ?? null, task_id: task_id ?? null, checked: [], status: "in_progress" })
        .select("id,sop_id,client_id,task_id,checked,status,started_at,completed_at")
        .single();
      if (error) throw error;
      return data as SopRun;
    },
    onSettled: invalidate,
  });

  const setChecked = useMutation({
    mutationFn: async ({ id, checked }: { id: string; checked: string[] }) => {
      if (!supabase) { demoPatch("sop_runs", id, { checked }); return; }
      const { error } = await supabase.from("sop_runs").update({ checked }).eq("id", id);
      if (error) throw error;
    },
    onSettled: invalidate,
  });

  const complete = useMutation({
    mutationFn: async (id: string) => {
      if (!supabase) {
        demoPatch("sop_runs", id, { status: "completed", completed_at: new Date().toISOString() });
        return;
      }
      const { error } = await supabase
        .from("sop_runs")
        .update({ status: "completed", completed_at: new Date().toISOString() })
        .eq("id", id);
      if (error) throw error;
    },
    onSettled: invalidate,
  });

  /* Authoring. The library was read-only: the only .from("sops") call was a
     select, so a workflow could only be created by writing SQL. A library
     nobody can add to stops being a library the first time the work changes.

     Admin-only, which is the policy 0007 already set and a deliberate product
     choice rather than an oversight: EAs run workflows, admins define them,
     which is what "standardised output" means (Rowena 54:55). */
  const saveSop = useMutation({
    mutationFn: async (sop: Omit<Sop, "id"> & { id?: string }) => {
      const row = {
        title: sop.title,
        description: sop.description,
        category: sop.category,
        steps: sop.steps,
        success_criteria: sop.success_criteria,
      };
      if (!supabase) {
        if (sop.id) demoPatch("sops", sop.id, row);
        else demoCreate("sops", { ...row, id: demoId() });
        return;
      }
      const { error } = sop.id
        ? await supabase.from("sops").update(row).eq("id", sop.id)
        : await supabase.from("sops").insert(row);
      if (error) throw error;
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["sops"] }),
  });

  const removeSop = useMutation({
    mutationFn: async (id: string) => {
      if (!supabase) { demoDelete("sops", id); return; }
      // is_active rather than delete: runs reference this row, and past runs
      // are the record that the procedure was followed.
      const { error } = await supabase.from("sops").update({ is_active: false }).eq("id", id);
      if (error) throw error;
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["sops"] }),
  });

  return { start, setChecked, complete, saveSop, removeSop };
}

// ---------------- reminders ----------------
export function useReminders() {
  return useQuery<Reminder[]>({
    queryKey: ["reminders"],
    queryFn: async () => {
      // Demo mode: reminders created via the bell live in the local write overlay.
      if (!supabase) return applyDemo<Reminder>("reminders", []);
      const { data, error } = await supabase
        .from("reminders")
        .select("id,label,remind_at,dismissed,task_id")
        .eq("dismissed", false)
        .order("remind_at", { ascending: true });
      if (error) return []; // table not migrated yet. Degrade gracefully
      return data as Reminder[];
    },
    retry: false,
  });
}

export function useReminderMutations() {
  const qc = useQueryClient();
  const invalidate = () => qc.invalidateQueries({ queryKey: ["reminders"] });
  const create = useMutation({
    mutationFn: async (input: { label: string; remind_at: string; task_id?: string | null }) => {
      if (!supabase) {
        demoCreate("reminders", { id: demoId(), label: input.label, remind_at: input.remind_at, task_id: input.task_id ?? null, dismissed: false });
        return;
      }
      const { error } = await supabase.from("reminders").insert({ label: input.label, remind_at: input.remind_at, task_id: input.task_id ?? null });
      if (error) throw error;
    },
    onSettled: invalidate,
  });
  const dismiss = useMutation({
    mutationFn: async (id: string) => {
      if (!supabase) { demoDelete("reminders", id); return; }
      const { error } = await supabase.from("reminders").update({ dismissed: true }).eq("id", id);
      if (error) throw error;
    },
    onSettled: invalidate,
  });
  return { create, dismiss };
}

// ---------------- workspace / admin ----------------
/* "ea" is the original spelling and what seven live rows carry; "employee" is
   the same rank under the name people actually use. Both are accepted so the
   existing data does not have to be rewritten to rename a concept. */
export type MemberRole = "owner" | "admin" | "manager" | "employee" | "ea";

export const ROLE_RANK: Record<string, number> = {
  owner: 40, admin: 30, manager: 20, employee: 10, ea: 10,
};

/**
 * Does this role rank at or above `min`?
 *
 * Eleven places across the app tested `role === "admin"`, written when admin
 * was the highest role. Adding owner above it turned every one of them into a
 * silent exclusion: an owner is not equal to "admin", so the Admin Panel link
 * vanished from the sidebar of the person who owns the workspace, and ten other
 * screens quietly dropped their admin sections for the same reason.
 *
 * A rank test cannot rot the same way. Adding a role above owner leaves every
 * caller correct without being touched.
 */
export const atLeast = (role: string | null | undefined, min: MemberRole): boolean =>
  (ROLE_RANK[role ?? ""] ?? 0) >= (ROLE_RANK[min] ?? 0);

/**
 * What to call an ACCESS level on screen.
 *
 * Was "EA" for both spellings of the lowest rank, when everyone in the
 * workspace was an EA. Since 30 Oct 2026 the EOS also serves AI Specialists,
 * Marketing Specialists and operations roles, so the access level says
 * "Team member" and the job lives in job_function (0098, JOB_FUNCTION_LABEL).
 *
 * The stored VALUES are untouched — rows still carry "ea" or "employee", and
 * ROLE_RANK still ranks them identically.
 */
export const ROLE_LABEL: Record<string, string> = {
  owner: "Owner", admin: "Admin", manager: "Manager", employee: "Team member", ea: "Team member",
};

/**
 * What someone does (0098), as opposed to what they may access (role). It
 * grants nothing: labels, Madeline's framing and which training applies.
 */
export type JobFunction = "ea" | "ai_specialist" | "marketing_specialist" | "operations" | "other";

export const JOB_FUNCTIONS: JobFunction[] = ["ea", "ai_specialist", "marketing_specialist", "operations", "other"];

export const JOB_FUNCTION_LABEL: Record<JobFunction, string> = {
  ea: "Executive Assistant",
  ai_specialist: "AI Specialist",
  marketing_specialist: "Marketing Specialist",
  operations: "Operations",
  other: "Support",
};

/** "Executive Assistant", or "Admin · Operations" for the people who run things. */
export function memberTitle(role: string | null | undefined, fn: JobFunction | null | undefined): string {
  const job = fn ? JOB_FUNCTION_LABEL[fn] : null;
  if (atLeast(role, "manager")) return job ? `${ROLE_LABEL[role!]} · ${job}` : ROLE_LABEL[role!];
  return job ?? ROLE_LABEL[role ?? "employee"] ?? "Team member";
}

/** One line on what the role is for, shown beside the picker. */
export const ROLE_BLURB: Record<string, string> = {
  owner: "Everything, including appointing other owners. There must always be one.",
  admin: "Everything except appointing owners. Configures capture, privacy and billing-level settings.",
  manager: "Reviews team activity, screenshots and flags. Cannot download, delete or change settings.",
  employee: "Tracks their own time and sees only their own activity.",
};

export interface Member {
  user_id: string;
  role: MemberRole;
  /** 0098. Undefined until it runs. */
  job_function?: JobFunction;
  /** 0112: shown in the Academy, copied there at each sign-in. */
  job_title?: string | null;
  /** 0112: Partners are MadeEA Academy admins. */
  is_partner?: boolean;
  name: string;
  initials: string;
  joined_at: string;
  open_tasks: number;
  clients: number;
  is_me: boolean;
}

// open_tasks / clients used to be hardcoded numbers here, a workload view that
// looked real and wasn't. They're derived from the demo tasks/clients below, the
// same way live mode derives them.
const DEMO_MEMBER_BASE: Omit<Member, "open_tasks" | "clients">[] = [
  { user_id: "demo-1", role: "admin", job_function: "operations", name: "You (Admin)", initials: "AD", joined_at: "2026-01-10", is_me: true },
  { user_id: "demo-2", role: "ea", job_function: "ea", name: "Bryan Sumait", initials: "BS", joined_at: "2026-03-02", is_me: false },
  { user_id: "demo-3", role: "ea", job_function: "ai_specialist", name: "Belle Reyes", initials: "BR", joined_at: "2026-04-15", is_me: false },
];

function demoMembers(): Member[] {
  const overrides = loadAssignees();
  const tasks = [...loadDemoTasks(), ...seed.TASKS].map((t) =>
    t.id in overrides ? { ...t, assignee_id: overrides[t.id] } : t,
  );
  return DEMO_MEMBER_BASE.map((m) => ({
    ...m,
    open_tasks: tasks.filter((t) => t.assignee_id === m.user_id && t.status !== "done").length,
    clients: seed.CLIENTS.filter((c) => c.lead_ea_id === m.user_id).length,
  }));
}

/** The signed-in user in demo mode. There is no real auth, so assume the admin. */
export const DEMO_ME = "demo-1";

// Current user's role. NOTE: this is for UI gating only, the real boundary is
// Postgres RLS (admins-only writes on memberships, workspace isolation).
/** The workspace this person belongs to: the "organization" analytics groups by. */
export function useMyWorkspaceId() {
  return useQuery<string | null>({
    queryKey: ["my-workspace-id"],
    staleTime: 5 * 60_000,
    queryFn: async () => {
      if (!supabase) return null;
      const { data: auth } = await getSessionUser();
      if (!auth.user?.id) return null;
      const { data } = await supabase.from("memberships").select("workspace_id").eq("user_id", auth.user.id)
        .order("created_at", { ascending: true }).limit(1).maybeSingle();
      return (data?.workspace_id as string | undefined) ?? null;
    },
  });
}

export function useMyRole() {
  return useQuery<MemberRole>({
    queryKey: ["my-role"],
    staleTime: 15_000,
    refetchOnWindowFocus: true,
    queryFn: async () => {
      // Demo mode previews the admin UI. madeea-demo-role (demo only) previews
      // another role, so the EA sidebar can be checked without an account.
      if (!supabase) {
        try { const r = localStorage.getItem("madeea-demo-role"); if (r && r in ROLE_RANK) return r as MemberRole; } catch { /* storage blocked */ }
        return "admin";
      }
      const { data: auth } = await getSessionUser();
      const uid = auth.user?.id;
      /* Throw, not "ea": no id here means the session hasn't been read yet, not
         that this person is an assistant. Guessing the lowest role is what
         showed the owner a team member's menu (QA, 20 Nov 2026). */
      if (!uid) throw new Error("Session not ready.");
      const { data, error } = await supabase.from("memberships").select("role").eq("user_id", uid).limit(1).maybeSingle();
      /* THROW, do not assume the lowest role. This returned "ea" on any error,
         so one dropped request rendered an owner as an employee: the Admin
         Panel vanished, Screenshots narrowed to their own, the invite form
         disappeared. Nothing said anything had failed, and refreshing usually
         fixed it, which is exactly what "it works on my machine but not on
         hers" looks like from the outside.
         Throwing lets the retry below actually happen. Callers use atLeast(),
         which is already false for an undefined role, so an unresolved query
         still grants nothing. */
      if (error) throw error;
      return ((data?.role as MemberRole) ?? "employee");
    },
    retry: 2,
  });
}

export function useWorkspaceMembers() {
  return useQuery<Member[]>({
    queryKey: ["members"],
    queryFn: async () => {
      if (!supabase) return applyDemo("members", demoMembers(), "user_id");
      const { data: auth } = await getSessionUser();
      const myId = auth.user?.id ?? "";
      /* Without an id, no row would be marked is_me, and every page that looks
         for "me" (EOD, the dashboard) would decide you are signed out. Retry. */
      if (!myId) throw new Error("Session not ready.");
      const read = (cols: string) => supabase!.from("memberships").select(cols).order("created_at", { ascending: true });
      let res = await read("user_id, role, job_function, job_title, is_partner, created_at");
      // 0112 / 0098 not run yet: a column is missing, so read without it.
      if (res.error) res = await read("user_id, role, job_function, created_at");
      if (res.error) res = await read("user_id, role, created_at");
      if (res.error) throw res.error;
      const mem = (res.data ?? []) as unknown as { user_id: string; role: string; job_function?: JobFunction; job_title?: string | null; is_partner?: boolean; created_at: string }[];
      const ids = (mem ?? []).map((m) => m.user_id);
      const [profsRes, tasksRes, clientsRes] = await Promise.all([
        supabase.from("profiles").select("id, full_name, initials").in("id", ids.length ? ids : ["00000000-0000-0000-0000-000000000000"]),
        // assignee_id (0015), not owner_id: "open tasks" must mean work on your
        // plate, not work you happened to create for someone else.
        supabase.from("tasks").select("*"),
        supabase.from("clients").select("*"),
      ]);
      const pm = Object.fromEntries((profsRes.data ?? []).map((p) => [p.id, p]));
      const tasks = (tasksRes.data ?? []) as { assignee_id?: string | null; status: string }[];
      const clients = (clientsRes.data ?? []) as { lead_ea_id?: string | null; owner_id?: string | null }[];
      return (mem ?? []).map((m) => ({
        user_id: m.user_id,
        role: m.role as MemberRole,
        job_function: m.job_function,
        job_title: m.job_title,
        is_partner: m.is_partner,
        name: pm[m.user_id]?.full_name ?? "Team member",
        initials: pm[m.user_id]?.initials ?? "EA",
        joined_at: m.created_at,
        open_tasks: tasks.filter((t) => t.assignee_id === m.user_id && t.status !== "done").length,
        clients: clients.filter((c) => (c.lead_ea_id ?? c.owner_id) === m.user_id).length,
        is_me: m.user_id === myId,
      }));
    },
  });
}

/**
 * Names for people pickers. Two accounts can share a name (the duplicate
 * Prince and Bryan rows), so when a name appears more than once we add what
 * tells them apart: job title or role, then the month they joined.
 * Emails stay private, so they are not used.
 */
export function memberPickerLabels(members: Pick<Member, "user_id" | "name" | "role" | "job_function" | "job_title" | "joined_at" | "is_me">[]): Record<string, string> {
  const count = (key: (m: (typeof members)[number]) => string) => {
    const c: Record<string, number> = {};
    for (const m of members) c[key(m)] = (c[key(m)] ?? 0) + 1;
    return c;
  };
  const byName = count((m) => m.name.trim().toLowerCase());
  const detail = (m: (typeof members)[number]) => (m.job_title?.trim() || memberTitle(m.role, m.job_function ?? null));
  const byDetail = count((m) => `${m.name.trim().toLowerCase()}|${detail(m)}`);
  const out: Record<string, string> = {};
  for (const m of members) {
    let label = m.name;
    if (byName[m.name.trim().toLowerCase()] > 1) {
      const parts = [detail(m)];
      if (byDetail[`${m.name.trim().toLowerCase()}|${detail(m)}`] > 1 && m.joined_at) {
        parts.push(`joined ${new Date(m.joined_at).toLocaleDateString(undefined, { month: "short", year: "numeric" })}`);
      }
      label += ` (${parts.join(", ")})`;
    }
    if (m.is_me) label += " (you)";
    out[m.user_id] = label;
  }
  return out;
}

export function useMemberMutations() {
  const qc = useQueryClient();
  const invalidate = () => { qc.invalidateQueries({ queryKey: ["members"] }); qc.invalidateQueries({ queryKey: ["my-role"] }); };
  const setRole = useMutation({
    mutationFn: async ({ user_id, role }: { user_id: string; role: MemberRole }) => {
      if (!supabase) { demoPatch("members", user_id, { role }); return; }
      // .select() so we can tell a real change from a silent RLS no-op (Supabase
      // returns no error when a policy filters the row out and 0 rows change).
      const { data, error } = await supabase.from("memberships").update({ role }).eq("user_id", user_id).select("user_id");
      if (error) throw error;
      if (!data || data.length === 0) throw new Error("Change not saved. Admin rights required, or the member is in another workspace.");
    },
    onSuccess: invalidate,
  });
  const remove = useMutation({
    mutationFn: async ({ user_id }: { user_id: string }) => {
      if (!supabase) { demoDelete("members", user_id); return; }
      const { data, error } = await supabase.from("memberships").delete().eq("user_id", user_id).select("user_id");
      if (error) throw error;
      if (!data || data.length === 0) throw new Error("Not removed. Admin rights required, or the member is in another workspace.");
    },
    onSuccess: invalidate,
  });
  const setFunction = useMutation({
    mutationFn: async ({ user_id, job_function }: { user_id: string; job_function: JobFunction }) => {
      if (!supabase) { demoPatch("members", user_id, { job_function }); return; }
      const { data, error } = await supabase.from("memberships").update({ job_function }).eq("user_id", user_id).select("user_id");
      if (error) throw error;
      if (!data || data.length === 0) throw new Error("Change not saved. Admin rights required.");
    },
    onSuccess: invalidate,
  });
  /* Job title and Partner (0112). Admin-only like the rest of the row. */
  const setDetails = useMutation({
    mutationFn: async ({ user_id, patch }: { user_id: string; patch: { job_title?: string | null; is_partner?: boolean } }) => {
      if (!supabase) { demoPatch("members", user_id, patch); return; }
      const { data, error } = await supabase.from("memberships").update(patch).eq("user_id", user_id).select("user_id");
      if (error) throw new Error(/column/i.test(error.message) ? "Run database update 0112 first." : error.message);
      if (!data || data.length === 0) throw new Error("Change not saved. Admin rights required.");
    },
    onSuccess: invalidate,
  });
  return { setRole, remove, setFunction, setDetails };
}

/** The signed-in person's job function (0098); undefined until known. */
/**
 * The signed-in person's title ("Owner · Operations"), or null until both the
 * role and the job are known. Built from two lists that arrive at different
 * moments, it read "Owner", then "Owner · Operations", or "Team member", then
 * "AI Specialist" (QA re-test NEW-02). Callers leave the line blank meanwhile.
 */
export function useMyTitle(): string | null {
  const { data: role, isLoading: roleLoading } = useMyRole();
  const { data: members = [], isLoading: membersLoading } = useWorkspaceMembers();
  if (roleLoading || membersLoading) return null;
  return memberTitle(role, members.find((m) => m.is_me)?.job_function);
}

export function useMyFunction(): JobFunction | undefined {
  const { data: members = [] } = useWorkspaceMembers();
  return members.find((m) => m.is_me)?.job_function;
}

// Invite a teammate. The edge function verifies the caller is an admin and uses
// the service role server-side. If it isn't deployed yet, callers get a clear
// fallback message (the page still works for monitoring + role management).
export function useInviteMember() {
  const qc = useQueryClient();
  return useMutation({
    // The new account shows in Admin at once, not after a reload (QA N-07).
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["members"] }); },
    /* Takes a role as well as an address. It used to take only the address,
       which matched a function that hardcoded the role anyway, so the two were
       consistently wrong together.

       And now a password, because nothing is emailed any more: the account is
       created with the password typed here and the admin passes it on. An
       invited person never chose one, so the Settings form -- which asks for
       the current password, and must -- had nothing they could type. See the
       header of supabase/functions/invite-member.

       `mode: "reset"` sets a password on somebody already seated, for every
       account created before this and stuck exactly there. */
    mutationFn: async (
      input: { email: string; password: string; role: MemberRole; mode?: "invite" | "reset"; full_name?: string },
      /* `reinstated` means they already had an account and got their seat back
         without an email. Saying "invitation sent" there would have somebody
         waiting on a message that was deliberately never sent. */
    ): Promise<{ ok: boolean; email?: string; reinstated?: boolean; reset?: boolean }> => {
      const { email, password, role, mode, full_name } = input;
      if (!supabase) return { ok: true, email };
      const { data, error } = await supabase.functions.invoke("invite-member", {
        body: { email, password, role, mode: mode ?? "invite", ...(full_name?.trim() ? { full_name: full_name.trim() } : {}) },
      });
      if (error) {
        /* The function's own words. It answers "That person is already a
           member." with a 409, and reporting that as a generic failure sent
           somebody looking for a broken deployment instead of reading the
           member list directly below the form. */
        const f = await edgeFailure(error, "Could not create that account.");
        const err = new Error(f.message) as Error & { status?: number; missing?: boolean };
        err.status = f.status;
        err.missing = f.missing;
        throw err;
      }
      return data as { ok: boolean; email?: string; reinstated?: boolean; reset?: boolean };
    },
  });
}

export { live };

// ---------------- snoozes ----------------
// Backs the "stop nagging me about this" action. The `snoozes` table arrives with
// migration 0013; until then (and in demo mode) this falls back to localStorage so
// the button still works rather than silently doing nothing.
export function useSnoozes() {
  return useQuery<Snooze[]>({
    queryKey: ["snoozes"],
    queryFn: async () => {
      if (!supabase) return loadSnoozes();
      const { data, error } = await supabase.from("snoozes").select("id,item_type,item_id,snooze_until");
      if (error) return loadSnoozes(); // table not migrated yet
      return data as Snooze[];
    },
    retry: false,
  });
}

export function useSnoozeMutations() {
  const qc = useQueryClient();
  const invalidate = () => qc.invalidateQueries({ queryKey: ["snoozes"] });

  const snooze = useMutation({
    mutationFn: async ({ item_type, item_id, days }: { item_type: Snooze["item_type"]; item_id: string; days: number }) => {
      const until = new Date(Date.now() + days * 86_400_000).toISOString();
      if (!supabase) { saveSnooze(item_type, item_id, until); return; }
      const { error } = await supabase
        .from("snoozes")
        .upsert({ item_type, item_id, snooze_until: until }, { onConflict: "workspace_id,item_type,item_id" });
      if (error) {
        // Same rule as memories/notes (see isMissingTable + commit "Stop the Memory
        // Helper hiding real save failures"): only a genuinely-missing table falls
        // back to local storage. Every other failure, an RLS refusal, a network
        // drop. Is thrown and surfaced. A snooze kept only in this browser would
        // diverge from the shared workspace and quietly mislead: the nag looks
        // silenced for everyone when it isn't.
        if (!isMissingTable(error)) throw new Error(error.message || "Couldn't snooze that. Please try again.");
        saveSnooze(item_type, item_id, until); // pre-migration fallback
      }
    },
    onSettled: invalidate,
  });

  return { snooze };
}

// ---------------- memory (Memory Helper) ----------------
// Table arrives with migration 0017. Until it's applied (and in demo mode) this
// falls back to the local write overlay, the same way reminders and snoozes do, so
// the page works rather than showing an error nobody can act on.
export function useMemories() {
  return useQuery<MemoryEntry[]>({
    queryKey: ["memories"],
    queryFn: async () => {
      if (!supabase) return applyDemo<MemoryEntry>("memories", []);
      const { data, error } = await supabase
        .from("memories")
        .select("id,kind,client_id,body,source,pinned,created_at")
        .order("pinned", { ascending: false })
        .order("created_at", { ascending: false });
      if (error) return applyDemo<MemoryEntry>("memories", []); // not migrated yet
      return data as MemoryEntry[];
    },
    retry: false,
  });
}

/**
 * Is this error "the table isn't there yet", as opposed to a real failure?
 *
 * The local-storage fallback below exists for exactly one situation: migration 0017
 * hasn't been applied, so nothing typed should be lost. Once the table DOES exist,
 * falling back on any error is actively harmful, the read path returns database
 * rows, so a locally-stashed entry is never displayed again. The user watches what
 * they typed disappear and is told nothing.
 *
 * So: fall back only for a missing table. Everything else (a rejected CHECK
 * constraint, an RLS refusal, a network failure) is surfaced.
 */
function isMissingTable(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  // 42P01 = undefined_table (Postgres). PGRST205 = unknown table (PostgREST).
  if (error.code === "42P01" || error.code === "PGRST205") return true;
  return /relation .* does not exist|could not find the table/i.test(error.message ?? "");
}

export function useMemoryMutations() {
  const qc = useQueryClient();
  const invalidate = () => qc.invalidateQueries({ queryKey: ["memories"] });

  type MemoryInput = {
    kind: MemoryEntry["kind"];
    body: string;
    client_id?: string | null;
    source?: string;
    pinned?: boolean;
  };

  const create = useMutation({
    mutationFn: async (input: MemoryInput) => {
      const row = {
        kind: input.kind,
        body: input.body,
        client_id: input.client_id ?? null,
        source: input.source ?? "",
        pinned: input.pinned ?? false,
      };
      if (!supabase) {
        demoCreate("memories", { id: demoId(), created_at: new Date().toISOString(), ...row });
        return;
      }
      const { error } = await supabase.from("memories").insert(row);
      if (error) {
        if (!isMissingTable(error)) throw new Error(error.message || "Could not save that memory.");
        demoCreate("memories", { id: demoId(), created_at: new Date().toISOString(), ...row });
      }
    },
    onSettled: invalidate,
  });

  const update = useMutation({
    mutationFn: async ({ id, ...fields }: Partial<MemoryInput> & { id: string }) => {
      if (!supabase) { demoPatch("memories", id, fields); return; }
      const { error } = await supabase.from("memories").update(fields).eq("id", id);
      if (error) {

        if (!isMissingTable(error)) throw new Error(error.message || "Could not update that memory.");

        demoPatch("memories", id, fields);

      }
    },
    onSettled: invalidate,
  });

  const remove = useMutation({
    mutationFn: async (id: string) => {
      if (!supabase) { demoDelete("memories", id); return; }
      const { error } = await supabase.from("memories").delete().eq("id", id);
      if (error) {

        if (!isMissingTable(error)) throw new Error(error.message || "Could not delete that memory.");

        demoDelete("memories", id);

      }
    },
    onSettled: invalidate,
  });

  return { create, update, remove };
}

// ---------------- notes (Notes) ----------------
// Table arrives with migration 0019. Same graceful pattern as memories: demo mode
// and a not-yet-migrated live workspace both fall back to the local write overlay,
// so nothing typed is lost and the page works rather than showing a dead error.
// The demo seed only shows for demo mode (no creds), a live workspace waiting on
// the migration gets an empty pad, never invented notes.
const DEMO_NOTES: Note[] = [
  { id: "demo-note-1", client_id: null, title: "Office parking code", body: "Parking code for the Harrington office is 4471. Expires end of quarter.", pinned: true, created_at: "2026-07-18T09:00:00Z", updated_at: "2026-07-18T09:00:00Z" },
  { id: "demo-note-2", client_id: null, title: "Handover watch", body: "Priya mentioned she's switching PAs in Q1. Keep handover notes tidy.", pinned: false, created_at: "2026-07-20T14:00:00Z", updated_at: "2026-07-20T14:00:00Z" },
];

export function useNotes() {
  return useQuery<Note[]>({
    queryKey: ["notes"],
    queryFn: async () => {
      if (!supabase) return applyDemo<Note>("notes", DEMO_NOTES);
      const { data, error } = await supabase
        .from("notes")
        .select("id,client_id,title,body,pinned,shared_with_client,author_is_client,created_at,updated_at")
        .order("pinned", { ascending: false })
        .order("updated_at", { ascending: false });
      if (error) return applyDemo<Note>("notes", []); // not migrated yet. Empty, never invented
      return data as Note[];
    },
    retry: false,
  });
}

export function useNoteMutations() {
  const qc = useQueryClient();
  const invalidate = () => qc.invalidateQueries({ queryKey: ["notes"] });

  type NoteInput = {
    title?: string;
    body: string;
    client_id?: string | null;
    pinned?: boolean;
    /* Toggled from the Notes page. Not settable on create: sharing is a second,
       deliberate act, so a note cannot reach a client on the same keystroke
       that wrote it. */
    shared_with_client?: boolean;
  };

  const create = useMutation({
    mutationFn: async (input: NoteInput) => {
      const row = {
        title: input.title ?? "",
        body: input.body,
        client_id: input.client_id ?? null,
        pinned: input.pinned ?? false,
      };
      if (!supabase) {
        const now = new Date().toISOString();
        demoCreate("notes", { id: demoId(), created_at: now, updated_at: now, ...row });
        return;
      }
      const { error } = await supabase.from("notes").insert(row);
      if (error) {
        // Only a genuinely missing table falls back; every other error is surfaced,
        // so a rejected write never masquerades as a save (see memories, 0017).
        if (!isMissingTable(error)) throw new Error(error.message || "Could not save that note.");
        const now = new Date().toISOString();
        demoCreate("notes", { id: demoId(), created_at: now, updated_at: now, ...row });
      }
    },
    onSettled: invalidate,
  });

  const update = useMutation({
    mutationFn: async ({ id, ...fields }: Partial<NoteInput> & { id: string }) => {
      if (!supabase) { demoPatch("notes", id, { ...fields, updated_at: new Date().toISOString() }); return; }
      const { error } = await supabase.from("notes").update(fields).eq("id", id);
      if (error) {
        if (!isMissingTable(error)) throw new Error(error.message || "Could not update that note.");
        demoPatch("notes", id, { ...fields, updated_at: new Date().toISOString() });
      }
    },
    onSettled: invalidate,
  });

  const remove = useMutation({
    mutationFn: async (id: string) => {
      if (!supabase) { demoDelete("notes", id); return; }
      const { error } = await supabase.from("notes").delete().eq("id", id);
      if (error) {
        if (!isMissingTable(error)) throw new Error(error.message || "Could not delete that note.");
        demoDelete("notes", id);
      }
    },
    onSettled: invalidate,
  });

  return { create, update, remove };
}

// ---------------- delegation ----------------
// Reassigning a task. In live mode the trigger from migration 0015 writes the
// task_events row; here we only change the field. In demo mode there is no DB, so
// both the assignment and its audit entry are kept in localStorage.
export function useAssignTask() {
  const qc = useQueryClient();

  return useMutation({
    mutationFn: async ({
      task_id, from, to, actor_id,
    }: { task_id: string; from: string | null; to: string | null; actor_id: string }) => {
      if (!supabase) { saveAssignee(task_id, from, to, actor_id); return; }
      const { error } = await supabase.from("tasks").update({ assignee_id: to }).eq("id", task_id);
      if (error) throw error;
    },
    onMutate: async ({ task_id, to }) => {
      await qc.cancelQueries({ queryKey: ["tasks"] });
      const prev = qc.getQueryData<Task[]>(["tasks"]);
      qc.setQueryData<Task[]>(["tasks"], (ts) =>
        (ts ?? []).map((t) => (t.id === task_id ? { ...t, assignee_id: to } : t)),
      );
      return { prev };
    },
    onError: (_e, _v, ctx) => ctx?.prev && qc.setQueryData(["tasks"], ctx.prev),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["tasks"] });
      qc.invalidateQueries({ queryKey: ["task_events"] });
    },
  });
}

// ---------------- EOD reports ----------------

/**
 * Every EOD report: the imported July sheet history plus anything submitted
 * since. Falls back to the July import alone when the table isn't migrated yet
 * or we're in demo mode, so the page never goes blank.
 */
export function useEodReports() {
  return useQuery<EodReport[]>({
    queryKey: ["eod_reports"],
    queryFn: async () => {
      if (!supabase) return [...IMPORTED_EOD, ...loadDemoEod()];
      const { data, error } = await supabase
        .from("eod_reports")
        .select("id,owner_id,person_name,report_date,done,blockers,plans,notes,raw,submitted_at")
        .order("report_date", { ascending: false });
      /* THROW. This returned an empty list on any read failure, so a dropped
         request, an expired token or a policy change rendered as "0
         submissions, 0.00% completion" and was indistinguishable from a team
         that genuinely had not reported. Two people on two machines could see
         32 reports and 0, with nothing on either screen saying which was
         real. That is the whole of the "it does not sync" symptom. */
      if (error) throw error;
      return (data as (Omit<EodReport, "person"> & { person_name: string })[]).map((r) => ({
        ...r,
        person: r.person_name,
      }));
    },
    retry: false,
  });
}

// ---------------- task comments + activity (migration 0029) ----------------

/** The thread on one task. Everyone in the workspace can read it. */
export function useTaskComments(taskId: string | null) {
  return useQuery<TaskComment[]>({
    queryKey: ["task_comments", taskId],
    enabled: Boolean(taskId),
    queryFn: async () => {
      if (!taskId) return [];
      if (!supabase) return loadDemoComments().filter((c) => c.task_id === taskId);
      const { data, error } = await supabase
        .from("task_comments")
        .select("id,task_id,author_id,body,mentions,created_at,edited_at,client_visible")
        .eq("task_id", taskId)
        .order("created_at");
      if (error) {
        // Before 0108 there is no client_visible column: read without it.
        const old = await supabase.from("task_comments").select("id,task_id,author_id,body,mentions,created_at,edited_at").eq("task_id", taskId).order("created_at");
        return (old.data ?? []) as TaskComment[];
      }
      return data as TaskComment[];
    },
    retry: false,
  });
}

/** What happened to one task, newest first. Read-only by construction. */
export function useTaskActivity(taskId: string | null) {
  return useQuery<TaskActivity[]>({
    queryKey: ["task_activity", taskId],
    enabled: Boolean(taskId),
    queryFn: async () => {
      if (!taskId) return loadDemoActivity().filter((a) => a.task_id === taskId);
      if (!supabase) return loadDemoActivity().filter((a) => a.task_id === taskId);
      const { data, error } = await supabase
        .from("task_activity")
        .select("id,task_id,actor_id,verb,from_value,to_value,created_at")
        .eq("task_id", taskId)
        .order("created_at", { ascending: false })
        .limit(100);
      if (error) return [];
      return data as TaskActivity[];
    },
    retry: false,
  });
}

/** How many comments each task has, for the count on the card. */
export function useCommentCounts() {
  return useQuery<Record<string, number>>({
    queryKey: ["task_comment_counts"],
    queryFn: async () => {
      const tally = (rows: { task_id: string }[]) =>
        rows.reduce<Record<string, number>>((acc, r) => { acc[r.task_id] = (acc[r.task_id] ?? 0) + 1; return acc; }, {});
      if (!supabase) return tally(loadDemoComments());
      const { data, error } = await supabase.from("task_comments").select("task_id").limit(2000);
      if (error) return {};
      return tally(data as { task_id: string }[]);
    },
    retry: false,
  });
}

export function useCommentMutations() {
  const qc = useQueryClient();
  const invalidate = (taskId: string) => {
    qc.invalidateQueries({ queryKey: ["task_comments", taskId] });
    qc.invalidateQueries({ queryKey: ["task_activity", taskId] });
    qc.invalidateQueries({ queryKey: ["task_comment_counts"] });
  };

  const add = useMutation({
    mutationFn: async ({ taskId, body, clientVisible = false }: { taskId: string; body: string; clientVisible?: boolean }) => {
      if (!supabase) {
        addDemoComment({
          id: demoId(), task_id: taskId, author_id: "demo", body,
          created_at: new Date().toISOString(), author_name: "You",
        });
        return;
      }
      // author_id defaults to auth.uid(); the write policy requires it to match,
      // so there is nothing here a client could forge.
      const { error } = await supabase.from("task_comments").insert(clientVisible ? { task_id: taskId, body, client_visible: true } : { task_id: taskId, body });
      if (error) throw error;
    },
    onSuccess: (_d, v) => invalidate(v.taskId),
  });

  const remove = useMutation({
    mutationFn: async ({ id }: { id: string; taskId: string }) => {
      if (!supabase) { removeDemoComment(id); return; }
      const { error } = await supabase.from("task_comments").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: (_d, v) => invalidate(v.taskId),
  });

  return { add, remove };
}

// ---------------- credential vault (migration 0033) ----------------

/** Salt and verifier for the workspace. Null salt means the vault is unset up. */
export function useVaultMeta() {
  return useQuery<{ salt: string | null; verifier: Sealed | null }>({
    queryKey: ["vault_meta"],
    queryFn: async () => {
      if (!supabase) {
        return {
          salt: localStorage.getItem("madeea-demo-vault-salt"),
          verifier: JSON.parse(localStorage.getItem("madeea-demo-vault-verifier") || "null"),
        };
      }
      const { data, error } = await supabase.from("workspaces").select("vault_salt,vault_verifier").limit(1).maybeSingle();
      if (error || !data) return { salt: null, verifier: null };
      return { salt: data.vault_salt ?? null, verifier: (data.vault_verifier as Sealed) ?? null };
    },
    retry: false,
  });
}

export function useCredentials() {
  return useQuery<Credential[]>({
    queryKey: ["credentials"],
    queryFn: async () => {
      if (!supabase) return JSON.parse(localStorage.getItem("madeea-demo-credentials") || "[]");
      const { data, error } = await supabase
        .from("credentials")
        .select("id,label,url,username,category,notes,secret_ciphertext,secret_nonce,key_version,client_id,rotated_at,created_at")
        .order("label");
      if (error) return []; // migration not applied yet
      return data as Credential[];
    },
    retry: false,
  });
}

export function useCredentialMutations() {
  const qc = useQueryClient();
  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["credentials"] });
    qc.invalidateQueries({ queryKey: ["vault_meta"] });
  };

  /** First-time setup: store the salt and a verifier, never the passphrase. */
  const initVault = useMutation({
    mutationFn: async ({ salt, verifier }: { salt: string; verifier: Sealed }) => {
      if (!supabase) {
        localStorage.setItem("madeea-demo-vault-salt", salt);
        localStorage.setItem("madeea-demo-vault-verifier", JSON.stringify(verifier));
        return;
      }
      const { data: ws } = await supabase.from("workspaces").select("id").limit(1).maybeSingle();
      if (!ws) throw new Error("No workspace.");
      const { error } = await supabase.from("workspaces").update({ vault_salt: salt, vault_verifier: verifier }).eq("id", ws.id);
      if (error) throw error;
    },
    onSettled: invalidate,
  });

  const save = useMutation({
    mutationFn: async (row: Omit<Credential, "id" | "created_at" | "rotated_at">) => {
      if (!supabase) {
        const rows: Credential[] = JSON.parse(localStorage.getItem("madeea-demo-credentials") || "[]");
        rows.push({ ...row, id: demoId(), rotated_at: null, created_at: new Date().toISOString() });
        localStorage.setItem("madeea-demo-credentials", JSON.stringify(rows));
        return;
      }
      const { error } = await supabase.from("credentials").insert(row);
      if (error) throw error;
    },
    onSettled: invalidate,
  });

  const remove = useMutation({
    mutationFn: async (id: string) => {
      if (!supabase) {
        const rows: Credential[] = JSON.parse(localStorage.getItem("madeea-demo-credentials") || "[]");
        localStorage.setItem("madeea-demo-credentials", JSON.stringify(rows.filter((r) => r.id !== id)));
        return;
      }
      const { error } = await supabase.from("credentials").delete().eq("id", id);
      if (error) throw error;
    },
    onSettled: invalidate,
  });

  /** Append-only. The table has no update or delete policy, by design. */
  const logAccess = useMutation({
    mutationFn: async ({ id, action }: { id: string; action: "view" | "copy" | "reveal" }) => {
      if (!supabase) return;
      await supabase.from("credential_access_log").insert({ credential_id: id, action });
    },
  });

  /* Editing a saved login (QA write test WA-06). The password is re-sealed in
     the browser only when a new one is typed, which also marks it rotated. */
  const update = useMutation({
    mutationFn: async ({ id, ...patch }: Partial<Omit<Credential, "id" | "created_at">> & { id: string }) => {
      if (!supabase) {
        const rows: Credential[] = JSON.parse(localStorage.getItem("madeea-demo-credentials") || "[]");
        localStorage.setItem("madeea-demo-credentials", JSON.stringify(rows.map((r) => (r.id === id ? { ...r, ...patch } : r))));
        return;
      }
      const { error } = await supabase.from("credentials").update(patch).eq("id", id);
      if (error) throw error;
    },
    onSettled: invalidate,
  });

  return { initVault, save, update, remove, logAccess };
}

// ---------------- routines (migration 0032) ----------------

export function useRoutines() {
  return useQuery<Routine[]>({
    queryKey: ["routines"],
    queryFn: async () => {
      if (!supabase) return loadDemoRoutines();
      const { data, error } = await supabase
        .from("routines")
        .select("id,name,task_template,rrule,timezone,client_id,assignee_id,is_active,lead_days,last_run_on,created_at")
        .order("created_at", { ascending: false });
      if (error) return []; // migration not applied yet
      return data as Routine[];
    },
    retry: false,
  });
}

export function useRoutineMutations() {
  const qc = useQueryClient();
  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["routines"] });
    qc.invalidateQueries({ queryKey: ["tasks"] });
  };

  const create = useMutation({
    mutationFn: async (input: Omit<Routine, "id" | "created_at" | "last_run_on">) => {
      if (!supabase) {
        // Returned, not just written. The caller materialises the new routine
        // immediately so its first task lands on the board now rather than on
        // the next page load.
        const row: Routine = { ...input, id: demoId(), last_run_on: null, created_at: new Date().toISOString() };
        addDemoRoutine(row);
        return row;
      }
      const { data, error } = await supabase
        .from("routines")
        .insert(input)
        .select("id,name,task_template,rrule,timezone,client_id,assignee_id,is_active,lead_days,last_run_on,created_at")
        .single();
      if (error) throw error;
      return data as Routine;
    },
    onSettled: invalidate,
  });

  const update = useMutation({
    mutationFn: async ({ id, ...patch }: Partial<Routine> & { id: string }) => {
      if (!supabase) { updateDemoRoutine(id, patch); return; }
      const { error } = await supabase.from("routines").update(patch).eq("id", id);
      if (error) throw error;
    },
    onSettled: invalidate,
  });

  const remove = useMutation({
    mutationFn: async (id: string) => {
      if (!supabase) { removeDemoRoutine(id); return; }
      const { error } = await supabase.from("routines").delete().eq("id", id);
      if (error) throw error;
    },
    onSettled: invalidate,
  });

  /**
   * Turn everything due into real tasks.
   *
   * There is no job runner in this stack, the plan assumes Inngest and we do
   * not have it, so this is called when the Routines page opens. That is
   * enough here for one reason: attendance gating means an EA opens this app
   * every working morning, so "when someone opens it" and "daily" are the same
   * event in practice.
   *
   * Safe to call as often as you like. Live, a unique index on
   * (routine_id, occurrence_date) makes a second attempt a no-op; demo mirrors
   * that with a claimed-runs list. Neither relies on this being called once.
   */
  const materialize = useMutation({
    mutationFn: async (routines: Routine[]) => {
      const today = new Date();
      const created: string[] = [];

      for (const r of routines) {
        if (!r.is_active) continue;
        // Look ahead by the lead time: a routine with 2 lead days should have
        // created Friday's task on Wednesday.
        const horizon = new Date(today);
        horizon.setDate(horizon.getDate() + Math.max(0, r.lead_days));

        for (const occ of nextOccurrences(r.rrule, today, 8)) {
          if (occ > isoDate(horizon)) break;
          if (!supabase) {
            if (!claimDemoRun(r.id, occ)) continue;
            addDemoTask({
              id: `local-${Date.now()}-${Math.random().toString(36).slice(2)}`,
              title: r.task_template.title || r.name,
              client_name: seed.CLIENTS.find((c) => c.id === r.client_id)?.name ?? "Unassigned",
              due_label: "", due_at: occ,
              priority: r.task_template.priority ?? "normal",
              status: "todo", subtasks: [], recurrence: "none", depends_on: null,
              client_id: r.client_id, assignee_id: r.assignee_id,
              blocked: false, blocker_note: null, notes: r.task_template.notes ?? null,
              progress: [], attachments: [], completed_at: null,
            });
            created.push(occ);
            continue;
          }
          const { data, error } = await supabase.rpc("materialize_routine_occurrence", {
            p_routine_id: r.id,
            p_occurrence: occ,
          });
          if (error) throw error;
          if (data) created.push(occ);
        }
      }
      return created.length;
    },
    onSettled: invalidate,
  });

  return { create, update, remove, materialize };
}

// ---------------- files + saved (migration 0031) ----------------

export function useFiles() {
  return useQuery<WorkspaceFile[]>({
    queryKey: ["files"],
    queryFn: async () => {
      if (!supabase) return loadDemoFiles();
      const { data, error } = await supabase
        .from("files")
        .select("id,folder_id,client_id,task_id,name,mime_type,size_bytes,storage_key,uploaded_by,scope,created_at")
        .order("created_at", { ascending: false })
        .limit(500);
      if (error) return []; // migration not applied yet
      return data as WorkspaceFile[];
    },
    retry: false,
  });
}

export function useFileMutations() {
  const qc = useQueryClient();
  const invalidate = () => qc.invalidateQueries({ queryKey: ["files"] });

  const upload = useMutation({
    mutationFn: async ({ file, clientId, scope = "team", sopId }: {
      file: File;
      clientId?: string | null;
      /** Attach to an SOP (0100). Sent only when given, so uploads elsewhere
          keep working before that migration is run. */
      sopId?: string | null;
      /** Which shelf it lands on. Team unless asked, because the shared KB is
          the one a covering EA can find. */
      scope?: KbScope;
    }) => {
      if (!supabase) {
        addDemoFile(
          {
            id: demoId(), folder_id: null, client_id: clientId ?? null, task_id: null,
            name: file.name, mime_type: file.type || null, size_bytes: file.size,
            storage_key: "", uploaded_by: "demo", scope, created_at: new Date().toISOString(),
          },
          URL.createObjectURL(file),
        );
        return;
      }
      /* Path carries the original name so a download does not arrive called
         "8f3a-2b1c". Prefixed with a timestamp because two people uploading
         "invoice.pdf" must not overwrite each other.

         FOLDERED BY UPLOADER, and that part is load-bearing rather than tidy.
         0067's storage insert policy is
         (storage.foldername(name))[1] = auth.uid()::text — the one rule that
         cannot consult the files row, because at upload time the row does not
         exist yet. A flat key is refused by the bucket now.

         The folder does NOT decide the shelf: a team file and a personal one
         both live under their uploader. Which shelf it is on is the row's
         business, and the row is what read access is decided by. */
      const { data: u } = await getSessionUser();
      const uid = u.user?.id;
      if (!uid) throw new Error("Sign in again before uploading.");
      const safe = file.name.replace(/[^\w.\-]+/g, "_");
      const key = `${uid}/${Date.now()}-${safe}`;
      const up = await supabase.storage.from("workspace-files").upload(key, file, {
        contentType: file.type || "application/octet-stream",
        upsert: false,
      });
      if (up.error) throw up.error;
      const { error } = await supabase.from("files").insert({
        name: file.name, mime_type: file.type || null, size_bytes: file.size,
        storage_key: key, client_id: clientId ?? null, scope,
        ...(sopId ? { sop_id: sopId } : {}),
      });
      if (error) throw error;
    },
    onSettled: invalidate,
  });

  const remove = useMutation({
    mutationFn: async (f: WorkspaceFile) => {
      if (!supabase) { removeDemoFile(f.id); return; }
      // Object first: a failure here leaves the row pointing at it for a retry,
      // where the reverse orphans the object with nothing referencing it.
      if (f.storage_key) await supabase.storage.from("workspace-files").remove([f.storage_key]);
      const { error } = await supabase.from("files").delete().eq("id", f.id);
      if (error) throw error;
    },
    onSettled: invalidate,
  });

  return { upload, remove };
}

/** Files attached to one SOP (19 Oct team meeting; 0100). Its own query so the
    main file list doesn't depend on that migration having run. */
export function useSopFiles(sopId: string | null) {
  return useQuery<WorkspaceFile[]>({
    queryKey: ["files", "sop", sopId],
    enabled: Boolean(sopId),
    queryFn: async () => {
      if (!supabase || !sopId) return [];
      const { data, error } = await supabase
        .from("files")
        .select("id,folder_id,client_id,task_id,name,mime_type,size_bytes,storage_key,uploaded_by,scope,created_at")
        .eq("sop_id", sopId)
        .order("created_at", { ascending: true });
      if (error) return []; // 0100 not applied yet
      return data as WorkspaceFile[];
    },
    retry: false,
  });
}

/** A signed URL to download. Private bucket, so links expire. */
export async function fileUrl(f: WorkspaceFile): Promise<string | null> {
  if (!supabase) return f.local_url ?? null;
  const { data, error } = await supabase.storage.from("workspace-files").createSignedUrl(f.storage_key, 3600);
  return error ? null : data.signedUrl;
}

export function useSaved() {
  return useQuery<SavedItem[]>({
    queryKey: ["saved_items"],
    queryFn: async () => {
      if (!supabase) return loadDemoSaved();
      const { data, error } = await supabase
        .from("saved_items")
        .select("id,kind,target_id,label,created_at")
        .order("created_at", { ascending: false })
        .limit(200);
      if (error) return [];
      return data as SavedItem[];
    },
    retry: false,
  });
}

export function useSavedMutations() {
  const qc = useQueryClient();
  const invalidate = () => qc.invalidateQueries({ queryKey: ["saved_items"] });

  const toggle = useMutation({
    mutationFn: async ({ kind, targetId, label, saved }: { kind: SavedItem["kind"]; targetId: string; label?: string; saved: boolean }) => {
      if (!supabase) {
        if (saved) removeDemoSaved(kind, targetId);
        else addDemoSaved({ id: demoId(), kind, target_id: targetId, label: label ?? null, created_at: new Date().toISOString() });
        return;
      }
      if (saved) {
        const { error } = await supabase.from("saved_items").delete().eq("kind", kind).eq("target_id", targetId);
        if (error) throw error;
        return;
      }
      const { error } = await supabase.from("saved_items").insert({ kind, target_id: targetId, label: label ?? null });
      if (error) throw error;
    },
    onSettled: invalidate,
  });

  return { toggle };
}

// ---------------- SOP recordings (migration 0028) ----------------

/**
 * Recordings, newest first. Yours only, the RLS policy says so and so does the
 * product decision behind it: a recording of an EA working shows their inbox
 * and other clients' names, and they will only record honestly if it is not
 * being watched. The SOP written from it is the shareable artifact.
 */
export function useRecordings() {
  return useQuery<Recording[]>({
    queryKey: ["recordings"],
    queryFn: async () => {
      if (!supabase) return loadDemoRecordings();
      const { data, error } = await supabase
        .from("recordings")
        .select("id,title,storage_path,duration_seconds,has_audio,sop_id,created_at,expires_at")
        .order("created_at", { ascending: false })
        .limit(100);
      if (error) return []; // migration not applied yet
      return data as Recording[];
    },
    retry: false,
  });
}

export function useRecordingMutations() {
  const qc = useQueryClient();
  const invalidate = () => qc.invalidateQueries({ queryKey: ["recordings"] });

  const save = useMutation({
    mutationFn: async (input: { title: string; blob: Blob; durationSeconds: number; hasAudio: boolean }) => {
      if (!supabase) {
        /* Demo mode keeps the blob in memory for this session only. Writing a
           multi-megabyte video into localStorage would blow the ~5MB quota on
           the first recording and take every other demo store down with it. */
        addDemoRecording({
          id: demoId(),
          title: input.title,
          storage_path: null,
          duration_seconds: input.durationSeconds,
          has_audio: input.hasAudio,
          sop_id: null,
          created_at: new Date().toISOString(),
          expires_at: new Date(Date.now() + 30 * 864e5).toISOString(),
          local_url: URL.createObjectURL(input.blob),
        });
        return;
      }
      const { data: auth } = await getSessionUser();
      const uid = auth.user?.id;
      if (!uid) throw new Error("Not signed in.");
      // Namespaced by user id because the storage policy checks the first path
      // segment. See 0028.
      const path = `${uid}/${Date.now()}.webm`;
      const up = await supabase.storage.from("sop-recordings").upload(path, input.blob, {
        contentType: "video/webm",
        upsert: false,
      });
      if (up.error) throw up.error;
      const { error } = await supabase.from("recordings").insert({
        title: input.title,
        storage_path: path,
        duration_seconds: input.durationSeconds,
        has_audio: input.hasAudio,
      });
      if (error) throw error;
    },
    onSettled: invalidate,
  });

  const remove = useMutation({
    mutationFn: async (r: Recording) => {
      if (!supabase) { removeDemoRecording(r.id); return; }
      // File first: if this fails the row keeps its path and a retry can still
      // find the object. Blanking the row first orphans the file forever.
      if (r.storage_path) await supabase.storage.from("sop-recordings").remove([r.storage_path]);
      const { error } = await supabase.from("recordings").delete().eq("id", r.id);
      if (error) throw error;
    },
    onSettled: invalidate,
  });

  return { save, remove };
}

/**
 * A time-limited URL for playback. The bucket is private, so there is no
 * permanent link to hand out, which is the point: a share is a decision with
 * an expiry, not a URL that outlives the reason it was sent.
 */
export async function recordingUrl(r: Recording): Promise<string | null> {
  if (!supabase) return r.local_url ?? null;
  if (!r.storage_path) return null; // purged at 30 days
  const { data, error } = await supabase.storage.from("sop-recordings").createSignedUrl(r.storage_path, 3600);
  return error ? null : data.signedUrl;
}

// ---------------- time tracking (migration 0027) ----------------

/* Both moved to lib/workday.ts, where a test can import them without dragging
   in Supabase and React Query. Re-exported because pages import them from here,
   and because which module they live in is not the interesting part. */
import { workDate, localDayRange } from "@/lib/workday";
import { emitAlert } from "@/lib/alerts";
export { workDate, localDayRange };

/** Seconds on an entry; counts up live while it is still running. */
export function entrySeconds(e: TimeEntry, now: number = Date.now()): number {
  const start = new Date(e.started_at).getTime();
  const end = e.ended_at ? new Date(e.ended_at).getTime() : now;
  return Math.max(0, Math.round((end - start) / 1000));
}

/**
 * Time entries. Yours, or everyone's for an admin, the RLS policy decides, so
 * the same query serves the EA's timesheet and HR's payroll view without the
 * client choosing which rows it is allowed to ask for.
 */
export function useTimeEntries() {
  return useQuery<TimeEntry[]>({
    queryKey: ["time_entries"],
    queryFn: async () => {
      if (!supabase) return loadDemoTime();
      const { data, error } = await supabase
        .from("time_entries")
        /* paused, focus and eod_skipped_reason were missing (QA write test
           WA-02, 23 Nov 2026). Without `paused` a break read as "clocked out",
           so Pause seemed to do nothing and the next clicks ended the shift;
           without `focus` the day's focus was asked for on every clock-in. */
        .select("id,owner_id,task_id,client_id,started_at,ended_at,note,early_reason,work_date,focus,eod_skipped_reason,paused,tasks(title),clients(name)")
        .order("started_at", { ascending: false })
        .limit(500);
      /* THROW, do not return an empty list.
         This swallowed the error and returned [], which reports "there is no
         session" when the truth is "we could not find out". TanStack Query
         retains the last good data when a query throws, so a transient failure
         now leaves the timesheet as it was instead of blanking it.
         That distinction stopped screen capture. refetchOnWindowFocus is on by
         default, so returning to the tab refetched this query; one failed
         refetch produced an empty array, the monitoring provider saw no running
         session, and it tore down the recording mid-shift. "I do not know"
         must never be rendered as "nothing is running". */
      if (error) throw error;
      return (data as unknown as (TimeEntry & {
        tasks: { title: string } | null;
        clients: { name: string } | null;
      })[]).map((r) => ({
        ...r,
        task_title: r.tasks?.title ?? null,
        client_name: r.clients?.name ?? null,
      }));
    },
    /* Retried, because the previous `false` meant a single dropped request was
       immediately final. The session query is the one thing screen capture
       hangs off, so it should try again before anything concludes the shift is
       over. */
    retry: 2,
    /* Keeps the last good list on screen while a refetch is in flight, so the
       running session never momentarily disappears between renders. */
    placeholderData: (prev: TimeEntry[] | undefined) => prev,
  });
}

/**
 * Tell the clients this EA leads that their day has started.
 *
 * ── WHY AN EVENT AND NOT A MESSAGE ───────────────────────────────────────
 * This does not know, and must not know, where the notice ends up. The webhook
 * base and key are server env vars; in the bundle they would be public, and any
 * page on the internet could post into the team's chat. So the browser says
 * what happened and alert_routes decides the destination (lib/alerts, 0036).
 * Sending it to Slack instead of Teams is then an n8n node, not a deploy.
 *
 * ── "THEIR EA" IS lead_ea_id ─────────────────────────────────────────────
 * The accountable EA for a client, from 0015, already used to count clients per
 * member. Not time_entries.client_id: the header clock is one tap by design and
 * passes no client at all, so keying off it would notify nobody on most of the
 * clock-ins people actually make.
 *
 * ── ONCE A DAY, ENFORCED BY THE DATABASE ─────────────────────────────────
 * The subject is the EA and the working day, so the unique index on
 * (workspace, event, subject) collapses every clock-in that day into one
 * notice. Coming back from lunch does not tell a client their assistant has
 * started work for a second time. That guarantee is in the index, not in a
 * flag somebody could forget to check.
 *
 * ── IT CANNOT BREAK CLOCKING IN ──────────────────────────────────────────
 * Every failure is swallowed. An EA whose shift will not start because a
 * notification failed is a far worse outcome than a client who was not told,
 * and the failure is already recorded server-side in alert_deliveries, which is
 * where somebody would look for it.
 */
async function announceTimeIn(day: string): Promise<void> {
  if (!supabase) return;
  try {
    const { data: u } = await getSessionUser();
    const uid = u.user?.id;
    if (!uid) return;

    /* Cheap guard against re-querying on every clock-in of the same day. The
       permanent dedupe is the server's; this only saves the round trips. */
    const key = `${uid}:${day}`;
    if (announced.has(key)) return;
    announced.add(key);

    const { data: mine } = await supabase
      .from("clients")
      .select("id,name,email,preferred_channel")
      .eq("lead_ea_id", uid);
    // Nobody to tell. Not an error, and not worth a delivery row.
    if (!mine?.length) return;

    /* The name from the profile, not from user_metadata. 0062 is the whole
       argument: metadata can be blank or stale, and this one is read by a
       customer rather than by a colleague who would shrug at the wrong
       spelling. */
    const { data: profile } = await supabase
      .from("profiles").select("full_name").eq("id", uid).maybeSingle();

    void emitAlert("ea_timed_in", key, {
      ea_user_id: uid,
      ea_name: profile?.full_name ?? null,
      work_date: day,
      started_at: new Date().toISOString(),
      clients: mine,
    });
  } catch {
    /* Deliberately silent. See the note above: this must never be the reason
       somebody cannot start their shift. */
  }
}

/** Emitted subjects this browser session has already handled. */
const announced = new Set<string>();

/* A clock save gives up after 15 seconds instead of hanging. A dropped
   connection left Clock out greyed out with the shift still running and no word
   about it (QA short check S-01, 23 Nov 2026); now it fails, says so, and the
   button works again. */
const CLOCK_TIMEOUT_MS = 15_000;
function clockError(error: { name?: string; message?: string; code?: string } | null): Error | null {
  if (!error) return null;
  const aborted = error.name === "AbortError" || error.name === "TimeoutError" || /abort|timed out|timeout|failed to fetch|network|connection/i.test(error.message ?? "") || error.code === "20";
  return new Error(aborted
    ? "The connection dropped before that saved. Check your internet and try again."
    : error.message || "That didn't save. Try again.");
}

export function useTimeMutations() {
  const qc = useQueryClient();
  const invalidate = () => qc.invalidateQueries({ queryKey: ["time_entries"] });

  const start = useMutation({
    mutationFn: async (input: {
      task_id?: string | null;
      client_id?: string | null;
      note?: string | null;
      /* What the day is for. The clock-in gate collects it (lib/clockGates) and
         it is asked once per work_date, so the second session of a day carries
         the same answer forward rather than asking again. */
      focus?: string | null;
    }) => {
      const row = {
        task_id: input.task_id ?? null,
        client_id: input.client_id ?? null,
        note: input.note ?? null,
        focus: input.focus?.trim() || null,
        started_at: new Date().toISOString(),
        work_date: workDate(),
      };
      if (!supabase) {
        // Mirror the database's one-open-timer rule, or two tabs in demo would
        // leave two running clocks and a day that adds up to more than it was.
        const open = loadDemoTime().find((e) => !e.ended_at);
        if (open) updateDemoTime(open.id, { ended_at: new Date().toISOString() });
        addDemoTime({ id: demoId(), owner_id: "demo", ended_at: null, ...row });
        return;
      }
      const { error } = await supabase.from("time_entries").insert(row).abortSignal(AbortSignal.timeout(CLOCK_TIMEOUT_MS));
      const err = clockError(error); if (err) throw err;
      // Not awaited: telling the client the day started must never hold the
      // clock-in itself (QA short check S-01). It catches its own errors.
      void announceTimeIn(row.work_date);
    },
    onSettled: invalidate,
  });

  const stop = useMutation({
    /* Takes a reason, because clocking out early is the moment to ask. Asking
       later means asking someone to reconstruct a Tuesday, and asking through a
       dropdown of guessed options collects nothing worth reading. */
    mutationFn: async (
      input: string | { id: string; early_reason?: string | null; eod_skipped_reason?: string | null },
    ) => {
      const { id, early_reason, eod_skipped_reason } =
        typeof input === "string" ? { id: input, early_reason: null, eod_skipped_reason: null } : input;
      const ended_at = new Date().toISOString();
      /* eod_skipped_reason is written only when the EOD gate was stepped past,
         and it is never defaulted to a string: null is what "the report was
         filed" looks like, and a row that says "not given" for every normal
         shift would make the exception impossible to find. */
      const patch = {
        ended_at,
        ...(early_reason?.trim() ? { early_reason: early_reason.trim() } : {}),
        ...(eod_skipped_reason?.trim() ? { eod_skipped_reason: eod_skipped_reason.trim() } : {}),
      };
      if (!supabase) { updateDemoTime(id, patch); return; }
      const { error } = await supabase.from("time_entries").update(patch).eq("id", id).abortSignal(AbortSignal.timeout(CLOCK_TIMEOUT_MS));
      const err = clockError(error); if (err) throw err;
    },
    onSettled: invalidate,
  });

  /* Admin-only since 0041. An EA deleting a short day was the easiest way to
     fake a timesheet and it left no trace, because the row stopped existing.
     RLS refuses it now; the UI hides the control rather than offering a button
     that silently does nothing. */
  const remove = useMutation({
    mutationFn: async (id: string) => {
      if (!supabase) { removeDemoTime(id); return; }
      const { error } = await supabase.from("time_entries").delete().eq("id", id);
      if (error) throw error;
    },
    onSettled: invalidate,
  });

  /* Pause (19 Oct 2026, 0088): the running session ends, marked paused. Paused
     time is in no session, so it never counts toward attendance or payroll,
     and screen capture stops with the session. Resume is a fresh `start`. */
  const pause = useMutation({
    mutationFn: async (id: string) => {
      const patch = { ended_at: new Date().toISOString(), paused: true };
      if (!supabase) { updateDemoTime(id, patch); return; }
      const { error } = await supabase.from("time_entries").update(patch).eq("id", id).abortSignal(AbortSignal.timeout(CLOCK_TIMEOUT_MS));
      const err = clockError(error); if (err) throw err;
    },
    onSettled: invalidate,
  });

  /* Clocking out while paused: the paused session is already finished, so the
     only change is `paused` off, plus the clock-out notes. 0088's guard allows
     exactly that and nothing about the hours. */
  const finishPaused = useMutation({
    mutationFn: async (input: { id: string; early_reason?: string | null; eod_skipped_reason?: string | null }) => {
      const patch = {
        paused: false,
        ...(input.early_reason?.trim() ? { early_reason: input.early_reason.trim() } : {}),
        ...(input.eod_skipped_reason?.trim() ? { eod_skipped_reason: input.eod_skipped_reason.trim() } : {}),
      };
      if (!supabase) { updateDemoTime(input.id, patch); return; }
      const { error } = await supabase.from("time_entries").update(patch).eq("id", input.id).abortSignal(AbortSignal.timeout(CLOCK_TIMEOUT_MS));
      const err = clockError(error); if (err) throw err;
    },
    onSettled: invalidate,
  });

  return { start, stop, remove, pause, finishPaused };
}

/** Submit (or correct) today's report. Upserts on person + date. */
export function useSubmitEod() {
  const qc = useQueryClient();
  return useMutation({
    /* ai: how much of the board's prefilled draft was kept and how much was
       removed or reworded, for PostHog's eod_report_submitted (0094). */
    mutationFn: async ({ ai, ...report }: Omit<EodReport, "id" | "owner_id"> & { ai?: { count: number; edited: number } }) => {
      if (!supabase) {
        saveDemoEod({ ...report, id: demoId(), owner_id: "demo" } as EodReport);
        return;
      }
      // owner_id defaults to auth.uid(), and a BEFORE trigger (migration 0019)
      // overwrites person_name with the owner's profile name. So the value sent
      // here is only a fallback: two devices on the same account, or a stale
      // cached name, can no longer file under a second identity.
      const q = supabase.from("eod_reports").upsert(
        {
          person_name: report.person,
          report_date: report.report_date,
          done: report.done,
          blockers: report.blockers,
          plans: report.plans,
          notes: report.notes ?? null,
        },
        /* Matches the unique index from 0060. workspace_id is not sent — it
           defaults to my_workspace() — but it belongs in the conflict target,
           or the upsert compares against a key the database no longer has. */
        { onConflict: "workspace_id,person_name,report_date" },
      );
      const { error } = await (ai ? q.setHeader(PH_HINT, JSON.stringify({ ai_items_count: ai.count, ai_items_edited: ai.edited })) : q);
      if (error) throw error;
      /* Rowena and Reichelle asked for each EOD in their email too (19 Oct).
         The route decides where it goes and is off until an admin connects it.
         One per person per day: the subject is the person and the date, so a
         correction later that day doesn't send a second email. */
      void emitAlert("eod_submitted", `${report.person}:${report.report_date}`, {
        person: report.person,
        report_date: report.report_date,
        done: report.done,
        blockers: report.blockers,
        plans: report.plans,
        notes: report.notes ?? null,
      });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["eod_reports"] }),
  });
}

/**
 * Delete a report. RLS decides who may: you can remove your own, and an admin
 * can remove any. Including the imported July rows, which have no owner.
 */
export function useDeleteEod() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      if (!supabase) {
        removeDemoEod(id);
        return;
      }
      /* A delete the policy refuses isn't an error to Postgres, it just matches
         nothing. Without asking for the rows back, a refused delete looked like
         it worked and the report quietly reappeared. 0090: only today's report
         can be deleted, your own or (as an admin) anyone's. */
      const { data, error } = await supabase.from("eod_reports").delete().eq("id", id).select("id");
      if (error) throw error;
      if (!data?.length) throw new Error("permission: past reports can't be deleted");
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["eod_reports"] }),
  });
}

/** Reassignment history. Feeds the client activity timeline. */
export function useTaskEvents() {
  return useQuery<TaskEvent[]>({
    queryKey: ["task_events"],
    queryFn: async () => {
      if (!supabase) return loadDemoTaskEvents();
      const { data, error } = await supabase
        .from("task_events")
        .select("id,task_id,actor_id,from_user_id,to_user_id,created_at")
        .order("created_at", { ascending: false })
        .limit(200);
      if (error) return loadDemoTaskEvents(); // table not migrated yet
      return data as TaskEvent[];
    },
    retry: false,
  });
}

// ---------------- Made Ready Academy (migration 0034) ----------------
//
// Live mode reads the course from Postgres and grades through an RPC. Demo mode
// reads the same outline from src/data/academySeed.ts and grades locally, since
// there is no server to hide the answer key behind.

export function useAcademyCourse() {
  return useQuery<{ modules: AcademyModule[]; lessons: AcademyLesson[]; questions: AcademyQuestion[] }>({
    queryKey: ["academy-course"],
    staleTime: 60_000,
    queryFn: async () => {
      if (!supabase) return { modules: academy.MODULES, lessons: academy.LESSONS, questions: academy.QUESTIONS };
      const [m, l, q] = await Promise.all([
        supabase.from("academy_modules").select("id,day,title,summary,pass_pct,is_published,position").order("position"),
        supabase.from("academy_lessons").select("id,module_id,title,kind,body,video_url,minutes,position").order("position"),
        // No answer column exists to select. That is the design, not an omission.
        supabase.from("academy_questions").select("id,module_id,prompt,choices,explanation,position").order("position"),
      ]);
      // Migration not applied yet: fall back to the outline so the page explains
      // itself rather than rendering an empty screen.
      if (m.error) return { modules: academy.MODULES, lessons: academy.LESSONS, questions: academy.QUESTIONS };
      return {
        modules: (m.data ?? []) as AcademyModule[],
        lessons: (l.data ?? []) as AcademyLesson[],
        questions: (q.data ?? []) as AcademyQuestion[],
      };
    },
    retry: false,
  });
}

/** Lesson ids the signed-in user has finished. */
export function useAcademyProgress() {
  return useQuery<string[]>({
    queryKey: ["academy-progress"],
    queryFn: async () => {
      if (!supabase) return loadDemoProgress();
      const { data, error } = await supabase.from("academy_progress").select("lesson_id");
      if (error) return [];
      return (data ?? []).map((r) => r.lesson_id as string);
    },
    retry: false,
  });
}

export function useAcademyAttempts() {
  return useQuery<AcademyAttempt[]>({
    queryKey: ["academy-attempts"],
    queryFn: async () => {
      if (!supabase) return loadDemoAttempts();
      const { data: auth } = await getSessionUser();
      const uid = auth.user?.id;
      if (!uid) return [];
      const { data, error } = await supabase
        .from("academy_attempts").select("id,user_id,module_id,score,passed,created_at")
        .eq("user_id", uid).order("created_at", { ascending: false });
      if (error) return [];
      return data as AcademyAttempt[];
    },
    retry: false,
  });
}

/** R-5.2.3. Admin only; see the note on the academy_status view. */
export function useAcademyRoster(enabled: boolean) {
  return useQuery<AcademyStatus[]>({
    queryKey: ["academy-roster"],
    enabled,
    queryFn: async () => {
      if (!supabase) {
        // Demo: the signed-in user is the only one with real attempts, so the
        // others are shown as not started rather than invented as complete.
        const passed = new Set(loadDemoAttempts().filter((a) => a.passed).map((a) => a.module_id));
        const total = academy.MODULES.filter((m) => m.is_published).length;
        const practicals = academy.LESSONS.filter((l) => l.kind === "practical").length;
        const practicalsPassed = loadDemoSubmissions().filter((x) => x.status === "passed").length;
        return demoMembers().map((m) => ({
          user_id: m.user_id,
          modules_total: total,
          modules_passed: m.is_me ? passed.size : 0,
          last_passed_at: m.is_me ? (loadDemoAttempts().find((a) => a.passed)?.created_at ?? null) : null,
          practicals_total: practicals,
          practicals_passed: m.is_me ? practicalsPassed : 0,
        }));
      }
      const { data, error } = await supabase.from("academy_status").select("*");
      if (error) return [];
      return data as AcademyStatus[];
    },
    retry: false,
  });
}

/**
 * Practical assessments (0095). "mine" is the signed-in learner's own work;
 * "team" is everyone's, for the admin review queue (RLS returns only your own
 * rows to anyone who isn't an admin).
 */
export function useAcademySubmissions(scope: "mine" | "team", enabled = true) {
  return useQuery<AcademySubmission[]>({
    queryKey: ["academy-submissions", scope],
    enabled,
    queryFn: async () => {
      if (!supabase) return loadDemoSubmissions();
      let q = supabase.from("academy_submissions")
        .select("id,user_id,lesson_id,body,status,feedback,reviewed_by,reviewed_at,submitted_at")
        .order("submitted_at", { ascending: true });
      if (scope === "mine") {
        const { data: auth } = await getSessionUser();
        if (!auth.user) return [];
        q = q.eq("user_id", auth.user.id);
      }
      const { data, error } = await q;
      if (error) return []; // 0095 not run yet
      return data as AcademySubmission[];
    },
    retry: false,
  });
}

/** "Resources Included" from the course outline, with links as they are added. */
export function useAcademyResources() {
  return useQuery<AcademyResource[]>({
    queryKey: ["academy-resources"],
    staleTime: 60_000,
    queryFn: async () => {
      if (!supabase) {
        const links = loadDemoResourceLinks();
        return academy.RESOURCES.map((title, i) => ({ id: `ar-${i + 1}`, title, url: links[`ar-${i + 1}`] ?? null, position: i + 1 }));
      }
      const { data, error } = await supabase.from("academy_resources").select("id,title,url,position").order("position");
      if (error) return [];
      return data as AcademyResource[];
    },
    retry: false,
  });
}

/**
 * Marking guides for the practicals (0096), keyed by lesson id. Admins only:
 * RLS returns nothing to anyone else, and the guides are not in the bundle, so
 * demo mode has none.
 */
export function useAcademyTrainerNotes(enabled: boolean) {
  return useQuery<Record<string, string>>({
    queryKey: ["academy-trainer-notes"],
    enabled,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      if (!supabase) return {};
      const { data, error } = await supabase.from("academy_trainer_notes").select("lesson_id,notes");
      if (error) return {};
      return Object.fromEntries((data ?? []).map((r) => [r.lesson_id as string, r.notes as string]));
    },
    retry: false,
  });
}

export interface ReadyRow {
  user_id: string;
  modules_passed: number;
  modules_total: number;
  practicals_passed: number;
  practicals_total: number;
  made_ready: boolean;
  /** 0097. Missing until it runs. */
  due_date?: string | null;
  approved_at?: string | null;
}

/**
 * Who has finished the Made Ready Academy, for the Lead EA picker (0096).
 * Managers can't read other people's attempts, so this goes through a function
 * that returns counts and a yes/no only. Null when it can't be told (0096 not
 * run, or not a manager), and then the picker simply shows no warning.
 */
export function useReadyRoster(enabled: boolean) {
  return useQuery<ReadyRow[] | null>({
    queryKey: ["academy-ready-roster"],
    enabled,
    staleTime: 60_000,
    queryFn: async () => {
      if (!supabase) {
        const passed = new Set(loadDemoAttempts().filter((a) => a.passed).map((a) => a.module_id)).size;
        const modules = academy.MODULES.length;
        const practicals = academy.LESSONS.filter((l) => l.kind === "practical").length;
        const practicalsPassed = loadDemoSubmissions().filter((x) => x.status === "passed").length;
        return demoMembers().map((m) => {
          const mp = m.is_me ? passed : 0, pp = m.is_me ? practicalsPassed : 0;
          const plan = loadDemoPlans().find((p) => p.user_id === m.user_id);
          return { user_id: m.user_id, modules_passed: mp, modules_total: modules, practicals_passed: pp, practicals_total: practicals,
            made_ready: mp >= modules && pp >= practicals, due_date: plan?.due_date ?? null, approved_at: plan?.approved_at ?? null };
        });
      }
      const { data, error } = await supabase.rpc("academy_ready_roster");
      if (error || !data || (data as ReadyRow[]).length === 0) return null;
      return data as ReadyRow[];
    },
    retry: false,
  });
}

/**
 * Training plans (0097): due dates and approval for client work. RLS returns
 * your own row, or everyone's in the workspace to an admin. Empty until 0097 runs.
 */
export function useAcademyPlans() {
  return useQuery<AcademyPlan[]>({
    queryKey: ["academy-plans"],
    queryFn: async () => {
      if (!supabase) return loadDemoPlans();
      const { data, error } = await supabase.from("academy_plan")
        .select("user_id,due_date,approved_by,approved_at,approval_note");
      if (error) return [];
      return data as AcademyPlan[];
    },
    retry: false,
  });
}

export function useAcademyMutations() {
  const qc = useQueryClient();

  const setLessonDone = useMutation({
    mutationFn: async ({ lessonId, done }: { lessonId: string; done: boolean }) => {
      if (!supabase) { setDemoProgress(lessonId, done); return; }
      if (done) {
        const { data: auth } = await getSessionUser();
        // upsert, so re-marking a finished lesson is a no-op rather than a
        // duplicate-key error the user would see as a failure.
        const { error } = await supabase
          .from("academy_progress")
          .upsert({ lesson_id: lessonId, user_id: auth.user?.id }, { onConflict: "user_id,lesson_id" });
        if (error) throw error;
      } else {
        const { error } = await supabase.from("academy_progress").delete().eq("lesson_id", lessonId);
        if (error) throw error;
      }
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["academy-progress"] }),
  });

  const grade = useMutation({
    mutationFn: async ({ moduleId, answers }: { moduleId: string; answers: Record<string, number> }): Promise<GradeResult> => {
      if (!supabase) {
        const qs = academy.QUESTIONS.filter((q) => q.module_id === moduleId);
        const mod = academy.MODULES.find((m) => m.id === moduleId);
        const passPct = mod?.pass_pct ?? 80;
        const questions: GradeResult["questions"] = {};
        let correct = 0;
        for (const q of qs) {
          const ok = academy.demoKey(q.id) === answers[q.id];
          if (ok) correct++;
          questions[q.id] = { correct: ok, explanation: q.explanation };
        }
        const score = qs.length ? Math.floor((correct / qs.length) * 100) : 0;
        const passed = score >= passPct;
        addDemoAttempt({
          id: demoId(), user_id: DEMO_ME, module_id: moduleId,
          score, passed, created_at: new Date().toISOString(),
        });
        return { score, passed, correct, total: qs.length, pass_pct: passPct, questions };
      }
      // Live: the browser never sees the key, and never writes the attempt.
      const { data, error } = await supabase.rpc("grade_academy_attempt", {
        p_module_id: moduleId,
        p_answers: answers,
      });
      if (error) throw error;
      return data as GradeResult;
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["academy-attempts"] });
      qc.invalidateQueries({ queryKey: ["academy-roster"] });
    },
  });

  /** Hand in (or hand in again) a practical. Also marks the lesson done, so the quiz can open while it waits for review. */
  const submitPractical = useMutation({
    mutationFn: async ({ lessonId, body, existing }: { lessonId: string; body: string; existing?: AcademySubmission }) => {
      if (!supabase) {
        saveDemoSubmission({
          id: existing?.id ?? demoId(), user_id: DEMO_ME, lesson_id: lessonId, body,
          status: "submitted", feedback: existing?.feedback ?? null, reviewed_by: null, reviewed_at: null,
          submitted_at: new Date().toISOString(),
        });
        setDemoProgress(lessonId, true);
        return;
      }
      const { data: auth } = await getSessionUser();
      // The database forces status back to 'submitted' whatever is sent.
      const { error } = existing
        ? await supabase.from("academy_submissions").update({ body }).eq("id", existing.id)
        : await supabase.from("academy_submissions").insert({ lesson_id: lessonId, body, user_id: auth.user?.id });
      if (error) throw error;
      await supabase.from("academy_progress")
        .upsert({ lesson_id: lessonId, user_id: auth.user?.id }, { onConflict: "user_id,lesson_id" });
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["academy-submissions"] });
      qc.invalidateQueries({ queryKey: ["academy-progress"] });
    },
  });

  /** An admin's verdict on someone else's practical. */
  const reviewPractical = useMutation({
    mutationFn: async ({ submission, status, feedback }: { submission: AcademySubmission; status: Exclude<SubmissionStatus, "submitted">; feedback: string }) => {
      const fb = feedback.trim() || null;
      if (!supabase) {
        saveDemoSubmission({ ...submission, status, feedback: fb, reviewed_by: DEMO_ME, reviewed_at: new Date().toISOString() });
        return;
      }
      const { data, error } = await supabase.from("academy_submissions")
        .update({ status, feedback: fb }).eq("id", submission.id).select("status").single();
      if (error) throw error;
      // The trigger quietly keeps 'submitted' when an admin reviews their own work.
      if (data?.status !== status) throw new Error("Your own work has to be reviewed by another admin.");
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["academy-submissions"] });
      qc.invalidateQueries({ queryKey: ["academy-roster"] });
      qc.invalidateQueries({ queryKey: ["academy-ready-roster"] });
    },
  });

  const setResourceLink = useMutation({
    mutationFn: async ({ id, url }: { id: string; url: string | null }) => {
      if (!supabase) { setDemoResourceLink(id, url); return; }
      const { error } = await supabase.from("academy_resources").update({ url }).eq("id", id);
      if (error) throw error;
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["academy-resources"] }),
  });

  const plansChanged = () => {
    qc.invalidateQueries({ queryKey: ["academy-plans"] });
    qc.invalidateQueries({ queryKey: ["academy-ready-roster"] });
  };

  /** An admin sets (or clears) the date someone should finish the course by. */
  const setDueDate = useMutation({
    mutationFn: async ({ userId, due }: { userId: string; due: string | null }) => {
      if (!supabase) { saveDemoPlan(userId, { due_date: due }); return; }
      const { error } = await supabase.rpc("academy_set_due", { p_user: userId, p_due: due });
      if (error) throw error;
    },
    onSettled: plansChanged,
  });

  /**
   * An admin signs someone off for client work, or takes it back. The database
   * refuses self-approval and anyone not Made Ready; demo mode does the same.
   */
  const approve = useMutation({
    mutationFn: async ({ userId, approve, note, madeReady }: { userId: string; approve: boolean; note?: string; madeReady: boolean }) => {
      if (!supabase) {
        if (userId === DEMO_ME) throw new Error("Someone else has to approve you.");
        if (approve && !madeReady) throw new Error("They have to be Made Ready first.");
        saveDemoPlan(userId, approve
          ? { approved_by: DEMO_ME, approved_at: new Date().toISOString(), approval_note: note?.trim() || null }
          : { approved_by: null, approved_at: null, approval_note: null });
        return;
      }
      const { error } = await supabase.rpc("academy_approve", { p_user: userId, p_approve: approve, p_note: note ?? null });
      if (error) throw new Error(error.message);
    },
    onSettled: plansChanged,
  });

  return { setLessonDone, grade, submitPractical, reviewPractical, setResourceLink, setDueDate, approve };
}

// ---------------- alert routing (migration 0036) ----------------
//
// Where the app reaches out when something happens. The destination is a row
// rather than a constant, because nobody has settled where these land and
// picking a Slack channel on the team's behalf is not mine to do.

export interface AlertRoute {
  event: string;
  channel: "none" | "n8n";
  target: string | null;
  audience: "internal" | "client";
  is_active: boolean;
}

export function useAlertRoutes() {
  return useQuery<AlertRoute[]>({
    queryKey: ["alert-routes"],
    queryFn: async () => {
      // Demo mode has no server to route anything to, so it reports the honest
      // state rather than a switch that pretends to work.
      if (!supabase) {
        return [
          { event: "sla_breach", channel: "none", target: null, audience: "internal", is_active: false },
          { event: "ea_timed_in", channel: "none", target: null, audience: "client", is_active: false },
          { event: "eod_submitted", channel: "none", target: null, audience: "internal", is_active: false },
        ];
      }
      const { data, error } = await supabase
        .from("alert_routes").select("event,channel,target,audience,is_active");
      if (error) return []; // migration not applied yet; Settings says so
      return data as AlertRoute[];
    },
    retry: false,
  });
}

export function useAlertRouteMutations() {
  const qc = useQueryClient();
  const setRoute = useMutation({
    mutationFn: async ({ event, ...patch }: Partial<AlertRoute> & { event: string }) => {
      if (!supabase) return;
      const { error } = await supabase.from("alert_routes").update(patch).eq("event", event);
      if (error) throw error;
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["alert-routes"] }),
  });
  return { setRoute };
}

/** What actually happened to the last alerts. The failure path, made visible. */
export function useAlertDeliveries(limit = 20) {
  return useQuery<{ id: string; event: string; subject_id: string; status: string; attempts: number; last_error: string | null; created_at: string }[]>({
    queryKey: ["alert-deliveries", limit],
    queryFn: async () => {
      if (!supabase) return [];
      const { data, error } = await supabase
        .from("alert_deliveries")
        .select("id,event,subject_id,status,attempts,last_error,created_at")
        .order("created_at", { ascending: false })
        .limit(limit);
      if (error) return [];
      return data;
    },
    retry: false,
  });
}

// ---------------- time tracker: scope, policy, evidence ----------------

/**
 * The clients THIS EA may log time against.
 *
 * Reichelle's rule: an EA assigned to CandyPay sees CandyPay, and does not see
 * or select another EA's clients. Assignment already exists as
 * `clients.lead_ea_id`, so this reads it rather than inventing a second source
 * of truth that could disagree with the client record.
 *
 * Admins see everything, because they cover and correct for everyone.
 *
 * Filtering happens here rather than in RLS deliberately. The client LIST is
 * legitimately workspace-wide: the Client Vault, message triage and the
 * dashboard all need to name a client an EA does not work on. What is scoped is
 * where you may book hours, which is a narrower question than what you may see.
 */
export function useMyClients() {
  const { data: clients = [] } = useClients();
  const { data: role } = useMyRole();
  const [uid, setUid] = useState<string | null>(null);

  useEffect(() => {
    if (!supabase) { setUid("demo"); return; }
    getSessionUser().then(({ data }) => setUid(data.user?.id ?? null));
  }, []);

  return useMemo(() => {
    if (atLeast(role, "admin")) return clients;
    if (!uid) return [];
    return clients.filter((c) => (c as { lead_ea_id?: string | null }).lead_ea_id === uid);
  }, [clients, role, uid]);
}

export interface TimeSettings {
  daily_hours: number;
  screenshot_minutes: number;
  screenshots_enabled: boolean;
  /** Automatic unpaid break (0089). 0 = off. */
  auto_break_minutes: number;
  /** ...taken off any day longer than this many hours. */
  auto_break_after_hours: number;
}

/** Workspace time policy. Defaults match what Reichelle asked for. */
export function useTimeSettings() {
  return useQuery<TimeSettings>({
    queryKey: ["time_settings"],
    queryFn: async () => {
      const fallback = { daily_hours: 8, screenshot_minutes: 10, screenshots_enabled: true, auto_break_minutes: 0, auto_break_after_hours: 6 };
      if (!supabase) return fallback;
      /* `*` rather than a column list, so the break columns (0089) are read
         when they exist and their absence before the migration is not an
         error that throws away the daily hours. */
      const { data, error } = await supabase.from("time_settings").select("*").maybeSingle();
      if (error || !data) return fallback;
      return {
        daily_hours: Number(data.daily_hours) || 8,
        screenshot_minutes: Number(data.screenshot_minutes) || 10,
        screenshots_enabled: data.screenshots_enabled !== false,
        auto_break_minutes: Number(data.auto_break_minutes) || 0,
        auto_break_after_hours: Number(data.auto_break_after_hours) || 6,
      };
    },
    retry: false,
  });
}

export interface TimeScreenshot {
  id: string;
  owner_id: string;
  time_entry_id: string | null;
  captured_at: string;
  storage_path: string;
  surface: string | null;
}

/** Screenshots for a day. Yours, or anyone's if you are an admin (RLS decides). */
export function useTimeScreenshots(fromISO: string, toISO: string) {
  return useQuery<TimeScreenshot[]>({
    queryKey: ["time_screenshots", fromISO, toISO],
    queryFn: async () => {
      if (!supabase) return [];
      const { data, error } = await supabase
        .from("time_screenshots")
        .select("id,owner_id,time_entry_id,captured_at,storage_path,surface")
        .gte("captured_at", fromISO)
        .lte("captured_at", toISO)
        .order("captured_at", { ascending: false })
        .limit(300);
      if (error) return [];
      return data as TimeScreenshot[];
    },
    retry: false,
  });
}

/**
 * The signed-in user's own email address.
 *
 * Needed wherever "everyone except me" is the right answer, which is mostly
 * reply-all: leaving your own address on a reply mails you a copy of everything
 * you send, and that reads as a product bug rather than a header mistake.
 */
export function useMyEmail(): string | null {
  const [email, setEmail] = useState<string | null>(null);
  useEffect(() => {
    if (!supabase) return;
    getSessionUser().then(({ data }) => setEmail(data.user?.email ?? null));
  }, []);
  return email;
}

/**
 * The capture settings that actually apply to the signed-in person.
 *
 * Resolved in the database by effective_time_settings, not here, so the screen
 * and the capture agent cannot disagree about whether blur is on. The rule it
 * encodes is worth restating: every setting follows the personal override, but
 * blur is ORed rather than overridden, because a privacy control an admin can
 * switch off for one employee is not a privacy control.
 */
export function useEffectiveTimeSettings() {
  const [uid, setUid] = useState<string | null>(null);
  useEffect(() => {
    if (!supabase) return;
    getSessionUser().then(({ data }) => setUid(data.user?.id ?? null));
  }, []);

  return useQuery({
    queryKey: ["effective-time-settings", uid],
    enabled: !!uid,
    queryFn: async () => {
      const fallback = {
        screenshotMinutes: 10, screenshotsEnabled: true,
        blurScreenshots: false, screencastsEnabled: false,
        randomizeCapture: true, retentionDays: 90,
      };
      if (!supabase || !uid) return fallback;
      const { data, error } = await supabase.rpc("effective_time_settings", { p_user: uid });
      const row = Array.isArray(data) ? data[0] : data;
      if (error || !row) return fallback;
      return {
        screenshotMinutes: Number(row.screenshot_minutes) || 10,
        screenshotsEnabled: row.screenshots_enabled !== false,
        blurScreenshots: row.blur_screenshots === true,
        screencastsEnabled: row.screencasts_enabled === true,
        randomizeCapture: row.randomize_capture !== false,
        retentionDays: Number(row.retention_days) || 90,
      };
    },
    retry: false,
  });
}

/** Roles the signed-in person may grant, resolved in the database. */
export function useGrantableRoles() {
  return useQuery<string[]>({
    queryKey: ["grantable-roles"],
    queryFn: async () => {
      if (!supabase) return [];
      const { data, error } = await supabase.rpc("grantable_roles");
      if (error || !data) return [];
      return data as string[];
    },
    retry: false,
  });
}

export interface RoleCapability {
  capability: string;
  owner: boolean;
  admin: boolean;
  manager: boolean;
  employee: boolean;
}

/**
 * The permission matrix, read from the database rather than written in the UI.
 *
 * A table of "what each role can do" maintained by hand in a component is a
 * document, and documents drift: the policies change and the table keeps
 * reassuring people about access that no longer exists. This renders from the
 * same ranks the policies test.
 */
export function useRoleCapabilities() {
  return useQuery<RoleCapability[]>({
    queryKey: ["role-capabilities"],
    queryFn: async () => {
      if (!supabase) return [];
      const { data, error } = await supabase.rpc("role_capabilities");
      if (error || !data) return [];
      return data as RoleCapability[];
    },
    staleTime: 10 * 60 * 1000,
    retry: false,
  });
}

// ---------------- screenshot review ----------------

export interface ScreenshotRow {
  id: string;
  owner_id: string;
  time_entry_id: string | null;
  captured_at: string;
  storage_path: string;
  surface: string | null;
  blurred: boolean;
  width: number | null;
  height: number | null;
  /** Joined activity for the period this screenshot closes. */
  keystrokes: number | null;
  mouse_events: number | null;
  idle_seconds: number | null;
  screen_change_percent: number | null;
  activity_source: string | null;
  period_start: string | null;
  period_end: string | null;
}

/**
 * Screenshots for review, newest first, with the activity beside each one.
 *
 * RLS decides whose. An employee sees their own; a manager and above sees the
 * team's. The query is identical either way, so the client never has to choose
 * which rows it is allowed to ask for, and cannot get that choice wrong.
 */
export function useScreenshots(opts: { day?: string; ownerId?: string } = {}) {
  const { day, ownerId } = opts;
  return useQuery<ScreenshotRow[]>({
    queryKey: ["screenshots", day ?? "all", ownerId ?? "all"],
    queryFn: async () => {
      if (!supabase) return [];
      let q = supabase
        .from("time_screenshots")
        .select(
          "id,owner_id,time_entry_id,captured_at,storage_path,surface,blurred,width,height," +
          "activity_records(keystrokes,mouse_events,idle_seconds,screen_change_percent,source,period_start,period_end)",
        )
        .is("deleted_at", null)
        .order("captured_at", { ascending: false })
        .limit(500);
      if (ownerId) q = q.eq("owner_id", ownerId);
      if (day) {
        /* The person's own day, not UTC's. See localDayRange: without this a
           shift worked before 8am in Manila filed itself under yesterday. */
        const { from, to } = localDayRange(day);
        q = q.gte("captured_at", from).lt("captured_at", to);
      }
      const { data, error } = await q;
      if (error) throw error;
      return (data as unknown as (ScreenshotRow & {
        activity_records: {
          keystrokes: number; mouse_events: number; idle_seconds: number;
          screen_change_percent: number | null; source: string;
          period_start: string; period_end: string;
        } | null;
      })[]).map((r) => ({
        ...r,
        keystrokes: r.activity_records?.keystrokes ?? null,
        mouse_events: r.activity_records?.mouse_events ?? null,
        idle_seconds: r.activity_records?.idle_seconds ?? null,
        screen_change_percent: r.activity_records?.screen_change_percent ?? null,
        activity_source: r.activity_records?.source ?? null,
        period_start: r.activity_records?.period_start ?? null,
        period_end: r.activity_records?.period_end ?? null,
      }));
    },
    retry: 1,
  });
}

/**
 * A short-lived signed URL for one screenshot.
 *
 * The bucket is private and stays private. Nothing is ever made public and no
 * storage credential reaches the browser: Supabase signs a URL server-side that
 * expires, which is what §12 means by authenticated media. Sixty seconds is
 * enough to render an image and short enough that a copied link is useless by
 * the time it is pasted anywhere.
 */
export async function signedScreenshotUrl(path: string): Promise<string | null> {
  if (!supabase) return null;
  const { data, error } = await supabase.storage.from("time-screenshots").createSignedUrl(path, 60);
  if (error) return null;
  return data.signedUrl;
}

// ---------------- AI spend (migration 0069) ----------------

export interface AiSpendRow {
  owner_id: string;
  /** Display name, resolved from membership. "Unknown" only if a member was removed. */
  name: string;
  is_me: boolean;
  calls: number;
  total_tokens: number;
  /** Null when no model in the period has a rate configured. Not zero: unpriced is not free. */
  cost_usd: number | null;
  /** Tokens this account may spend this month. */
  allowance: number;
}

/**
 * Who spent what on AI this calendar month.
 *
 * ── WHY THE ROWS ARE COMPOSED HERE AND NOT IN SQL ────────────────────────
 * The view knows spend and the memberships table knows names, and joining them
 * in the view would mean the view could show a name the caller is not otherwise
 * allowed to read. Composing in the client keeps each query answering for its
 * own table, and the RLS on both already decides what comes back: an EA gets one
 * row, an admin gets everybody's.
 *
 * An account with an allowance and no spend still appears, at zero. Leaving it
 * out would make "nobody is using it" look identical to "nobody has an account".
 */
export function useAiSpend() {
  return useQuery<AiSpendRow[]>({
    queryKey: ["ai-spend"],
    queryFn: async () => {
      if (!supabase) return [];
      const [spend, allowances, members] = await Promise.all([
        supabase.from("ai_spend_current_month").select("owner_id,calls,total_tokens,cost_usd"),
        supabase.from("ai_allowances").select("owner_id,monthly_tokens"),
        supabase.from("memberships").select("user_id"),
      ]);
      // Migration not applied yet: say nothing rather than half a dashboard.
      if (spend.error || allowances.error) return [];

      const rows = (spend.data ?? []) as { owner_id: string; calls: number; total_tokens: number; cost_usd: number | null }[];
      const allow = (allowances.data ?? []) as { owner_id: string | null; monthly_tokens: number }[];
      const fallback = allow.find((a) => a.owner_id === null)?.monthly_tokens ?? 0;
      const perPerson = new Map(allow.filter((a) => a.owner_id).map((a) => [a.owner_id as string, a.monthly_tokens]));

      /* Everyone who could spend, not only everyone who has. */
      const ids = new Set<string>([
        ...rows.map((r) => r.owner_id),
        ...(((members.data ?? []) as { user_id: string }[]).map((m) => m.user_id)),
      ]);

      return [...ids].map((id) => {
        const r = rows.find((x) => x.owner_id === id);
        return {
          owner_id: id,
          name: "",
          is_me: false,
          calls: r?.calls ?? 0,
          total_tokens: r?.total_tokens ?? 0,
          cost_usd: r?.cost_usd ?? null,
          allowance: perPerson.get(id) ?? fallback,
        };
      }).sort((a, b) => b.total_tokens - a.total_tokens);
    },
    retry: false,
    staleTime: 60_000,
  });
}

/** Whether any model in use has a price against it. Drives "not priced" rather than a false zero. */
export function useAiRatesConfigured() {
  return useQuery<boolean>({
    queryKey: ["ai-rates-configured"],
    queryFn: async () => {
      if (!supabase) return false;
      const { data, error } = await supabase
        .from("ai_rates").select("input_per_mtok").not("input_per_mtok", "is", null).limit(1);
      if (error) return false;
      return (data ?? []).length > 0;
    },
    retry: false,
    staleTime: 5 * 60_000,
  });
}

// ---------------- client portal logins ----------------
/**
 * Giving a client a login to their own portal. Admins and owners only, which
 * the Edge Function checks against the database rather than trusting this call.
 *
 * WHY A FUNCTION AND NOT AN INSERT. The client_users row has to be written in
 * the same request that creates the account: 0070's fallback grants a staff
 * seat to any confirmed account that holds no such row, so a two-step version
 * has a window where confirming early makes a client into an employee. That
 * window is not theoretical -- it happened during setup.
 *
 * THE PASSWORD IS SET HERE, not mailed. A client who arrived through an invite
 * link never chose one, and their own Password form asks for the current one,
 * so their account was unchangeable by them and only a recovery email could
 * move it -- which the project's SMTP rate limit swallowed. The admin sets a
 * starting password and tells them. `mode: "reset"` sets a new one for a client
 * who already has a login, which is the way out for every account created
 * before this.
 */
export function useInviteClientLogin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      email: string;
      password: string;
      client_id: string;
      mode?: "invite" | "reset";
      full_name?: string;
    }) => {
      if (!supabase) return { ok: true, email: input.email };
      const { data, error } = await supabase.functions.invoke("invite-client", {
        body: { ...input, mode: input.mode ?? "invite" },
      });
      if (error) {
        const f = await edgeFailure(error, "Could not set that login up.");
        const err = new Error(f.message) as Error & { status?: number; missing?: boolean };
        err.status = f.status;
        err.missing = f.missing;
        throw err;
      }
      return data as { ok: boolean; email?: string; client?: string; linked?: boolean; reset?: boolean };
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["client-logins"] }),
  });
}

/** Who already holds a portal login, per client, so the Vault can say so. */
export function useClientLogins() {
  return useQuery<{ client_id: string; role: string }[]>({
    queryKey: ["client-logins"],
    queryFn: async () => {
      if (!supabase) return [];
      const { data, error } = await supabase.from("client_users").select("client_id, role");
      // Not migrated yet reads as "nobody has one", never as a crash.
      if (error) return [];
      return (data ?? []) as { client_id: string; role: string }[];
    },
    retry: false,
  });
}

/**
 * Today's paused session, if the shift is on a break: nothing is running and
 * the latest session of the day ended with Pause (0088). Null otherwise.
 */
export function pausedSession(entries: TimeEntry[]): TimeEntry | null {
  if (entries.some((e) => !e.ended_at)) return null;
  const today = workDate();
  const latest = entries
    .filter((e) => e.work_date === today)
    .sort((a, b) => b.started_at.localeCompare(a.started_at))[0];
  return latest?.paused ? latest : null;
}

/** Admins set the workspace's time policy (0041's policy: admins only). */
export function useSaveTimeSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (patch: Partial<Pick<TimeSettings, "daily_hours" | "auto_break_minutes" | "auto_break_after_hours">>) => {
      if (!supabase) return;
      const { data: auth } = await getSessionUser();
      const { data: m, error: mErr } = await supabase.from("memberships").select("workspace_id").eq("user_id", auth.user?.id ?? "").limit(1).maybeSingle();
      if (mErr || !m?.workspace_id) throw new Error("Couldn't find your workspace.");
      const { error } = await supabase.from("time_settings").upsert({ workspace_id: m.workspace_id, ...patch, updated_at: new Date().toISOString() });
      if (error) throw error;
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["time_settings"] }),
  });
}

/* ── Training videos (Loom), in Learn (19 Oct 2026, migration 0089) ── */
export interface LearnVideo { id: string; title: string; url: string; sop_id: string | null; created_by: string | null; created_at: string }

/** Training Center videos (sopId null) or one SOP's walkthroughs. */
export function useLearnVideos(sopId: string | null) {
  return useQuery<LearnVideo[]>({
    queryKey: ["learn_videos", sopId ?? "training"],
    queryFn: async () => {
      if (!supabase) return [];
      let q = supabase.from("learn_videos").select("*").order("created_at", { ascending: false });
      q = sopId ? q.eq("sop_id", sopId) : q.is("sop_id", null);
      const { data, error } = await q;
      // Before 0089 the table doesn't exist: show none rather than break the page.
      if (error) return [];
      return (data ?? []) as LearnVideo[];
    },
  });
}

export function useLearnVideoMutations() {
  const qc = useQueryClient();
  const invalidate = () => qc.invalidateQueries({ queryKey: ["learn_videos"] });
  const add = useMutation({
    mutationFn: async (input: { title: string; url: string; sop_id: string | null }) => {
      if (!supabase) throw new Error("Not available in demo mode.");
      const { error } = await supabase.from("learn_videos").insert(input);
      if (error) throw error;
    },
    onSettled: invalidate,
  });
  const remove = useMutation({
    mutationFn: async (id: string) => {
      if (!supabase) return;
      const { error } = await supabase.from("learn_videos").delete().eq("id", id);
      if (error) throw error;
    },
    onSettled: invalidate,
  });
  return { add, remove };
}
