import { useQuery } from "@tanstack/react-query";
import { supabase } from "./supabase";

// ── types (mirror supabase/migrations/0103_academy_platform.sql) ───────────
export type Role = "learner" | "trainer" | "admin";
export type Level = "beginner" | "intermediate" | "advanced";
export type Difficulty = "easy" | "medium" | "hard";

export type Block =
  | { type: "text"; md: string }
  | { type: "image"; path: string; caption?: string }
  | { type: "video"; url?: string; path?: string; caption?: string }
  | { type: "table"; rows: string[][] };

export interface Course {
  id: string; workspace_id: string; title: string; description: string | null; level: Level; icon: string;
  cover_path: string | null; status: "draft" | "published"; created_at: string; updated_at: string; published_at: string | null;
  /** 0118 (Studio PRD): who the course is for, learning objectives (one per line), drafted with AI. */
  audience?: string | null; objectives?: string | null; ai_generated?: boolean;
}
export interface Module { id: string; course_id: string; title: string; position: number; pass_pct: number }
export interface Lesson { id: string; module_id: string; title: string; minutes: number; blocks: Block[]; position: number }
export interface Flashcard { id: string; module_id: string; front: string; back: string; position: number }
export interface Question {
  id: string; module_id: string | null; path_id: string | null; kind: "choice" | "text"; prompt: string;
  choices: string[]; explanation: string | null; difficulty: Difficulty; position: number;
}
export interface AnswerKey { question_id: string; correct_index: number | null; model_answer: string | null }
export interface Path {
  id: string; workspace_id: string; title: string; kind: string | null; description: string | null; status: "draft" | "published";
  has_final: boolean; pass_pct: number; time_limit_min: number | null; attempts_allowed: number | null; exam_size: number;
  audience: "all" | "selected"; due_days: number | null; created_at: string; updated_at: string; published_at: string | null;
}
export interface PathCourse { path_id: string; course_id: string; position: number }
export interface Audience { path_id: string; kind: "user" | "region" | "team"; value: string; enrolled_at?: string }
export interface Certificate { id: string; user_id: string; path_id: string; score: number | null; code: string; issued_at: string }
export interface Exam { id: string; path_id: string; started_at: string; submitted_at: string | null; score: number | null; total: number | null; passed: boolean | null; timed_out?: boolean }
export interface Me { user_id: string; role: Role | null; workspace_id: string | null; name: string | null; email: string | null }
export interface Person {
  user_id: string; name: string; email: string; hub_role: string; role: Role; region: string | null; team: string | null;
  paths_assigned: number; lessons_total: number; lessons_done: number; certificates: number; last_active: string | null;
}
export interface Settings {
  workspace_id: string; academy_name: string; signer_name: string | null; signer_title: string | null; signature_path: string | null;
  /** 0112: who may still sign in with a password, and how long a session lasts (hours). */
  password_signin?: "everyone" | "admins"; session_hours?: number;
  /** 0116 (Learner PRD): welcome message on Overview, pass mark for every knowledge check, course reviews on or off. */
  welcome_message?: string | null; check_pass_pct?: number; reviews_enabled?: boolean;
}

export const LEVELS: { value: Level; label: string }[] = [
  { value: "beginner", label: "Beginner" },
  { value: "intermediate", label: "Intermediate" },
  { value: "advanced", label: "Advanced" },
];

