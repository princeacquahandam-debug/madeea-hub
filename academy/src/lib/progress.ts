import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "./auth";
import { supabase } from "./supabase";
import {
  pct, useAssignedPathIds, useCheckIndex, useCourses, useMyAllExams, useMyCertificates, useMyProgress, useMyProgressRows,
  useMyQuizAttempts, usePathCourses, usePaths, useTitleIndex, type Certificate, type Course, type Path,
} from "./api";

/**
 * How far someone has got, worked out once and shared by Overview, the
 * sidebar, the path page and the player, so their counts always match
 * (Learner PRD, acceptance criteria). The rules are the PRD's business rules,
 * and the database enforces the same ones (0116):
 *
 *   module done      its knowledge check passed or, with no check, every lesson finished
 *   course progress  lessons finished plus checks passed, out of all lessons and checks
 *   course complete  100%: every lesson finished and every check passed
 *   unlocking        modules in order within a course, courses in order within a path
 *   path progress    average of course progress, the final assessment counting as
 *                    one more item (0 or 100)
 */

export interface ModuleInfo { id: string; title: string; position: number; lessons: { id: string; title: string }[]; hasCheck: boolean }
export interface CourseState {
  course: Course; modules: ModuleInfo[];
  lessons: number; lessonsDone: number; checks: number; checksPassed: number;
  pct: number; complete: boolean; unlocked: boolean; started: boolean;
}
export type PathStatus = "completed" | "in_progress" | "not_started";
export interface PathState {
  path: Path; courses: CourseState[]; pct: number; coursesDone: number; allComplete: boolean;
  finalPassed: boolean; cert?: Certificate; status: PathStatus; lastActive: string | null;
}
export interface NextUp {
  path: Path; course?: CourseState; kind: "lesson" | "check" | "assessment" | "certificate";
  title: string; moduleIdx?: number; to: string;
}

/** Module i is done: its check passed, or every lesson finished when it has none. */
export function moduleDone(m: ModuleInfo, done: Set<string>, passed: Set<string>) {
  return m.hasCheck ? passed.has(m.id) : m.lessons.every((l) => done.has(l.id));
}

/** The first thing to do in a course, among the modules that are open. */
export function nextInCourse(c: CourseState, done: Set<string>, passed: Set<string>) {
  for (let i = 0; i < c.modules.length; i++) {
    const m = c.modules[i];
    const lesson = m.lessons.find((l) => !done.has(l.id));
    if (lesson) return { kind: "lesson" as const, moduleIdx: i, title: lesson.title };
    if (m.hasCheck && !passed.has(m.id)) return { kind: "check" as const, moduleIdx: i, title: `Knowledge check: ${m.title}` };
    if (!moduleDone(m, done, passed)) return null;
  }
  return null;
}

export const learnUrl = (pathId: string, courseId: string) => `/learn/${pathId}/${courseId}`;
export const assessmentUrl = (pathId: string) => `/assessment/${pathId}`;

