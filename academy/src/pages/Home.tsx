import { Link } from "react-router-dom";
import { Award, BookOpen, ChevronRight, Clock, FileText, HelpCircle, Route as RouteIcon } from "lucide-react";
import { useAuth } from "@/lib/auth";
import {
  ago, pct, plural, useAssignedPathIds, useCourses, useLessonIndex, useMyCertificates, useMyProgress, useMyProgressRows,
  useMyQuizAttempts, usePathCourses, usePaths, useTitleIndex, type Course, type Path,
} from "@/lib/api";
import { Empty, Loading } from "@/components/Shell";

/** Lessons and progress for one path, from the shared indexes. */
export function pathStats(path: Path, pathCourses: { path_id: string; course_id: string; position: number }[], courses: Course[], lessonIndex: Map<string, string[]>, done: Set<string>) {
  const cs = pathCourses
    .filter((pc) => pc.path_id === path.id)
    .sort((a, b) => a.position - b.position)
    .map((pc) => courses.find((c) => c.id === pc.course_id))
    .filter((c): c is Course => !!c && c.status === "published");
  const lessons = cs.flatMap((c) => lessonIndex.get(c.id) ?? []);
  const finished = lessons.filter((l) => done.has(l)).length;
  return { courses: cs, total: lessons.length, done: finished, pct: pct(finished, lessons.length) };
}

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

/** Days in a row, up to today or yesterday, with at least one finished lesson. */
function streakOf(dates: string[]) {
  const days = new Set(dates.map((d) => new Date(d).toDateString()));
  const day = new Date();
  if (!days.has(day.toDateString())) day.setDate(day.getDate() - 1);
  let n = 0;
  while (days.has(day.toDateString())) { n++; day.setDate(day.getDate() - 1); }
  return n;
}

