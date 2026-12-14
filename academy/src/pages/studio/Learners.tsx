import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Award, Check, Clock, Copy, Loader2, Mail, RefreshCw, Search, UserMinus, UserPlus, Users, X } from "lucide-react";
import { ago, callFn, fmtDate, plural, useConnections, useStudioPeople, type Role, type StudioPerson } from "@/lib/api";
import { HUB_URL, errText, supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";
import { Empty, Loading, PageTitle } from "@/components/Shell";

const ROLE_LABEL: Record<Role, string> = { learner: "Learner", trainer: "Trainer", admin: "Admin" };

/**
 * Learners (PRD 3, screen 8): everyone in the academy with role, department,
 * progress, scores and last activity; learners not progressing, with a nudge
 * email for one person or all of them; invitations; role changes and removal.
 */
export default function Learners() {
  const { isAdmin, me } = useAuth();
  const people = useStudioPeople();
  const conn = useConnections();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [only, setOnly] = useState<"all" | "stalled" | "done">("all");
  const [invite, setInvite] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [nudging, setNudging] = useState<string | null>(null);

  const all = people.data ?? [];
  const list = useMemo(() => all.filter((p) => {
    if (search && !`${p.name} ${p.email} ${p.department ?? ""} ${p.job_title ?? ""} ${p.region ?? ""} ${p.team ?? ""}`.toLowerCase().includes(search.toLowerCase())) return false;
    if (only === "stalled") return p.stalled;
    if (only === "done") return p.certificates > 0;
    return true;
  }), [all, search, only]);

  if (people.isLoading) return <Loading />;

  const weekAgo = Date.now() - 7 * 86400000;
  const active = all.filter((p) => p.last_active && new Date(p.last_active).getTime() > weekAgo).length;
  const admins = all.filter((p) => p.role === "admin").length;
  const certs = all.reduce((s, p) => s + p.certificates, 0);
  const checks = all.map((p) => p.avg_check_pct).filter((x): x is number => x != null);
  const avgCheck = checks.length ? Math.round(checks.reduce((s, x) => s + x, 0) / checks.length) : null;
  const stalled = all.filter((p) => p.stalled);

  const update = async (p: StudioPerson, patch: Partial<Pick<StudioPerson, "role" | "region" | "team">>) => {
    setMsg(null);
    const row = { user_id: p.user_id, role: patch.role ?? p.role, region: (patch.region ?? p.region)?.trim() || null, team: (patch.team ?? p.team)?.trim() || null, updated_at: new Date().toISOString() };
    const { error } = await supabase.from("acad_members").upsert(row, { onConflict: "workspace_id,user_id" });
    if (error) setMsg({ ok: false, text: errText(error) });
    else if (patch.role) setMsg({ ok: true, text: `${p.name} is now ${ROLE_LABEL[patch.role]}.` });
    await qc.invalidateQueries({ queryKey: ["people"] });
  };

  // ST-8.4: a nudge email for one person or for all of them.
  const nudge = async (targets: StudioPerson[], key: string) => {
    if (!targets.length) return;
    if (!conn.data?.email) {
      const to = targets.map((p) => p.email);
      const body = `Hi,\n\nA quick reminder that you have training waiting for you in MadeEA Academy:\n${window.location.origin}\n\nOpen it from Executive OS (Learn > MadeEA Academy) to sign in without a password.\n\nThanks`;
      window.location.href = `mailto:?bcc=${encodeURIComponent(to.join(","))}&subject=${encodeURIComponent("A reminder from MadeEA Academy")}&body=${encodeURIComponent(body)}`;
      return;
    }
    setNudging(key); setMsg(null);
    try {
      const r = await callFn<{ sent: number; failed: { user_id: string; error: string }[] }>("academy-invite", { action: "nudge", user_ids: targets.map((p) => p.user_id) });
      setMsg({ ok: !r.failed.length, text: `Reminder sent to ${plural(r.sent, "person")}.${r.failed.length ? ` ${r.failed.length} didn't send: ${r.failed[0].error}` : ""}` });
    } catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) }); }
    setNudging(null);
  };

  // ST-8.3: remove someone from the academy's paths. Their account comes from Executive OS.
  const removePerson = async (p: StudioPerson) => {
    if (!window.confirm(`Remove ${p.name} from the academy's learning paths?\n\nThey are taken off every path they were enrolled in by name, and any pending invitation is cancelled. Their past progress and certificates are kept.\n\nTheir account itself comes from Executive OS: to remove them completely, remove them in Executive OS > Admin > Team.`)) return;
    setMsg(null);
    const { error } = await supabase.from("acad_path_audience").delete().eq("kind", "user").eq("value", p.user_id);
    if (error) { setMsg({ ok: false, text: errText(error) }); return; }
    const { data: inv } = await supabase.from("acad_invites").select("id").eq("user_id", p.user_id).is("used_at", null).is("revoked_at", null);
    for (const i of inv ?? []) await supabase.rpc("acad_invite_revoke", { p_id: i.id });
    if (p.role !== "learner") await supabase.from("acad_members").upsert({ user_id: p.user_id, role: "learner", updated_at: new Date().toISOString() }, { onConflict: "workspace_id,user_id" });
    setMsg({ ok: true, text: `${p.name} was removed from the learning paths.` });
    await qc.invalidateQueries();
  };

  return (
    <>
      <PageTitle eyebrow="People" title="Learners" sub="Everyone in the academy, with their role, progress and results. Invite new people here or from a learning path."
        actions={isAdmin ? <button className="btn-primary" onClick={() => setInvite(true)}><UserPlus size={15} />Invite someone</button> : undefined} />

      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat icon={Users} label="Learners" value={all.length} sub={plural(admins, "admin")} />
        <Stat icon={Clock} label="Active this week" value={active} />
        <Stat icon={Award} label="Certificates issued" value={certs} />
        <Stat icon={Check} label="Avg. check score" value={avgCheck != null ? `${avgCheck}%` : "—"} />
      </div>

      <section className="card mb-4 p-4">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <h2 className="flex flex-1 items-center gap-2 font-bold"><Mail size={16} className="text-accent-soft" />Learners not progressing</h2>
          {stalled.length > 1 && <button className="btn" onClick={() => nudge(stalled, "all")} disabled={!!nudging}>{nudging === "all" ? <Loader2 size={14} className="animate-spin" /> : <Mail size={14} />}Nudge all {stalled.length}</button>}
        </div>
        {stalled.length === 0 ? (
          <p className="text-sm text-muted">Everyone with an enrolled learning path has been active in the last 7 days, or has already finished.</p>
        ) : (
          <ul className="divide-y divide-border">
            {stalled.map((p) => (
              <li key={p.user_id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                <AlertTriangle size={14} className="text-warn" />
                <div className="min-w-0 flex-1"><p className="truncate font-medium">{p.name}</p><p className="text-xs text-faint">{p.stalled_reason} · {p.avg_progress}% · last active {p.last_active ? ago(p.last_active) : "never"}</p></div>
                <button className="btn !h-8" onClick={() => nudge([p], p.user_id)} disabled={!!nudging}>{nudging === p.user_id ? <Loader2 size={13} className="animate-spin" /> : <Mail size={13} />}Nudge</button>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-xs text-faint">Stalled: enrolled on an unfinished path and inactive for over 7 days, or not started 3 days after enrolling.{conn.data && !conn.data.email ? " Email isn't set up, so Nudge opens your own email app." : ""}</p>
      </section>

      {msg && <p role="status" className={`mb-3 rounded-lg px-3 py-2 text-sm ${msg.ok ? "bg-good/15 text-good" : "bg-accent/15 text-accent-soft"}`}>{msg.text}</p>}
      <div className="mb-3 flex flex-wrap gap-2">
        <div className="relative min-w-[14rem] flex-1">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
          <input className="input !pl-9" placeholder="Search name, email, department, region, team" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search" />
        </div>
        <select className="input !w-auto" value={only} onChange={(e) => setOnly(e.target.value as typeof only)} aria-label="Show">
          <option value="all">Everyone</option>
          <option value="stalled">Not progressing</option>
          <option value="done">Certified</option>
        </select>
      </div>

      {list.length === 0 ? <Empty icon={Users} title="Nobody matches">Try another search or filter.</Empty> : (
        <div className="card overflow-x-auto">
          <table className="w-full min-w-[62rem] text-left text-sm">
            <thead className="bg-surface-2 text-xs uppercase tracking-wide text-muted">
              <tr>
                <th className="px-3 py-2">Person</th><th className="px-3 py-2">Role</th><th className="px-3 py-2">Department</th>
                <th className="px-3 py-2">Paths</th><th className="px-3 py-2">Avg. progress</th><th className="px-3 py-2">Lessons</th><th className="px-3 py-2">Avg. check</th>
                <th className="px-3 py-2">Region / team</th><th className="px-3 py-2">Last active</th>{isAdmin && <th className="px-3 py-2" />}
              </tr>
            </thead>
            <tbody>
              {list.map((p) => (
                <tr key={p.user_id} className="border-t border-border">
                  <td className="px-3 py-2"><p className="font-semibold">{p.name}{p.user_id === me?.user_id && <span className="text-faint"> (you)</span>}</p><p className="text-xs text-faint">{p.email}</p>
                    {p.invite_pending && <span className="chip mt-1">Invite pending</span>}</td>
                  <td className="px-3 py-2">
                    {isAdmin && p.user_id !== me?.user_id ? (
                      <select className="input !h-8 !w-auto" value={p.role} onChange={(e) => update(p, { role: e.target.value as Role })} aria-label={`Role for ${p.name}`}>
                        {(Object.keys(ROLE_LABEL) as Role[]).map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
                      </select>
                    ) : <span className={p.role === "admin" ? "chip-accent" : "chip"}>{ROLE_LABEL[p.role]}</span>}
                  </td>
                  <td className="px-3 py-2"><p>{p.department ?? <span className="text-faint">—</span>}</p>{p.job_title && <p className="text-xs text-faint">{p.job_title}</p>}</td>
                  <td className="num px-3 py-2">{p.paths_assigned ? `${p.paths_completed}/${p.paths_assigned}` : <span className="text-faint">0</span>}</td>
                  <td className="px-3 py-2">{p.paths_assigned ? <div className="flex items-center gap-2"><div className="bar w-20"><span style={{ width: `${p.avg_progress}%` }} /></div><span className="num text-xs">{p.avg_progress}%</span></div> : <span className="text-xs text-faint">No path</span>}</td>
                  <td className="num px-3 py-2">{p.lessons_done}</td>
                  <td className="num px-3 py-2">{p.avg_check_pct != null ? `${p.avg_check_pct}%` : <span className="text-faint">—</span>}</td>
                  <td className="px-3 py-2"><div className="flex gap-1"><EditCell value={p.region} can={isAdmin} placeholder="Region" onSave={(v) => update(p, { region: v })} /><EditCell value={p.team} can={isAdmin} placeholder="Team" onSave={(v) => update(p, { team: v })} /></div></td>
                  <td className="px-3 py-2 text-xs text-faint">{p.last_active ? ago(p.last_active) : "Never"}</td>
                  {isAdmin && <td className="px-3 py-2 text-right">{p.user_id !== me?.user_id && <button className="btn-ghost !h-8 text-accent-soft" onClick={() => removePerson(p)} aria-label={`Remove ${p.name}`} title="Remove from the academy's paths"><UserMinus size={14} /></button>}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-2 text-xs text-faint">People come from Executive OS. To add or remove an account completely, use <a className="underline" href={`${HUB_URL}/admin`} target="_blank" rel="noreferrer">Executive OS &gt; Admin &gt; Team</a>.</p>
      {isAdmin && <PendingInvites />}
      {invite && <InviteDialog onClose={() => setInvite(false)} />}
    </>
  );
}

function Stat({ icon: Icon, label, value, sub }: { icon: typeof Users; label: string; value: React.ReactNode; sub?: string }) {
  return (
    <div className="card p-4">
      <p className="flex items-center gap-1.5 text-xs text-muted"><Icon size={13} className="text-accent-soft" />{label}</p>
      <p className="num mt-1 text-2xl font-extrabold">{value}</p>
      {sub && <p className="text-xs text-faint">{sub}</p>}
    </div>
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
  const [resent, setResent] = useState<string | null>(null);
  const [rerr, setRerr] = useState<string | null>(null);
  if (inv.isError || !inv.data || inv.data.length === 0) return null;
  const origin = window.location.origin;
  const copy = async (row: InviteRow) => {
    const link = `${origin}/invite/${row.token}`;
    try { await navigator.clipboard.writeText(link); setCopied(row.id); setTimeout(() => setCopied(null), 2000); }
    catch { window.prompt("Copy this link:", link); }
  };
  // ST-8.2: resend. A new link is made and emailed; the old one stops working.
  const resendInvite = async (row: InviteRow) => {
    setRerr(null); setResent(null);
    try {
      const r = await callFn<{ emailed: boolean; email_error?: string; link: string }>("academy-invite", { action: "create", email: row.email, full_name: row.full_name ?? "", role: row.role, send_email: true });
      setResent(r.emailed ? `New invitation emailed to ${row.email}. The old link no longer works.` : `New link made for ${row.email} (${r.email_error ?? "not emailed"}). Copy it below.`);
      await qc.invalidateQueries({ queryKey: ["invites"] });
    } catch (e) { setRerr(e instanceof Error ? e.message : String(e)); }
  };
  const cancel = async (row: InviteRow) => {
    if (!window.confirm(`Cancel the invitation for ${row.email}? The link stops working.`)) return;
    await supabase.rpc("acad_invite_revoke", { p_id: row.id });
    await qc.invalidateQueries({ queryKey: ["invites"] });
  };
  return (
    <section className="card mt-4 p-5">
      <h2 className="mb-1 font-bold">Pending invitations</h2>
      <p className="mb-3 text-sm text-muted">Not accepted yet. Resend makes a new link and cancels the old one; or copy a link to send it another way.</p>
      {resent && <p role="status" className="mb-2 rounded-lg bg-good/15 px-3 py-2 text-sm text-good">{resent}</p>}
      {rerr && <p role="alert" className="mb-2 text-sm text-accent-soft">{rerr}</p>}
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
                      <button className="btn !h-8" onClick={() => void resendInvite(r)}><RefreshCw size={13} />Resend</button>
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