export function useLearning() {
  const { isStaff, isAdmin } = useAuth();
  const qc = useQueryClient();
  // Learners only ever receive their own paths. Admins see every published path
  // (Learner PRD, "Admin as learner"); trainers see the ones assigned to them.
  const assigned = useAssignedPathIds(isStaff && !isAdmin);
  const paths = usePaths();
  const pcs = usePathCourses();
  const courses = useCourses();
  const titles = useTitleIndex();
  const checks = useCheckIndex();
  const prog = useMyProgress();
  const rows = useMyProgressRows();
  const attempts = useMyQuizAttempts();
  const certs = useMyCertificates();
  const exams = useMyAllExams();

  const loading = paths.isLoading || pcs.isLoading || courses.isLoading || titles.isLoading || checks.isLoading
    || prog.isLoading || attempts.isLoading || certs.isLoading || exams.isLoading || (isStaff && !isAdmin && assigned.isLoading);

  const done = prog.data ?? new Set<string>();
  const passed = new Set((attempts.data ?? []).filter((a) => a.passed).map((a) => a.module_id));
  const lastDone = new Map((rows.data ?? []).map((r) => [r.lesson_id, r.completed_at]));

  const modulesOf = (courseId: string): ModuleInfo[] => {
    const mods = [...(titles.data?.modules.values() ?? [])].filter((m) => m.course_id === courseId).sort((a, b) => a.position - b.position);
    const ls = [...(titles.data?.lessons.values() ?? [])];
    return mods.map((m) => ({
      id: m.id, title: m.title, position: m.position, hasCheck: !!checks.data?.has(m.id),
      lessons: ls.filter((l) => l.module_id === m.id).sort((a, b) => (a.position ?? 0) - (b.position ?? 0)).map((l) => ({ id: l.id, title: l.title })),
    }));
  };

  const courseState = (c: Course, unlocked: boolean): CourseState => {
    const modules = modulesOf(c.id);
    const lessonIds = modules.flatMap((m) => m.lessons.map((l) => l.id));
    const checkIds = modules.filter((m) => m.hasCheck).map((m) => m.id);
    const lessonsDone = lessonIds.filter((l) => done.has(l)).length;
    const checksPassed = checkIds.filter((m) => passed.has(m)).length;
    const items = lessonIds.length + checkIds.length;
    const p = pct(lessonsDone + checksPassed, items);
    return {
      course: c, modules, lessons: lessonIds.length, lessonsDone, checks: checkIds.length, checksPassed,
      pct: p, complete: items > 0 && lessonsDone + checksPassed === items, unlocked, started: lessonsDone + checksPassed > 0,
    };
  };

  const visible = (paths.data ?? []).filter((p) => p.status === "published" && (!isStaff || isAdmin || assigned.data?.has(p.id)));
  const states: PathState[] = visible.map((path) => {
    const ordered = (pcs.data ?? [])
      .filter((pc) => pc.path_id === path.id)
      .sort((a, b) => a.position - b.position)
      .map((pc) => (courses.data ?? []).find((c) => c.id === pc.course_id))
      .filter((c): c is Course => !!c && c.status === "published");
    let open = true;
    const cs = ordered.map((c) => {
      const s = courseState(c, open || isStaff);
      open = open && s.complete;
      return s;
    });
    const cert = certs.data?.find((x) => x.path_id === path.id);
    const finalPassed = !!cert || (exams.data ?? []).some((e) => e.path_id === path.id && e.passed);
    const items = cs.length + (path.has_final ? 1 : 0);
    const sum = cs.reduce((t, c) => t + c.pct, 0) + (path.has_final && finalPassed ? 100 : 0);
    const coursePct = items ? Math.round(sum / items) : 0;
    const allComplete = cs.length > 0 && cs.every((c) => c.complete);
    const touched = cs.flatMap((c) => c.modules.flatMap((m) => m.lessons.map((l) => lastDone.get(l.id)))).filter((x): x is string => !!x).sort();
    return {
      path, courses: cs, pct: cert ? 100 : coursePct, coursesDone: cs.filter((c) => c.complete).length, allComplete, finalPassed, cert,
      status: cert ? "completed" : cs.some((c) => c.started) ? "in_progress" : "not_started",
      lastActive: touched.length ? touched[touched.length - 1] : null,
    };
  });

  /** Where "Continue" goes: the next lesson, check or assessment (LE-1.2). */
  const nextUp = (): NextUp | null => {
    const order = [...states.filter((s) => s.status === "in_progress"), ...states.filter((s) => s.status === "not_started")];
    for (const s of order) {
      const c = s.courses.find((x) => !x.complete);
      if (c) {
        const n = nextInCourse(c, done, passed);
        if (n) return { path: s.path, course: c, kind: n.kind, title: n.title, moduleIdx: n.moduleIdx, to: learnUrl(s.path.id, c.course.id) };
        continue;
      }
      if (s.allComplete && !s.cert) {
        return s.path.has_final
          ? { path: s.path, kind: "assessment", title: "Final assessment", to: assessmentUrl(s.path.id) }
          : { path: s.path, kind: "certificate", title: "Your certificate", to: `/paths/${s.path.id}` };
      }
    }
    return null;
  };

  // A path without a final assessment issues its certificate by itself once
  // every course is complete (business rules, "Certificate").
  const claimed = useRef(new Set<string>());
  const toClaim = states.filter((s) => !s.path.has_final && s.allComplete && !s.cert && !claimed.current.has(s.path.id)).map((s) => s.path.id);
  const claimKey = toClaim.join(",");
  useEffect(() => {
    if (loading || !claimKey) return;
    void (async () => {
      for (const id of claimKey.split(",")) {
        claimed.current.add(id);
        const { error } = await supabase.rpc("acad_claim_certificate", { p_path: id });
        if (!error) await qc.invalidateQueries({ queryKey: ["my-certs"] });
      }
    })();
  }, [claimKey, loading, qc]);

  return {
    loading, paths: states, nextUp, done, passed, titles: titles.data, attempts: attempts.data ?? [], exams: exams.data ?? [],
    rows: rows.data ?? [], certs: certs.data ?? [], courses: courses.data ?? [],
    /** The path a course is being taken in: the one asked for, else the first that has it. */
    pathFor: (courseId: string, pathId?: string) =>
      states.find((s) => s.path.id === pathId && s.courses.some((c) => c.course.id === courseId))
      ?? states.find((s) => s.courses.some((c) => c.course.id === courseId)),
  };
}

/** Days in a row, up to today or yesterday, with a lesson, check or assessment (LE-1.3). */
export function streakOf(dates: string[]) {
  const days = new Set(dates.map((d) => new Date(d).toDateString()));
  const day = new Date();
  if (!days.has(day.toDateString())) day.setDate(day.getDate() - 1);
  let n = 0;
  while (days.has(day.toDateString())) { n++; day.setDate(day.getDate() - 1); }
  return n;
}

/** Lessons finished since Monday (the weekly goal, LE-1.4). */
export function lessonsThisWeek(rows: { completed_at: string }[]) {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  return rows.filter((r) => new Date(r.completed_at) >= start).length;
}