/** The learner Overview, laid out like Abder's "Inside the Academy" screen. */
export default function Home() {
  const { me, isStaff } = useAuth();
  const assigned = useAssignedPathIds(isStaff);
  const paths = usePaths();
  const pcs = usePathCourses();
  const courses = useCourses();
  const idx = useLessonIndex();
  const prog = useMyProgress();
  const rows = useMyProgressRows();
  const certs = useMyCertificates();
  const attempts = useMyQuizAttempts();
  const titles = useTitleIndex();

  if (paths.isLoading || pcs.isLoading || courses.isLoading || idx.isLoading || prog.isLoading || (isStaff && assigned.isLoading)) return <Loading />;

  // Staff can see every path in Studio; here, only the ones assigned to them.
  const mine = (paths.data ?? []).filter((p) => p.status === "published" && (!isStaff || assigned.data?.has(p.id)));
  const stats = mine.map((p) => ({ path: p, ...pathStats(p, pcs.data ?? [], courses.data ?? [], idx.data ?? new Map(), prog.data ?? new Set()) }));
  const certOf = new Set((certs.data ?? []).map((c) => c.path_id));
  const totalLessons = stats.reduce((s, x) => s + x.total, 0);
  const doneLessons = stats.reduce((s, x) => s + x.done, 0);
  const myCourses = [...new Map(stats.flatMap((s) => s.courses).map((c) => [c.id, c])).values()];
  const coursesDone = myCourses.filter((c) => { const ls = idx.data?.get(c.id) ?? []; return ls.length > 0 && ls.every((l) => prog.data?.has(l)); }).length;

  // Knowledge checks: modules of my courses that have a check, how many passed, average best score.
  const myCourseIds = new Set(myCourses.map((c) => c.id));
  const myModuleIds = new Set([...(titles.data?.modules.values() ?? [])].filter((m) => myCourseIds.has(m.course_id)).map((m) => m.id));
  const best = new Map<string, number>();
  for (const a of attempts.data ?? []) {
    if (!myModuleIds.has(a.module_id) || !a.total) continue;
    best.set(a.module_id, Math.max(best.get(a.module_id) ?? 0, Math.round((a.score * 100) / a.total)));
  }
  const checksPassed = new Set((attempts.data ?? []).filter((a) => a.passed && myModuleIds.has(a.module_id)).map((a) => a.module_id)).size;
  const avgCheck = best.size ? Math.round([...best.values()].reduce((s, v) => s + v, 0) / best.size) : null;
  const finals = stats.filter((s) => s.path.has_final);
  const finalsPassed = finals.filter((s) => certOf.has(s.path.id)).length;

  // Where to pick up: the first course in an unfinished path with lessons left.
  const resume = stats
    .filter((s) => s.done < s.total)
    .flatMap((s) => s.courses.map((c) => ({ path: s.path, course: c, ls: idx.data?.get(c.id) ?? [] })))
    .map((x) => ({ ...x, left: x.ls.filter((l) => !prog.data?.has(l)).length, cpct: pct(x.ls.filter((l) => prog.data?.has(l)).length, x.ls.length) }))
    .find((x) => x.left > 0);
  const nextLesson = resume ? resume.ls.map((id) => titles.data?.lessons.get(id)).find((l) => l && !prog.data?.has(l.id)) : undefined;
  const nextModule = nextLesson ? titles.data?.modules.get(nextLesson.module_id) : undefined;

  const streak = streakOf((rows.data ?? []).map((r) => r.completed_at));
  const recentScores = (attempts.data ?? []).filter((a) => myModuleIds.has(a.module_id) && a.total).slice(0, 4);
  const activity = [
    ...(rows.data ?? []).slice(0, 8).map((r) => ({ at: r.completed_at, kind: "lesson" as const, title: titles.data?.lessons.get(r.lesson_id)?.title ?? "Lesson", moduleId: titles.data?.lessons.get(r.lesson_id)?.module_id })),
    ...(attempts.data ?? []).slice(0, 8).map((a) => ({ at: a.created_at, kind: "check" as const, title: `Knowledge check: ${titles.data?.modules.get(a.module_id)?.title ?? "module"}`, moduleId: a.module_id })),
  ].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 5);
  const courseTitleOfModule = (mid?: string) => (courses.data ?? []).find((c) => c.id === (mid ? titles.data?.modules.get(mid)?.course_id : undefined))?.title ?? "";

  const first = (me?.name ?? "").split(" ")[0];
  const overall = pct(doneLessons, totalLessons);

  return (
    <>
      <div className="mb-5 flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1">
          <p className="eyebrow mb-1">Overview</p>
          <h1 className="text-2xl font-extrabold">{greeting()}{first ? `, ${first}` : ""}</h1>
        </div>
        <span className="chip-accent num">{overall}% overall</span>
        {streak > 0 && <span className="chip num">{streak} day{streak === 1 ? "" : "s"} streak</span>}
      </div>

      {resume && (
        <div className="card mb-4 flex flex-wrap items-center gap-4 p-4">
          <span className="grid h-11 w-11 place-items-center rounded-lg bg-accent-bg text-accent-soft"><FileText size={20} /></span>
          <div className="min-w-0 flex-1">
            <p className="eyebrow">Continue</p>
            <p className="truncate font-bold">{resume.path.title}</p>
            <p className="truncate text-sm text-muted">{resume.course.title}{nextModule ? ` · ${nextModule.title}` : ""}</p>
            <div className="mt-2 flex max-w-md items-center gap-2">
              <div className="bar"><span style={{ width: `${resume.cpct}%` }} /></div>
              <span className="num text-xs text-faint">{resume.cpct}%</span>
            </div>
          </div>
          <Link to={`/learn/${resume.course.id}`} className="btn-primary">Resume<ChevronRight size={15} /></Link>
        </div>
      )}

      <div className="card mb-6 grid grid-cols-2 divide-border sm:grid-cols-5 sm:divide-x">
        <Stat value={`${coursesDone}/${myCourses.length}`} label="Courses" />
        <Stat value={`${doneLessons}/${totalLessons}`} label="Lessons" />
        <Stat value={`${checksPassed}/${myModuleIds.size}`} label={`Checks${avgCheck != null ? ` · ${avgCheck}% avg` : ""}`} />
        <Stat value={`${finalsPassed}/${finals.length}`} label="Assessments" />
        <Stat value={`${certs.data?.length ?? 0}`} label="Certificates" />
      </div>

      <div className="card mb-6 p-4">
        <div className="mb-3 flex items-center gap-2">
          <RouteIcon size={16} className="text-accent-soft" />
          <h2 className="font-bold">Learning paths</h2>
          <span className="ml-auto text-xs text-faint">{stats.filter((s) => s.done > 0 && s.done < s.total).length} in progress · {stats.filter((s) => certOf.has(s.path.id)).length} completed</span>
        </div>
        {stats.length === 0 ? (
          <Empty icon={BookOpen} title="Nothing assigned yet">When a learning path is assigned to you, it shows up here.</Empty>
        ) : stats.map((s) => (
          <Link key={s.path.id} to={`/paths/${s.path.id}`} className="flex items-center gap-3 rounded-lg px-2 py-2.5 hover:bg-surface-2">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-accent-bg text-accent-soft"><RouteIcon size={16} /></span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="truncate font-semibold">{s.path.title}</p>
                {certOf.has(s.path.id) ? <span className="chip-good"><Award size={11} />Certified</span>
                  : s.done > 0 ? <span className="chip-accent">In progress</span> : <span className="chip">Not started</span>}
              </div>
              <p className="text-xs text-muted">{plural(s.courses.length, "course")} · {s.done}/{plural(s.total, "lesson")}{s.path.has_final ? " · final assessment" : ""}</p>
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
          {recentScores.length === 0 ? <p className="text-sm text-muted">Your knowledge check results show here.</p> : recentScores.map((a, i) => {
            const p = Math.round((a.score * 100) / a.total);
            return (
              <div key={i} className="flex items-center gap-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold">{titles.data?.modules.get(a.module_id)?.title ?? "Module"}</p>
                  <p className="truncate text-xs text-muted">{courseTitleOfModule(a.module_id)}</p>
                </div>
                <div className="w-28"><div className="bar"><span style={{ width: `${p}%`, background: a.passed ? "rgb(var(--c-good))" : undefined }} /></div></div>
                <span className="num w-11 text-right text-sm font-bold">{p}%</span>
              </div>
            );
          })}
        </div>
        <div className="card p-4">
          <div className="mb-3 flex items-center gap-2"><Clock size={16} className="text-accent-soft" /><h2 className="font-bold">Recent activity</h2></div>
          {activity.length === 0 ? <p className="text-sm text-muted">Lessons you finish and checks you take show here.</p> : activity.map((x, i) => (
            <div key={i} className="flex items-start gap-3 py-2">
              <span className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full bg-accent-bg text-accent-soft">{x.kind === "lesson" ? <BookOpen size={13} /> : <HelpCircle size={13} />}</span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold">{x.title}</p>
                <p className="truncate text-xs text-muted">{courseTitleOfModule(x.moduleId)}</p>
              </div>
              <span className="shrink-0 text-xs text-faint">{ago(x.at)}</span>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

function Stat({ value, label }: { value: string; label: string }) {
  return (
    <div className="px-4 py-3">
      <p className="num text-xl font-bold">{value}</p>
      <p className="text-xs text-muted">{label}</p>
    </div>
  );
}
