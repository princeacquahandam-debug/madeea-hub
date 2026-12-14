import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Award, BookOpen, Copy, Download, Eye, Layers, MessageSquare, Pencil, Plus, Route as RouteIcon, Sparkles, Star, Trash2, Users } from "lucide-react";
import {
  ago, fmtDate, pct, plural, useCourseCompletion, useCourseStats, useCourses, usePathCourses, usePathLearners, usePathReport, usePaths, useStudioPeople,
  type Course, type PathLearner,
} from "@/lib/api";
import { errText, mediaUrl, supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";
import { Empty, Loading, PageTitle } from "@/components/Shell";
import { CourseIcon } from "@/components/CourseIcon";

interface ReviewRow { id: string; course_id: string; course: string; learner: string; rating: number; comment: string | null; created_at: string }

const useReviews = () => useQuery({
  queryKey: ["reviews"],
  queryFn: async () => { const { data, error } = await supabase.rpc("acad_review_list"); if (error) throw error; return data as ReviewRow[]; },
});

export function useNewCourse() {
  const nav = useNavigate();
  const qc = useQueryClient();
  const [err, setErr] = useState<string | null>(null);
  const create = async () => {
    setErr(null);
    const { data, error } = await supabase.from("acad_courses").insert({ title: "Untitled course" }).select("id").single();
    if (error) { setErr(errText(error)); return; }
    // Start with Module 1 and Lesson 1 ready to write in (16 Nov testing).
    const { data: mod } = await supabase.from("acad_modules").insert({ course_id: data.id, title: "Module 1", position: 0 }).select("id").single();
    if (mod) await supabase.from("acad_lessons").insert({ module_id: mod.id, title: "Lesson 1", position: 0, blocks: [{ type: "text", md: "" }] });
    await qc.invalidateQueries({ queryKey: ["courses"] });
    nav(`/studio/courses/${data.id}`);
  };
  return { create, err };
}

export function Stars({ n, size = 13 }: { n: number; size?: number }) {
  return <span className="inline-flex" aria-label={`${n.toFixed(1)} out of 5`}>{[1, 2, 3, 4, 5].map((i) => <Star key={i} size={size} className={i <= Math.round(n) ? "fill-warn text-warn" : "text-faint"} />)}</span>;
}

const levelLabel = (l: string) => l[0].toUpperCase() + l.slice(1);

/** Dashboard (PRD 3, screen 1): the state of the academy at a glance. */
export function StudioOverview() {
  const { me } = useAuth();
  const courses = useCourses();
  const paths = usePaths();
  const people = useStudioPeople();
  const reviews = useReviews();
  const stats = useCourseStats();
  const report = usePathReport();
  if (courses.isLoading || paths.isLoading) return <Loading />;

  const all = courses.data ?? [];
  const ppl = people.data ?? [];
  const live = all.filter((c) => c.status === "published").length;
  const livePaths = (paths.data ?? []).filter((p) => p.status === "published").length;
  const weekAgo = Date.now() - 7 * 86400000;
  const active = ppl.filter((p) => p.last_active && new Date(p.last_active).getTime() > weekAgo).length;
  const certs = ppl.reduce((s, p) => s + p.certificates, 0);
  const avg = reviews.data?.length ? reviews.data.reduce((s, r) => s + r.rating, 0) / reviews.data.length : null;
  const stalled = ppl.filter((p) => p.stalled).length;
  const statOf = (id: string) => stats.data?.find((s) => s.course_id === id);
  const recent = [...all].sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, 5);
  const first = (me?.name ?? "").trim().split(/\s+/)[0];

  const tiles: { value: React.ReactNode; label: string; to: string }[] = [
    { value: <>{live}<span className="text-sm font-semibold text-faint">/{all.length}</span></>, label: "Published courses", to: "/studio/courses" },
    { value: <>{livePaths}<span className="text-sm font-semibold text-faint">/{paths.data?.length ?? 0}</span></>, label: "Live paths", to: "/studio/paths" },
    { value: ppl.length, label: `Learners · ${active} active this week`, to: "/studio/learners" },
    { value: certs, label: "Certificates issued", to: "/studio/reports" },
    { value: avg != null ? <span className="flex items-center gap-1.5">{avg.toFixed(1)}<Star size={16} className="fill-warn text-warn" /></span> : "—", label: avg != null ? `Average rating · ${plural(reviews.data!.length, "review")}` : "No reviews yet", to: "/studio/reviews" },
  ];

  return (
    <>
      <PageTitle eyebrow="Academy Studio" title={first ? `Good to see you, ${first}` : "Studio"}
        actions={<Link to="/studio/create" className="btn-primary"><Sparkles size={15} />Create with AI</Link>} />

      {all.length === 0 ? (
        <section className="card mb-6 flex flex-col items-center gap-3 px-6 py-12 text-center">
          <span className="grid h-12 w-12 place-items-center rounded-xl bg-accent/15 text-accent-soft"><Sparkles size={22} /></span>
          <h2 className="text-lg font-bold">No courses yet. Create your first one with AI.</h2>
          <p className="max-w-md text-sm text-muted">Describe a topic or upload your own documents, and the AI drafts the outline, lessons, flashcards and a knowledge check for every module. You review and edit everything before it goes live.</p>
          <div className="flex flex-wrap justify-center gap-2"><Link to="/studio/create" className="btn-primary"><Sparkles size={15} />Create with AI</Link><Link to="/studio/courses" className="btn">Start a blank course</Link></div>
        </section>
      ) : null}

      <div className="card mb-5 grid grid-cols-2 divide-border sm:grid-cols-3 lg:grid-cols-5 lg:divide-x">
        {tiles.map((t) => (
          <Link key={t.label} to={t.to} className="min-w-0 px-4 py-3 hover:bg-surface-2">
            <p className="num text-xl font-extrabold">{t.value}</p>
            <p className="truncate text-xs text-muted">{t.label}</p>
          </Link>
        ))}
      </div>

      {stalled > 0 && (
        <Link to="/studio/learners" className="mb-5 flex items-center gap-3 rounded-xl border border-warn/40 bg-warn/10 px-4 py-3 text-sm hover:border-warn">
          <AlertTriangle size={17} className="shrink-0 text-warn" />
          <span className="flex-1"><b>{plural(stalled, "learner")}</b> {stalled === 1 ? "isn't" : "aren't"} progressing. Send a nudge from Learners.</span>
        </Link>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="card min-w-0 p-4">
          <div className="mb-3 flex items-center gap-2"><BookOpen size={16} className="text-accent-soft" /><h2 className="flex-1 font-bold">Recent courses</h2><Link to="/studio/courses" className="btn-ghost">All courses</Link></div>
          {recent.length === 0 ? <p className="text-sm text-muted">No courses yet.</p> : (
            <ul className="divide-y divide-border">
              {recent.map((c) => {
                const s = statOf(c.id);
                return (
                  <li key={c.id} className="flex items-center gap-3 py-2.5">
                    <CourseIcon icon={c.icon} size="sm" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold">{c.title}</p>
                      <p className="text-xs text-faint">{s ? `${plural(s.modules, "module")} · ` : ""}{levelLabel(c.level)}</p>
                    </div>
                    {c.ai_generated && <span className="chip hidden sm:inline-flex"><Sparkles size={11} />AI</span>}
                    <span className={c.status === "published" ? "chip-good" : "chip"}>{c.status === "published" ? "Live" : "Draft"}</span>
                    <Link to={`/studio/courses/${c.id}`} className="btn !h-8"><Pencil size={13} />Edit</Link>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
        <section className="card min-w-0 p-4">
          <div className="mb-3 flex items-center gap-2"><RouteIcon size={16} className="text-accent-soft" /><h2 className="flex-1 font-bold">Learning paths</h2><Link to="/studio/paths" className="btn-ghost">Manage</Link></div>
          {!paths.data?.length ? <p className="text-sm text-muted">No learning paths yet. Publish a course, then group courses into a path.</p> : (
            <ul className="divide-y divide-border">
              {paths.data.slice(0, 6).map((p) => {
                const r = report.data?.find((x) => x.path_id === p.id);
                return (
                  <li key={p.id} className="flex items-center gap-3 py-2.5">
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-accent/15 text-accent-soft"><RouteIcon size={16} /></span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold">{p.title}</p>
                      <p className="text-xs text-faint">{r ? `${plural(r.assigned, "learner")} · ${r.completed} certified` : "Draft"}</p>
                    </div>
                    <span className={p.status === "published" ? "chip-good" : "chip"}>{p.status === "published" ? "Live" : "Draft"}</span>
                    <Link to={`/studio/paths/${p.id}`} className="btn !h-8"><Pencil size={13} />Edit</Link>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </>
  );
}

/** Courses (PRD 3, screen 2): the course library. */
export function CourseList() {
  const courses = useCourses();
  const stats = useCourseStats();
  const pcs = usePathCourses();
  const paths = usePaths();
  const qc = useQueryClient();
  const nav = useNavigate();
  const { create, err } = useNewCourse();
  const [filter, setFilter] = useState<"all" | "published" | "draft">("all");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  if (courses.isLoading) return <Loading />;

  const list = (courses.data ?? []).filter((c) => filter === "all" || c.status === filter);
  const inPaths = (c: Course) => (pcs.data ?? []).filter((pc) => pc.course_id === c.id).map((pc) => paths.data?.find((p) => p.id === pc.path_id)?.title).filter(Boolean);
  const statOf = (id: string) => stats.data?.find((s) => s.course_id === id);

  const duplicate = async (c: Course) => {
    setBusyId(c.id);
    const { data, error } = await supabase.rpc("acad_duplicate_course", { p_course: c.id });
    setBusyId(null);
    if (error) { setMsg(errText(error)); return; }
    await qc.invalidateQueries({ queryKey: ["courses"] });
    nav(`/studio/courses/${data}`);
  };

  // ST-2.4: delete with confirmation. Its content and learners' progress go too.
  const remove = async (c: Course) => {
    const s = statOf(c.id);
    const where = inPaths(c);
    const warn = where.length ? `\n\nIt is in ${where.length === 1 ? "the learning path" : "these learning paths"}: ${where.join(", ")}. It will be taken out.` : "";
    if (!window.confirm(`Delete "${c.title}"${s ? ` (${plural(s.modules, "module")}, ${plural(s.lessons, "lesson")})` : ""}?\n\nIts lessons, flashcards, checks and every learner's progress on it are deleted. This can't be undone.${warn}`)) return;
    setBusyId(c.id);
    const { error } = await supabase.from("acad_courses").delete().eq("id", c.id);
    setBusyId(null);
    if (error) { setMsg(errText(error)); return; }
    setMsg(`Deleted "${c.title}".`);
    await qc.invalidateQueries();
  };

  return (
    <>
      <PageTitle eyebrow="Course library" title="Courses" sub="Every course is made of modules. Each module has lessons, flashcards and a knowledge check."
        actions={<>
          <button className="btn" onClick={create}><Plus size={15} />Blank course</button>
          <Link to="/studio/create" className="btn-primary"><Sparkles size={15} />Create with AI</Link>
        </>} />
      {(err || msg) && <p role="status" className="mb-4 rounded-lg bg-surface-2 px-3 py-2 text-sm">{err ?? msg}</p>}
      <div className="mb-4 flex gap-1">
        {(["all", "published", "draft"] as const).map((f) => (
          <button key={f} onClick={() => setFilter(f)} className={`rounded-md px-3 py-1.5 text-sm ${filter === f ? "bg-surface-2 font-semibold" : "text-muted hover:bg-surface-2"}`}>
            {f === "all" ? "All" : f === "published" ? "Published" : "Drafts"}
          </button>
        ))}
      </div>
      {list.length === 0 ? (
        (courses.data ?? []).length === 0
          ? <Empty icon={Sparkles} title="No courses yet. Create your first one with AI.">Or start a blank course and write it by hand.</Empty>
          : <Empty icon={BookOpen} title="No courses here">Try another filter.</Empty>
      ) : (
        <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
          {list.map((c) => {
            const cover = mediaUrl(c.cover_path);
            const s = statOf(c.id);
            const ps = inPaths(c);
            return (
              <div key={c.id} className="card flex min-w-0 flex-col overflow-hidden">
                {cover ? <img src={cover} alt="" className="aspect-[3/1] w-full object-cover" /> : null}
                <div className="flex flex-1 flex-col gap-2 p-4">
                  <div className="flex items-start gap-2">
                    {!cover && <CourseIcon icon={c.icon} size="sm" />}
                    <div className="flex-1" />
                    {c.ai_generated && <span className="chip" title="Drafted with AI"><Sparkles size={11} />AI</span>}
                    <span className={c.status === "published" ? "chip-good" : "chip"}>{c.status === "published" ? "Live" : "Draft"}</span>
                  </div>
                  <p className="font-bold">{c.title}</p>
                  {c.description && <p className="line-clamp-2 text-sm text-muted">{c.description}</p>}
                  <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-faint">
                    {s && <span className="flex items-center gap-1"><Layers size={12} />{plural(s.modules, "module")}</span>}
                    {s && <span className="flex items-center gap-1"><BookOpen size={12} />{plural(s.lessons, "lesson")}</span>}
                    <span>{levelLabel(c.level)}</span>
                    {s?.rating != null ? <span className="flex items-center gap-1"><Star size={12} className="fill-warn text-warn" />{s.rating} ({s.reviews})</span> : <span>No ratings</span>}
                  </p>
                  <p className="text-xs text-faint">{ps.length ? `In ${ps.join(", ")}` : "Not in a learning path yet"} · updated {fmtDate(c.updated_at)}</p>
                  <div className="mt-auto flex flex-wrap gap-1 pt-2">
                    <Link to={`/studio/courses/${c.id}`} className="btn"><Pencil size={14} />Edit</Link>
                    <Link to={`/preview/${c.id}`} className="btn-ghost"><Eye size={14} />Preview</Link>
                    <button className="btn-ghost" onClick={() => duplicate(c)} disabled={busyId === c.id}><Copy size={14} />Duplicate</button>
                    <button className="btn-ghost text-accent-soft" onClick={() => remove(c)} disabled={busyId === c.id} aria-label={`Delete ${c.title}`}><Trash2 size={14} /></button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}

const STATUS_LABEL: Record<PathLearner["status"], string> = { not_started: "Not started", in_progress: "In progress", completed: "Completed" };
const statusChip = (s: PathLearner["status"]) => (s === "completed" ? "chip-good" : s === "in_progress" ? "chip-warn" : "chip");

function csvCell(v: unknown) {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Reports (PRD 3, screen 9): how training is completing, per learning path. */
export function Reports() {
  const paths = usePaths();
  const live = (paths.data ?? []).filter((p) => p.status === "published");
  const [pick, setPick] = useState<string | null>(null);
  const pathId = pick ?? live[0]?.id;
  const path = live.find((p) => p.id === pathId);
  const learners = usePathLearners(pathId);
  const completion = useCourseCompletion(pathId);
  if (paths.isLoading) return <Loading />;

  const rows = learners.data ?? [];
  const enrolled = rows.length;
  const started = rows.filter((r) => r.status !== "not_started").length;
  const done = rows.filter((r) => r.status === "completed").length;
  const avgProgress = enrolled ? Math.round(rows.reduce((s, r) => s + r.progress, 0) / enrolled) : 0;
  const exams = rows.map((r) => r.best_exam_pct).filter((x): x is number => x != null);
  const avgExam = exams.length ? Math.round(exams.reduce((s, x) => s + x, 0) / exams.length) : null;
  const pending = rows.filter((r) => r.invite_pending).length;

  // ST-9.4: export the learner table to CSV for leadership updates.
  const exportCsv = () => {
    const head = ["Learner", "Email", "Job title", "Department", "Enrolled", "Progress %", "Knowledge checks passed", "Knowledge checks", "Final assessment best %", "Final assessment passed", "Status", "Last active", "Invitation pending"];
    const lines = rows.map((r) => [r.name, r.email, r.job_title, r.department, r.enrolled_at?.slice(0, 10), r.progress, r.checks_passed, r.checks_total,
      r.best_exam_pct, path?.has_final ? (r.exam_passed ? "yes" : "no") : "", STATUS_LABEL[r.status], r.last_active?.slice(0, 10), r.invite_pending ? "yes" : "no"]);
    const csv = [head, ...lines].map((l) => l.map(csvCell).join(",")).join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }));
    a.download = `${(path?.title ?? "report").replace(/[^\w-]+/g, "-").toLowerCase()}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <>
      <PageTitle eyebrow="Reports" title="Learner progress" sub="Progress, knowledge checks and assessment results for each learning path."
        actions={rows.length ? <button className="btn" onClick={exportCsv}><Download size={15} />Export CSV</button> : undefined} />
      {live.length === 0 ? <Empty icon={RouteIcon} title="No live learning paths yet">Publish a learning path to see how it's going.</Empty> : (
        <>
          <div className="mb-4 flex gap-1 overflow-x-auto rounded-xl bg-surface-2 p-1" role="tablist" aria-label="Learning path">
            {live.map((p) => (
              <button key={p.id} role="tab" aria-selected={p.id === pathId} onClick={() => setPick(p.id)}
                className={`shrink-0 rounded-lg px-3 py-1.5 text-sm ${p.id === pathId ? "bg-surface font-semibold shadow-sm" : "text-muted"}`}>{p.title}</button>
            ))}
          </div>
          {learners.isLoading ? <Loading /> : (
            <>
              <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
                <Tile icon={Users} label="Enrolled" value={enrolled} sub={`${started} started${pending ? ` · ${plural(pending, "invite")} pending` : ""}`} />
                <Tile icon={BookOpen} label="Average progress" value={`${avgProgress}%`} sub={`${enrolled - started} not started · ${started - done} in progress`} />
                <Tile icon={Award} label="Completed" value={done} sub={`${pct(done, enrolled)}% completion rate`} />
                <Tile icon={Star} label="Avg. best assessment" value={path?.has_final ? (avgExam != null ? `${avgExam}%` : "—") : "No final"} sub={path?.has_final ? `Pass mark ${path.pass_pct}%` : "This path has no final assessment"} />
              </div>

              <section className="card mb-4 p-4">
                <h2 className="mb-3 flex items-center gap-2 font-bold"><Layers size={16} className="text-accent-soft" />Course completion</h2>
                {!completion.data?.length ? <p className="text-sm text-muted">No published courses in this path.</p> : (
                  <ul className="space-y-2.5">
                    {completion.data.map((c) => (
                      <li key={c.course_id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 text-sm sm:grid-cols-[14rem_minmax(0,1fr)_auto]">
                        <span className="truncate font-medium">{c.title}</span>
                        <span className="num text-faint sm:order-3">{c.completed}/{c.enrolled}</span>
                        <div className="bar col-span-2 sm:order-2 sm:col-span-1"><span style={{ width: `${pct(c.completed, c.enrolled)}%` }} /></div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="card overflow-x-auto">
                {rows.length === 0 ? <p className="p-6 text-center text-sm text-muted">Nobody is enrolled in this path yet.</p> : (
                  <table className="w-full min-w-[46rem] text-left text-sm">
                    <thead className="bg-surface-2 text-xs uppercase tracking-wide text-muted">
                      <tr><th className="px-4 py-2">Learner</th><th className="px-4 py-2">Progress</th><th className="px-4 py-2">Knowledge checks</th><th className="px-4 py-2">Final assessment</th><th className="px-4 py-2">Status</th><th className="px-4 py-2">Last active</th></tr>
                    </thead>
                    <tbody>
                      {rows.map((r) => (
                        <tr key={r.user_id} className="border-t border-border">
                          <td className="px-4 py-2.5"><p className="font-semibold">{r.name}</p><p className="text-xs text-faint">{[r.job_title, r.department].filter(Boolean).join(" · ") || r.email}</p></td>
                          <td className="px-4 py-2.5"><div className="flex items-center gap-2"><div className="bar w-24"><span style={{ width: `${r.progress}%` }} /></div><span className="num text-xs">{r.progress}%</span></div></td>
                          <td className="num px-4 py-2.5">{r.checks_total ? `${r.checks_passed}/${r.checks_total}` : "—"}</td>
                          <td className="px-4 py-2.5">{!path?.has_final ? <span className="text-faint">—</span> : r.best_exam_pct != null
                            ? <span className="flex items-center gap-1.5"><span className="num">{r.best_exam_pct}%</span><span className={r.exam_passed ? "chip-good" : "chip-warn"}>{r.exam_passed ? "Passed" : "Not passed"}</span></span>
                            : <span className="text-faint">Not taken</span>}</td>
                          <td className="px-4 py-2.5"><span className={statusChip(r.status)}>{STATUS_LABEL[r.status]}</span>{r.invite_pending && <span className="chip ml-1">Invite pending</span>}</td>
                          <td className="px-4 py-2.5 text-xs text-faint">{r.last_active ? ago(r.last_active) : "Never"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>
            </>
          )}
        </>
      )}
    </>
  );
}

function Tile({ icon: Icon, label, value, sub }: { icon: typeof Users; label: string; value: React.ReactNode; sub?: string }) {
  return (
    <div className="card p-4">
      <p className="flex items-center gap-1.5 text-xs text-muted"><Icon size={13} className="text-accent-soft" />{label}</p>
      <p className="num mt-1 text-2xl font-extrabold">{value}</p>
      {sub && <p className="text-xs text-faint">{sub}</p>}
    </div>
  );
}

/** Reviews (PRD 3, screen 10): what learners say about each course. */
export function Reviews() {
  const { isAdmin } = useAuth();
  const reviews = useReviews();
  const courses = useCourses();
  const qc = useQueryClient();
  const [course, setCourse] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const all = useMemo(() => reviews.data ?? [], [reviews.data]);
  if (reviews.isLoading) return <Loading />;

  const liveCourses = (courses.data ?? []).filter((c) => c.status === "published");
  const byCourse = [...new Map(all.map((r) => [r.course_id, r.course])).entries()];
  const avg = all.length ? all.reduce((s, r) => s + r.rating, 0) / all.length : null;
  const fives = all.filter((r) => r.rating === 5).length;
  const shown = course ? byCourse.filter(([id]) => id === course) : byCourse;

  const remove = async (r: ReviewRow) => {
    if (!window.confirm(`Remove ${r.learner}'s review of "${r.course}"? It's deleted for good and no longer counts in the rating.`)) return;
    const { error } = await supabase.from("acad_reviews").delete().eq("id", r.id);
    if (error) { setMsg(errText(error)); return; }
    setMsg("Review removed.");
    await qc.invalidateQueries({ queryKey: ["reviews"] });
    await qc.invalidateQueries({ queryKey: ["course-stats"] });
  };

  return (
    <>
      <PageTitle eyebrow="Feedback" title="Reviews" sub="What learners think of your courses. Learners are asked for a rating when they finish a course."
        actions={byCourse.length > 1 ? (
          <select className="input !w-auto" value={course} onChange={(e) => setCourse(e.target.value)} aria-label="Course">
            <option value="">All courses</option>
            {byCourse.map(([id, t]) => <option key={id} value={id}>{t}</option>)}
          </select>
        ) : undefined} />
      {msg && <p role="status" className="mb-4 rounded-lg bg-surface-2 px-3 py-2 text-sm">{msg}</p>}
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile icon={MessageSquare} label="Reviews" value={all.length} />
        <Tile icon={Star} label="Average rating" value={avg != null ? avg.toFixed(1) : "—"} />
        <Tile icon={Award} label="5-star reviews" value={all.length ? fives : "—"} />
        <Tile icon={BookOpen} label="Courses reviewed" value={<>{byCourse.length}<span className="text-sm text-faint">/{liveCourses.length}</span></>} />
      </div>
      {all.length === 0 ? <Empty icon={Star} title="No reviews yet">When learners finish a course they are asked to rate it. Their ratings and comments will appear here.</Empty> : (
        <div className="space-y-4">
          {shown.map(([id, title]) => {
            const rs = all.filter((r) => r.course_id === id);
            const a = rs.reduce((s, r) => s + r.rating, 0) / rs.length;
            return (
              <section key={id} className="card p-4">
                <div className="grid gap-4 md:grid-cols-[15rem_minmax(0,1fr)]">
                  <div>
                    <p className="font-bold">{title}</p>
                    <p className="mt-1 flex items-center gap-2"><span className="num text-2xl font-extrabold">{a.toFixed(1)}</span><Stars n={a} /></p>
                    <p className="mb-2 text-xs text-faint">{plural(rs.length, "review")}</p>
                    <ul className="space-y-1">
                      {[5, 4, 3, 2, 1].map((n) => {
                        const c = rs.filter((r) => r.rating === n).length;
                        return (
                          <li key={n} className="flex items-center gap-2 text-xs">
                            <span className="num w-3 text-faint">{n}</span><Star size={11} className="fill-warn text-warn" />
                            <div className="bar flex-1"><span style={{ width: `${pct(c, rs.length)}%` }} /></div>
                            <span className="num w-5 text-right text-faint">{c}</span>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                  <ul className="min-w-0 divide-y divide-border">
                    {rs.map((r) => (
                      <li key={r.id} className="py-2.5 first:pt-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <Stars n={r.rating} size={12} /><span className="text-sm font-semibold">{r.learner}</span><span className="text-xs text-faint">{fmtDate(r.created_at)}</span>
                          <div className="flex-1" />
                          {isAdmin && <button className="btn-ghost !h-7 text-xs text-accent-soft" onClick={() => remove(r)}><Trash2 size={12} />Remove</button>}
                        </div>
                        {r.comment ? <p className="mt-1 text-sm">{r.comment}</p> : <p className="mt-1 text-sm text-faint">No comment.</p>}
                      </li>
                    ))}
                  </ul>
                </div>
              </section>
            );
          })}
        </div>
      )}
    </>
  );
}
