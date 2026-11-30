import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Mail, Search, UserPlus, Users, X } from "lucide-react";
import { fmtDate, pct, usePeople, type Person, type Role } from "@/lib/api";
import { errText, supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";
import { Empty, Loading, PageTitle } from "@/components/Shell";

const ROLE_LABEL: Record<Role, string> = { learner: "Learner", trainer: "Trainer", admin: "Admin" };

/**
 * Learners (Abder, 16 Nov): everyone, their Academy role, region and team,
 * progress and certificates; pick the ones not progressing and email them a
 * reminder; invite new people as a learner, trainer or admin.
 */
export default function Learners() {
  const { isAdmin, me } = useAuth();
  const people = usePeople();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [only, setOnly] = useState<"all" | "stuck" | "done">("all");
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [invite, setInvite] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const list = useMemo(() => (people.data ?? []).filter((p) => {
    if (search && !`${p.name} ${p.email} ${p.region ?? ""} ${p.team ?? ""}`.toLowerCase().includes(search.toLowerCase())) return false;
    if (only === "stuck") return p.lessons_total > 0 && p.lessons_done < p.lessons_total && p.certificates === 0;
    if (only === "done") return p.certificates > 0;
    return true;
  }), [people.data, search, only]);

  if (people.isLoading) return <Loading />;

  const update = async (p: Person, patch: Partial<Pick<Person, "role" | "region" | "team">>) => {
    setErr(null);
    const row = { user_id: p.user_id, role: patch.role ?? p.role, region: (patch.region ?? p.region)?.trim() || null, team: (patch.team ?? p.team)?.trim() || null, updated_at: new Date().toISOString() };
    const { error } = await supabase.from("acad_members").upsert(row, { onConflict: "workspace_id,user_id" });
    if (error) setErr(errText(error));
    await qc.invalidateQueries({ queryKey: ["people"] });
  };

  const remind = () => {
    const to = (people.data ?? []).filter((p) => sel.has(p.user_id)).map((p) => p.email);
    const subject = "A reminder from MadeEA Academy";
    const body = `Hi,\n\nA quick reminder that you have learning waiting for you in MadeEA Academy:\n${window.location.origin}\n\nOpen it from the Hub (Learn > MadeEA Academy) to sign in without a password.\n\nThanks`;
    window.location.href = `mailto:?bcc=${encodeURIComponent(to.join(","))}&subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  };

  const toggle = (id: string) => { const n = new Set(sel); if (n.has(id)) n.delete(id); else n.add(id); setSel(n); };

  return (
    <>
      <PageTitle title="Learners" sub="Everyone on the team, their progress, and who needs a nudge."
        actions={<>
          <button className="btn" disabled={!sel.size} onClick={remind} title="Opens your email with the selected people in BCC"><Mail size={15} />Email a reminder{sel.size ? ` (${sel.size})` : ""}</button>
          {isAdmin && <button className="btn-primary" onClick={() => setInvite(true)}><UserPlus size={15} />Invite</button>}
        </>} />
      {err && <p className="mb-3 text-sm text-accent-soft">{err}</p>}
      <div className="mb-3 flex flex-wrap gap-2">
        <div className="relative min-w-[14rem] flex-1">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
          <input className="input !pl-9" placeholder="Search name, email, region, team" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <select className="input !w-auto" value={only} onChange={(e) => setOnly(e.target.value as typeof only)}>
          <option value="all">Everyone</option>
          <option value="stuck">Not finished</option>
          <option value="done">Certified</option>
        </select>
        {only === "stuck" && list.length > 0 && <button className="btn" onClick={() => setSel(new Set(list.map((p) => p.user_id)))}>Select all {list.length}</button>}
      </div>

      {list.length === 0 ? <Empty icon={Users} title="Nobody matches">Try another search or filter.</Empty> : (
        <div className="card overflow-x-auto">
          <table className="w-full min-w-[52rem] text-left text-sm">
            <thead className="bg-surface-2 text-xs text-muted">
              <tr>
                <th className="w-8 px-3 py-2"><input type="checkbox" aria-label="Select all" checked={list.length > 0 && list.every((p) => sel.has(p.user_id))}
                  onChange={(e) => setSel(e.target.checked ? new Set(list.map((p) => p.user_id)) : new Set())} /></th>
                <th className="px-3 py-2">Person</th><th className="px-3 py-2">Academy role</th><th className="px-3 py-2">Region</th><th className="px-3 py-2">Team</th>
                <th className="px-3 py-2">Progress</th><th className="px-3 py-2">Certificates</th><th className="px-3 py-2">Last active</th>
              </tr>
            </thead>
            <tbody>
              {list.map((p) => (
                <tr key={p.user_id} className="border-t border-border">
                  <td className="px-3 py-2"><input type="checkbox" aria-label={`Select ${p.name}`} checked={sel.has(p.user_id)} onChange={() => toggle(p.user_id)} /></td>
                  <td className="px-3 py-2"><p className="font-semibold">{p.name}</p><p className="text-xs text-faint">{p.email}</p></td>
                  <td className="px-3 py-2">
                    {isAdmin && p.user_id !== me?.user_id ? (
                      <select className="input !h-8 !w-auto" value={p.role} onChange={(e) => update(p, { role: e.target.value as Role })}>
                        {(Object.keys(ROLE_LABEL) as Role[]).map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
                      </select>
                    ) : <span className="chip">{ROLE_LABEL[p.role]}</span>}
                  </td>
                  <td className="px-3 py-2"><EditCell value={p.region} can={isAdmin} placeholder="Region" onSave={(v) => update(p, { region: v })} /></td>
                  <td className="px-3 py-2"><EditCell value={p.team} can={isAdmin} placeholder="Team" onSave={(v) => update(p, { team: v })} /></td>
                  <td className="px-3 py-2">
                    {p.lessons_total ? (
                      <div className="w-36"><div className="bar"><span style={{ width: `${pct(p.lessons_done, p.lessons_total)}%` }} /></div>
                        <p className="mt-1 text-xs text-faint">{p.lessons_done}/{p.lessons_total} lessons · {p.paths_assigned} path{p.paths_assigned === 1 ? "" : "s"}</p></div>
                    ) : <span className="text-xs text-faint">No path assigned</span>}
                  </td>
                  <td className="px-3 py-2">{p.certificates ? <span className="chip-good">{p.certificates}</span> : <span className="text-faint">0</span>}</td>
                  <td className="px-3 py-2 text-xs text-faint">{p.last_active ? fmtDate(p.last_active) : "Never"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {isAdmin && <PendingInvites />}
      {invite && <InviteDialog onClose={() => setInvite(false)} />}
    </>
  );
}

function EditCell({ value, can, placeholder, onSave }: { value: string | null; can: boolean; placeholder: string; onSave: (v: string) => void }) {
  const [v, setV] = useState(value ?? "");
  if (!can) return <span>{value ?? <span className="text-faint">—</span>}</span>;
  return <input className="input !h-8 !w-28" placeholder={placeholder} value={v} onChange={(e) => setV(e.target.value)} onBlur={() => { if (v.trim() !== (value ?? "")) onSave(v); }} />;
}

/**
 * Invitations (Abder's PRD 1, screen 3; 30 Nov 2026). The person gets an
 * email with a one-time link, valid 14 days, where they set their own name
 * and password. The same link can be copied here and sent another way
 * (SI-3.6). People who already use Executive OS don't need one: they open
 * the academy with Continue with Made/EA.
 */
function InviteDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState<Role>("learner");
  const [sendEmail, setSendEmail] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<{ link: string; emailed: boolean; emailError?: string } | null>(null);

  const send = async () => {
    setBusy(true); setErr(null);
    const { data, error } = await supabase.functions.invoke("academy-invite", {
      body: { action: "create", email: email.trim(), full_name: name.trim(), role, send_email: sendEmail },
    });
    let r = data as { ok?: boolean; link?: string; emailed?: boolean; email_error?: string; error?: string } | null;
    if (error) {
      try { const ctx = (error as { context?: Response }).context; if (ctx) r = (await ctx.json()) as typeof r; } catch { /* keep r */ }
    }
    setBusy(false);
    if (!r?.ok || !r.link) { setErr(r?.error ?? "Couldn't create the invitation."); return; }
    setDone({ link: r.link, emailed: !!r.emailed, emailError: r.email_error });
    await qc.invalidateQueries({ queryKey: ["people"] });
    await qc.invalidateQueries({ queryKey: ["invites"] });
  };

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4" onClick={onClose}>
      <div className="card w-full max-w-md p-5" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Invite">
        <div className="mb-3 flex items-center"><h2 className="flex-1 text-lg font-bold">Invite to the academy</h2><button className="btn-ghost" onClick={onClose} aria-label="Close"><X size={16} /></button></div>
        {done ? (
          <div className="space-y-3">
            {done.emailed
              ? <p className="rounded-lg bg-good/15 px-3 py-2 text-sm text-good">Invitation emailed to <b>{email.trim()}</b>.</p>
              : <p className="rounded-lg bg-warn/15 px-3 py-2 text-sm text-warn">{done.emailError ?? "Not emailed."} Send them this link another way.</p>}
            <div>
              <p className="label">Invitation link · works once, valid 14 days</p>
              <CopyLink link={done.link} />
            </div>
            <button className="btn-primary w-full" onClick={onClose}>Done</button>
          </div>
        ) : (
          <div className="space-y-3">
            <div><label className="label" htmlFor="ie">Email</label><input id="ie" className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></div>
            <div><label className="label" htmlFor="in">Full name (optional, they can change it)</label><input id="in" className="input" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} /></div>
            <div><label className="label" htmlFor="ir">Academy role</label>
              <select id="ir" className="input" value={role} onChange={(e) => setRole(e.target.value as Role)}>
                <option value="learner">Learner: takes courses</option>
                <option value="trainer">Trainer: builds courses and paths, sees progress</option>
                <option value="admin">Admin: everything, plus roles and settings</option>
              </select></div>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={sendEmail} onChange={(e) => setSendEmail(e.target.checked)} />Email the invitation now</label>
            <p className="text-xs text-faint">They set their own name and password from the link. Someone new also joins Executive OS as a team member. People who already use Executive OS don't need an invitation: they use Continue with Made/EA.</p>
            {err && <p className="text-sm text-accent-soft">{err}</p>}
            <button className="btn-primary w-full" disabled={busy || !email.trim()} onClick={send}>{busy ? "Inviting…" : "Create invitation"}</button>
          </div>
        )}
      </div>
    </div>
  );
}

function CopyLink({ link }: { link: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(link); setCopied(true); setTimeout(() => setCopied(false), 2000); }
    catch { window.prompt("Copy this link:", link); }
  };
  return (
    <div className="flex gap-2">
      <input className="input num text-xs" value={link} readOnly onFocus={(e) => e.currentTarget.select()} aria-label="Invitation link" />
      <button className="btn shrink-0" onClick={() => void copy()}>{copied ? <><Check size={14} />Copied</> : <><Copy size={14} />Copy</>}</button>
    </div>
  );
}

interface InviteRow { id: string; email: string; full_name: string | null; role: Role; token: string; created_at: string; expires_at: string; emailed_at: string | null; used_at: string | null; revoked_at: string | null }

/** Invitations not yet accepted, with the link to copy (SI-3.6). */
function PendingInvites() {
  const qc = useQueryClient();
  const inv = useQuery({
    queryKey: ["invites"],
    queryFn: async () => {
      const { data, error } = await supabase.from("acad_invites")
        .select("id, email, full_name, role, token, created_at, expires_at, emailed_at, used_at, revoked_at")
        .is("used_at", null).is("revoked_at", null).order("created_at", { ascending: false }).limit(50);
      if (error) throw error;
      return (data ?? []) as InviteRow[];
    },
    retry: false,
  });
  const [copied, setCopied] = useState<string | null>(null);
  if (inv.isError || !inv.data || inv.data.length === 0) return null;
  const origin = window.location.origin;
  const copy = async (row: InviteRow) => {
    const link = `${origin}/invite/${row.token}`;
    try { await navigator.clipboard.writeText(link); setCopied(row.id); setTimeout(() => setCopied(null), 2000); }
    catch { window.prompt("Copy this link:", link); }
  };
  const cancel = async (row: InviteRow) => {
    if (!window.confirm(`Cancel the invitation for ${row.email}? The link stops working.`)) return;
    await supabase.rpc("acad_invite_revoke", { p_id: row.id });
    await qc.invalidateQueries({ queryKey: ["invites"] });
  };
  return (
    <section className="card mt-4 p-5">
      <h2 className="mb-1 font-bold">Pending invitations</h2>
      <p className="mb-3 text-sm text-muted">Not accepted yet. Copy a link to send it another way.</p>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[36rem] text-sm">
          <thead><tr className="text-left text-xs uppercase tracking-wide text-faint"><th className="pb-2 font-semibold">Person</th><th className="pb-2 font-semibold">Role</th><th className="pb-2 font-semibold">Status</th><th className="pb-2" /></tr></thead>
          <tbody>
            {inv.data.map((r) => {
              const expired = new Date(r.expires_at).getTime() < Date.now();
              return (
                <tr key={r.id} className="border-t border-border">
                  <td className="py-2 pr-3"><p className="font-medium">{r.full_name || r.email}</p>{r.full_name && <p className="text-xs text-faint">{r.email}</p>}</td>
                  <td className="py-2 pr-3"><span className="chip">{ROLE_LABEL[r.role]}</span></td>
                  <td className="py-2 pr-3 text-xs text-muted">{expired ? <span className="chip-warn">Expired</span> : <>{r.emailed_at ? "Emailed" : "Not emailed"} · expires {fmtDate(r.expires_at)}</>}</td>
                  <td className="py-2 text-right">
                    <div className="flex justify-end gap-1.5">
                      {!expired && <button className="btn !h-8" onClick={() => void copy(r)}>{copied === r.id ? <><Check size={13} />Copied</> : <><Copy size={13} />Copy link</>}</button>}
                      <button className="btn-ghost !h-8" onClick={() => void cancel(r)}>Cancel</button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
