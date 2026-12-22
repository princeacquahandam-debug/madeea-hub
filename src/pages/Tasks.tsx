import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  DndContext, DragOverlay, PointerSensor, KeyboardSensor, useSensor, useSensors,
  useDroppable, closestCorners, type DragEndEvent, type DragOverEvent, type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext, useSortable, sortableKeyboardCoordinates, verticalListSortingStrategy, arrayMove,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Plus, Trash2, Pencil, CalendarDays, CheckSquare, Repeat, Lock, X, Copy, Link2, List as ListIcon, Search, MessageSquare, Send, ShieldCheck, Bookmark, Check, Sparkles, Loader2 } from "lucide-react";
import type { Task, TaskStatus, Priority, Subtask, Recurrence, TaskProgress, TaskAttachment, TaskActivity } from "@/types/db";
import { Badge, PageHeader, Modal } from "@/components/ui";
import { useClientContext } from "@/store/clientContext";
import { ClientScopeBanner } from "@/components/ClientSwitcher";
import { SkeletonCard } from "@/components/Skeleton";
import { atLeast, useTasks, useTaskMutations, useClients, useTaskComments, useTaskActivity, useCommentMutations, useCommentCounts, useMyRole, useSaved, useSavedMutations } from "@/data/hooks";
import { AssigneePicker, AssigneeAvatar } from "@/components/Assignee";
import { memberPickerLabels, useWorkspaceMembers } from "@/data/hooks";
import { TASK_TEMPLATES, type TaskTemplate } from "@/lib/taskTemplates";
import { cn } from "@/lib/utils";
import { useMadelineContext } from "@/hooks/useMadeline";
import { taskItem } from "@/lib/madelineItems";
import { type PrioritizeResult, type RankedRow, type StuckRow } from "@/lib/taskInsights";
import { findStuckWithAi, type StuckResult } from "@/lib/taskStuckAi";
import { breakDownTask, type Step } from "@/lib/taskBreakdown";
import { prioritizeWithAi } from "@/lib/taskPrioritizeAi";
import { PrioritizePanel } from "@/components/tasks/PrioritizePanel";
import { StuckCard } from "@/components/tasks/StuckCard";
import { UndoToast } from "@/components/tasks/UndoToast";
import { useMadeline } from "@/store/madeline";
import { useOutsideClose } from "@/hooks/useOutsideClose";
import { useAuth } from "@/hooks/useAuth";
import { track } from "@/lib/analytics";
import { isMine, sortTasks } from "@/lib/taskSort";
import { DeleteTaskDialog, RecentlyDeleted } from "@/components/tasks/TaskTrash";

/* Each column is colour-washed, the way Wing's board is: To Do, In Progress and
   Done read as three different places at a glance rather than three identical
   grey trays you have to read the headings of.

   Their board is white with pastel fills. Ours is dark, so the same idea has to
   be inverted, a low-opacity wash over the navy, and a solid dot in the header
   carrying the actual colour. The palette is untouched: these are the tones the
   app already uses for pending, in-flight and done. */
const COLUMNS: { key: TaskStatus; label: string; dot: string; wash: string; edge: string }[] = [
  /* Flat grey columns, colour only in the dot (12 Oct 2026, UI review deck slide 5). */
  { key: "todo", label: "To do", dot: "bg-sky-400", wash: "", edge: "" },
  { key: "in_progress", label: "In progress", dot: "bg-amber-400", wash: "", edge: "" },
  // Waiting on someone else: a reply, a file, a decision (28 Sep audit, 0081).
  { key: "follow_up", label: "Waiting", dot: "bg-rose-400", wash: "", edge: "" },
  // Where work that needs sign-off waits (migration 0030, PROJECT_PLAN §5.3).
  { key: "review", label: "Review", dot: "bg-violet-400", wash: "", edge: "" },
  { key: "done", label: "Done", dot: "bg-emerald-400", wash: "", edge: "" },
];
const priorityLabel: Record<string, string> = { urgent: "Urgent", high: "High", normal: "Normal", low: "Low" };

const dueDisplay = (t: Task): string =>
  t.due_at
    ? new Date(t.due_at).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" })
    : t.due_label || "No date";

/**
 * A short, stable reference for a task: "T-4F2A".
 *
 * So a task can be NAMED. "Can you look at T-4F2A" works in Slack, in an EOD
 * line and out loud; "the moodboard one, the second one down" does not. Derived
 * from the uuid rather than a counter, because a counter needs a sequence, a
 * migration and a backfill to say something the id already knows.
 */
function taskRef(id: string): string {
  return `T-${id.replace(/-/g, "").slice(-4).toUpperCase()}`;
}

/**
 * "Today" / "Tomorrow" / "Yesterday" where it helps, a date where it doesn't.
 * `tone` drives the colour: overdue is the only one worth alarming about.
 */
