import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Star } from "lucide-react";
import { errText, supabase } from "@/lib/supabase";

/** One rating (1 to 5 stars) and an optional comment per learner per course (LE-3.6, LE-9.4). */
export function RateCourse({ courseId, initial, onDone }: { courseId: string; initial?: { rating: number; comment: string | null }; onDone?: () => void }) {
  const qc = useQueryClient();
  const [rating, setRating] = useState(initial?.rating ?? 0);
  const [comment, setComment] = useState(initial?.comment ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const send = async () => {
    setBusy(true); setErr(null);
    const { data: u } = await supabase.auth.getUser();
    const { error } = await supabase.from("acad_reviews").upsert(
      { user_id: u.user?.id, course_id: courseId, rating, comment: comment.trim() || null },
      { onConflict: "user_id,course_id" },
    );
    setBusy(false);
    if (error) { setErr(errText(error)); return; }
    await Promise.all([qc.invalidateQueries({ queryKey: ["my-reviews"] }), qc.invalidateQueries({ queryKey: ["path-reviews"] })]);
    onDone?.();
  };

  return (
    <div className="text-left">
      <p className="label">How was this course?</p>
      <div className="mb-3 flex gap-1" role="radiogroup" aria-label="Rating">
        {[1, 2, 3, 4, 5].map((n) => (
          <button key={n} type="button" role="radio" aria-checked={rating === n} onClick={() => setRating(n)} aria-label={`${n} star${n > 1 ? "s" : ""}`}>
            <Star size={26} className={n <= rating ? "fill-warn text-warn" : "text-faint"} />
          </button>
        ))}
      </div>
      <textarea className="textarea" rows={3} maxLength={1000} placeholder="Anything to improve? (optional)" value={comment} onChange={(e) => setComment(e.target.value)} />
      {err && <p className="mt-2 text-sm text-accent-soft">{err}</p>}
      <button className="btn-primary mt-3 w-full" disabled={!rating || busy} onClick={send}>{busy ? "Sending…" : initial ? "Update my rating" : "Send rating"}</button>
    </div>
  );
}

export function Stars({ n, size = 13 }: { n: number; size?: number }) {
  return (
    <span className="inline-flex" aria-label={`${n} out of 5 stars`}>
      {[1, 2, 3, 4, 5].map((i) => <Star key={i} size={size} className={i <= n ? "fill-warn text-warn" : "text-faint"} />)}
    </span>
  );
}