async function must<T>(p: PromiseLike<{ data: T | null; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await p;
  if (error) throw new Error(error.message);
  return data as T;
}

// ── a whole course in one go (Studio editor and the player) ────────────────
export interface CourseTree {
  course: Course;
  modules: (Module & { lessons: Lesson[]; flashcards: Flashcard[]; questions: Question[] })[];
}

export async function fetchCourseTree(id: string): Promise<CourseTree | null> {
  const course = await must(supabase.from("acad_courses").select("*").eq("id", id).maybeSingle());
  if (!course) return null;
  const modules = await must(supabase.from("acad_modules").select("*").eq("course_id", id).order("position"));
  const ids = (modules as Module[]).map((m) => m.id);
  const [lessons, cards, questions] = ids.length
    ? await Promise.all([
        must(supabase.from("acad_lessons").select("*").in("module_id", ids).order("position")),
        must(supabase.from("acad_flashcards").select("*").in("module_id", ids).order("position")),
        must(supabase.from("acad_questions").select("*").in("module_id", ids).order("position")),
      ])
    : [[], [], []];
  return {
    course: course as Course,
    modules: (modules as Module[]).map((m) => ({
      ...m,
      lessons: (lessons as Lesson[]).filter((l) => l.module_id === m.id),
      flashcards: (cards as Flashcard[]).filter((f) => f.module_id === m.id),
      questions: (questions as Question[]).filter((q) => q.module_id === m.id),
    })),
  };
}

export const useCourseTree = (id: string | undefined) =>
  useQuery({ queryKey: ["course", id], enabled: !!id, queryFn: () => fetchCourseTree(id!) });

export const useCourses = () =>
  useQuery({
    queryKey: ["courses"],
    queryFn: async () => (await must(supabase.from("acad_courses").select("*").order("updated_at", { ascending: false }))) as Course[],
  });

export const usePaths = () =>
  useQuery({
    queryKey: ["paths"],
    queryFn: async () => (await must(supabase.from("acad_paths").select("*").order("created_at", { ascending: false }))) as Path[],
  });

export const usePathCourses = () =>
  useQuery({
    queryKey: ["path-courses"],
    queryFn: async () => (await must(supabase.from("acad_path_courses").select("*").order("position"))) as PathCourse[],
  });

/** Lesson ids the signed-in person has finished. */
export const useMyProgress = () =>
  useQuery({
    queryKey: ["my-progress"],
    queryFn: async () => {
      const { data: u } = await supabase.auth.getUser();
      const rows = (await must(supabase.from("acad_progress").select("lesson_id, completed_at").eq("user_id", u.user?.id ?? ""))) as { lesson_id: string; completed_at: string }[];
      return new Set(rows.map((r) => r.lesson_id));
    },
  });

/** Lesson ids per course, for progress bars (only courses you can see). */
export const useLessonIndex = () =>
  useQuery({
    queryKey: ["lesson-index"],
    queryFn: async () => {
      const mods = (await must(supabase.from("acad_modules").select("id, course_id"))) as { id: string; course_id: string }[];
      const lessons = (await must(supabase.from("acad_lessons").select("id, module_id"))) as { id: string; module_id: string }[];
      const courseOf = new Map(mods.map((m) => [m.id, m.course_id]));
      const byCourse = new Map<string, string[]>();
      for (const l of lessons) {
        const c = courseOf.get(l.module_id);
        if (!c) continue;
        byCourse.set(c, [...(byCourse.get(c) ?? []), l.id]);
      }
      return byCourse;
    },
  });

export const useMyCertificates = () =>
  useQuery({
    queryKey: ["my-certs"],
    queryFn: async () => {
      const { data: u } = await supabase.auth.getUser();
      return (await must(supabase.from("acad_certificates").select("*").eq("user_id", u.user?.id ?? "").order("issued_at", { ascending: false }))) as Certificate[];
    },
  });

export const useMyExams = (pathId: string | undefined) =>
  useQuery({
    queryKey: ["my-exams", pathId],
    enabled: !!pathId,
    queryFn: async () => {
      const { data: u } = await supabase.auth.getUser();
      return (await must(supabase.from("acad_exams").select("id, path_id, started_at, submitted_at, score, total, passed, timed_out")
        .eq("user_id", u.user?.id ?? "").eq("path_id", pathId!).order("started_at", { ascending: false }))) as Exam[];
    },
  });

/** Every final-assessment attempt of mine (Overview scores, activity and streak). */
export const useMyAllExams = () =>
  useQuery({
    queryKey: ["my-exams-all"],
    queryFn: async () => {
      const { data: u } = await supabase.auth.getUser();
      return (await must(supabase.from("acad_exams").select("id, path_id, started_at, submitted_at, score, total, passed, timed_out")
        .eq("user_id", u.user?.id ?? "").order("started_at", { ascending: false }).limit(100))) as Exam[];
    },
  });

/** Modules that have a knowledge check (multiple-choice questions). */
export const useCheckIndex = () =>
  useQuery({
    queryKey: ["check-index"],
    queryFn: async () => {
      const rows = (await must(supabase.from("acad_questions").select("module_id").eq("kind", "choice").not("module_id", "is", null))) as { module_id: string }[];
      return new Set(rows.map((r) => r.module_id));
    },
  });

/** Profile & settings (0116): Executive OS values win; the learner fills the gaps. */
export interface MyProfile {
  name: string | null; email: string | null; hub_job_title: string | null; hub_department: string | null;
  job_title: string | null; department: string | null; bio: string | null; weekly_goal: number;
  theme: "system" | "light" | "dark"; member_since: string | null; has_password: boolean;
}
export const useMyProfile = (enabled = true) =>
  useQuery({
    queryKey: ["my-profile"],
    enabled,
    queryFn: async () => (await must(supabase.rpc("acad_my_profile"))) as MyProfile,
  });

export interface MyReview { id: string; course_id: string; rating: number; comment: string | null; created_at: string }
export const useMyReviews = () =>
  useQuery({
    queryKey: ["my-reviews"],
    queryFn: async () => {
      const { data: u } = await supabase.auth.getUser();
      return (await must(supabase.from("acad_reviews").select("id, course_id, rating, comment, created_at").eq("user_id", u.user?.id ?? "").order("created_at", { ascending: false }))) as MyReview[];
    },
  });

export interface PathReview { course_id: string; course: string; rating: number; comment: string | null; author: string; created_at: string }
export const usePathReviews = (pathId: string | undefined) =>
  useQuery({
    queryKey: ["path-reviews", pathId],
    enabled: !!pathId,
    queryFn: async () => (await must(supabase.rpc("acad_path_reviews", { p_path: pathId }))) as PathReview[],
  });

export const useSettings = () =>
  useQuery({
    queryKey: ["settings"],
    queryFn: async () => (await must(supabase.from("acad_settings").select("*").maybeSingle())) as Settings | null,
  });

export const usePeople = (enabled = true) =>
  useQuery({
    queryKey: ["people"],
    enabled,
    queryFn: async () => (await must(supabase.rpc("acad_people"))) as Person[],
  });


// ── Studio (PRD 3, 0118) ────────────────────────────────────────────────────
export interface CourseStat { course_id: string; modules: number; lessons: number; rating: number | null; reviews: number; paths: number; live_paths: number }
export const useCourseStats = () =>
  useQuery({ queryKey: ["course-stats"], queryFn: async () => (await must(supabase.rpc("acad_course_stats"))) as CourseStat[] });

export interface StudioPerson {
  user_id: string; name: string; email: string; hub_role: string; role: Role; department: string | null; job_title: string | null;
  region: string | null; team: string | null; paths_assigned: number; paths_completed: number; avg_progress: number;
  lessons_done: number; avg_check_pct: number | null; certificates: number; last_active: string | null;
  stalled: boolean; stalled_reason: string | null; invite_pending: boolean;
}
export const useStudioPeople = () =>
  useQuery({ queryKey: ["people", "studio"], queryFn: async () => (await must(supabase.rpc("acad_studio_people"))) as StudioPerson[] });

export interface PathLearner {
  user_id: string; name: string; email: string; department: string | null; job_title: string | null; enrolled_at: string | null;
  how: "all" | "user" | "region" | "team"; progress: number; checks_passed: number; checks_total: number;
  best_exam_pct: number | null; exam_passed: boolean; status: "not_started" | "in_progress" | "completed"; last_active: string | null; invite_pending: boolean;
}
export const usePathLearners = (pathId: string | undefined) =>
  useQuery({ queryKey: ["path-learners", pathId], enabled: !!pathId, queryFn: async () => (await must(supabase.rpc("acad_path_learners", { p_path: pathId }))) as PathLearner[] });

export interface CourseCompletion { course_id: string; title: string; sort_order: number; completed: number; enrolled: number }
export const useCourseCompletion = (pathId: string | undefined) =>
  useQuery({ queryKey: ["course-completion", pathId], enabled: !!pathId, queryFn: async () => (await must(supabase.rpc("acad_path_course_completion", { p_path: pathId }))) as CourseCompletion[] });

export interface PathReportRow { path_id: string; title: string; assigned: number; started: number; completed: number; avg_score: number | null }
export const usePathReport = () =>
  useQuery({ queryKey: ["path-report"], queryFn: async () => (await must(supabase.rpc("acad_path_report"))) as PathReportRow[] });

/** Is AI generation and email set up on the server? (ST-3.6, ST-11.5) */
export const useConnections = () =>
  useQuery({
    queryKey: ["connections"],
    staleTime: 5 * 60_000,
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.functions.invoke("academy-ai", { body: { action: "status" } });
      if (error) return { ai: null as string | null, email: false, reachable: false };
      const r = data as { ai: string | null; email: boolean };
      return { ai: r.ai, email: !!r.email, reachable: true };
    },
  });

