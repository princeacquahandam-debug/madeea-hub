import { useEffect, useState } from "react";
import { Trash2, Undo2, CheckCircle2 } from "lucide-react";
import { errText, supabase } from "@/lib/supabase";

/**
 * Delete my account, Academy side (22 Dec 2026, App Store / Google Play
 * readiness). Same request as Executive OS Settings (migration 0119): one
 * account covers both apps, and an admin completes it within 30 days.
 */
export function DeleteAccountCard({ userId }: { userId: string | undefined }) {
  const [pendingSince, setPendingSince] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = async () => {
    if (!userId) return;
    const { data } = await supabase
      .from("account_deletion_requests")
      .select("requested_at")
      .eq("user_id", userId)
      .eq("status", "pending")
      .maybeSingle();
    setPendingSince((data as { requested_at: string } | null)?.requested_at ?? null);
  };
  useEffect(() => { void load(); }, [userId]); // eslint-disable-line react-hooks/exhaustive-deps

  const send = async () => {
    setBusy(true); setError("");
    const { error } = await supabase.rpc("request_account_deletion", { p_app: "academy", p_reason: reason || null });
    setBusy(false);
    if (error) { setError(errText(error)); return; }
    setOpen(false); setConfirm(""); setReason("");
    await load();
  };

  const cancel = async () => {
    setBusy(true);
    const { error } = await supabase.rpc("cancel_account_deletion");
    setBusy(false);
    if (error) { setError(errText(error)); return; }
    await load();
  };

  const date = (s: string) => new Date(s).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

  return (
    <section className="card mb-4 p-5" aria-labelledby="del-acct-h">
      <h2 id="del-acct-h" className="mb-3 flex items-center gap-2 font-bold"><Trash2 size={16} className="text-accent-soft" />Delete my account</h2>
      {pendingSince ? (
        <div className="space-y-3">
          <p className="flex items-start gap-2 text-sm">
            <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-accent-soft" />
            <span>You asked for your account to be deleted on {date(pendingSince)}. An admin will delete it within 30 days. Until then you can keep learning.</span>
          </p>
          <button className="btn" onClick={cancel} disabled={busy}><Undo2 size={15} />{busy ? "Cancelling…" : "Cancel the request"}</button>
        </div>
      ) : !open ? (
        <div className="space-y-3">
          <p className="text-sm text-muted">Permanently delete your MadeEA account, for the Academy and Executive OS. Your profile, progress, certificates and personal data are removed within 30 days.</p>
          <button className="btn" onClick={() => setOpen(true)}><Trash2 size={15} />Delete my account…</button>
        </div>
      ) : (
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void send(); }}>
          <p className="text-sm text-muted">Once an admin has deleted it, this can't be undone and you won't be able to sign in again.</p>
          <div>
            <label className="label" htmlFor="del-reason">Why are you leaving? (optional)</label>
            <textarea id="del-reason" className="textarea" rows={2} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
          <div>
            <label className="label" htmlFor="del-confirm">Type DELETE to confirm</label>
            <input id="del-confirm" className="input" autoComplete="off" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          </div>
          {error && <p role="alert" className="text-sm text-accent-soft">{error}</p>}
          <div className="flex flex-wrap gap-2">
            <button type="submit" className="btn-primary" disabled={confirm.trim().toUpperCase() !== "DELETE" || busy}>
              <Trash2 size={15} />{busy ? "Sending…" : "Delete my account"}
            </button>
            <button type="button" className="btn" onClick={() => { setOpen(false); setConfirm(""); setError(""); }}>Keep my account</button>
          </div>
        </form>
      )}
    </section>
  );
}
