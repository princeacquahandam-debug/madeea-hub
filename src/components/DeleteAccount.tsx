import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2, Undo2, CheckCircle2 } from "lucide-react";
import { supabase } from "@/lib/supabase";

/**
 * Delete my account (22 Dec 2026, App Store / Google Play readiness).
 *
 * Apple 5.1.1(v) and Google Play both require that people can start deleting
 * their account from inside the app. The request goes to an admin, who removes
 * the account within 30 days (the time the privacy policy already promises).
 * Migration 0119.
 */

export interface DeletionRequest {
  id: string;
  user_id: string | null;
  email: string | null;
  app: "hub" | "academy" | "web";
  reason: string | null;
  status: "pending" | "done" | "cancelled";
  requested_at: string;
}

const fmt = (s: string) =>
  new Date(s).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

export function DeleteAccountCard({ userId }: { userId: string | undefined }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");

  const mine = useQuery({
    queryKey: ["my-deletion-request", userId],
    enabled: Boolean(supabase && userId),
    queryFn: async () => {
      const { data, error } = await supabase!
        .from("account_deletion_requests")
        .select("*")
        .eq("user_id", userId!)
        .eq("status", "pending")
        .maybeSingle();
      if (error) throw error;
      return data as DeletionRequest | null;
    },
  });

  const request = useMutation({
    mutationFn: async () => {
      const { error } = await supabase!.rpc("request_account_deletion", { p_app: "hub", p_reason: reason || null });
      if (error) throw error;
    },
    onSuccess: () => {
      setOpen(false);
      setConfirm("");
      setReason("");
      qc.invalidateQueries({ queryKey: ["my-deletion-request"] });
    },
    onError: (e: Error) => setError(e.message || "Couldn't send the request. Try again."),
  });

  const cancel = useMutation({
    mutationFn: async () => {
      const { error } = await supabase!.rpc("cancel_account_deletion");
      if (error) throw error;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["my-deletion-request"] }),
  });

  if (!supabase) return null;
  const pending = mine.data;

  return (
    <section className="card p-5" aria-labelledby="del-acct-h">
      <p id="del-acct-h" className="field-label">Delete my account</p>
      {pending ? (
        <div className="space-y-3">
          <p className="flex items-start gap-2 text-sm">
            <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-amber-400" />
            <span>
              You asked for your account to be deleted on {fmt(pending.requested_at)}. An admin will delete it and
              everything linked to it within 30 days. Until then you can keep using it.
            </span>
          </p>
          <button className="btn-ghost border border-border" onClick={() => cancel.mutate()} disabled={cancel.isPending}>
            <Undo2 size={15} /> {cancel.isPending ? "Cancelling…" : "Cancel the request"}
          </button>
        </div>
      ) : !open ? (
        <div className="space-y-3">
          <p className="text-sm text-muted">
            Permanently delete your MadeEA account, for Executive OS and the Academy. Your profile, settings and
            personal data are removed within 30 days.
          </p>
          <button className="btn-ghost border border-border text-red-400 hover:bg-red-500/10" onClick={() => setOpen(true)}>
            <Trash2 size={15} /> Delete my account…
          </button>
        </div>
      ) : (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            setError("");
            request.mutate();
          }}
        >
          <p className="text-sm text-muted">
            Once an admin has deleted it, this can't be undone and you won't be able to sign in again.
          </p>
          <div>
            <label className="field-label" htmlFor="del-reason">Why are you leaving? (optional)</label>
            <textarea id="del-reason" className="input min-h-[70px] w-full" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} />
          </div>
          <div>
            <label className="field-label" htmlFor="del-confirm">Type DELETE to confirm</label>
            <input id="del-confirm" className="input w-full" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" />
          </div>
          {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              className="btn-ghost border border-red-500/50 text-red-400 hover:bg-red-500/10 disabled:opacity-50"
              disabled={confirm.trim().toUpperCase() !== "DELETE" || request.isPending}
            >
              <Trash2 size={15} /> {request.isPending ? "Sending…" : "Delete my account"}
            </button>
            <button type="button" className="btn-ghost border border-border" onClick={() => { setOpen(false); setConfirm(""); setError(""); }}>
              Keep my account
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

/** Admin page: open deletion requests, oldest first. */
export function DeletionRequestsPanel() {
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: ["deletion-requests"],
    enabled: Boolean(supabase),
    queryFn: async () => {
      const { data, error } = await supabase!
        .from("account_deletion_requests")
        .select("*")
        .eq("status", "pending")
        .order("requested_at", { ascending: true });
      if (error) throw error;
      return (data ?? []) as DeletionRequest[];
    },
  });
  const done = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase!.rpc("complete_account_deletion", { p_id: id });
      if (error) throw error;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["deletion-requests"] }),
  });

  // Nothing to do: stay out of the way.
  if (!supabase || !list.data || list.data.length === 0) return null;

  return (
    <section className="card mb-4 p-5" aria-labelledby="del-req-h">
      <div className="mb-2 flex items-center justify-between">
        <h2 id="del-req-h" className="font-semibold">Account deletion requests</h2>
        <span className="pill bg-amber-500/15 text-amber-400">{list.data.length} open</span>
      </div>
      <p className="mb-3 text-xs text-faint">
        Delete each person in Supabase (Authentication, Users), then mark it done here. Due within 30 days of the request.
      </p>
      <div className="space-y-2">
        {list.data.map((r) => {
          const due = new Date(new Date(r.requested_at).getTime() + 30 * 864e5);
          return (
            <div key={r.id} className="flex flex-wrap items-center gap-3 rounded-lg bg-surface-2 p-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{r.email ?? "Account already removed"}</p>
                <p className="text-xs text-faint">
                  Asked {fmt(r.requested_at)} from {r.app === "academy" ? "the Academy" : "Executive OS"} · due {fmt(due.toISOString())}
                  {r.reason ? ` · "${r.reason}"` : ""}
                </p>
              </div>
              <button className="btn-ghost border border-border text-sm" onClick={() => done.mutate(r.id)} disabled={done.isPending}>
                <CheckCircle2 size={14} /> Mark done
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}
