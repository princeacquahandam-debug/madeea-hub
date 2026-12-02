import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Award, Check, CheckCircle2, ChevronLeft, Clock, GraduationCap, HelpCircle, Lock, Play } from "lucide-react";
import { errText, supabase } from "@/lib/supabase";
import { fmtDate, plural, useMyExams } from "@/lib/api";
import { useLearning } from "@/lib/progress";
import { Loading } from "@/components/Shell";

interface ExamPaper { exam_id: string; deadline: string | null; server_now?: string; answers?: Record<string, number>; questions: { id: string; prompt: string; choices: string[] }[] }
interface ExamResult { exam_id: string; score: number; total: number; passed: boolean; pass_pct: number; certificate: string | null; attempts_left: number | null; timed_out?: boolean }
interface Review { score: number; total: number; questions: { id: string; prompt: string; choices: string[]; given: number | null; correct_index: number | null; explanation: string | null }[] }

/**
 * The final assessment (Learner PRD 06.6). Opens only when every course is
 * complete; the timer lives on the server; answers are saved there as the
 * learner goes, so a refresh or another device resumes them and time running
 * out submits them; the right answers show only after a pass.
 */
export default function Exam() {
  const { pathId } = useParams();
  const qc = useQueryClient();
  const L = useLearning();
  const exams = useMyExams(pathId);
  const [paper, setPaper] = useState<ExamPaper | null>(null);
  const [result, setResult] = useState<ExamResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const s = L.paths.find((x) => x.path.id === pathId);
  const back = `/paths/${pathId}`;

  const start = async () => {
    setBusy(true); setErr(null);
    const { data, error } = await supabase.rpc("acad_start_exam", { p_path: pathId });
    setBusy(false);
    if (error) { setErr(errText(error)); await qc.invalidateQueries({ queryKey: ["my-exams", pathId] }); return; }
    setPaper(data as ExamPaper);
  };

  const finish = async (r: ExamResult) => {
    setPaper(null); setResult(r);
    await Promise.all(["my-certs", "my-exams-all"].map((k) => qc.invalidateQueries({ queryKey: [k] })));
    await qc.invalidateQueries({ queryKey: ["my-exams", pathId] });
  };

  if (L.loading || exams.isLoading) return <Loading />;
  if (!s || !s.path.has_final) return <Centered><p className="font-semibold">This assessment isn't available to you.</p><Link to="/" className="btn mt-4">Back to My Learning</Link></Centered>;

  if (paper) return <Paper paper={paper} title={s.path.title} back={back} onDone={finish} />;

  const path = s.path;
  const list = exams.data ?? [];
  const passedExam = list.find((e) => e.passed);
  const open = list.find((e) => !e.submitted_at);
  const used = list.length;
  const left = path.attempts_allowed == null ? null : Math.max(path.attempts_allowed - used, 0);
  const shown = result ?? null;

  return (
    <div className="min-h-screen">
      <header className="mx-auto flex h-14 max-w-3xl items-center gap-2 px-3 text-sm">
        <Link to={back} className="btn-ghost px-2"><ChevronLeft size={16} />Exit</Link>
        <span className="truncate text-faint">Final Assessment · {path.title}</span>
      </header>
      <main className="mx-auto max-w-xl px-3 pb-10">
        <div className="card p-6 text-center">
          <span className="mx-auto mb-3 grid h-11 w-11 place-items-center rounded-xl bg-accent-bg text-accent-soft"><GraduationCap size={20} /></span>
          <h1 className="text-xl font-extrabold">Final Assessment</h1>
          <p className="text-sm text-muted">{path.title}</p>
          <div className="mt-5 grid grid-cols-3 gap-2 text-left">
            <Tile icon={HelpCircle} label="Questions" value={String(path.exam_size)} />
            <Tile icon={Clock} label="Minutes" value={path.time_limit_min ? String(path.time_limit_min) : "No limit"} />
            <Tile icon={Check} label="Pass mark" value={`${path.pass_pct}%`} />
          </div>

          {shown ? (
            <ResultBlock r={shown} />
          ) : s.cert || passedExam ? (
            <div className="mt-5">
              <span className="chip-good">You passed this assessment{s.cert?.score != null ? ` · ${s.cert.score}%` : ""}</span>
              <div className="mt-3 flex justify-center gap-2">
                {s.cert && <Link to={`/certificates/${s.cert.code}`} className="btn-primary"><Award size={14} />View certificate</Link>}
              </div>
              {passedExam && <AnswerReview examId={passedExam.id} />}
            </div>
          ) : !s.allComplete ? (
            <p className="mt-5 flex items-center justify-center gap-2 text-sm text-muted"><Lock size={14} />Opens when every course in the path is complete.</p>
          ) : open ? (
            <div className="mt-5">
              <p className="mb-3 text-sm text-muted">You have an attempt in progress. Your saved answers are kept{path.time_limit_min ? " and the timer kept running" : ""}.</p>
              <button className="btn-primary" onClick={start} disabled={busy}><Play size={14} />{busy ? "Opening…" : "Resume the assessment"}</button>
            </div>
          ) : left === 0 ? (
            <p className="mt-5 rounded-lg bg-surface-2 px-3 py-2 text-sm text-muted">You've used all {plural(path.attempts_allowed ?? 0, "attempt")}. Contact your academy admin to get another try.</p>
          ) : (
            <div className="mt-5">
              <p className="mb-3 text-sm text-muted">
                {left == null ? "Unlimited attempts." : `${plural(left, "attempt")} left.`}
                {path.time_limit_min ? ` Once you start, the ${path.time_limit_min}-minute timer runs even if you leave, and your answers submit when it reaches zero.` : ""}
              </p>
              <button className="btn-primary" onClick={start} disabled={busy}><Play size={14} />{busy ? "Starting…" : "Start the assessment"}</button>
            </div>
          )}
          {err && <p className="mt-3 text-sm text-accent-soft">{err}</p>}

          {list.filter((e) => e.submitted_at).length > 0 && (
            <div className="mt-6 border-t border-border pt-4 text-left">
              <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-faint">Your attempts</p>
              {list.filter((e) => e.submitted_at).map((e) => (
                <p key={e.id} className="text-sm text-muted">
                  {fmtDate(e.submitted_at)}: {e.score}/{e.total} · {Math.round(((e.score ?? 0) * 100) / (e.total || 1))}% · {e.passed ? "passed" : "not passed"}{e.timed_out ? " (time ran out)" : ""}
                </p>
              ))}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

function ResultBlock({ r }: { r: ExamResult }) {
  const p = Math.round((r.score * 100) / (r.total || 1));
  return (
    <div className="mt-5" role="status">
      {r.passed ? <Award size={34} className="mx-auto mb-2 text-good" /> : <Clock size={30} className="mx-auto mb-2 text-warn" />}
      <p className="text-lg font-extrabold">{r.passed ? "You passed" : "Not this time"}</p>
      <p className="text-sm">{r.score} of {r.total} · {p}% · pass mark {r.pass_pct}%{r.timed_out ? " · time ran out, so your saved answers were submitted" : ""}</p>
      {!r.passed && (r.attempts_left === 0
        ? <p className="mt-2 text-sm text-muted">No attempts left. Contact your academy admin to get another try.</p>
        : r.attempts_left != null && <p className="mt-2 text-sm text-muted">{plural(r.attempts_left, "attempt")} left. Go back over the courses, then try again.</p>)}
      {r.certificate && <Link to={`/certificates/${r.certificate}?new=1`} className="btn-primary mt-3"><Award size={14} />View your certificate</Link>}
      {r.passed && <AnswerReview examId={r.exam_id} />}
    </div>
  );
}

/** LE-6.5: the right answers and explanations, only after a pass. */
function AnswerReview({ examId }: { examId: string }) {
  const [open, setOpen] = useState(false);
  const q = useQuery({
    queryKey: ["exam-review", examId],
    enabled: open,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("acad_exam_review", { p_exam: examId });
      if (error) throw error;
      return data as Review | null;
    },
  });
  if (!open) return <button className="mt-3 block w-full text-sm font-semibold text-accent-soft hover:underline" onClick={() => setOpen(true)}>Review the answers</button>;
  if (q.isLoading) return <p className="mt-3 text-sm text-faint">Loading…</p>;
  if (!q.data) return <p className="mt-3 text-sm text-muted">The answers aren't available.</p>;
  return (
    <ol className="mt-4 space-y-3 text-left">
      {q.data.questions.map((x, i) => (
        <li key={x.id} className="rounded-lg border border-border p-3">
          <p className="mb-2 text-sm font-semibold">{i + 1}. {x.prompt}</p>
          {x.choices.map((c, ci) => (
            <p key={ci} className={`flex items-center gap-2 rounded px-2 py-1 text-sm ${ci === x.correct_index ? "bg-good/10 font-semibold text-good" : ci === x.given ? "bg-accent/10 text-accent-soft" : "text-muted"}`}>
              {ci === x.correct_index ? <CheckCircle2 size={13} /> : <span className="w-[13px]" />}{c}
              {ci === x.given && <span className="ml-auto text-xs">Your answer</span>}
            </p>
          ))}
          {x.explanation && <p className="mt-2 text-xs text-muted"><span className="font-semibold text-text">Why: </span>{x.explanation}</p>}
        </li>
      ))}
    </ol>
  );
}

function Paper({ paper, title, back, onDone }: { paper: ExamPaper; title: string; back: string; onDone: (r: ExamResult) => void }) {
  const [answers, setAnswers] = useState<Record<string, number>>(paper.answers ?? {});
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(true);
  const submitted = useRef(false);
  // The server's clock decides; this keeps the countdown honest on a fast or slow device.
  const skew = useRef(paper.server_now ? new Date(paper.server_now).getTime() - Date.now() : 0);
  const [now, setNow] = useState(Date.now());

  // Saved on the server as the learner goes (LE-6.3: leaving and coming back resumes).
  useEffect(() => {
    setSaved(false);
    const t = setTimeout(() => {
      void supabase.rpc("acad_save_exam_answers", { p_exam: paper.exam_id, p_answers: answers }).then(({ error }) => setSaved(!error));
    }, 600);
    return () => clearTimeout(t);
  }, [answers, paper.exam_id]);

  const submit = useCallback(async () => {
    if (submitted.current) return;
    submitted.current = true;
    setBusy(true);
    const { data, error } = await supabase.rpc("acad_submit_exam", { p_exam: paper.exam_id, p_answers: answers });
    setBusy(false);
    if (error) { setErr(errText(error)); submitted.current = false; return; }
    onDone(data as ExamResult);
  }, [paper.exam_id, answers, onDone]);

  const leftMs = paper.deadline ? new Date(paper.deadline).getTime() - (now + skew.current) : null;
  useEffect(() => {
    if (!paper.deadline) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [paper.deadline]);
  useEffect(() => { if (leftMs != null && leftMs <= 0) void submit(); }, [leftMs, submit]);

  const answered = Object.keys(answers).length;
  const mm = leftMs != null ? Math.max(0, Math.floor(leftMs / 60000)) : null;
  const ss = leftMs != null ? Math.max(0, Math.floor((leftMs % 60000) / 1000)) : null;

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-30 border-b border-border bg-bg/95 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-3xl items-center gap-3 px-3">
          <Link to={back} className="btn-ghost px-2" title="Leave: your answers are saved and the timer keeps running"><ChevronLeft size={16} />Exit</Link>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-bold">Final Assessment · {title}</p>
            <p className="text-xs text-faint">{answered} of {paper.questions.length} answered · {saved ? "saved" : "saving…"}</p>
          </div>
          {mm != null && <span role="timer" aria-label="Time left" className={`chip num ${leftMs! < 60000 ? "!bg-accent/15 !text-accent-soft" : ""}`}><Clock size={12} />{mm}:{String(ss).padStart(2, "0")}</span>}
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-3 py-6">
        <ol className="space-y-3">
          {paper.questions.map((q, qi) => (
            <li key={q.id} className="card p-4">
              <p className="mb-3 font-semibold"><span className="num mr-1 text-accent-soft">{qi + 1}.</span>{q.prompt}</p>
              <div className="space-y-2" role="radiogroup" aria-label={`Question ${qi + 1}`}>
                {q.choices.map((c, ci) => (
                  <label key={ci} className={`flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-sm ${answers[q.id] === ci ? "border-accent bg-accent-bg" : "border-border bg-surface-2 hover:border-accent/50"}`}>
                    <input type="radio" name={q.id} checked={answers[q.id] === ci} onChange={() => setAnswers({ ...answers, [q.id]: ci })} />
                    <span>{c}</span>
                  </label>
                ))}
              </div>
            </li>
          ))}
        </ol>
        {err && <p className="mt-3 text-sm text-accent-soft">{err}</p>}
        <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted">{answered < paper.questions.length ? `${paper.questions.length - answered} unanswered (they count as wrong)` : "All answered"}</p>
          <button className="btn-primary" disabled={busy} onClick={() => { if (answered === paper.questions.length || confirm("Some questions are unanswered. Submit anyway?")) void submit(); }}>
            {busy ? "Marking…" : "Submit"}
          </button>
        </div>
      </main>
    </div>
  );
}

function Tile({ icon: Icon, label, value }: { icon: typeof Clock; label: string; value: string }) {
  return (
    <div className="rounded-lg border border-border px-3 py-2">
      <p className="flex items-center gap-1 text-[11px] text-muted"><Icon size={11} className="text-accent-soft" />{label}</p>
      <p className="num text-lg font-bold">{value}</p>
    </div>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return <div className="grid min-h-screen place-items-center px-4"><div className="card max-w-sm p-6 text-center">{children}</div></div>;
}
