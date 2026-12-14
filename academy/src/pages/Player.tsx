import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft, ArrowRight, Check, CheckCircle2, ChevronLeft, ChevronRight, Layers, ListChecks, Lock, RotateCcw, Shuffle, X,
} from "lucide-react";
import { moduleLabel, useCourseTree, useMyReviews, useSettings, type CourseTree, type Flashcard, type Question } from "@/lib/api";
import { learnUrl, useLearning } from "@/lib/progress";
import { errText, supabase } from "@/lib/supabase";
import { Blocks } from "@/components/Blocks";
import { Loading } from "@/components/Shell";
import { RateCourse } from "@/components/RateCourse";

type Step =
  | { kind: "lesson"; moduleIdx: number; lessonId: string; title: string; n: number; of: number }
  | { kind: "cards"; moduleIdx: number; title: string }
  | { kind: "quiz"; moduleIdx: number; title: string };

function stepsOf(tree: CourseTree): Step[] {
  const out: Step[] = [];
  tree.modules.forEach((m, i) => {
    m.lessons.forEach((l, li) => out.push({ kind: "lesson", moduleIdx: i, lessonId: l.id, title: l.title, n: li + 1, of: m.lessons.length }));
    if (m.flashcards.length) out.push({ kind: "cards", moduleIdx: i, title: "Flashcards" });
    if (m.questions.length) out.push({ kind: "quiz", moduleIdx: i, title: "Knowledge check" });
  });
  return out;
}

/**
 * The focus-mode player (Learner PRD 06.3 to 06.5): no site header, sidebar or
 * footer; only the course, a Contents drawer and progress. Used by learners
 * and, with preview, by Studio.
 */