/** Calls an Academy edge function and returns its JSON, with the server's error text when it fails. */
export async function callFn<T>(name: string, body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (error) {
    let msg = error.message;
    try { const ctx = (error as { context?: Response }).context; if (ctx) { const j = await ctx.json(); if (j?.error) msg = j.error; } } catch { /* keep msg */ }
    if (/Failed to send a request|fetch/i.test(msg)) msg = "Couldn't reach the server. Check your connection and try again.";
    throw new Error(msg);
  }
  return data as T;
}

/** "1 lesson", "2 lessons". */
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** "Module 2 · Inbox basics", or just "Module 2" when the title is the default. */
export const moduleLabel = (i: number, title: string) => (title.trim().toLowerCase() === `module ${i + 1}` ? `Module ${i + 1}` : `Module ${i + 1} · ${title}`);

/**
 * Paths assigned to the signed-in person. Learners only ever receive their own
 * paths from the database; staff can read every path (to edit them), so their
 * Learn page filters by audience here, the same rule acad_path_visible uses.
 */
export const useAssignedPathIds = (enabled: boolean) =>
  useQuery({
    queryKey: ["assigned-paths"],
    enabled,
    queryFn: async () => {
      const { data: u } = await supabase.auth.getUser();
      const uid = u.user?.id ?? "";
      const [paths, aud, me] = await Promise.all([
        must(supabase.from("acad_paths").select("id, audience").eq("status", "published")),
        must(supabase.from("acad_path_audience").select("*")),
        supabase.from("acad_members").select("region, team").eq("user_id", uid).maybeSingle(),
      ]);
      const region = (me.data?.region ?? "").toLowerCase();
      const team = (me.data?.team ?? "").toLowerCase();
      const rules = aud as Audience[];
      return new Set((paths as { id: string; audience: string }[]).filter((p) => p.audience === "all" || rules.some((a) => a.path_id === p.id && (
        (a.kind === "user" && a.value === uid) || (a.kind === "region" && region && a.value.toLowerCase() === region) || (a.kind === "team" && team && a.value.toLowerCase() === team)))).map((p) => p.id));
    },
  });