function todayIso(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** What each AI action does, for its hover text and the first-visit tip. */
const AI_ACTION_HELP: Record<string, string> = {
  "Prioritize board": "ranks your open tasks for today, marks where to start, and suggests up to five fixes (a new date, priority or stage). Nothing changes until you apply.",
  "Break down a task": "click a task first, then this. Madeline writes the steps, and Keep all adds them to the checklist.",
  "Find stuck tasks": "lists what isn't moving and the next action for each, with a one-click fix.",
};

function relativeDue(t: Task): { label: string; tone: "over" | "soon" | "plain" } | null {
  if (!t.due_at) return t.due_label ? { label: t.due_label, tone: "plain" } : null;
  const p = (n: number) => String(n).padStart(2, "0");
  const today = new Date();
  const todayIso = `${today.getFullYear()}-${p(today.getMonth() + 1)}-${p(today.getDate())}`;
  const due = t.due_at.slice(0, 10);
  // String compare, deliberately: both are YYYY-MM-DD in the same calendar, so
  // this cannot be knocked off by a timezone the way Date maths can.
  const diffDays = Math.round(
    (Date.parse(`${due}T12:00:00Z`) - Date.parse(`${todayIso}T12:00:00Z`)) / 864e5,
  );
  if (diffDays === 0) return { label: "Today", tone: "soon" };
  if (diffDays === 1) return { label: "Tomorrow", tone: "soon" };
  if (diffDays === -1) return { label: "Yesterday", tone: "over" };
  if (diffDays < 0) return { label: `${Math.abs(diffDays)}d overdue`, tone: "over" };
  return { label: dueDisplay(t), tone: "plain" };
}

const DUE_TONE: Record<"over" | "soon" | "plain", string> = {
  over: "text-red-400",
  soon: "text-amber-400",
  plain: "text-faint",
};

type Board = Record<TaskStatus, Task[]>;
// Every column sorted by due date, then priority (Reich's testing, 20 Oct 2026).
const group = (tasks: Task[]): Board => {
  const sorted = sortTasks(tasks);
  return {
    todo: sorted.filter((t) => t.status === "todo"),
    in_progress: sorted.filter((t) => t.status === "in_progress"),
    follow_up: sorted.filter((t) => t.status === "follow_up"),
    review: sorted.filter((t) => t.status === "review"),
    done: sorted.filter((t) => t.status === "done"),
  };
};

/** How many checklist items a card shows before "+N more". */

function CardBody({ task, blocked, onDelete, onEdit, onComplete, onSave, onToggleSub, isSaved, comments = 0, overlay }: { task: Task; blocked?: boolean; onDelete?: () => void; onEdit?: () => void; onComplete?: () => void; onSave?: () => void; onToggleSub?: (subId: string) => void; isSaved?: boolean; comments?: number; overlay?: boolean }) {
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  const subDone = task.subtasks.filter((s) => s.done).length;
  const due = relativeDue(task);
  const navigate = useNavigate();
  return (
    <div className={cn("relative rounded-lg border border-border bg-surface p-3", overlay && "shadow-xl ring-2 ring-accent/60 rotate-1")}>
      {/* The reference, so this card can be named in a message or an EOD line.
          Saved stays lit once set, so the card shows its own state. */}
      <p className="mb-1 flex items-center gap-1 font-mono text-[10px] tracking-wide text-faint">
        {taskRef(task.id)}
        {isSaved && <Bookmark size={10} className="text-accent" fill="currentColor" aria-label="Saved" />}
      </p>
      {/* Card actions on hover only (12 Oct 2026, UI review deck slide 5),
          floated over the corner so they take no width from the title. */}
      {!overlay && (onSave || onComplete || onEdit || onDelete) && (
        <div className="reveal-on-hover absolute right-1.5 top-1.5 flex items-center rounded-md border border-border bg-surface shadow-sm">
          {onComplete && task.status !== "done" && (
            <button className="icon-btn text-faint hover:text-emerald-500" onPointerDown={stop} onClick={onComplete} aria-label="Mark as complete" title="Mark as complete">
              <Check size={13} />
            </button>
          )}
          {onSave && (
            <button className={cn("icon-btn", isSaved ? "text-accent" : "text-faint hover:text-accent")} onPointerDown={stop} onClick={onSave} aria-label={isSaved ? "Remove from saved" : "Save this task"} title={isSaved ? "Remove from saved" : "Save"}>
              <Bookmark size={13} fill={isSaved ? "currentColor" : "none"} />
            </button>
          )}
          {onEdit && (
            <button className="icon-btn text-faint hover:text-accent" onPointerDown={stop} onClick={onEdit} aria-label="Edit task" title="Edit">
              <Pencil size={13} />
            </button>
          )}
          {onDelete && (
            <button className="icon-btn text-faint hover:text-red-500" onPointerDown={stop} onClick={onDelete} aria-label="Delete task" title="Delete">
              <Trash2 size={13} />
            </button>
          )}
        </div>
      )}
      <div className="flex items-start gap-2">
        <p className="min-w-0 flex-1 break-words text-sm font-medium">{task.title}</p>
        {/* Who this is for. Click to reassign; the drag preview gets a plain
            avatar, since a menu inside a drag preview makes no sense. */}
        {overlay ? <AssigneeAvatar member={null} /> : <AssigneePicker task={task} />}
      </div>
      {/* The card shows only what you scan the board for: title, who, client,
          due date, priority and any warning. Notes, checklist items, links and
          progress live in the task's details, which keep growing (6 Nov 2026
          call with Abder; this replaces the notes line and the checklist that
          Reich's testing put on the card on 20 Oct). */}
      <p className="mt-1 flex flex-wrap items-center gap-1 text-xs text-faint">
        {task.client_name}
        {due && (
          <>
            <span>·</span>
            {/* The way into the calendar from a task (6 Nov 2026 call): rather
                than drawing tasks on the calendar, the date opens that day. */}
            {overlay ? (
              <span className="inline-flex items-center gap-1"><CalendarDays size={11} /><span className={DUE_TONE[due.tone]}>{due.label}</span></span>
            ) : (
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded hover:underline"
                onPointerDown={stop}
                onClick={(e) => { e.stopPropagation(); navigate(`/calendar?date=${task.due_at!.slice(0, 10)}`); }}
                title="Open this day in the calendar"
              >
                <CalendarDays size={11} />
                <span className={DUE_TONE[due.tone]}>{due.label}</span>
              </button>
            )}
          </>
        )}
        {task.subtasks.length > 0 && <><span>·</span><CheckSquare size={11} />{subDone}/{task.subtasks.length}</>}
        {task.recurrence !== "none" && <Repeat size={11} className="text-accent-soft" />}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Badge tone={task.priority}>{priorityLabel[task.priority]}</Badge>
        {/* Client-facing work that cannot be closed by whoever did it. */}
        {task.requires_approval && (
          <span
            className={cn("pill", task.approved_at ? "bg-emerald-500/15 text-emerald-400" : "bg-violet-500/15 text-violet-300")}
            title={task.approved_at ? "Approved" : "Needs sign-off before it can be completed"}
          >
            <ShieldCheck size={10} /> {task.approved_at ? "Approved" : "Needs approval"}
          </span>
        )}
        {/* Sent back by an approver (0110), with the reason on hover. */}
        {/* Once it is in Review again it says Resubmitted (QA AP-04, 25 Nov 2026). */}
        {task.returned_at && !task.approved_at && (task.status === "review" ? (
          <span className="pill bg-violet-500/15 text-violet-400" title={task.return_reason ? `Resubmitted after changes. Earlier feedback: ${task.return_reason}` : "Resubmitted after changes"}>
            Resubmitted
          </span>
        ) : (
          <span className="pill bg-amber-500/15 text-amber-400" title={task.return_reason ? `Sent back: ${task.return_reason}` : "Sent back for changes"}>
            Sent back
          </span>
        ))}
        {/* Waiting on a dependency (derived from depends_on). */}
        {blocked && <span className="pill bg-amber-500/15 text-amber-400"><Lock size={10} /> Waiting on task</span>}
        {/* Someone said this is blocked and why. Feeds their EOD report. */}
        {task.blocked && task.status !== "done" && (
          <span className="pill bg-red-500/15 text-red-400" title={task.blocker_note ?? undefined}>
            <Lock size={10} /> {task.blocker_note?.trim() ? task.blocker_note : "Blocked"}
          </span>
        )}
      </div>

    </div>
  );
}

/* The Tasks quick actions' state, shared with every card without threading it
   through the columns: which card is selected, which are stuck (outlined),
   whether "Break down a task" is waiting for a card to be picked, and the
   step preview shown in place on a card. */
interface BoardAi {
  selectedId: string | null;
  stuckIds: Set<string>;
  picking: boolean;
  onCardClick: (t: Task) => void;
  preview: (t: Task) => React.ReactNode;
}
const BoardAiContext = createContext<BoardAi | null>(null);

function SortableCard({ task, blocked, onDelete, onEdit, onComplete, onSave, onToggleSub, isSaved, comments, focused, justDropped }: { task: Task; blocked: boolean; onDelete: () => void; onEdit: () => void; onComplete: () => void; onSave: () => void; onToggleSub: (subId: string) => void; isSaved: boolean; comments?: number; focused?: boolean; justDropped?: boolean }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: task.id });
  const ai = useContext(BoardAiContext);
  return (
    // data-task-id is the scroll anchor for the /tasks?task=<id> deep link from the
    // client activity timeline.
    <div ref={setNodeRef} data-task-id={task.id} style={{ transform: CSS.Transform.toString(transform), transition }} {...attributes} {...listeners}
      onClick={() => ai?.onCardClick(task)}
      // Double-click opens the task (3 Dec); a single click still selects it for Madeline.
      onDoubleClick={(e) => { e.stopPropagation(); onEdit(); }}
      className={cn(
        "group touch-none cursor-grab rounded-lg active:cursor-grabbing",
        isDragging && "opacity-40",
        justDropped && "card-drop",
        // Find stuck tasks outlines the stuck cards on the board.
        ai?.stuckIds.has(task.id) && "ring-2 ring-red-400/70",
        (focused || ai?.selectedId === task.id) && "ring-2 ring-accent ring-offset-2 ring-offset-bg",
        ai?.picking && task.status !== "done" && "cursor-pointer hover:ring-2 hover:ring-accent/60",
      )}>
      <CardBody task={task} blocked={blocked} onDelete={onDelete} onEdit={onEdit} onComplete={onComplete} onSave={onSave} onToggleSub={onToggleSub} isSaved={isSaved} comments={comments} />
      {ai?.preview(task)}
    </div>
  );
}

function Column({ status, label, dot, wash, edge, items, blockedIds, onDelete, onEdit, onComplete, onAdd, onSave, onToggleSub, savedIds, commentCounts, focusId, justDroppedId, dropActive }: { status: TaskStatus; label: string; dot: string; wash: string; edge: string; items: Task[]; blockedIds: Set<string>; onDelete: (t: Task) => void; onEdit: (t: Task) => void; onComplete: (id: string) => void; onAdd: (status: TaskStatus) => void; onSave: (t: Task) => void; onToggleSub: (t: Task, subId: string) => void; savedIds: Set<string>; commentCounts: Record<string, number>; focusId?: string | null; justDroppedId?: string | null; dropActive?: boolean }) {
  /* useDroppable, not useSortable. A column is a container you drop INTO; it is
     never itself dragged. useSortable additionally registered each column as a
     draggable and, because it reads the nearest SortableContext above it. Of
     which there is none. Resolved its own index to -1.

     The highlight is driven by `dropActive` from the parent rather than this
     hook's own `isOver`. With closestCorners, hovering a column that already has
     cards resolves `over` to the nearest CARD, so the column's own isOver stays
     false and col-drop-active never applied, the class was effectively dead.
     The parent already computes the destination column, so it is the honest
     source for "where will this land". */
  const { setNodeRef } = useDroppable({ id: status, data: { type: "column" } });
  return (
    <div className={cn("flex min-w-0 flex-col overflow-hidden rounded-xl bg-[var(--board-col)] transition-colors", edge, wash, dropActive && "col-drop-active")}>
      {/* Header carries the colour, and its own Add. You add a task WHERE it
          belongs rather than adding to To Do and dragging it across. */}
      <div className="flex items-center gap-2 px-3 pb-1 pt-3">
        <span className={cn("h-2 w-2 shrink-0 rounded-full", dot)} />
        <h2 className="text-[13px] font-semibold">{label}</h2>
        <span className="text-xs tabular-nums text-faint">{items.length}</span>
        <button
          onClick={() => onAdd(status)}
          className="icon-btn ml-auto text-faint hover:text-text"
          aria-label={`Add a task to ${label}`}
          title="New task"
        >
          <Plus size={14} />
        </button>
      </div>
      <SortableContext id={status} items={items.map((t) => t.id)} strategy={verticalListSortingStrategy}>
        <div ref={setNodeRef} className="min-h-[180px] flex-1 space-y-2 p-2">
          {items.map((t) => <SortableCard key={t.id} task={t} blocked={blockedIds.has(t.id)} onDelete={() => onDelete(t)} onEdit={() => onEdit(t)} onComplete={() => onComplete(t.id)} onSave={() => onSave(t)} onToggleSub={(subId) => onToggleSub(t, subId)} isSaved={savedIds.has(t.id)} comments={commentCounts[t.id] ?? 0} focused={focusId === t.id} justDropped={justDroppedId === t.id} />)}
          {items.length === 0 && (
            <p className="rounded-lg border border-dashed border-border py-8 text-center text-xs text-faint">No tasks</p>
          )}
        </div>
      </SortableContext>
    </div>
  );
}

/* Reference links and files on a task (R-4.7.2).
 *
 * Links only for now, and the field says so rather than showing an upload
 * control that does nothing. P-1: a half-feature is worse than an absent one.
 * File upload needs a Supabase Storage bucket and a retention decision, which
 * is a deliberate choice rather than something to slip in. The stored shape
 * already carries kind:"file", so uploads drop in without a migration. */