export default function Player({ preview = false }: { preview?: boolean }) {
  const { courseId, pathId } = useParams();
  const [sp, setSp] = useSearchParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const tree = useCourseTree(courseId);
  const L = useLearning();
  const settings = useSettings();
  const [contents, setContents] = useState(false);
  const [finished, setFinished] = useState(false);
  const [saveErr, setSaveErr] = useState<string | null>(null);

  const steps = useMemo(() => (tree.data ? stepsOf(tree.data) : []), [tree.data]);
  const ps = courseId ? L.pathFor(courseId, pathId) : undefined;
  const cs = ps?.courses.find((c) => c.course.id === courseId);
  const done = L.done;
  const passed = L.passed;
  const passKey = [...passed].sort().join(",");

  /**
   * Modules open in order (LE-3.4): the next opens once the one before is
   * done, meaning its knowledge check is passed or, when it has none, every
   * lesson is finished. Preview (Studio) is never locked.
   */
  const unlockedUpTo = useMemo(() => {
    if (preview || !tree.data) return Infinity;
    const mods = tree.data.modules;
    for (let i = 0; i < mods.length - 1; i++) {
      const m = mods[i];
      const hasCheck = m.questions.some((q) => q.kind === "choice");
      const isDone = hasCheck ? passed.has(m.id) : m.lessons.every((l) => done.has(l.id));
      if (!isDone) return i;
    }
    return mods.length - 1;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tree.data, done, passKey, preview]);
  const lastAllowed = useMemo(() => {
    let last = -1;
    steps.forEach((s, i) => { if (s.moduleIdx <= unlockedUpTo) last = i; });
    return Math.max(last, 0);
  }, [steps, unlockedUpTo]);

  // Pick up exactly where they stopped (US2): the first unfinished lesson or unpassed check.
  const firstUndone = useMemo(() => {
    if (preview) return 0;
    const i = steps.findIndex((s, si) => si <= lastAllowed && (
      (s.kind === "lesson" && !done.has(s.lessonId)) || (s.kind === "quiz" && tree.data && !passed.has(tree.data.modules[s.moduleIdx].id))));
    return i < 0 ? 0 : i;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [steps, done, passKey, preview, lastAllowed]);
  const stepParam = sp.get("step");
  const idx = Math.min(stepParam != null ? Number(stepParam) || 0 : firstUndone, lastAllowed, Math.max(steps.length - 1, 0));
  const step = steps[idx];

  useEffect(() => { window.scrollTo({ top: 0 }); }, [idx]);
  const go = useCallback((i: number) => { setFinished(false); setSp((p) => { const n = new URLSearchParams(p); n.set("step", String(i)); return n; }, { replace: true }); }, [setSp]);

  if (tree.isLoading || L.loading) return <Loading />;
  if (!tree.data) return <p className="py-16 text-center text-muted">This course isn't available to you.</p>;
  const { course, modules } = tree.data;
  const exitTo = preview ? `/studio/courses/${course.id}` : ps ? `/paths/${ps.path.id}` : "/";

  // A locked course can't be opened, even by typing its address (acceptance criteria).
  if (!preview && cs && !cs.unlocked) {
    const before = ps!.courses[ps!.courses.findIndex((c) => c.course.id === course.id) - 1];
    return (
      <div className="grid min-h-screen place-items-center px-4">
        <div className="card w-full max-w-md p-6 text-center">
          <Lock size={28} className="mx-auto mb-3 text-faint" />
          <p className="font-semibold">{course.title} is still locked</p>
          <p className="mt-1 text-sm text-muted">It opens when you finish {before ? before.course.title : "the course before it"}.</p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            {before && <Link to={learnUrl(ps!.path.id, before.course.id)} className="btn-primary">Go to {before.course.title}</Link>}
            <Link to={exitTo} className="btn">Back to the path</Link>
          </div>
        </div>
      </div>
    );
  }

  // Saved in the background so moving on feels instant (PRD 08, Performance).
  const markDone = (lessonId: string) => {
    if (preview || done.has(lessonId)) return;
    qc.setQueryData<Set<string>>(["my-progress"], (old) => new Set([...(old ?? []), lessonId]));
    void supabase.from("acad_progress").upsert({ lesson_id: lessonId }, { onConflict: "user_id,lesson_id", ignoreDuplicates: true }).then(({ error }) => {
      if (error) setSaveErr(`Your progress wasn't saved: ${errText(error)}`);
      void qc.invalidateQueries({ queryKey: ["my-progress"] });
      void qc.invalidateQueries({ queryKey: ["my-progress-rows"] });
    });
  };

  const next = () => {
    if (step?.kind === "lesson") markDone(step.lessonId);
    if (idx < steps.length - 1) go(idx + 1);
    else setFinished(true);
  };

  const mod = step ? modules[step.moduleIdx] : null;
  const lesson = step?.kind === "lesson" ? mod?.lessons.find((l) => l.id === step.lessonId) : null;
  const passPct = settings.data?.check_pass_pct ?? 70;
  // At the end of an unfinished module (its check not yet passed), Next can't go on.
  const blocked = !preview && !!step && step.kind !== "lesson" && idx === lastAllowed && idx < steps.length - 1;
  const coursePct = preview ? Math.round(((idx + 1) * 100) / Math.max(steps.length, 1)) : cs?.pct ?? 0;
  const where = step ? `Module ${step.moduleIdx + 1} · ${step.kind === "lesson" ? `Lesson ${step.n}` : step.title}` : "";
  const nextStep = steps[idx + 1];
  const nextLabel = idx === steps.length - 1 ? "Finish course" : nextStep?.kind === "quiz" ? "Take the Knowledge Check" : step?.kind === "lesson" ? "Next lesson" : "Next";

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-30 border-b border-border bg-bg/95 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-3xl items-center gap-2 px-3">
          <Link to={exitTo} className="btn-ghost shrink-0 px-2" aria-label="Exit to the learning path"><ChevronLeft size={16} /><span className="hidden sm:inline">Exit</span></Link>
          <div className="min-w-0 flex-1 text-center">
            <p className="truncate text-sm font-bold">{step?.kind === "lesson" || !step ? course.title : step.title}</p>
            <p className="truncate text-[11px] text-faint">{step?.kind === "lesson" ? where : mod ? moduleLabel(step!.moduleIdx, mod.title) : ""}</p>
          </div>
          {preview && <span className="chip-warn shrink-0">Preview</span>}
          <span className="num hidden shrink-0 text-xs text-faint sm:inline" aria-label={`Course ${coursePct}% complete`}>{coursePct}%</span>
          <button className="btn-ghost shrink-0 px-2" onClick={() => setContents(true)} aria-label="Contents"><Layers size={16} /><span className="hidden sm:inline">Contents</span></button>
        </div>
        <div className="h-0.5 bg-border"><div className="h-full bg-accent transition-all" style={{ width: `${coursePct}%` }} /></div>
        {/* PRD 3, ST-5.3: a clear banner and a way back to the editor. */}
        {preview && (
          <div role="note" className="flex items-center gap-2 bg-warn/15 px-3 py-1.5 text-xs text-warn sm:justify-center">
            <span className="min-w-0 flex-1 sm:flex-none"><b>Preview.</b> This is the course exactly as learners see it, with every module unlocked. Nothing you do here is saved.</span>
            <Link to={exitTo} className="shrink-0 font-semibold underline">Back to the editor</Link>
          </div>
        )}
      </header>

      {contents && (
        <div className="fixed inset-0 z-40 bg-black/40" onClick={() => setContents(false)}>
          <aside role="dialog" aria-label="Contents" className="ml-auto h-full w-80 max-w-[88vw] overflow-y-auto border-l border-border bg-surface p-4" onClick={(e) => e.stopPropagation()}>
            <div className="mb-1 flex items-center justify-between">
              <p className="font-bold">Contents</p>
              <button className="btn-ghost" onClick={() => setContents(false)} aria-label="Close contents"><X size={16} /></button>
            </div>
            <p className="mb-3 text-xs text-faint">{course.title}{!preview && cs ? ` · ${cs.pct}% complete` : ""}</p>
            {modules.map((m, mi) => (
              <div key={m.id} className="mb-4">
                <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-faint">{moduleLabel(mi, m.title)}</p>
                {mi > unlockedUpTo && <p className="mb-1 flex items-center gap-1.5 px-2 text-xs text-faint"><Lock size={12} />Opens when the module before is done</p>}
                {steps.map((s, si) => {
                  if (s.moduleIdx !== mi) return null;
                  const isDone = !preview && ((s.kind === "lesson" && done.has(s.lessonId)) || (s.kind === "quiz" && passed.has(m.id)));
                  return (
                    <button key={si} onClick={() => { go(si); setContents(false); }} disabled={si > lastAllowed}
                      className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm disabled:cursor-not-allowed disabled:opacity-50 ${si === idx ? "bg-accent-bg text-accent-soft" : "hover:bg-surface-2"}`}>
                      {si > lastAllowed ? <Lock size={14} className="shrink-0 text-faint" />
                        : isDone ? <CheckCircle2 size={14} className="shrink-0 text-good" />
                        : s.kind === "cards" ? <Layers size={14} className="shrink-0" />
                        : s.kind === "quiz" ? <ListChecks size={14} className="shrink-0" />
                        : <span className="h-3.5 w-3.5 shrink-0 rounded-full border border-border" />}
                      <span className="truncate">{s.title}</span>
                      {isDone && <span className="sr-only">done</span>}
                    </button>
                  );
                })}
              </div>
            ))}
          </aside>
        </div>
      )}

      <main className="mx-auto max-w-3xl px-3 py-6 sm:px-4">
        {saveErr && <p role="alert" className="mb-3 rounded-lg bg-accent/15 px-3 py-2 text-sm text-accent-soft">{saveErr}</p>}
        {steps.length === 0 ? (
          <p className="py-16 text-center text-muted">This course has no lessons yet.</p>
        ) : finished ? (
          <CourseDone pathId={ps?.path.id} courseId={course.id} title={course.title} preview={preview} onBack={() => nav(exitTo)} />
        ) : step && mod ? (
          <>
            {step.kind === "lesson" && lesson && (
              <article className="card px-5 py-6 sm:px-8">
                <h1 className="mb-1 text-2xl font-extrabold sm:text-3xl">{lesson.title}</h1>
                <p className="mb-5 text-xs text-faint">{lesson.minutes} min read</p>
                <div className="max-w-[68ch]"><Blocks blocks={lesson.blocks} /></div>
                <p className="mt-8 text-center text-xs text-faint">Module {step.moduleIdx + 1} · Lesson {step.n} of {step.of}</p>
                <Footer idx={idx} total={steps.length} blocked={false} onBack={() => go(idx - 1)} onNext={next} nextLabel={nextLabel} done={!preview && done.has(step.lessonId)} />
              </article>
            )}
            {step.kind === "cards" && (
              <>
                <Cards key={mod.id} module={moduleLabel(step.moduleIdx, mod.title)} cards={mod.flashcards} />
                <Footer idx={idx} total={steps.length} blocked={blocked} onBack={() => go(idx - 1)} onNext={next} nextLabel={nextLabel} />
              </>
            )}
            {step.kind === "quiz" && (
              <>
                <Quiz key={mod.id} moduleId={mod.id} questions={mod.questions} passPct={passPct} preview={preview} />
                {blocked && (
                  <p role="status" className="mt-6 flex items-center gap-2 rounded-lg bg-surface-2 px-3 py-2 text-sm text-muted">
                    <Lock size={14} className="shrink-0" />Pass this knowledge check ({passPct}%) to open the next module.
                  </p>
                )}
                <Footer idx={idx} total={steps.length} blocked={blocked} onBack={() => go(idx - 1)} onNext={next} nextLabel={blocked ? "Next module locked" : nextLabel} />
              </>
            )}
          </>
        ) : null}
      </main>
    </div>
  );
}

function Footer({ idx, total, blocked, onBack, onNext, nextLabel, done }: { idx: number; total: number; blocked: boolean; onBack: () => void; onNext: () => void; nextLabel: string; done?: boolean }) {
  return (
    <div className="mt-6 flex items-center justify-between gap-2 border-t border-border pt-4">
      <button className="btn" onClick={onBack} disabled={idx === 0}><ArrowLeft size={15} /><span className="hidden sm:inline">Back</span></button>
      <span className="num text-xs text-faint">{idx + 1} / {total}</span>
      <button className="btn-primary" onClick={onNext} disabled={blocked}>
        {blocked ? <Lock size={14} /> : done ? <ArrowRight size={15} /> : <Check size={15} />}{nextLabel}
      </button>
    </div>
  );
}

/** Flashcards (LE-4.1 to 4.3): one card at a time, flip, shuffle, arrow keys. Practice only. */
function Cards({ module, cards }: { module: string; cards: Flashcard[] }) {
  const [order, setOrder] = useState(() => cards.map((_, i) => i));
  const [i, setI] = useState(0);
  const [flip, setFlip] = useState(false);
  const c = cards[order[i]];
  const move = useCallback((d: number) => { setI((x) => Math.min(Math.max(x + d, 0), cards.length - 1)); setFlip(false); }, [cards.length]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest("input, textarea")) return;
      if (e.key === "ArrowRight") move(1);
      else if (e.key === "ArrowLeft") move(-1);
      else if (e.key === " " && !(e.target as HTMLElement)?.closest("button")) { e.preventDefault(); setFlip((f) => !f); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [move]);
  const shuffle = () => {
    const o = [...order];
    for (let k = o.length - 1; k > 0; k--) { const j = Math.floor(Math.random() * (k + 1)); [o[k], o[j]] = [o[j], o[k]]; }
    setOrder(o); setI(0); setFlip(false);
  };
  if (!c) return null;
  return (
    <div>
      <div className="mb-3 flex items-center justify-between text-xs text-muted">
        <span>{module}</span>
        <button className="btn-ghost h-7 px-2 text-xs" onClick={shuffle} disabled={cards.length < 2}><Shuffle size={13} />Shuffle</button>
      </div>
      <button onClick={() => setFlip(!flip)}
        className={`card mx-auto grid min-h-[15rem] w-full max-w-lg place-items-center p-8 text-center shadow-sm transition-colors ${flip ? "border-accent bg-accent-bg" : "hover:border-accent"}`}
        aria-label={flip ? "Show the term" : "Show the answer"}>
        <div>
          <p className="mb-3 text-[10px] font-semibold uppercase tracking-[0.18em] text-faint">{flip ? "Answer" : "Term"}</p>
          <p className="whitespace-pre-wrap text-lg font-semibold sm:text-xl">{flip ? c.back : c.front}</p>
          {!flip && <p className="mt-3 text-[10px] uppercase tracking-[0.18em] text-faint">Tap to reveal</p>}
        </div>
      </button>
      <div className="mt-4 flex items-center justify-center gap-2">
        <button className="btn h-8 w-8 rounded-full p-0" onClick={() => move(-1)} disabled={i === 0} aria-label="Previous card"><ChevronLeft size={15} /></button>
        <span className="num text-xs text-muted" aria-live="polite">{i + 1} / {cards.length}</span>
        <button className="btn h-8 w-8 rounded-full p-0" onClick={() => move(1)} disabled={i === cards.length - 1} aria-label="Next card"><ChevronRight size={15} /></button>
        <button className="btn-ghost h-8 px-2 text-xs" onClick={() => setFlip(!flip)}><RotateCcw size={13} />Flip</button>
      </div>
      <p className="mt-2 text-center text-[11px] text-faint">Practice only: flashcards don't block your progress. Arrow keys move, space flips.</p>
    </div>
  );
}

interface QuizResult {
  score: number; total: number; passed: boolean; pass_pct?: number; best_pct?: number | null; ever_passed?: boolean;
  results: { id: string; correct: boolean | null; correct_index?: number | null; model_answer?: string | null; explanation?: string | null }[];
}

/** Knowledge check (LE-5.1 to 5.6): graded on the server, retakes keep the best score. */
function Quiz({ moduleId, questions, passPct, preview }: { moduleId: string; questions: Question[]; passPct: number; preview: boolean }) {
  const qc = useQueryClient();
  const [answers, setAnswers] = useState<Record<string, number | string>>({});
  const [result, setResult] = useState<QuizResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const byId = new Map(result?.results.map((r) => [r.id, r]) ?? []);
  const choiceCount = questions.filter((q) => q.kind === "choice").length;
  const unanswered = questions.filter((q) => q.kind === "choice" && answers[q.id] === undefined).length;

  const submit = async () => {
    setBusy(true); setErr(null);
    // Preview (ST-5.2): graded the same way, but nothing is saved.
    const { data, error } = await supabase.rpc(preview ? "acad_preview_grade_quiz" : "acad_grade_quiz", { p_module: moduleId, p_answers: answers });
    setBusy(false);
    if (error) { setErr(errText(error)); return; }
    setResult(data as QuizResult);
    window.scrollTo({ top: 0, behavior: "smooth" });
    // A pass opens the next module straight away.
    await qc.invalidateQueries({ queryKey: ["my-attempts"] });
  };

  const pctOf = (r: QuizResult) => (r.total ? Math.round((r.score * 100) / r.total) : 100);

  return (
    <div>
      <p className="mb-4 text-xs text-muted">
        Answer all {choiceCount} question{choiceCount === 1 ? "" : "s"} · Pass mark {passPct}%{preview ? " · preview: graded, but not saved" : ""}
      </p>
      {result && (
        <div role="status" className={`mb-5 rounded-xl px-4 py-3 ${result.passed ? "bg-good/15 text-good" : "bg-warn/15 text-warn"}`}>
          <p className="font-bold">{result.total ? `${result.score} of ${result.total} right · ${pctOf(result)}%` : "Answers saved"}{result.total ? (result.passed ? " · Passed" : " · Not passed yet") : ""}</p>
          <p className="text-sm">
            {result.passed ? "The next module is open." : "Go over the right answers below, then try again."}
            {result.best_pct != null ? ` Your best score: ${result.best_pct}%.` : ""}
            {!result.passed && result.ever_passed ? " You've already passed this check, so nothing is lost." : ""}
          </p>
        </div>
      )}
      <ol className="space-y-3">
        {questions.map((q, qi) => {
          const r = byId.get(q.id);
          return (
            <li key={q.id} className="card p-4">
              <p className="mb-3 font-semibold"><span className="num mr-1 text-accent-soft">{qi + 1}.</span>{q.prompt}</p>
              {q.kind === "choice" ? (
                <div className="space-y-2" role="radiogroup" aria-label={`Question ${qi + 1}`}>
                  {q.choices.map((c, ci) => {
                    const chosen = answers[q.id] === ci;
                    const isRight = r && r.correct_index === ci;
                    const isWrongPick = r && chosen && !r.correct;
                    return (
                      <label key={ci} className={`flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-sm transition-colors
                        ${isRight ? "border-good bg-good/10" : isWrongPick ? "border-accent bg-accent/10" : chosen ? "border-accent bg-accent-bg" : "border-border bg-surface-2 hover:border-accent/50"}`}>
                        <input type="radio" name={q.id} className="accent-[rgb(var(--c-accent))]" checked={chosen} disabled={!!result}
                          onChange={() => setAnswers({ ...answers, [q.id]: ci })} />
                        <span className="flex-1">{c}</span>
                        {isRight && <span className="flex items-center gap-1 text-xs font-semibold text-good"><Check size={14} />Right answer</span>}
                        {isWrongPick && <span className="text-xs font-semibold text-accent-soft">Your answer</span>}
                      </label>
                    );
                  })}
                </div>
              ) : (
                <textarea className="textarea" rows={4} placeholder="Your answer" disabled={!!result}
                  value={(answers[q.id] as string) ?? ""} onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })} />
              )}
              {r?.model_answer && <p className="mt-3 rounded-lg bg-surface-2 px-3 py-2 text-sm"><span className="font-semibold">A strong answer: </span>{r.model_answer}</p>}
              {r?.explanation && <p className="mt-2 text-sm text-muted"><span className="font-semibold text-text">Why: </span>{r.explanation}</p>}
            </li>
          );
        })}
      </ol>
      {err && <p className="mt-3 text-sm text-accent-soft">{err}</p>}
      <div className="mt-4">
        {result ? (
          <button className="btn" onClick={() => { setResult(null); setAnswers({}); window.scrollTo({ top: 0 }); }}><RotateCcw size={15} />Retake the check</button>
        ) : (
          <button className="btn-primary" onClick={submit} disabled={busy || unanswered > 0}>
            {busy ? "Checking…" : unanswered ? `Answer ${unanswered} more to submit` : "Submit answers"}
          </button>
        )}
      </div>
    </div>
  );
}

/** End of a course: the rating prompt when reviews are on (LE-3.6), then on to the next course. */
function CourseDone({ pathId, courseId, title, preview, onBack }: { pathId?: string; courseId: string; title: string; preview: boolean; onBack: () => void }) {
  const L = useLearning();
  const settings = useSettings();
  const mine = useMyReviews();
  const [sent, setSent] = useState(false);
  const ps = L.pathFor(courseId, pathId);
  const cs = ps?.courses.find((c) => c.course.id === courseId);
  const i = ps?.courses.findIndex((c) => c.course.id === courseId) ?? -1;
  const nextCourse = ps && i >= 0 ? ps.courses[i + 1] : undefined;
  const complete = preview || !!cs?.complete;
  const reviewed = mine.data?.some((r) => r.course_id === courseId);
  const askRating = !preview && complete && settings.data?.reviews_enabled !== false && !reviewed && !sent;

  return (
    <div className="card mx-auto max-w-md p-6 text-center">
      {complete ? <CheckCircle2 size={36} className="mx-auto mb-3 text-good" /> : <ListChecks size={34} className="mx-auto mb-3 text-warn" />}
      <h1 className="text-2xl font-extrabold">{complete ? `You finished ${title}` : "Almost there"}</h1>
      {preview ? (
        <p className="mt-2 text-muted">That's the end of the preview.</p>
      ) : !complete ? (
        <p className="mt-2 text-sm text-muted">
          {cs ? `${cs.lessons - cs.lessonsDone} lesson(s) and ${cs.checks - cs.checksPassed} knowledge check(s) still to do.` : "Some lessons or checks are still to do."} Open Contents to see which.
        </p>
      ) : askRating ? (
        <div className="mt-5"><RateCourse courseId={courseId} onDone={() => setSent(true)} /></div>
      ) : sent ? (
        <p className="mt-2 text-muted">Thanks for rating it.</p>
      ) : null}
      <div className="mt-5 flex flex-wrap justify-center gap-2">
        {!preview && complete && nextCourse && ps && <Link to={learnUrl(ps.path.id, nextCourse.course.id)} className="btn-primary">Next: {nextCourse.course.title}<ArrowRight size={14} /></Link>}
        <button className="btn" onClick={onBack}>{preview ? "Back to the editor" : "Back to the path"}</button>
      </div>
    </div>
  );
}