/** My knowledge-check attempts, newest first (Recent scores, module unlocking). */
export interface QuizAttempt { module_id: string; score: number; total: number; passed: boolean; created_at: string }
export const useMyQuizAttempts = () =>
  useQuery({
    queryKey: ["my-attempts"],
    queryFn: async () => {
      const { data: u } = await supabase.auth.getUser();
      return (await must(supabase.from("acad_quiz_attempts").select("module_id, score, total, passed, created_at")
        .eq("user_id", u.user?.id ?? "").order("created_at", { ascending: false }).limit(200))) as QuizAttempt[];
    },
  });

/** Modules whose knowledge check I have passed. */
export const passedModules = (attempts: QuizAttempt[] | undefined) => new Set((attempts ?? []).filter((a) => a.passed).map((a) => a.module_id));

/** My finished lessons with when, newest first (Recent activity, streak). */
export const useMyProgressRows = () =>
  useQuery({
    queryKey: ["my-progress-rows"],
    queryFn: async () => {
      const { data: u } = await supabase.auth.getUser();
      return (await must(supabase.from("acad_progress").select("lesson_id, completed_at")
        .eq("user_id", u.user?.id ?? "").order("completed_at", { ascending: false }).limit(200))) as { lesson_id: string; completed_at: string }[];
    },
  });

/** Titles of the modules and lessons I can see, for activity and scores. */
export const useTitleIndex = () =>
  useQuery({
    queryKey: ["title-index"],
    queryFn: async () => {
      const [mods, lessons] = await Promise.all([
        must(supabase.from("acad_modules").select("id, title, course_id, position")),
        must(supabase.from("acad_lessons").select("id, title, module_id, position")),
      ]);
      return {
        modules: new Map((mods as { id: string; title: string; course_id: string; position: number }[]).map((m) => [m.id, m])),
        lessons: new Map((lessons as { id: string; title: string; module_id: string; position: number }[]).map((l) => [l.id, l])),
      };
    },
  });

/** "3 min ago", "2 days ago". */
export function ago(iso: string) {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  const m = Math.round(s / 60); if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60); if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
  const d = Math.round(h / 24); return `${d} day${d === 1 ? "" : "s"} ago`;
}

export function pct(done: number, total: number) {
  return total ? Math.round((done * 100) / total) : 0;
}

export function fmtDate(iso: string | null | undefined) {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}
