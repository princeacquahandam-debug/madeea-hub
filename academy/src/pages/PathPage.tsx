import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Award, Check, ChevronLeft, GraduationCap, Lock, MessageSquare, Play, Star, X } from "lucide-react";
import { fmtDate, plural, useMyExams, useMyReviews, usePathReviews, useSettings } from "@/lib/api";
import { assessmentUrl, learnUrl, useLearning, type CourseState } from "@/lib/progress";
import { Loading } from "@/components/Shell";
import { CourseIcon } from "@/components/CourseIcon";
import { RateCourse, Stars } from "@/components/RateCourse";

/** One learning path: its courses in order, the final assessment and the certificate (Learner PRD 06.2). */
export default function PathPage() {
  const { id } = useParams();
  const L = useLearning();
  const exams = useMyExams(id);
  const settings = useSettings();
  const reviews = usePathReviews(id);
  const mine = useMyReviews();
  const [rating, setRating] = useState<CourseState | null>(null);

  if (L.loading) return <Loading />;
  const s = L.paths.find((x) => x.path.id === id);
  if (!s) return <p className="py-16 text-center text-muted">This learning path isn't available to you.</p>;
  const { path } = s;
  const reviewsOn = settings.data?.reviews_enabled !== false;
  const used = exams.data?.length ?? 0;
  const left = path.attempts_allowed == null ? null : Math.max(path.attempts_allowed - used, 0);
  const myReview = (cid: string) => mine.data?.find((r) => r.course_id === cid);

  return (
    <>
      <Link to="/" className="btn-ghost mb-3 -ml-2"><ChevronLeft size={15} />My Learning</Link>
      <div className="mb-6 flex flex-wrap items-end gap-x-8 gap-y-3">
        <div className="min-w-0 flex-1 basis-80">
          <p className="eyebrow mb-1">{path.kind || "Learning path"}</p>
          <h1 className="text-2xl font-extrabold">{path.title}</h1>
          {path.description && <p className="mt-1.5 text-sm text-muted">{path.description}</p>}
        </div>
        <div className="w-full sm:w-56">
          <div className="mb-1 flex justify-between text-xs"><span className="text-muted">Path progress</span><span className="num font-bold">{s.pct}%</span></div>
          <div className="bar"><span style={{ width: `${s.pct}%` }} /></div>
          {path.due_days ? <p className="mt-1 text-xs text-faint">Due within {path.due_days} days of assignment</p> : null}
        </div>
      </div>

      <ol className="relative mb-8">
        {s.courses.map((c, i) => {
          const checksLabel = c.checks ? `${c.checksPassed}/${plural(c.checks, "knowledge check")} passed` : `${c.lessonsDone}/${plural(c.lessons, "lesson")} done`;
          const prev = s.courses[i - 1];
          return (
            <li key={c.course.id} className="relative flex gap-3 pb-3 sm:gap-4">
              <Rail last={false} />
              <Marker state={c.complete ? "done" : c.unlocked ? "open" : "locked"} n={i + 1} />
              <div className={`card min-w-0 flex-1 p-4 ${c.unlocked ? "" : "opacity-70"}`}>
                <div className="flex flex-wrap items-center gap-3">
                  <CourseIcon icon={c.course.icon} />
                  <div className="min-w-0 flex-1 basis-48">
                    <p className="font-bold">{c.course.title}</p>
                    <p className="text-xs text-muted">{plural(c.modules.length, "module")} · {checksLabel}</p>
                    <div className="bar mt-2 max-w-xs"><span style={{ width: `${c.pct}%`, background: c.complete ? "rgb(var(--c-good))" : undefined }} /></div>
                  </div>
                  <div className="flex flex-col items-end gap-1.5">
                    {!c.unlocked ? (
                      <span className="chip"><Lock size={11} />Finish {prev?.course.title ?? "the course before"} first</span>
                    ) : c.complete ? (
                      <Link to={learnUrl(path.id, c.course.id)} className="btn">Revisit<Play size={13} /></Link>
                    ) : (
                      <Link to={learnUrl(path.id, c.course.id)} className="btn-primary">{c.started ? "Continue" : "Start"}<Play size={13} /></Link>
                    )}
                    {c.complete && reviewsOn && (
                      <button className="flex items-center gap-1 text-xs font-semibold text-muted hover:text-text" onClick={() => setRating(c)}>
                        {myReview(c.course.id) ? <><Stars n={myReview(c.course.id)!.rating} size={11} />Edit rating</> : <><Star size={13} />Rate course</>}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </li>
          );
        })}

        {/* The end of the path: the final assessment, or the certificate itself. */}
        <li className="relative flex gap-3 sm:gap-4">
          <Marker state={s.finalPassed || s.cert ? "done" : s.allComplete ? "open" : "locked"} n={s.courses.length + 1} icon={path.has_final ? GraduationCap : Award} />
          <div className={`card min-w-0 flex-1 p-4 ${s.allComplete || s.cert ? "" : "bg-surface-2/50"}`}>
            <div className="flex flex-wrap items-center gap-3">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-accent-bg text-accent-soft">{path.has_final ? <GraduationCap size={18} /> : <Award size={18} />}</span>
              <div className="min-w-0 flex-1 basis-48">
                <p className="font-bold">{path.has_final ? "Final Assessment" : "Certificate"}</p>
                {path.has_final ? (
                  <p className="text-xs text-muted">
                    {plural(path.exam_size, "question")} · {path.time_limit_min ? `${path.time_limit_min} min` : "no time limit"} · pass mark {path.pass_pct}%
                    {s.cert ? "" : ` · ${left == null ? "unlimited attempts" : `${plural(left, "attempt")} left`}`}
                  </p>
                ) : (
                  <p className="text-xs text-muted">Issued when every course above is complete.</p>
                )}
                {s.cert && <p className="mt-0.5 text-xs text-good">Certified {fmtDate(s.cert.issued_at)}{s.cert.score != null ? ` · ${s.cert.score}%` : ""}</p>}
              </div>
              {s.cert ? (
                <Link to={`/certificates/${s.cert.code}`} className="btn-primary"><Award size={14} />View certificate</Link>
              ) : !s.allComplete ? (
                <span className="chip"><Lock size={11} />Finish all courses</span>
              ) : path.has_final ? (
                left === 0
                  ? <span className="text-right text-xs text-muted">No attempts left.<br />Contact your academy admin.</span>
                  : <Link to={assessmentUrl(path.id)} className="btn-primary">Start<Play size={13} /></Link>
              ) : (
                <span className="text-xs text-muted">Issuing your certificate…</span>
              )}
            </div>
          </div>
        </li>
      </ol>

      {reviewsOn && (
        <div className="card p-4">
          <div className="mb-2 flex items-center gap-2"><MessageSquare size={16} className="text-accent-soft" /><h2 className="font-bold">What learners say</h2></div>
          {!reviews.data?.length ? (
            <p className="text-sm text-muted">No reviews yet. Finish a course and be the first to rate it.</p>
          ) : (
            <ul className="divide-y divide-border">
              {reviews.data.map((r, i) => (
                <li key={i} className="py-2.5">
                  <div className="flex flex-wrap items-center gap-2 text-sm"><Stars n={r.rating} /><span className="font-semibold">{r.author}</span><span className="text-xs text-faint">on {r.course} · {fmtDate(r.created_at)}</span></div>
                  {r.comment && <p className="mt-1 text-sm text-muted">{r.comment}</p>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {rating && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 px-4" onClick={() => setRating(null)}>
          <div role="dialog" aria-modal="true" aria-label={`Rate ${rating.course.title}`} className="card w-full max-w-sm p-5" onClick={(e) => e.stopPropagation()}>
            <div className="mb-3 flex items-center justify-between gap-2">
              <p className="font-bold">Rate {rating.course.title}</p>
              <button className="btn-ghost" onClick={() => setRating(null)} aria-label="Close"><X size={16} /></button>
            </div>
            <RateCourse courseId={rating.course.id} initial={myReview(rating.course.id)} onDone={() => setRating(null)} />
          </div>
        </div>
      )}
    </>
  );
}

function Rail({ last }: { last: boolean }) {
  return last ? null : <span aria-hidden className="absolute left-[15px] top-9 h-[calc(100%-1.75rem)] w-px bg-border" />;
}

function Marker({ state, n, icon: Icon }: { state: "done" | "open" | "locked"; n: number; icon?: typeof Check }) {
  const label = state === "done" ? "Complete" : state === "open" ? "Open" : "Locked";
  return (
    <span title={label} className={`relative z-10 mt-4 grid h-8 w-8 shrink-0 place-items-center rounded-full text-xs font-bold
      ${state === "done" ? "bg-good text-white" : state === "open" ? "border-2 border-accent bg-surface text-accent-soft" : "border border-border bg-surface text-faint"}`}>
      {state === "done" ? <Check size={15} /> : state === "locked" ? (Icon ? <Icon size={14} /> : <Lock size={13} />) : Icon ? <Icon size={14} /> : n}
      <span className="sr-only">{label}</span>
    </span>
  );
}