function AttachmentsField({ items, onChange }: { items: TaskAttachment[]; onChange: (a: TaskAttachment[]) => void }) {
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");

  function add() {
    const u = url.trim();
    if (!u) return;
    // Bare domains are the common paste; without a scheme the anchor resolves
    // relative to the app and the link 404s inside the dashboard.
    const href = /^https?:\/\//i.test(u) ? u : `https://${u}`;
    onChange([...items, { id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, kind: "link", label: label.trim() || href, url: href }]);
    setLabel(""); setUrl("");
  }

  return (
    <div>
      <label className="field-label">Links &amp; attachments (optional)</label>
      {items.length > 0 && (
        <div className="mb-2 space-y-1.5">
          {items.map((a) => (
            <div key={a.id} className="flex items-center gap-2 rounded-lg bg-surface-2 px-2.5 py-1.5">
              <Link2 size={13} className="shrink-0 text-faint" />
              <a href={a.url} target="_blank" rel="noopener noreferrer" className="min-w-0 flex-1 truncate text-[13px] text-accent-soft hover:underline">
                {a.label}
              </a>
              <button
                type="button"
                onClick={() => onChange(items.filter((x) => x.id !== a.id))}
                className="shrink-0 text-faint hover:text-red-400"
                aria-label={`Remove ${a.label}`}
              >
                <X size={13} />
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="flex gap-2">
        <input className="input flex-1" placeholder="Label. E.g. Final deck" value={label} onChange={(e) => setLabel(e.target.value)} />
        <input
          className="input flex-[1.4]"
          placeholder="Paste a link (Google Doc, Drive, anything)"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }}
        />
        <button type="button" className="btn-ghost shrink-0" onClick={add} disabled={!url.trim()}>Add</button>
      </div>
    </div>
  );
}

/* Day-stamped progress on a multi-day task (R-4.7.4).
 *
 * Append-only. The point is remembering where you left off on day three, and
 * an editable log you can quietly rewrite is not a record of that. */
function ProgressField({ items, onAdd }: { items: TaskProgress[]; onAdd: (body: string) => void }) {
  const [body, setBody] = useState("");
  const commit = () => { const b = body.trim(); if (b) { onAdd(b); setBody(""); } };

  return (
    <div>
      <label className="field-label" htmlFor="task-progress">Progress log (optional)</label>
      {items.length > 0 && (
        <div className="mb-2 max-h-40 space-y-1.5 overflow-y-auto">
          {items.map((p, i) => (
            <div key={`${p.at}-${i}`} className="rounded-lg bg-surface-2 px-2.5 py-1.5">
              <p className="text-[11px] text-faint">{new Date(p.at).toLocaleDateString(undefined, { day: "numeric", month: "short" })}</p>
              <p className="text-[13px]">{p.body}</p>
            </div>
          ))}
        </div>
      )}
      <div className="flex gap-2">
        <input
          id="task-progress"
          className="input flex-1"
          placeholder="What moved today?"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commit(); } }}
        />
        <button type="button" className="btn-ghost shrink-0" onClick={commit} disabled={!body.trim()}>Log</button>
      </div>
      <p className="mt-1 text-[11px] text-faint">Stamped with today's date so a task spanning days shows where you left off.</p>
    </div>
  );
}

