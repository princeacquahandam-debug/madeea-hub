import { Link } from "react-router-dom";
import { Award, BookOpen, ChevronRight, Clock, FileText, Flame, GraduationCap, HelpCircle, Megaphone, Route as RouteIcon } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { ago, fmtDate, plural, useMyProfile, useSettings } from "@/lib/api";
import { lessonsThisWeek, streakOf, useLearning, type PathState } from "@/lib/progress";
import { Empty, Loading } from "@/components/Shell";

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

export const PATH_STATUS: Record<PathState["status"], { label: string; cls: string }> = {
  completed: { label: "Completed", cls: "chip-good" },
  in_progress: { label: "In progress", cls: "chip-accent" },
  not_started: { label: "Not started", cls: "chip" },
};

/** The learner Overview (Learner PRD 06.1, LE-1.1 to 1.7). */
export default function Home() {
  const { me } = useAuth();
  const L = useLearning();
  const settings = useSettings();
  const profile = useMyProfile();

  if (L.loading) return <Loading />;

  const states = L.paths;
  const allCourses = [...new Map(states.flatMap((s) => s.courses).map((c) => [c.course.id, c])).values()];
  const lessons = allCourses.reduce((t, c) => t + c.lessons, 0);
  const lessonsDone = allCourses.reduce((t, c) => t + c.lessonsDone, 0);
  const checks = allCourses.reduce((t, c) => t + c.checks, 0);
  const checksPassed = allCourses.reduce((t, c) => t + c.checksPassed, 0);
  const finals = states.filter((s) => s.path.has_final);
  const finalsPassed = finals.filter((s) => s.finalPassed).length;
  const counts = {
    completed: states.filter((s) => s.status === "completed").length,
    in_progress: states.filter((s) => s.status === "in_progress").length,
    not_started: states.filter((s) => s.status === "not_started").length,
  };
  const overall = states.length ? Math.round(states.reduce((t, s) => t + s.pct, 0) / states.length) : 0;

  // Knowledge checks in my courses: best score per module, and the average of those.
  const myModules = new Map(allCourses.flatMap((c) => c.modules.map((m, i) => [m.id, { m, i, course: c.course.title }] as const)));
  const best = new Map<string, number>();
  for (const a of L.attempts) {
    if (!myModules.has(a.module_id) || !a.total) continue;
    best.set(a.module_id, Math.max(best.get(a.module_id) ?? 0, Math.round((a.score * 100) / a.total)));
  }
  const avgCheck = best.size ? Math.round([...best.values()].reduce((t, v) => t + v, 0) / best.size) : null;
  const pathTitle = (id: string) => states.find((s) => s.path.id === id)?.path.title ?? "Learning path";
  const submittedExams = L.exams.filter((e) => e.submitted_at && e.total);

  // LE-1.5: scores from checks (best per module) and the final assessment, newest first.
  const scores = [
    ...[...best.entries()].map(([mid, p]) => {
      const x = myModules.get(mid)!;
      const last = L.attempts.find((a) => a.module_id === mid)!;
      return { key: mid, at: last.created_at, title: `M${x.i + 1} · ${x.m.title}`, sub: x.course, p, good: L.passed.has(mid) };
    }),
    ...submittedExams.map((e) => ({ key: e.id, at: e.submitted_at!, title: "Final assessment", sub: pathTitle(e.path_id), p: Math.round(((e.score ?? 0) * 100) / (e.total ?? 1)), good: !!e.passed })),
  ].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 5);

  const lessonTitle = (id: string) => L.titles?.lessons.get(id)?.title ?? "Lesson";
  const courseOfModule = (mid?: string) => {
    const cid = mid ? L.titles?.modules.get(mid)?.course_id : undefined;
    return L.courses.find((c) => c.id === cid)?.title ?? "";
  };
  const activity = [
    ...L.rows.slice(0, 8).map((r) => ({ at: r.completed_at, icon: BookOpen, title: lessonTitle(r.lesson_id), sub: courseOfModule(L.titles?.lessons.get(r.lesson_id)?.module_id) })),
    ...L.attempts.slice(0, 8).map((a) => ({ at: a.created_at, icon: HelpCircle, title: `Knowledge check: ${L.titles?.modules.get(a.module_id)?.title ?? "module"}`, sub: courseOfModule(a.module_id) })),
    ...submittedExams.slice(0, 4).map((e) => ({ at: e.submitted_at!, icon: GraduationCap, title: `Final assessment · ${e.passed ? "passed" : "not passed"}`, sub: pathTitle(e.path_id) })),
  ].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 5);

  const streak = streakOf([...L.rows.map((r) => r.completed_at), ...L.attempts.map((a) => a.created_at), ...L.exams.map((e) => e.submitted_at ?? e.started_at)]);
  const goal = profile.data?.weekly_goal ?? 5;
  const week = lessonsThisWeek(L.rows);
  const next = L.nextUp();
  const nextState = next ? states.find((s) => s.path.id === next.path.id) : undefined;
  const first = (me?.name ?? "").split(" ")[0];
  const welcome = settings.data?.welcome_message?.trim();

  return (
    <>
      <div className="mb-5 flex flex-wrap items-end gap-2">
        <div className="w-full min-w-0 sm:w-auto sm:flex-1">
          <p className="eyebrow mb-1">Overview</p>
          <h1 className="text-2xl font-extrabold">{greeting()}{first ? `, ${first}` : ""}</h1>
        </div>
        <span className="chip-accent num">{overall}% overall</span>
        <span className="chip num"><Flame size={12} />{streak}-day streak</span>
      </div>

      {welcome && (
        <div className="card mb-4 flex items-start gap-3 p-4">
          <Megaphone size={17} className="mt-0.5 shrink-0 text-accent-soft" />
          <p className="whitespace-pre-wrap text-sm">{welcome}</p>
        </div>
      )}

      {next && (
        <div className="card mb-4 flex flex-wrap items-center gap-4 p-4">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-lg bg-accent-bg text-accent-soft">
            {next.kind === "assessment" ? <GraduationCap size={20} /> : next.kind === "certificate" ? <Award size={20} /> : <FileText size={20} />}
          </span>
          <div className="min-w-0 flex-1">
            <p className="eyebrow">Continue</p>
            <p className="truncate font-bold">{next.path.title}</p>
            <p className="text-sm text-muted">
              {[next.title, next.course?.course.title, next.moduleIdx != null ? `Module ${next.moduleIdx + 1}` : null].filter(Boolean).join(" · ")}
            </p>
            <div className="mt-2 flex max-w-md items-center gap-2">
              <div className="bar"><span style={{ width: `${nextState?.pct ?? 0}%` }} /></div>
              <span className="num text-xs font-semibold">{nextState?.pct ?? 0}%</span>
            </div>
          </div>
          <Link to={next.to} className="btn-primary">{next.kind === "assessment" ? "Start" : next.kind === "certificate" ? "Open" : (nextState?.pct ?? 0) === 0 ? "Start" : "Resume"}<ChevronRight size={15} /></Link>
        </div>
      )}

      {/* A path with no final assessment shows no "0/0 Assessments" box (3 Dec). */}
      <div className={`card mb-4 grid grid-cols-2 divide-border sm:divide-x ${finals.length ? "sm:grid-cols-5" : "sm:grid-cols-4"}`}>
        <Stat value={allCourses.filter((c) => c.complete).length} of={allCourses.length} label="Courses" />
        <Stat value={lessonsDone} of={lessons} label="Lessons" />
        <Stat value={checksPassed} of={checks} label={`Checks${avgCheck != null ? ` · ${avgCheck}% avg` : ""}`} />
        {finals.length > 0 && <Stat value={finalsPassed} of={finals.length} label="Assessments" />}
        <div className={`border-border px-4 py-3 sm:col-span-1 sm:border-t-0 ${finals.length ? "col-span-2 border-t" : ""}`}>
          <div className="flex items-baseline justify-between gap-2">
            <p className="text-xs text-muted">Weekly goal</p>
            <p className="num text-lg font-bold">{Math.min(week, goal)}/{goal}</p>
          </div>
          <div className="bar mt-2"><span style={{ width: `${Math.min(100, Math.round((week * 100) / goal))}%`, background: week >= goal ? "rgb(var(--c-good))" : undefined }} /></div>
          <p className="sr-only">{week} of {goal} lessons this week</p>
        </div>
      </div>

      <div className="card mb-4 p-4">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <RouteIcon size={16} className="text-accent-soft" />
          <h2 className="font-bold">Learning paths</h2>
          <span className="ml-auto text-xs text-faint">{counts.in_progress} in progress · {counts.completed} completed</span>
        </div>
        {/* LE-1.1: paths completed, in progress and not started. */}
        <div className="mb-2 grid grid-cols-3 gap-2">
          {(["completed", "in_progress", "not_started"] as const).map((k) => (
            <div key={k} className="rounded-lg bg-surface-2 px-3 py-2">
              <p className="num text-lg font-bold">{counts[k]}</p>
              <p className="text-xs text-muted">{PATH_STATUS[k].label}</p>
            </div>
          ))}
        </div>
        {states.length === 0 ? (
          <Empty icon={BookOpen} title="Nothing assigned yet">When a learning path is assigned to you, it shows up here.</Empty>
        ) : states.map((s) => (
          <Link key={s.path.id} to={`/paths/${s.path.id}`} className="flex items-center gap-3 rounded-lg px-2 py-2.5 hover:bg-surface-2">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-accent-bg text-accent-soft"><RouteIcon size={16} /></span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="truncate font-semibold">{s.path.title}</p>
                <span className={PATH_STATUS[s.status].cls}>{PATH_STATUS[s.status].label}</span>
              </div>
              <p className="text-xs text-muted">
                {s.coursesDone}/{plural(s.courses.length, "course")}
                {s.path.has_final ? ` · Assessment ${s.finalPassed ? "passed" : s.allComplete ? "open" : "locked"}` : ""}
                {s.lastActive ? ` · ${fmtDate(s.lastActive)}` : ""}
              </p>
              <div className="mt-1.5 flex max-w-md items-center gap-2"><div className="bar"><span style={{ width: `${s.pct}%` }} /></div><span className="num text-xs text-faint">{s.pct}%</span></div>
            </div>
            <ChevronRight size={16} className="text-faint" />
          </Link>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="card p-4">
          <div className="mb-3 flex items-center gap-2">
            <HelpCircle size={16} className="text-accent-soft" /><h2 className="font-bold">Recent scores</h2>
            {avgCheck != null && <span className="chip-accent num ml-auto">Avg {avgCheck}%</span>}
          </div>
          {scores.length === 0 ? <p className="text-sm text-muted">Your knowledge check and assessment scores show here.</p> : scores.map((x) => (
            <div key={x.key} className="flex items-center gap-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold">{x.title}</p>
                <p className="truncate text-xs text-muted">{x.sub}</p>
              </div>
              <div className="w-24 sm:w-28"><div className="bar"><span style={{ width: `${x.p}%`, background: x.good ? "rgb(var(--c-good))" : undefined }} /></div></div>
              <span className="num w-11 text-right text-sm font-bold">{x.p}%</span>
              <span className="sr-only">{x.good ? "passed" : "not passed"}</span>
            </div>
          ))}
        </div>
        <div className="card p-4">
          <div className="mb-3 flex items-center gap-2"><Clock size={16} className="text-accent-soft" /><h2 className="font-bold">Recent activity</h2></div>
          {activity.length === 0 ? <p className="text-sm text-muted">Lessons you finish, and checks and assessments you take, show here.</p> : activity.map((x, i) => (
            <div key={i} className="flex items-start gap-3 border-b border-border py-2 last:border-0">
              <span className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full bg-accent-bg text-accent-soft"><x.icon size={13} /></span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold">{x.title}</p>
                <p className="truncate text-xs text-muted">{x.sub}</p>
              </div>
              <span className="shrink-0 text-xs text-faint">{ago(x.at)}</span>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

function Stat({ value, of, label }: { value: number; of: number; label: string }) {
  return (
    <div className="px-4 py-3">
      <p className="num text-xl font-bold">{value}<span className="text-sm font-normal text-faint">/{of}</span></p>
      <p className="text-xs text-muted">{label}</p>
    </div>
  );
}