/** "3m" / "2h" / "5d", a thread is read by recency, not by date. */
function ago(iso: string): string {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

const columnLabel = (key: string | null | undefined) => (key ? COLUMNS.find((c) => c.key === key)?.label ?? key : "?");

type NameOf = (id: string | null) => string;
const names = (ids: string | null, nameOf: NameOf) =>
  (ids ? ids.split(",").filter(Boolean) : []).map((id) => nameOf(id)).join(", ");

const VERB_TEXT: Record<string, (a: TaskActivity, nameOf: NameOf) => string> = {
  created: () => "created this task",
  status: (a) => `moved it from ${columnLabel(a.from_value)} to ${columnLabel(a.to_value)}`,
  priority: (a) => `changed priority to ${a.to_value ?? "?"}`,
  due: (a) => (a.to_value ? `set the due date to ${a.to_value.slice(0, 10)}` : "cleared the due date"),
  blocked: (a) => (a.to_value ? `flagged it blocked: ${a.to_value}` : "flagged it blocked"),
  unblocked: () => "unblocked it",
  commented: () => "commented",
  // 0030 / 0110
  approved: () => "approved it",
  returned: (a) => (a.to_value ? `sent it back: ${a.to_value}` : "sent it back"),
  // 0115
  assigned: (a, n) => (a.to_value ? `assigned it to ${n(a.to_value)}` : "unassigned it"),
  renamed: (a) => `renamed it to "${a.to_value ?? ""}"`,
  client: (a) => (a.to_value ? `moved it to client ${a.to_value}` : "removed the client"),
  start: (a) => (a.to_value ? `set the start date to ${a.to_value.slice(0, 10)}` : "cleared the start date"),
  estimate: (a) => (a.to_value ? `estimated ${Number(a.to_value)} h` : "cleared the estimate"),
  support: (a, n) => (a.to_value ? `asked for support from ${names(a.to_value, n)}` : "cleared the support list"),
  waiting_on: (a, n) => (a.to_value ? `marked it waiting on ${n(a.to_value)}` : "cleared who it's waiting on"),
  depends_on: (a) => (a.to_value ? `made it depend on "${a.to_value}"` : "removed the dependency"),
  checklist: (a) => `checklist ${a.from_value ?? "?"} → ${a.to_value ?? "?"} done`,
  needs_approval: (a) => (a.to_value === "yes" ? "set it to need approval" : "turned off approval"),
  notes: () => "edited the notes",
};

/** "2 Dec, 14:05": exact, because the log is a record, not a feed. */
const stamp = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

const span = (ms: number) => {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h${m % 60 ? ` ${m % 60}m` : ""}`;
  const d = Math.floor(h / 24);
  return `${d}d${h % 24 ? ` ${h % 24}h` : ""}`;
};

/**
 * Time spent in each stage, from the stage history (0029: a 'created' row then
 * one 'status' row per move). The stage it's in now counts up to now; Done stops
 * the clock. Abder, 1 Dec 2026: "how long it takes compared to timelines".
 */
function stageTimes(activity: TaskActivity[], now = Date.now()) {
  const moves = activity
    .filter((a) => a.verb === "created" || a.verb === "status")
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  const out = new Map<string, number>();
  moves.forEach((a, i) => {
    const stage = a.to_value ?? "";
    if (!stage || stage === "done") return;
    const end = i + 1 < moves.length ? new Date(moves[i + 1].created_at).getTime() : now;
    out.set(stage, (out.get(stage) ?? 0) + end - new Date(a.created_at).getTime());
  });
  return COLUMNS.filter((c) => out.has(c.key)).map((c) => ({ key: c.key, label: c.label, ms: out.get(c.key)! }));
}

/**
 * The conversation on this task, plus what happened to it.
 *
 * One panel rather than two tabs: "Bryan asked a question" and "Bryan moved it
 * to Done" are the same story, and splitting them makes you read it twice.
 */
function TaskThread({ taskId, hasClient = false, estimateHours }: { taskId: string; hasClient?: boolean; estimateHours?: number | null }) {
  const { data: comments = [] } = useTaskComments(taskId);
  const { data: activity = [] } = useTaskActivity(taskId);
  const { data: members = [] } = useWorkspaceMembers();
  const { add, remove } = useCommentMutations();
  const [body, setBody] = useState("");
  /* Off by default: this thread is the agency's (0108). Ticked, the comment
     also shows on the task in the client's portal. */
  const [toClient, setToClient] = useState(false);

  /* Not a team member: on a client's task that is the client or their staff,
     writing from the portal. */
  const nameOf = (id: string | null) =>
    members.find((m) => m.user_id === id)?.name ?? (id === "demo" ? "You" : hasClient ? "Client" : "Someone");

  const send = () => {
    const b = body.trim();
    if (!b) return;
    add.mutate({ taskId, body: b, clientVisible: hasClient && toClient });
    setBody("");
  };

  return (
    <div className="border-t border-border pt-3">
      <p className="eyebrow mb-2">Comments</p>

      <div className="mb-2 max-h-56 space-y-2 overflow-y-auto pr-1">
        {comments.map((c) => (
          <div key={c.id} className="group rounded-lg bg-surface-2 px-3 py-2">
            <div className="flex items-center gap-2">
              <span className="text-[12px] font-semibold">{c.author_name ?? nameOf(c.author_id)}</span>
              <span className="text-[10.5px] text-faint">{ago(c.created_at)}</span>
              {c.client_visible ? <span className="pill bg-accent/15 text-[10px] text-accent-soft" title="Shown in the client's portal">Client sees this</span> : null}
              <button
                className="ml-auto icon-btn reveal-on-hover text-faint hover:text-red-400"
                onClick={() => remove.mutate({ id: c.id, taskId })}
                aria-label="Delete comment"
              >
                <Trash2 size={12} />
              </button>
            </div>
            <p className="mt-0.5 whitespace-pre-wrap text-[13px] leading-snug">{c.body}</p>
          </div>
        ))}

        {comments.length === 0 && (
          <p className="px-1 text-xs text-faint">
            Nothing yet. Ask a question here and it stays attached to the work.
          </p>
        )}
      </div>

      <div className="flex gap-2">
        <input
          className="input flex-1"
          placeholder="Write a comment…"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }}
        />
        <button type="button" className="btn-ghost shrink-0" onClick={send} disabled={!body.trim() || add.isPending}>
          <Send size={14} /> Send
        </button>
      </div>
      {hasClient ? (
        <label className="mt-1.5 flex items-center gap-2 text-xs text-muted">
          <input type="checkbox" checked={toClient} onChange={(e) => setToClient(e.target.checked)} />
          Visible to client (shows on this task in their portal)
        </label>
      ) : null}

      <ActivityLog activity={activity} nameOf={nameOf} estimateHours={estimateHours} />
    </div>
  );
}

/**
 * Every change to the task, with its exact time (1 Dec 2026 call: "we need to
 * keep the activity logs of each task"). Written by database triggers (0029,
 * 0030, 0110, 0115), so it records what changed, not what the screen said.
 * Kept quieter than the comments: it is the record, not the conversation.
 */
function ActivityLog({ activity, nameOf, estimateHours }: { activity: TaskActivity[]; nameOf: NameOf; estimateHours?: number | null }) {
  const [open, setOpen] = useState(false);
  const rows = activity.filter((a) => a.verb !== "commented");
  const stages = stageTimes(activity);
  if (!rows.length) return null;
  return (
    <div className="mt-3 rounded-lg border border-border px-3 py-2">
      <button
        type="button"
        className="flex w-full items-center justify-between text-left text-xs font-semibold text-muted hover:text-text"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
      >
        <span>Activity log ({rows.length})</span>
        <span className="text-faint">{open ? "Hide" : "Show"}</span>
      </button>
      {stages.length > 0 && (
        <p className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-faint">
          <span className="text-muted">Time in each stage:</span>
          {stages.map((s) => <span key={s.key}>{s.label} {span(s.ms)}</span>)}
          {estimateHours ? <span className="text-muted">· Estimate {estimateHours} h</span> : null}
        </p>
      )}
      {open && (
        <ol className="mt-2 max-h-56 space-y-1 overflow-y-auto pr-1">
          {rows.map((a) => (
            <li key={a.id} className="flex gap-2 text-[11px] text-faint">
              <span className="w-[86px] shrink-0 tabular-nums">{stamp(a.created_at)}</span>
              <span className="min-w-0">
                <span className="text-muted">{a.actor_name ?? nameOf(a.actor_id)}</span>{" "}
                {(VERB_TEXT[a.verb] ?? (() => a.verb))(a, nameOf)}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

const BLANK = {
  title: "", priority: "normal" as Priority, due: "", subtasks: [] as Subtask[],
  recurrence: "none" as Recurrence, dependsOn: "", clientId: "", assigneeId: "", blockerNote: "", clientBlocker: "",
  notes: "", progress: [] as TaskProgress[], attachments: [] as TaskAttachment[],
  status: "todo" as TaskStatus,
  requiresApproval: false,
  // 0115, all optional: start date, estimate (hours, as typed), support people, waiting on.
  start: "", estimate: "", supportIds: [] as string[], waitingOnId: "",
};
const DETAILS_BLANK = { start: "", estimate: "", supportIds: [] as string[], waitingOnId: "" };
const EMPTY_TASKS: Task[] = [];

export default function Tasks() {
  const { data, isLoading } = useTasks();
  const tasks = data ?? EMPTY_TASKS;
  const { setStatus, create, update, remove, approve, sendBack } = useTaskMutations();
  const { data: clients = [] } = useClients();
  const { clientId: scopeId } = useClientContext();
  const { data: members = [] } = useWorkspaceMembers();
  const pickLabel = useMemo(() => memberPickerLabels(members), [members]);
  const { user } = useAuth();
  /* The filters are remembered per person until they change them (Reich's
     testing, 20 Oct 2026: "My tasks" reset to everyone's on every visit). */
  const filterKey = `madeea-task-filters-${user?.id ?? "anon"}`;
  const saved = useMemo(() => {
    try { return JSON.parse(localStorage.getItem(filterKey) ?? "{}") as Partial<Record<"who" | "client" | "prio" | "due", string>>; } catch { return {}; }
  }, [filterKey]);
  // Deep link from the client activity timeline: /tasks?task=<id>
  const [params, setParams] = useSearchParams();
  // "mine" | "all" | "unassigned" | a specific member id. ?who=mine comes from the Dashboard's count.
  const [who, setWho] = useState<string>(() => params.get("who") ?? saved.who ?? "all");
  const focusId = params.get("task");
  const [board, setBoard] = useState<Board>(group([]));
  const [activeId, setActiveId] = useState<string | null>(null);
  // Which column the card would land in right now. Drives the drop highlight.
  const [overCol, setOverCol] = useState<TaskStatus | null>(null);
  const { data: commentCounts = {} } = useCommentCounts();
  const { data: savedRows = [] } = useSaved();
  const { toggle: saveToggle } = useSavedMutations();
  const savedIds = new Set(savedRows.filter((s) => s.kind === "task").map((s) => s.target_id));
  const { data: myRole } = useMyRole();
  const isAdmin = atLeast(myRole, "admin");
  const { add: addComment } = useCommentMutations();

  /* ── AI quick actions (Abder's answer spec, 14 Oct 2026) ── */
  const [panel, setPanel] = useState<{ result: PrioritizeResult; at: Date } | null>(null);
  const [stuckRes, setStuckRes] = useState<StuckResult | null>(null);
  const [findingStuck, setFindingStuck] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [bd, setBd] = useState<{ taskId: string; state: "loading" | "steps" | "question" | "error"; steps?: Step[]; question?: string; error?: string } | null>(null);
  const [bdAnswer, setBdAnswer] = useState("");
  const [toast, setToast] = useState<{ message: string; undo: () => void } | null>(null);
  /* Said out loud when a "Needs approval" task is moved to Done before anyone
     approved it (QA Approvals check AP-01, 25 Nov 2026). The database refused it
     quietly and the card slid back, so it looked like a glitch. */
  const [gateNote, setGateNote] = useState<string | null>(null);
  useEffect(() => {
    if (!gateNote) return;
    const t = window.setTimeout(() => setGateNote(null), 7000);
    return () => window.clearTimeout(t);
  }, [gateNote]);
  const awaitingSignOff = (id: string, status: TaskStatus) => {
    if (status !== "done") return false;
    const t = tasks.find((x) => x.id === id);
    if (!t?.requires_approval || t.approved_at) return false;
    setGateNote(`"${t.title}" needs an owner or admin to approve it before it can be marked Done. Move it to Review and they'll see it in Approvals.`);
    return true;
  };
  const [tried, setTried] = useState(() => { try { return localStorage.getItem("madeea-ai-actions-tried") === "1"; } catch { return true; } });
  const markTried = () => { try { localStorage.setItem("madeea-ai-actions-tried", "1"); } catch { /* storage blocked */ } setTried(true); };
  const [q, setQ] = useState("");
  // Deck slide 5: Assignee, Client, Priority and Due date beside search.
  const [clientF, setClientF] = useState(saved.client ?? "all");
  const [prioF, setPrioF] = useState(saved.prio ?? "all");
  const [dueF, setDueF] = useState(saved.due ?? "all");
  useEffect(() => {
    try { localStorage.setItem(filterKey, JSON.stringify({ who, client: clientF, prio: prioF, due: dueF })); } catch { /* storage blocked */ }
  }, [filterKey, who, clientF, prioF, dueF]);
  // A remembered client or teammate that no longer exists falls back to everyone.
  useEffect(() => {
    if (clients.length && clientF !== "all" && !clients.some((c) => c.id === clientF)) setClientF("all");
  }, [clients, clientF]);
  useEffect(() => {
    if (members.length && !["all", "mine", "unassigned"].includes(who) && !members.some((m) => m.user_id === who)) setWho("all");
  }, [members, who]);
  // Delete asks first and goes to Recently deleted (Reich's testing, 20 Oct 2026).
  const [confirmDel, setConfirmDel] = useState<Task | null>(null);
  const [trashOpen, setTrashOpen] = useState(false);
  // Drives the drop-bounce animation on the card that was just released.
  const [justDroppedId, setJustDroppedId] = useState<string | null>(null);
  const [modal, setModal] = useState(false);
  const [templates, setTemplates] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState(BLANK);

  const me = members.find((m) => m.is_me);
  // MUST be memoised: this feeds a useEffect that calls setBoard. A fresh array on
  // every render meant the effect re-ran on every render, setting state, re-rendering,
  // rebuilding the array, an infinite loop ("Maximum update depth exceeded").
  const visible = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return tasks.filter((t) => {
      /* The client context, applied before anything else. A task with no
         client is deliberately excluded while scoped: internal work
         (recruiting, training) is not this client's work, and showing it under
         their name would misrepresent what they are being billed for. */
      if (scopeId && t.client_id !== scopeId) return false;
      if (who === "unassigned" && t.assignee_id) return false;
      if (who === "mine" && !isMine(t, me?.user_id ?? user?.id)) return false;
      if (who !== "all" && who !== "mine" && who !== "unassigned" && t.assignee_id !== who) return false;
      if (clientF !== "all" && t.client_id !== clientF) return false;
      if (prioF !== "all" && t.priority !== prioF) return false;
      if (dueF !== "all") {
        const day = t.due_at?.slice(0, 10);
        const diff = day ? Math.round((Date.parse(`${day}T12:00:00Z`) - Date.parse(`${todayIso()}T12:00:00Z`)) / 864e5) : null;
        if (dueF === "none" ? diff !== null : diff === null) return false;
        if (dueF === "overdue" && !(diff! < 0 && t.status !== "done")) return false;
        if (dueF === "today" && diff !== 0) return false;
        if (dueF === "week" && !(diff! >= 0 && diff! <= 7)) return false;
      }
      if (!needle) return true;
      /* Searches everything you might remember it by, including the reference
         and the notes: "the one about the printer" only finds it if the notes
         are searched, and they are where that sentence actually lives. */
      return [t.title, t.client_name, t.notes ?? "", t.blocker_note ?? "", taskRef(t.id)]
        .join(" ")
        .toLowerCase()
        .includes(needle);
    });
  }, [tasks, who, q, me?.user_id, user?.id, scopeId, clientF, prioF, dueF]);

  useEffect(() => { if (!activeId) setBoard(group(visible)); }, [visible, activeId]);

  /* What the AI actions read: every task, whatever the search and filters
     show (Abder: "prioritize ALL the tasks"). Only the client you are working
     as narrows it, since that is whose work this is. */
  const scoped = useMemo(() => (scopeId ? tasks.filter((t) => t.client_id === scopeId) : tasks), [tasks, scopeId]);

  /* Prioritize board: the AI reads every open task and decides today's order
     (Abder, 21 Oct 2026). Falls back to the rules if it can't be reached;
     the panel says which. */
  const [prioritizing, setPrioritizing] = useState(false);
  /* Whether the open panel has already been applied or dismissed, so a close
     that fires more than once (×, Discard and Escape all close it) counts once. */
  const panelSettled = useRef(true);
  const runPrioritize = async () => {
    markTried();
    setStuckRes(null);
    setBd(null);
    setPrioritizing(true);
    try {
      const t0 = performance.now();
      const result = await prioritizeWithAi(scoped, { now: new Date(), members, clients });
      track("ai_result_shown", { action: "prioritize_board", output_type: "panel", items_count: result.rows.length, changes_suggested: result.changes, latency_ms: Math.round(performance.now() - t0), used_ai: result.ai });
      panelSettled.current = false;
      setPanel({ result, at: new Date() });
    } finally {
      setPrioritizing(false);
    }
  };
  /* Find stuck tasks: the AI reads every open task with its time in stage
     (lib/taskStuckAi). Kept current afterwards: a task finished or deleted
     since drops off, and an edited one shows its new title. */
  const runFindStuck = async () => {
    markTried();
    setPanel(null);
    setBd(null);
    setFindingStuck(true);
    try {
      const t0 = performance.now();
      const result = await findStuckWithAi(scoped, { now: new Date(), members });
      track("ai_result_shown", { action: "find_stuck", output_type: "modal", items_count: result.rows.length, latency_ms: Math.round(performance.now() - t0), used_ai: result.ai });
      setStuckRes(result);
    } finally {
      setFindingStuck(false);
    }
  };
  const stuck = useMemo(() => {
    if (!stuckRes) return null;
    const byId = new Map(tasks.map((t) => [t.id, t]));
    const rows = stuckRes.rows.flatMap((r) => {
      const t = byId.get(r.task.id);
      return t && t.status !== "done" ? [{ ...r, task: t }] : [];
    });
    return { ...stuckRes, rows };
  }, [stuckRes, tasks]);
  const stuckIds = useMemo(() => new Set(stuck?.rows.map((r) => r.task.id) ?? []), [stuck]);

  /** Write the checked changes; Undo puts every one back for ten seconds. */
  function applyChanges(rows: RankedRow[]) {
    const write = (id: string, patch: Partial<Task>) =>
      patch.status ? (awaitingSignOff(id, patch.status) ? undefined : setStatus.mutate({ id, status: patch.status, method: "ai" })) : update.mutate({ id, ...patch } as Parameters<typeof update.mutate>[0]);
    for (const r of rows) if (r.change) write(r.task.id, r.change.patch);
    panelSettled.current = true;
    track("ai_result_applied", { action: "prioritize_board", changes_suggested: panel?.result.changes ?? rows.length, changes_applied: rows.length });
    setPanel(null);
    setToast({
      message: `Applied ${rows.length} ${rows.length === 1 ? "change" : "changes"}`,
      undo: () => { track("ai_result_dismissed", { action: "prioritize_board", how: "undo" }); for (const r of rows) if (r.change) write(r.task.id, r.change.undo); },
    });
  }

  function continueInChat() {
    if (!panel) return;
    const lines = panel.result.rows.map((r) =>
      `${r.rank ?? "-"}. ${r.task.title}: ${r.reason}${r.change ? ` Suggested: ${r.change.label} ${r.change.field === "assignee" ? "" : `${r.change.from} → `}${r.change.to}.` : ""}`);
    setPanel(null);
    useMadeline.getState().ask(`Here are the suggested priorities for my task board:\n${panel.result.summary}\n${lines.join("\n")}\n\nLet's talk them through.`, { send: true });
  }

  /* Break down a task: the selected card, or ask for one ("Pick a task first."). */
  async function runBreakdown(t: Task, answer?: string) {
    setPicking(false);
    setSelectedId(t.id);
    setPanel(null);
    setStuckRes(null);
    setBd({ taskId: t.id, state: "loading" });
    const t0 = performance.now();
    try {
      const r = await breakDownTask(t, t.client_name || null, answer);
      track("ai_result_shown", { action: "break_down", output_type: "steps" in r ? "inline" : "question", items_count: "steps" in r ? r.steps.length : 0, latency_ms: Math.round(performance.now() - t0) });
      setBd("steps" in r ? { taskId: t.id, state: "steps", steps: r.steps } : { taskId: t.id, state: "question", question: r.question });
      setBdAnswer("");
    } catch (e) {
      setBd({ taskId: t.id, state: "error", error: e instanceof Error ? e.message : "Couldn't break this task down." });
    }
  }
  function startBreakdown() {
    markTried();
    const t = visible.find((x) => x.id === selectedId && x.status !== "done");
    if (t) void runBreakdown(t);
    else setPicking(true);
  }
  function keepSteps(t: Task, steps: Step[]) {
    const before = t.subtasks ?? [];
    // Running Break down twice used to add the same steps again (3 Dec). Skip any
    // step already on the checklist, ignoring case and the "(~30 min)" estimate.
    const norm = (s: string) => s.replace(/\s*\(~\d+\s*min\)\s*$/i, "").trim().toLowerCase();
    const have = new Set(before.map((x) => norm(x.label)));
    const fresh = steps.filter((s) => { const k = norm(s.text); if (have.has(k)) return false; have.add(k); return true; });
    track("ai_result_applied", { action: "break_down", changes_suggested: steps.length, changes_applied: fresh.length });
    setBd(null);
    if (!fresh.length) { setGateNote(`These steps are already on the checklist of "${t.title}".`); return; }
    const added = fresh.map((s, i) => ({ id: `${Date.now()}-${i}`, label: s.minutes ? `${s.text} (~${s.minutes} min)` : s.text, done: false }));
    update.mutate({ id: t.id, subtasks: [...before, ...added] } as Parameters<typeof update.mutate>[0]);
    const skipped = steps.length - fresh.length;
    setToast({ message: `Added ${added.length} steps to "${t.title}"${skipped ? ` (${skipped} already there)` : ""}`, undo: () => update.mutate({ id: t.id, subtasks: before } as Parameters<typeof update.mutate>[0]) });
  }

  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  const bdRef = useRef<HTMLDivElement>(null);
  useOutsideClose(bdRef, () => {
    if (bd?.state === "steps") track("ai_result_dismissed", { action: "break_down", how: "outside" });
    setBd(null);
  }, bd?.state === "steps" || bd?.state === "error");
  const boardAi: BoardAi = {
    selectedId,
    stuckIds,
    picking,
    onCardClick: (t) => {
      if (picking) { if (t.status !== "done") void runBreakdown(t); return; }
      setSelectedId((cur) => (cur === t.id ? null : t.id));
    },
    // The steps, filled in place on the task, with Keep all / Undo.
    preview: (t) => {
      if (bd?.taskId !== t.id) return null;
      return (
        <div ref={bdRef} onPointerDown={stop} onClick={stop} className="mt-1.5 cursor-default rounded-lg border border-accent/40 bg-[var(--nav-active-bg)] p-2.5 text-xs">
          <p className="mb-1.5 flex items-center gap-1 font-semibold text-[color:var(--nav-active-text)]"><Sparkles size={12} /> Break down</p>
          {bd.state === "loading" && <p className="flex items-center gap-1.5 text-muted"><Loader2 size={12} className="animate-spin" /> Breaking this down…</p>}
          {bd.state === "error" && (
            <div className="space-y-1.5">
              <p className="text-red-500">{bd.error}</p>
              <div className="flex gap-1.5">
                <button className="btn-ghost border border-border px-2 py-1 text-xs" onClick={() => void runBreakdown(t)}>Try again</button>
                <button className="btn-ghost px-2 py-1 text-xs" onClick={() => setBd(null)}>Close</button>
              </div>
            </div>
          )}
          {bd.state === "question" && (
            <form className="space-y-1.5" onSubmit={(e) => { e.preventDefault(); if (bdAnswer.trim()) void runBreakdown(t, bdAnswer.trim()); }}>
              <p className="text-text">{bd.question}</p>
              <input className="input h-8 py-0 text-xs" autoFocus value={bdAnswer} onChange={(e) => setBdAnswer(e.target.value)} placeholder="Your answer" aria-label="Answer Madeline's question" />
              <div className="flex gap-1.5">
                <button type="submit" className="btn-primary px-2.5 py-1 text-xs" disabled={!bdAnswer.trim()}>Break down</button>
                <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => setBd(null)}>Cancel</button>
              </div>
            </form>
          )}
          {bd.state === "steps" && bd.steps && (
            <>
              <ol className="mb-2 space-y-1">
                {bd.steps.map((s, i) => (
                  <li key={i} className="flex gap-1.5 text-text">
                    <span className="mt-[3px] h-3 w-3 shrink-0 rounded-sm border border-border bg-surface" aria-hidden="true" />
                    <span className="min-w-0 flex-1">{s.text}</span>
                    {s.minutes && <span className="shrink-0 text-faint">~{s.minutes} min</span>}
                  </li>
                ))}
              </ol>
              <div className="flex gap-1.5">
                <button className="btn-primary px-2.5 py-1 text-xs" onClick={() => keepSteps(t, bd.steps!)}>Keep all</button>
                <button className="btn-ghost border border-border px-2.5 py-1 text-xs" onClick={() => { track("ai_result_dismissed", { action: "break_down", how: "undo" }); setBd(null); }}>Undo</button>
              </div>
            </>
          )}
        </div>
      );
    },
  };

  // Scroll the linked card into view and let the highlight fade, rather than
  // dumping the user on a board and making them hunt for the row.
  useEffect(() => {
    if (!focusId || isLoading) return;
    const el = document.querySelector(`[data-task-id="${focusId}"]`);
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
    const t = setTimeout(() => setParams({}, { replace: true }), 2500);
    return () => clearTimeout(t);
  }, [focusId, isLoading, setParams]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const byId = new Map(tasks.map((t) => [t.id, t]));
  const blockedIds = new Set(
    tasks.filter((t) => t.depends_on && byId.get(t.depends_on) && byId.get(t.depends_on)!.status !== "done").map((t) => t.id),
  );

  const columnOf = (id: string): TaskStatus | null => {
    if (id in board) return id as TaskStatus;
    return (Object.keys(board) as TaskStatus[]).find((k) => board[k].some((t) => t.id === id)) ?? null;
  };
  const activeTask = activeId ? Object.values(board).flat().find((t) => t.id === activeId) ?? null : null;

  // With a task open, Madeline knows which one "this task" is.
  const openTask = modal && editingId ? tasks.find((t) => t.id === editingId) ?? null : null;
  useMadelineContext(
    openTask ? taskItem(openTask, members.find((m) => m.user_id === openTask.assignee_id)?.name) : null,
  );

  function onDragStart(e: DragStartEvent) {
    setActiveId(String(e.active.id));
    setOverCol(columnOf(String(e.active.id)));
  }
  function onDragOver(e: DragOverEvent) {
    const { active, over } = e;
    if (!over) { setOverCol(null); return; }
    const from = columnOf(String(active.id));
    const to = columnOf(String(over.id));
    // Track the destination even when it has not changed, so the highlight
    // follows the pointer for the whole drag rather than only on the frame the
    // card crosses a boundary.
    setOverCol(to);
    if (!from || !to || from === to) return;
    setBoard((b) => {
      const moving = b[from].find((t) => t.id === active.id);
      if (!moving) return b;
      const overIdx = b[to].findIndex((t) => t.id === over.id);
      const insertAt = overIdx >= 0 ? overIdx : b[to].length;
      return {
        ...b,
        [from]: b[from].filter((t) => t.id !== active.id),
        [to]: [...b[to].slice(0, insertAt), { ...moving, status: to }, ...b[to].slice(insertAt)],
      };
    });
  }
  function onDragEnd(e: DragEndEvent) {
    const { active, over } = e;
    setActiveId(null);
    setOverCol(null);
    // Trigger the drop bounce on the released card, then clear it.
    const droppedId = String(active.id);
    setJustDroppedId(droppedId);
    window.setTimeout(() => setJustDroppedId((cur) => (cur === droppedId ? null : cur)), 450);
    if (!over) return;
    const col = columnOf(String(active.id));
    if (col) {
      setBoard((b) => {
        const oldIdx = b[col].findIndex((t) => t.id === active.id);
        const newIdx = b[col].findIndex((t) => t.id === over.id);
        if (oldIdx >= 0 && newIdx >= 0 && oldIdx !== newIdx) return { ...b, [col]: arrayMove(b[col], oldIdx, newIdx) };
        return b;
      });
    }
    const serverTask = tasks.find((t) => t.id === active.id);
    if (serverTask && col && serverTask.status !== col) {
      // Not yet approved: back to its own column at once, with the reason.
      if (awaitingSignOff(serverTask.id, col)) { setBoard(group(visible)); return; }
      setStatus.mutate({ id: serverTask.id, status: col, method: "drag" });
    }
  }

  /* `status` comes from whichever column's Add was clicked, so a task created
     in In Progress starts there instead of appearing in To Do to be dragged. */
  function startCreate(status: TaskStatus = "todo") { setForm({ ...BLANK, status }); setEditingId(null); setModal(true); }
  function startEdit(t: Task) {
    track("task_opened", { stage: t.status, is_overdue: !!t.due_at && t.status !== "done" && t.due_at.slice(0, 10) < todayIso() });
    setForm({ title: t.title, priority: t.priority, due: t.due_at ? t.due_at.slice(0, 10) : "", subtasks: t.subtasks ?? [], recurrence: t.recurrence ?? "none", dependsOn: t.depends_on ?? "", clientId: clients.find((c) => c.name === t.client_name)?.id ?? "", assigneeId: t.assignee_id ?? "", blockerNote: t.blocker_note ?? "", clientBlocker: t.client_visible_blocker ?? "", notes: t.notes ?? "", progress: t.progress ?? [], attachments: t.attachments ?? [], status: t.status, requiresApproval: t.requires_approval ?? false,
      start: t.start_at ? t.start_at.slice(0, 10) : "", estimate: t.estimate_hours ? String(t.estimate_hours) : "", supportIds: t.support_ids ?? [], waitingOnId: t.waiting_on_id ?? "" });
    setEditingId(t.id); setModal(true);
  }
  function fromTemplate(t: TaskTemplate) {
    track("template_used", { template_id: t.name });
    setForm({ title: t.title, priority: t.priority, due: "", recurrence: "none", dependsOn: "", clientId: "", assigneeId: "", blockerNote: "", clientBlocker: "", notes: "", progress: [], attachments: [], status: "todo", requiresApproval: false, ...DETAILS_BLANK, subtasks: t.subtasks.map((l, i) => ({ id: `${Date.now()}-${i}`, label: l, done: false })) });
    setEditingId(null); setTemplates(false); setModal(true);
  }
  /* Start after due, or an estimate out of range: say so beside the field and
     hold the save, rather than let the database refuse it. */
  const estimateNum = form.estimate.trim() ? Number(form.estimate) : null;
  const detailsError =
    form.start && form.due && form.start > form.due ? "The start date is after the due date."
    : estimateNum !== null && !(estimateNum > 0 && estimateNum <= 999) ? "Estimate must be between 0.25 and 999 hours."
    : null;

  function submit() {
    if (!form.title.trim() || detailsError) return;
    /* 0115's fields go only when they hold something, or held something
       before: a save that never touches them keeps working on a database
       where 0115 has not been run yet. */
    const before = editingId ? tasks.find((t) => t.id === editingId) : undefined;
    const details: { start_at?: string | null; estimate_hours?: number | null; support_ids?: string[]; waiting_on_id?: string | null } = {};
    if (form.start || before?.start_at) details.start_at = form.start || null;
    if (estimateNum !== null || before?.estimate_hours) details.estimate_hours = estimateNum;
    if (form.supportIds.length || before?.support_ids?.length) details.support_ids = form.supportIds;
    if (form.waitingOnId || before?.waiting_on_id) details.waiting_on_id = form.waitingOnId || null;
    const payload = {
      ...details,
      title: form.title.trim(), priority: form.priority, due_at: form.due || null,
      subtasks: form.subtasks.filter((s) => s.label.trim()), recurrence: form.recurrence, depends_on: form.dependsOn || null,
      client_id: form.clientId || null,
      assignee_id: form.assigneeId || null,
      status: form.status,
      requires_approval: form.requiresApproval,
      // A reason means it's blocked; clearing the reason unblocks it. One field
      // rather than a checkbox you can leave contradicting the note.
      blocked: Boolean(form.blockerNote.trim()),
      blocker_note: form.blockerNote.trim() || null,
      client_visible_blocker: form.clientBlocker.trim() || null,
      notes: form.notes.trim() || null,
      progress: form.progress,
      attachments: form.attachments,
    };
    /* Done picked in the edit window before approval: save the other changes,
       keep the status it had, and say why (AP-01). */
    if (editingId && awaitingSignOff(editingId, payload.status)) {
      payload.status = tasks.find((t) => t.id === editingId)?.status ?? payload.status;
    }
    if (editingId) update.mutate({ id: editingId, ...payload });
    else create.mutate(payload);
    setForm(BLANK); setEditingId(null); setModal(false);
  }
  const saving = create.isPending || update.isPending;

  const addSub = () => setForm((f) => ({ ...f, subtasks: [...f.subtasks, { id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, label: "", done: false }] }));
  const setSub = (id: string, patch: Partial<Subtask>) => setForm((f) => ({ ...f, subtasks: f.subtasks.map((s) => (s.id === id ? { ...s, ...patch } : s)) }));
  const delSub = (id: string) => setForm((f) => ({ ...f, subtasks: f.subtasks.filter((s) => s.id !== id) }));

  return (
    <div>
      <ClientScopeBanner note="Tasks with no client attached are hidden." />
      <PageHeader
        title="Tasks"
        titleAside={
          <div className="flex flex-wrap items-center gap-1.5" aria-label="AI actions">
            {([
              ["Prioritize board", runPrioritize],
              ["Break down a task", startBreakdown],
              ["Find stuck tasks", runFindStuck],
            ] as const).map(([label, run]) => (
              <button
                key={label}
                type="button"
                title={AI_ACTION_HELP[label]}
                onClick={() => { track("ai_action_clicked", { action: label, page: "/tasks" }); void run(); }}
                disabled={!(label === "Break down a task" ? visible : scoped).some((t) => t.status !== "done") || (label === "Prioritize board" && prioritizing) || (label === "Find stuck tasks" && findingStuck)}
                className={cn(
                  "flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-accent/50 bg-[var(--nav-active-bg)] px-3 text-xs font-semibold text-[color:var(--nav-active-text)] transition-colors hover:border-accent hover:bg-accent hover:text-white disabled:pointer-events-none disabled:opacity-40",
                  !tried && "ai-attention",
                )}
              >
                {label === "Prioritize board" && prioritizing ? <><Loader2 size={12} className="animate-spin" /> Reviewing your board…</>
                  : label === "Find stuck tasks" && findingStuck ? <><Loader2 size={12} className="animate-spin" /> Checking your board…</>
                  : <><Sparkles size={12} /> {label}</>}
              </button>
            ))}
          </div>
        }
        action={
          <div className="flex gap-2">
            <button className="btn-ghost border border-border" onClick={() => setTrashOpen(true)} title="Deleted tasks, kept for 30 days"><Trash2 size={15} /> <span className="hidden sm:inline">Recently deleted</span></button>
            <button className="btn-ghost border border-border" onClick={() => setTemplates(true)}><Copy size={15} /> Templates</button>
            {/* Wrapped, not passed directly: startCreate's first argument is the
                column to create in, and onClick would hand it a MouseEvent. */}
            <button className="btn-primary" onClick={() => startCreate()}><Plus size={15} /> New task</button>
          </div>
        }
      />

      {/* A short how-to, once, until an AI action is used or the tip is closed
          (6 Nov 2026 call: show people how the quick actions work). */}
      {!tried && (
        <div className="mb-3 flex items-start gap-2.5 rounded-lg border border-accent/40 bg-[var(--nav-active-bg)] px-3 py-2.5 text-[13px]">
          <Sparkles size={15} className="mt-0.5 shrink-0 text-accent" />
          <div className="min-w-0 flex-1 space-y-0.5 text-muted">
            <p className="font-semibold text-[color:var(--nav-active-text)]">Madeline can read your board for you</p>
            {Object.entries(AI_ACTION_HELP).map(([label, help]) => (
              <p key={label}><b className="text-text">{label}:</b> {help}</p>
            ))}
          </div>
          <button className="shrink-0 text-xs font-semibold text-accent-soft hover:underline" onClick={markTried}>Got it</button>
        </div>
      )}

      {picking && (
        <div className="mb-3 flex items-center gap-2 rounded-lg border border-accent/40 bg-[var(--nav-active-bg)] px-3 py-2 text-sm text-[color:var(--nav-active-text)]">
          <Sparkles size={14} /> Pick a task first: click the card you want broken down.
          <button className="ml-auto text-xs font-semibold hover:underline" onClick={() => setPicking(false)}>Cancel</button>
        </div>
      )}

      {/* One row of filters (28 Sep audit: the old two rows, three chips plus one
          per teammate plus a view switch, read as clutter). Search first,
          because on a board of forty typing three letters beats working out
          whose it was; then whose tasks, as one dropdown that holds everyone. */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[12rem] flex-1 sm:max-w-xs">
          <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
          <input
            className="input pl-9"
            placeholder="Search tasks"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="Search tasks"
          />
          {q && (
            <button
              className="absolute right-3 top-1/2 -translate-y-1/2 text-faint hover:text-zinc-100"
              onClick={() => setQ("")}
              aria-label="Clear search"
            >
              <X size={14} />
            </button>
          )}
        </div>
        <select
          className="input w-auto"
          value={who}
          onChange={(e) => { setWho(e.target.value); track("task_filter_applied", { filter: "assignee", value: ["all", "mine", "unassigned"].includes(e.target.value) ? e.target.value : "member", value_count: 1 }); }}
          aria-label="Whose tasks"
        >
          <option value="all">Assignee: Anyone</option>
          <option value="mine">My tasks</option>
          <option value="unassigned">Unassigned</option>
          {members.length > 0 && (
            <optgroup label="Assigned to">
              {members.map((m) => <option key={m.user_id} value={m.user_id}>{(pickLabel[m.user_id] ?? m.name).replace(/ (you)$/, "")}</option>)}
            </optgroup>
          )}
        </select>
        {!scopeId && (
          <select className="input w-auto" value={clientF} onChange={(e) => { setClientF(e.target.value); track("task_filter_applied", { filter: "client", value_count: e.target.value === "all" ? 0 : 1 }); }} aria-label="Client">
            <option value="all">Client: All</option>
            {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        )}
        <select className="input w-auto" value={prioF} onChange={(e) => { setPrioF(e.target.value); track("task_filter_applied", { filter: "priority", value: e.target.value, value_count: e.target.value === "all" ? 0 : 1 }); }} aria-label="Priority">
          <option value="all">Priority: All</option>
          {Object.entries(priorityLabel).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <select className="input w-auto" value={dueF} onChange={(e) => { setDueF(e.target.value); track("task_filter_applied", { filter: "due_date", value: e.target.value, value_count: e.target.value === "all" ? 0 : 1 }); }} aria-label="Due date">
          <option value="all">Due date: Any</option>
          <option value="overdue">Overdue</option>
          <option value="today">Due today</option>
          <option value="week">Next 7 days</option>
          <option value="none">No due date</option>
        </select>
      </div>

      {stuck && (
        <StuckCard
          rows={stuck.rows}
          checked={stuck.checked}
          summary={stuck.summary}
          ai={stuck.ai}
          onClose={() => { track("ai_result_dismissed", { action: "find_stuck", how: "close" }); setStuckRes(null); }}
          onOpen={(r: StuckRow) => startEdit(r.task)}
          onSetDate={(r: StuckRow, day: string) => {
            const before = r.task.due_at;
            update.mutate({ id: r.task.id, due_at: day } as Parameters<typeof update.mutate>[0]);
            setToast({ message: `New due date for "${r.task.title}"`, undo: () => update.mutate({ id: r.task.id, due_at: before } as Parameters<typeof update.mutate>[0]) });
          }}
          onNudge={(r: StuckRow) => addComment.mutate({ taskId: r.task.id, body: "Nudge: any update on this one? It hasn't moved in a while." })}
        />
      )}

      <BoardAiContext.Provider value={boardAi}>
      {isLoading ? (
        <div className="grid gap-3 md:grid-cols-3 xl:grid-cols-5">
          {COLUMNS.map((col) => (
            <div key={col.key} className="space-y-3">
              <SkeletonCard lines={2} />
              <SkeletonCard lines={3} />
            </div>
          ))}
        </div>
      ) : (
        <DndContext sensors={sensors} collisionDetection={closestCorners} onDragStart={onDragStart} onDragOver={onDragOver} onDragEnd={onDragEnd} onDragCancel={() => { setActiveId(null); setOverCol(null); }}>
          {/* One row of five on wide screens (deck slide 5). */}
          <div className="grid gap-3 md:grid-cols-3 xl:grid-cols-5">
            {COLUMNS.map((col) => (
              <Column key={col.key} status={col.key} label={col.label} dot={col.dot} wash={col.wash} edge={col.edge} items={board[col.key]} blockedIds={blockedIds} onDelete={(t) => setConfirmDel(t)} onToggleSub={(t, subId) => update.mutate({ id: t.id, subtasks: t.subtasks.map((s) => (s.id === subId ? { ...s, done: !s.done } : s)) } as Parameters<typeof update.mutate>[0])} onEdit={startEdit} onComplete={(id) => { if (!awaitingSignOff(id, "done")) setStatus.mutate({ id, status: "done" }); }} onAdd={startCreate} onSave={(t) => saveToggle.mutate({ kind: "task", targetId: t.id, label: t.title, saved: savedIds.has(t.id) })} savedIds={savedIds} commentCounts={commentCounts} focusId={focusId} justDroppedId={justDroppedId} dropActive={activeId !== null && overCol === col.key} />
            ))}
          </div>
          <DragOverlay dropAnimation={{ duration: 200, easing: "cubic-bezier(0.18, 0.67, 0.6, 1.22)" }}>
            {activeTask ? (
              <div className="card-dragging rounded-lg">
                <CardBody task={activeTask} blocked={blockedIds.has(activeTask.id)} overlay />
              </div>
            ) : null}
          </DragOverlay>
        </DndContext>
      )}

      </BoardAiContext.Provider>

      {panel && (
        <PrioritizePanel
          result={panel.result}
          generatedAt={panel.at}
          onClose={(how) => {
            if (!panelSettled.current) { panelSettled.current = true; track("ai_result_dismissed", { action: "prioritize_board", how }); }
            setPanel(null);
          }}
          onRefresh={runPrioritize}
          onOpenTask={(r) => setParams({ task: r.task.id })}
          onApply={applyChanges}
          onContinueInChat={continueInChat}
        />
      )}
      {toast && <UndoToast message={toast.message} onUndo={toast.undo} onDone={() => setToast(null)} />}
      {gateNote && (
        <div role="alert" className="fixed bottom-6 left-1/2 z-[90] flex max-w-md -translate-x-1/2 items-start gap-2 rounded-xl border border-violet-500/40 bg-surface px-4 py-3 text-sm shadow-lg">
          <ShieldCheck size={16} className="mt-0.5 shrink-0 text-violet-400" />
          <span className="min-w-0 flex-1">{gateNote}</span>
          <button className="shrink-0 text-faint hover:text-text" onClick={() => setGateNote(null)} aria-label="Dismiss">×</button>
        </div>
      )}

      <DeleteTaskDialog
        task={confirmDel}
        pending={remove.isPending}
        onCancel={() => setConfirmDel(null)}
        onConfirm={() => {
          const t = confirmDel;
          if (!t) return;
          remove.mutate(t.id, { onSuccess: () => setConfirmDel(null) });
        }}
      />
      <RecentlyDeleted open={trashOpen} onClose={() => setTrashOpen(false)} />
      {remove.isError && (
        <p role="alert" className="fixed bottom-4 left-1/2 z-[80] -translate-x-1/2 rounded-lg bg-red-600 px-3 py-2 text-sm text-white shadow-lg">
          Couldn't delete the task: {remove.error instanceof Error ? remove.error.message : "please try again."}
        </p>
      )}

      {/* Add / Edit */}
      <Modal open={modal} onClose={() => { setModal(false); setEditingId(null); }}>
        <h2 className="mb-4 text-lg font-semibold">{editingId ? "Edit task" : "New task"}</h2>
        <div className="space-y-3">
          <div>
            <label className="field-label">Title</label>
            <input className="input" autoFocus maxLength={200} value={form.title} onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} placeholder="e.g. Draft investor update" />
          </div>
          <div className="grid grid-cols-3 gap-3">
            {/* Status was only changeable by dragging, which meant no way to move
                a task from the detail view at all, and no way at all on a phone. */}
            <div>
              <label className="field-label" htmlFor="task-status">Status</label>
              <select id="task-status" className="input" value={form.status} onChange={(e) => setForm((f) => ({ ...f, status: e.target.value as TaskStatus }))}>
                {COLUMNS.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
              </select>
            </div>
            <div>
              <label className="field-label">Priority</label>
              <select className="input" value={form.priority} onChange={(e) => setForm((f) => ({ ...f, priority: e.target.value as Priority }))}>
                <option value="urgent">Urgent</option><option value="high">High</option><option value="normal">Normal</option><option value="low">Low</option>
              </select>
            </div>
            <div>
              <label className="field-label">Due date</label>
              <input type="date" className="input" value={form.due} onChange={(e) => setForm((f) => ({ ...f, due: e.target.value }))} />
            </div>
          </div>

          {/* The timeline (1 Dec 2026 call): when the work starts and how long
              it should take, to compare with the time it really spends in each
              stage (Activity log). Optional. */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="field-label" htmlFor="task-start">Start date (optional)</label>
              <input id="task-start" type="date" className="input" value={form.start} max={form.due || undefined} onChange={(e) => setForm((f) => ({ ...f, start: e.target.value }))} />
            </div>
            <div>
              <label className="field-label" htmlFor="task-estimate">Estimate, hours (optional)</label>
              <input id="task-estimate" type="number" inputMode="decimal" min={0.25} max={999} step={0.25} className="input" placeholder="e.g. 2" value={form.estimate} onChange={(e) => setForm((f) => ({ ...f, estimate: e.target.value }))} />
            </div>
          </div>

          <div>
            <label className="field-label">Checklist</label>
            <div className="space-y-1.5">
              {form.subtasks.map((st) => (
                <div key={st.id} className="flex items-center gap-2">
                  <input type="checkbox" className="h-4 w-4 accent-[#fd5812]" checked={st.done} onChange={(e) => setSub(st.id, { done: e.target.checked })} />
                  <input className="input flex-1 py-1.5 text-sm" value={st.label} onChange={(e) => setSub(st.id, { label: e.target.value })} placeholder="Checklist item" />
                  <button className="text-faint hover:text-red-400" onClick={() => delSub(st.id)} aria-label="Remove item"><X size={14} /></button>
                </div>
              ))}
              <button className="text-xs text-accent-soft hover:underline" onClick={addSub}>+ Add checklist item</button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="field-label">Repeat</label>
              <select className="input" value={form.recurrence} onChange={(e) => setForm((f) => ({ ...f, recurrence: e.target.value as Recurrence }))}>
                <option value="none">Don't repeat</option><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option>
              </select>
            </div>
            <div>
              <label className="field-label">Depends on task</label>
              <select className="input" value={form.dependsOn} onChange={(e) => setForm((f) => ({ ...f, dependsOn: e.target.value }))}>
                <option value="">None</option>
                {tasks.filter((t) => t.id !== editingId).map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
              </select>
            </div>
          </div>

          {/* §5.3, the trust dial: an EA can be given more rope over time by
              leaving this off, without the agency losing the ability to catch
              something before the client sees it. */}
          <label className="flex cursor-pointer items-start gap-2.5 rounded-lg bg-surface-2 px-3 py-2.5">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={form.requiresApproval}
              onChange={(e) => setForm((f) => ({ ...f, requiresApproval: e.target.checked }))}
            />
            <span className="flex-1">
              <span className="block text-[13px] font-medium">Needs approval before it can be completed</span>
              <span className="block text-[11px] text-faint">
                For work a client sees, an email to their customer, a published post, an invoice.
                It waits in Review until an admin signs it off.
              </span>
            </span>
          </label>

          <div>
            <label className="field-label" htmlFor="task-blocker">What's blocking this? (optional)</label>
            <input
              id="task-blocker"
              className="input"
              placeholder="e.g. Waiting on the client's signed contract"
              value={form.blockerNote}
              onChange={(e) => setForm((f) => ({ ...f, blockerNote: e.target.value }))}
            />
            <p className="mt-1 text-[11px] text-faint">Fill this in and the task shows as blocked, and it lands in your EOD report by itself.</p>
          </div>

          {/* The client reads THIS one and never the field above. 0072 keeps
              blocker_note unpublished because it is written to yourself and to
              your EOD; but the most common blocker on an assistant task is the
              client themselves, and "1 blocked" with no reason is how a task
              sits for a week over a login nobody asked for. */}
          <div>
            <label className="field-label" htmlFor="task-client-blocker">What do you need from the client? (optional)</label>
            <input
              id="task-client-blocker"
              className="input"
              placeholder="e.g. Access to the bank portal"
              value={form.clientBlocker}
              onChange={(e) => setForm((f) => ({ ...f, clientBlocker: e.target.value }))}
            />
            <p className="mt-1 text-[11px] text-faint">Shown to the client in their portal, in these exact words. Leave it empty and they see only that the task is blocked.</p>
          </div>

          {/* R-4.7.3. Kept apart from the blocker field above on purpose: that
              one means blocked-and-why and feeds the EOD's blockers list, so
              "spoke to the printer" must not end up in it. */}
          <div>
            <label className="field-label" htmlFor="task-notes">Notes (optional)</label>
            <textarea
              id="task-notes"
              className="input min-h-[84px] resize-y"
              placeholder="Anything worth remembering about this task. Context, a phone number, what you tried."
              value={form.notes}
              onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
            />
          </div>

          {/* R-4.7.2. A research or deliverable task produces an output, and the
              output belongs on the task rather than in someone's inbox. */}
          <AttachmentsField
            items={form.attachments}
            onChange={(attachments) => setForm((f) => ({ ...f, attachments }))}
          />

          {/* R-4.7.4. Only on an existing task: progress is a log of what
              happened, and nothing has happened yet on one being created. */}
          {editingId && (
            <ProgressField
              items={form.progress}
              onAdd={(body) =>
                setForm((f) => ({ ...f, progress: [{ at: new Date().toISOString(), body }, ...f.progress] }))
              }
            />
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="field-label">Client</label>
              <select className="input" value={form.clientId} onChange={(e) => setForm((f) => ({ ...f, clientId: e.target.value }))}>
                <option value="">No client</option>
                {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
            <div>
              <label className="field-label">Assignee (responsible)</label>
              <select className="input" value={form.assigneeId} onChange={(e) => setForm((f) => ({ ...f, assigneeId: e.target.value }))}>
                <option value="">Unassigned</option>
                {members.map((m) => <option key={m.user_id} value={m.user_id}>{pickLabel[m.user_id] ?? m.name}</option>)}
              </select>
            </div>
          </div>

          {/* Who else is involved (1 Dec 2026 call), for the Delegation Coach and
              reports: whose help it needs, and who is holding it up right now. */}
          <div>
            <span className="field-label">Support needed from (optional)</span>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Support needed from">
              {members.filter((m) => m.user_id !== form.assigneeId).map((m) => {
                const on = form.supportIds.includes(m.user_id);
                const full = !on && form.supportIds.length >= 10;
                return (
                  <button
                    key={m.user_id}
                    type="button"
                    aria-pressed={on}
                    disabled={full}
                    onClick={() => setForm((f) => ({ ...f, supportIds: on ? f.supportIds.filter((x) => x !== m.user_id) : [...f.supportIds, m.user_id] }))}
                    className={cn(
                      "flex h-7 items-center gap-1 rounded-full border px-2.5 text-xs font-medium transition-colors disabled:opacity-40",
                      on ? "border-accent bg-accent/15 text-accent-soft" : "border-border text-muted hover:text-text",
                    )}
                  >
                    {on && <Check size={12} />} {pickLabel[m.user_id] ?? m.name}
                  </button>
                );
              })}
            </div>
          </div>
          <div>
            <label className="field-label" htmlFor="task-waiting-on">Waiting on (optional)</label>
            <select id="task-waiting-on" className="input" value={form.waitingOnId} onChange={(e) => setForm((f) => ({ ...f, waitingOnId: e.target.value }))}>
              <option value="">Nobody</option>
              {members.map((m) => <option key={m.user_id} value={m.user_id}>{pickLabel[m.user_id] ?? m.name}</option>)}
            </select>
            <p className="mt-1 text-[11px] text-faint">The person holding it up right now. Use "What's blocking this?" above for the reason.</p>
          </div>

          {detailsError && <p role="alert" className="text-xs text-red-500">{detailsError}</p>}

          <button className="btn-primary w-full" onClick={submit} disabled={!form.title.trim() || saving || !!detailsError}>
            {saving ? "Saving…" : editingId ? "Save changes" : "Add Task"}
          </button>

          {/* Sign-off is separate from saving, and separate from completing.
              Approving and closing in one click would make "approved" mean
              somebody pressed a button, not that somebody read the work. */}
          {editingId && form.requiresApproval && (() => {
            const t = tasks.find((x) => x.id === editingId);
            if (t?.approved_at) {
              return (
                <p className="flex items-center gap-1.5 rounded-lg bg-emerald-500/10 px-3 py-2 text-[12px] text-emerald-400">
                  <ShieldCheck size={13} /> Approved, this can now be completed.
                </p>
              );
            }
            return isAdmin ? (
              <div className="space-y-2">
                {t?.returned_at && t.return_reason ? (
                  t.status === "review" ? (
                    <p className="rounded-lg bg-violet-500/10 px-3 py-2 text-[12px] text-violet-300">Resubmitted after changes. Earlier feedback: {t.return_reason}</p>
                  ) : (
                    <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-[12px] text-amber-400">Sent back: {t.return_reason}</p>
                  )
                ) : null}
                <div className="flex gap-2">
                  <button className="btn-ghost flex-1 border border-violet-500/40 text-violet-300" onClick={() => approve.mutate(editingId)} disabled={approve.isPending}>
                    <ShieldCheck size={15} /> {approve.isPending ? "Approving…" : "Approve this work"}
                  </button>
                  <button className="btn-ghost border border-border" onClick={() => {
                    const r = window.prompt("What needs changing? The task goes back to In progress with this note.");
                    if (r && r.trim()) sendBack.mutate({ id: editingId, reason: r.trim() });
                  }} disabled={sendBack.isPending}>
                    Send back
                  </button>
                </div>
              </div>
            ) : t?.returned_at && t.return_reason && t.status === "review" ? (
              <p className="rounded-lg bg-violet-500/10 px-3 py-2 text-[12px] text-violet-300">
                Resubmitted. Waiting on an admin to sign this off. Earlier feedback: {t.return_reason}
              </p>
            ) : t?.returned_at && t.return_reason ? (
              <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-[12px] text-amber-400">
                Sent back for changes: {t.return_reason}
              </p>
            ) : (
              <p className="rounded-lg bg-violet-500/10 px-3 py-2 text-[12px] text-violet-300">
                Waiting on an admin to sign this off before it can be completed.
              </p>
            );
          })()}

          {/* Only on a task that exists. There is nothing to comment on, and no
              id to hang a comment from, until it has been created. */}
          {editingId && <TaskThread taskId={editingId} hasClient={!!tasks.find((t) => t.id === editingId)?.client_id} estimateHours={tasks.find((t) => t.id === editingId)?.estimate_hours} />}
        </div>
      </Modal>

      {/* Templates */}
      <Modal open={templates} onClose={() => setTemplates(false)}>
        <h2 className="mb-1 text-lg font-semibold">Start from a template</h2>
        <p className="mb-4 text-sm text-muted">Common EA tasks. Creates a task with its checklist ready to tweak.</p>
        <div className="space-y-2">
          {TASK_TEMPLATES.map((t) => (
            <button key={t.name} onClick={() => fromTemplate(t)} className="flex w-full flex-col rounded-lg border border-border p-3 text-left transition-colors hover:border-accent/40">
              <span className="text-sm font-medium">{t.title}</span>
              <span className="mt-0.5 text-xs text-faint">{t.subtasks.length} steps · {priorityLabel[t.priority]}</span>
            </button>
          ))}
        </div>
      </Modal>
    </div>
  );
}
