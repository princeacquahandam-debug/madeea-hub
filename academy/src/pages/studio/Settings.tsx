import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Check, Eraser, KeyRound, PenLine, RefreshCw, Save, ShieldCheck, Upload, Users } from "lucide-react";
import { HUB_URL } from "@/lib/supabase";
import { ago, useConnections, useSettings } from "@/lib/api";
import { errText, mediaUrl, supabase, uploadMedia } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";
import { Loading, PageTitle } from "@/components/Shell";

/**
 * Academy settings (16 Nov): who signs the certificate, their title, and the
 * signature itself, uploaded as an image or drawn here (Rowena asked for the
 * written signature on the certificate).
 */
export default function Settings() {
  const { me } = useAuth();
  const s = useSettings();
  const qc = useQueryClient();
  const [name, setName] = useState("MadeEA Academy");
  const [signer, setSigner] = useState("");
  const [title, setTitle] = useState("");
  const [sig, setSig] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [draw, setDraw] = useState(false);

  useEffect(() => {
    if (s.data) { setName(s.data.academy_name); setSigner(s.data.signer_name ?? ""); setTitle(s.data.signer_title ?? ""); setSig(s.data.signature_path); }
  }, [s.data]);

  if (s.isLoading) return <Loading />;
  const ws = me?.workspace_id ?? "";

  const save = async (signature = sig) => {
    setBusy(true); setMsg(null);
    const { error } = await supabase.from("acad_settings").upsert({
      workspace_id: ws, academy_name: name.trim() || "MadeEA Academy", signer_name: signer.trim() || null, signer_title: title.trim() || null,
      signature_path: signature, updated_at: new Date().toISOString(),
    });
    setBusy(false);
    if (error) setMsg({ ok: false, text: errText(error) });
    else { setMsg({ ok: true, text: "Saved. New and existing certificates show it." }); await qc.invalidateQueries({ queryKey: ["settings"] }); }
  };

  const upload = async (file: Blob, ext: string) => {
    try { const p = await uploadMedia(ws, file, "signatures", ext); setSig(p); await save(p); }
    catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) }); }
  };

  const src = mediaUrl(sig);

  return (
    <>
      <PageTitle eyebrow="Academy" title="Settings" sub="Academy-wide settings that apply to every learner." />
      <Connections />
      <SingleSignOn />
      <LearnerSettings />
      {msg &&<p className={`mb-4 rounded-lg px-3 py-2 text-sm ${msg.ok ? "bg-good/15 text-good" : "bg-accent/15 text-accent-soft"}`}>{msg.text}</p>}
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="card min-w-0 space-y-3 p-5">
          <h2 className="font-bold">Certificate</h2>
          <div><label className="label" htmlFor="an">Academy name (top of the certificate)</label><input id="an" className="input" value={name} onChange={(e) => setName(e.target.value)} /></div>
          <div><label className="label" htmlFor="sn">Signed by</label><input id="sn" className="input" placeholder="e.g. Prince Acquah" value={signer} onChange={(e) => setSigner(e.target.value)} /></div>
          <div><label className="label" htmlFor="st">Their title</label><input id="st" className="input" placeholder="e.g. Founder, MadeEA" value={title} onChange={(e) => setTitle(e.target.value)} /></div>
          <div>
            <p className="label">Signature</p>
            {src ? <img src={src} alt="Signature" className="mb-2 h-20 rounded-lg border border-border bg-white object-contain p-2" /> : <p className="mb-2 text-sm text-faint">None yet.</p>}
            <div className="flex flex-wrap gap-2">
              <label className="btn cursor-pointer"><Upload size={14} />Upload an image
                <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void upload(f, f.name.split(".").pop() ?? "png"); }} />
              </label>
              <button className="btn" onClick={() => setDraw(!draw)}><PenLine size={14} />Draw it</button>
              {src && <button className="btn-ghost" onClick={() => { setSig(null); void save(null); }}>Remove</button>}
            </div>
            {draw && <SignaturePad onDone={(blob) => { setDraw(false); void upload(blob, "png"); }} />}
            <p className="mt-2 text-xs text-faint">A PNG with a transparent or white background looks best.</p>
          </div>
          <button className="btn-primary" onClick={() => save()} disabled={busy}><Save size={15} />{busy ? "Saving…" : "Save"}</button>
        </section>
        <section className="card min-w-0 p-5">
          <h2 className="mb-3 font-bold">Preview</h2>
          <div className="rounded-xl border-4 border-double border-accent/40 bg-white p-6 text-center text-[#1c1c1e]">
            <p className="text-xs font-bold uppercase tracking-[0.25em] text-[#b8471f]">{name || "MadeEA Academy"}</p>
            <p className="mt-2 text-xl font-extrabold">Certificate of Completion</p>
            <p className="mt-4 text-xs text-[#6e6e73]">This certifies that</p>
            <p className="text-lg font-bold">Learner Name</p>
            <p className="text-xs text-[#6e6e73]">has successfully completed <b>Learning Path</b></p>
            <div className="mx-auto mt-5 w-44">
              {src ? <img src={src} alt="" className="mx-auto h-10 object-contain" /> : <div className="h-10" />}
              <div className="border-t border-[#1c1c1e] pt-1 text-xs"><p className="font-semibold">{signer || "Signer"}</p><p className="text-[#6e6e73]">{title || "Title"}</p></div>
            </div>
          </div>
        </section>
      </div>
    </>
  );
}

/**
 * Abder's Phase 1 "Studio Settings: the connection and who gets which role"
 * (roadmap; closed out 30 Nov 2026). A live connection check with recent
 * sign-ins, the role mapping (Executive OS Admins and Partners become academy
 * admins), and the sign-in rules as real settings, enforced by
 * acad_session_check (0112).
 */
const METHOD_LABEL: Record<string, string> = {
  made_ea: "Made/EA", password: "Password", invite: "Invitation", reset: "Password reset",
};
const SESSION_CHOICES: { hours: number; label: string }[] = [
  { hours: 8, label: "8 hours (a workday)" },
  { hours: 24, label: "24 hours" },
  { hours: 168, label: "7 days" },
  { hours: 720, label: "30 days" },
];

interface SignIn { name: string; email: string; method: string; at: string; job_title: string | null; department: string | null; hub_role: string | null }

interface RoleChange {
  name: string; email: string | null; changed_by_name: string | null; source: "academy" | "executive_os"; what: string;
  old_value: string | null; new_value: string | null; old_academy_role: string | null; new_academy_role: string | null; at: string;
}

const HUB_ROLE: Record<string, string> = { owner: "Owner", admin: "Admin", manager: "Manager", employee: "Team member", ea: "Team member" };
const ACAD_ROLE: Record<string, string> = { admin: "Admin", trainer: "Trainer", learner: "Learner", default: "Executive OS mapping" };

/** One line for a role change (0113): what changed, and where. */
function describeChange(c: RoleChange): string {
  const hub = (v: string | null) => (v ? HUB_ROLE[v] ?? v : "none");
  const acad = (v: string | null) => (v ? ACAD_ROLE[v] ?? v : "none");
  switch (c.what) {
    case "partner": return c.new_value === "yes" ? "Marked as Partner in Executive OS" : "Partner removed in Executive OS";
    case "role": return `Executive OS role: ${hub(c.old_value)} → ${hub(c.new_value)}`;
    case "joined": return `Added to Executive OS as ${hub(c.new_value)}`;
    case "removed": return "Removed from Executive OS";
    case "academy_role": return `Academy role: ${acad(c.old_value)} → ${acad(c.new_value)}`;
    default: return c.what;
  }
}

function SingleSignOn() {
  const { me } = useAuth();
  const s = useSettings();
  const qc = useQueryClient();
  const [conn, setConn] = useState<{ state: "checking" | "ok" | "bad"; ms?: number; at?: string; msg?: string }>({ state: "checking" });
  const [pwRule, setPwRule] = useState<"everyone" | "admins">("everyone");
  const [hours, setHours] = useState(720);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const roles = useQuery({
    queryKey: ["role-change-log"],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("acad_role_change_log", { p_limit: 12 });
      if (error) throw error;
      return (data ?? []) as RoleChange[];
    },
    retry: false,
  });

  const log = useQuery({
    queryKey: ["sign-in-log"],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("acad_sign_in_log", { p_limit: 12 });
      if (error) throw error;
      return (data ?? []) as SignIn[];
    },
    retry: false,
  });

  useEffect(() => {
    if (s.data) { setPwRule(s.data.password_signin ?? "everyone"); setHours(s.data.session_hours ?? 720); }
  }, [s.data]);

  const checkConnection = async () => {
    setConn({ state: "checking" });
    const t0 = performance.now();
    const { data, error } = await supabase.functions.invoke("academy-sso", { body: { check: true } });
    const ms = Math.round(performance.now() - t0);
    const r = data as { ok?: boolean; checked_at?: string; error?: string } | null;
    if (error || !r?.ok) {
      let m = r?.error ?? "Executive OS didn't answer.";
      try { const ctx = (error as { context?: Response } | null)?.context; if (ctx) m = ((await ctx.json()) as { error?: string }).error ?? m; } catch { /* keep m */ }
      setConn({ state: "bad", ms, msg: m });
    } else {
      setConn({ state: "ok", ms, at: r.checked_at });
    }
    void log.refetch();
    void roles.refetch();
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void checkConnection(); }, []);

  const saveRules = async () => {
    setBusy(true); setMsg(null);
    const { error } = await supabase.from("acad_settings").upsert({
      workspace_id: me?.workspace_id ?? "", password_signin: pwRule, session_hours: hours, updated_at: new Date().toISOString(),
    });
    setBusy(false);
    if (error) {
      setMsg({ ok: false, text: /column|schema cache/i.test(error.message) ? "Run database update 0112 first." : errText(error) });
      return;
    }
    setMsg({ ok: true, text: "Saved. It applies to everyone within 5 minutes, or the next time they open the academy." });
    await qc.invalidateQueries({ queryKey: ["settings"] });
  };

  const tick = (t: ReactNode) => <li className="flex items-start gap-2"><Check size={15} className="mt-0.5 shrink-0 text-good" /><span>{t}</span></li>;
  const changed = s.data && (pwRule !== (s.data.password_signin ?? "everyone") || hours !== (s.data.session_hours ?? 720));

  return (
    <div className="mb-5 grid gap-4 lg:grid-cols-2">
      <section className="card min-w-0 p-5 lg:col-span-2">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <KeyRound size={16} className="text-accent-soft" /><h2 className="font-bold">Single sign-on</h2>
          <span className="ml-auto">
            {conn.state === "checking" && <span className="chip"><RefreshCw size={11} className="animate-spin" />Checking…</span>}
            {conn.state === "ok" && <span className="chip-good"><Check size={11} />Connected</span>}
            {conn.state === "bad" && <span className="chip-warn"><AlertTriangle size={11} />Not connected</span>}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-3 rounded-lg bg-surface-2 px-4 py-3">
          <span className="grid h-9 w-9 place-items-center rounded-lg bg-accent-strong text-sm font-extrabold text-on-accent">M</span>
          <div className="min-w-0 flex-1">
            <p className="font-semibold">Made/EA Executive OS</p>
            <p className="text-xs text-muted">
              {conn.state === "ok" && <>Live check passed in <span className="num">{conn.ms} ms</span>{conn.at ? <> · {new Date(conn.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</> : null} · Executive OS accepted your sign-in and your membership was read</>}
              {conn.state === "checking" && "Checking the connection to Executive OS…"}
              {conn.state === "bad" && <span className="text-warn">{conn.msg}</span>}
            </p>
          </div>
          <button className="btn" onClick={() => void checkConnection()} disabled={conn.state === "checking"}><RefreshCw size={14} />Check again</button>
          <a href={`${HUB_URL}/academy-sso`} className="btn">Test sign-in</a>
        </div>

        <h3 className="mb-2 mt-5 text-sm font-bold">Recent sign-ins</h3>
        {log.isLoading ? <p className="text-sm text-faint">Loading…</p>
          : log.isError ? <p className="text-sm text-faint">Recent sign-ins appear once database update 0112 has run.</p>
          : (log.data ?? []).length === 0 ? <p className="text-sm text-faint">No sign-ins recorded yet. They appear here from the next sign-in.</p>
          : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[34rem] text-sm">
                <thead><tr className="text-left text-xs uppercase tracking-wide text-faint"><th className="pb-2 font-semibold">Person</th><th className="pb-2 font-semibold">Signed in with</th><th className="pb-2 font-semibold">When</th></tr></thead>
                <tbody>
                  {(log.data ?? []).map((r, i) => (
                    <tr key={i} className="border-t border-border">
                      <td className="py-2 pr-3"><p className="font-medium">{r.name}</p><p className="text-xs text-faint">{[r.job_title, r.department].filter(Boolean).join(" · ") || r.email}</p></td>
                      <td className="py-2 pr-3">{r.method === "made_ea" ? <span className="chip-good">Made/EA</span> : <span className="chip">{METHOD_LABEL[r.method] ?? r.method}</span>}</td>
                      <td className="py-2 text-muted" title={new Date(r.at).toLocaleString()}>{ago(r.at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

        <h3 className="mb-2 mt-5 text-sm font-bold">Role changes</h3>
        {roles.isLoading ? <p className="text-sm text-faint">Loading…</p>
          : roles.isError ? <p className="text-sm text-faint">Role changes appear once database update 0113 has run.</p>
          : (roles.data ?? []).length === 0 ? <p className="text-sm text-faint">No role changes recorded yet. Changes in Executive OS (role, Partner, joining or leaving) and in Learners appear here.</p>
          : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[40rem] text-sm">
                <thead><tr className="text-left text-xs uppercase tracking-wide text-faint"><th className="pb-2 font-semibold">Person</th><th className="pb-2 font-semibold">Change</th><th className="pb-2 font-semibold">Academy role</th><th className="pb-2 font-semibold">By</th><th className="pb-2 font-semibold">When</th></tr></thead>
                <tbody>
                  {(roles.data ?? []).map((c, i) => {
                    const before = c.old_academy_role ? ACAD_ROLE[c.old_academy_role] ?? c.old_academy_role : "No access";
                    const after = c.new_academy_role ? ACAD_ROLE[c.new_academy_role] ?? c.new_academy_role : "No access";
                    return (
                      <tr key={i} className="border-t border-border">
                        <td className="py-2 pr-3"><p className="font-medium">{c.name}</p>{c.email && <p className="text-xs text-faint">{c.email}</p>}</td>
                        <td className="py-2 pr-3">{describeChange(c)}<span className="block text-xs text-faint">{c.source === "academy" ? "In the academy" : "In Executive OS"}</span></td>
                        <td className="py-2 pr-3">{before === after ? <span className="text-xs text-faint">No change ({after})</span> : <span className={c.new_academy_role === "admin" ? "chip-accent" : "chip"}>{before} → {after}</span>}</td>
                        <td className="py-2 pr-3 text-muted">{c.changed_by_name ?? "System"}</td>
                        <td className="py-2 text-muted" title={new Date(c.at).toLocaleString()}>{ago(c.at)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
      </section>

      <section className="card min-w-0 p-5">
        <div className="mb-3 flex items-center gap-2"><Users size={16} className="text-accent-soft" /><h2 className="font-bold">Accounts and roles</h2></div>
        <ul className="mb-4 space-y-1.5 text-sm">
          {tick("Everyone with an Executive OS team account can open the academy")}
          {tick("Name, role, job title and department are copied from Executive OS at each sign-in")}
          {tick("Removed from Executive OS means no access to the academy, within 5 minutes")}
          {tick("Client portal accounts can't sign in")}
          {tick("Every role change is logged, with who made it (see Role changes above)")}
        </ul>
        <table className="w-full text-sm">
          <thead><tr className="text-left text-xs uppercase tracking-wide text-faint"><th className="pb-2 font-semibold">Executive OS</th><th className="pb-2 font-semibold">Academy role</th></tr></thead>
          <tbody>
            <tr className="border-t border-border"><td className="py-2">Owner, Admin</td><td><span className="chip-accent">Admin</span></td></tr>
            <tr className="border-t border-border"><td className="py-2">Partner</td><td><span className="chip-accent">Admin</span></td></tr>
            <tr className="border-t border-border"><td className="py-2">Manager, Team member</td><td><span className="chip">Learner</span></td></tr>
          </tbody>
        </table>
        <p className="mt-3 text-xs text-faint">Mark someone as a Partner in Executive OS (Admin, Team). To make someone a trainer or admin in the academy only, change their role in Learners; their Executive OS role stays the same.</p>
      </section>

      <section className="card min-w-0 p-5">
        <div className="mb-3 flex items-center gap-2"><ShieldCheck size={16} className="text-accent-soft" /><h2 className="font-bold">Sign-in rules</h2></div>
        <fieldset className="space-y-2">
          <legend className="label">Who can still sign in with a password</legend>
          <label className="flex items-start gap-2 text-sm"><input type="radio" name="pw" className="mt-1" checked={pwRule === "everyone"} onChange={() => setPwRule("everyone")} />
            <span><b>Everyone</b><span className="block text-xs text-muted">Made/EA for everyone, plus their Executive OS email and password</span></span></label>
          <label className="flex items-start gap-2 text-sm"><input type="radio" name="pw" className="mt-1" checked={pwRule === "admins"} onChange={() => setPwRule("admins")} />
            <span><b>Academy admins only</b><span className="block text-xs text-muted">Learners use Continue with Made/EA. Admins keep a password as a backup if Executive OS is unavailable</span></span></label>
        </fieldset>
        <div className="mt-4">
          <label className="label" htmlFor="sess">How long people stay signed in</label>
          <select id="sess" className="input" value={hours} onChange={(e) => setHours(Number(e.target.value))}>
            {SESSION_CHOICES.map((c) => <option key={c.hours} value={c.hours}>{c.label}</option>)}
          </select>
          <p className="mt-1 text-xs text-faint">After this, people sign in again. Made/EA sign-in is one click from Executive OS.</p>
        </div>
        {msg && <p className={`mt-3 rounded-lg px-3 py-2 text-sm ${msg.ok ? "bg-good/15 text-good" : "bg-accent/15 text-accent-soft"}`}>{msg.text}</p>}
        <button className="btn-primary mt-3" onClick={() => void saveRules()} disabled={busy || !changed}><Save size={15} />{busy ? "Saving…" : "Save sign-in rules"}</button>
        <ul className="mt-4 space-y-1.5 border-t border-border pt-3 text-sm">
          {tick("One sign-out: signing out here signs out of Executive OS too, and the other way round")}
          {tick("Forgot password emails only accounts that have set a password. The link works once, expires in 2 hours, and a new request cancels the old one")}
          {tick("Invitations: a one-time link valid for 14 days, emailed or copied from Learners")}
        </ul>
      </section>
    </div>
  );
}

function SignaturePad({ onDone }: { onDone: (b: Blob) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const [empty, setEmpty] = useState(true);

  useEffect(() => {
    const c = ref.current!;
    const ctx = c.getContext("2d")!;
    ctx.lineWidth = 2.5; ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.strokeStyle = "#1c1c1e";
  }, []);

  const pos = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) * ref.current!.width) / r.width, y: ((e.clientY - r.top) * ref.current!.height) / r.height };
  };

  return (
    <div className="mt-3">
      <canvas ref={ref} width={600} height={200} className="w-full touch-none rounded-lg border border-border bg-white"
        onPointerDown={(e) => { drawing.current = true; const p = pos(e); const ctx = ref.current!.getContext("2d")!; ctx.beginPath(); ctx.moveTo(p.x, p.y); (e.target as Element).setPointerCapture(e.pointerId); }}
        onPointerMove={(e) => { if (!drawing.current) return; const p = pos(e); const ctx = ref.current!.getContext("2d")!; ctx.lineTo(p.x, p.y); ctx.stroke(); setEmpty(false); }}
        onPointerUp={() => { drawing.current = false; }} />
      <div className="mt-2 flex gap-2">
        <button className="btn" onClick={() => { const c = ref.current!; c.getContext("2d")!.clearRect(0, 0, c.width, c.height); setEmpty(true); }}><Eraser size={14} />Clear</button>
        <button className="btn-primary" disabled={empty} onClick={() => ref.current!.toBlob((b) => b && onDone(b), "image/png")}>Use this signature</button>
      </div>
    </div>
  );
}

/**
 * What learners see (Learner PRD): the welcome message on Overview (LE-1.6),
 * the pass mark for every knowledge check (LE-5.3, default 70%) and whether
 * learners rate courses when they finish them (LE-3.6).
 */
function LearnerSettings() {
  const { me } = useAuth();
  const s = useSettings();
  const qc = useQueryClient();
  const [welcome, setWelcome] = useState("");
  const [pass, setPass] = useState(70);
  const [reviews, setReviews] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    if (s.data) { setWelcome(s.data.welcome_message ?? ""); setPass(s.data.check_pass_pct ?? 70); setReviews(s.data.reviews_enabled !== false); }
  }, [s.data]);

  const save = async () => {
    if (!Number.isInteger(pass) || pass < 1 || pass > 100) { setMsg({ ok: false, text: "The pass mark is a whole number from 1 to 100." }); return; }
    setBusy(true); setMsg(null);
    const { error } = await supabase.from("acad_settings").upsert({
      workspace_id: me?.workspace_id ?? "", welcome_message: welcome.trim() || null, check_pass_pct: pass, reviews_enabled: reviews,
      updated_at: new Date().toISOString(),
    });
    setBusy(false);
    if (error) setMsg({ ok: false, text: /column/i.test(error.message) ? "Run migration 0116 in Supabase first." : errText(error) });
    else { setMsg({ ok: true, text: "Saved. Learners see it straight away." }); await qc.invalidateQueries({ queryKey: ["settings"] }); }
  };

  return (
    <section className="card mb-4 space-y-3 p-5">
      <h2 className="font-bold">Learners</h2>
      <div>
        <label className="label" htmlFor="ls-welcome">Welcome message on My Learning (optional)</label>
        <textarea id="ls-welcome" className="textarea" rows={2} maxLength={500} placeholder="e.g. Welcome to the team! Start with New Hire Onboarding this week." value={welcome} onChange={(e) => setWelcome(e.target.value)} />
      </div>
      <div className="flex flex-wrap items-end gap-6">
        <div>
          <label className="label" htmlFor="ls-pass">Knowledge check pass mark (%)</label>
          <input id="ls-pass" type="number" min={1} max={100} className="input w-28" value={pass} onChange={(e) => setPass(Math.round(Number(e.target.value) || 0))} />
        </div>
        <label className="flex items-center gap-2 pb-2 text-sm">
          <input type="checkbox" checked={reviews} onChange={(e) => setReviews(e.target.checked)} />
          Ask learners to rate each course when they finish it
        </label>
      </div>
      <p className="text-xs text-faint">The pass mark applies to every module's knowledge check. A final assessment has its own pass mark, time limit and attempts, set on its learning path.</p>
      <div className="flex flex-wrap items-center gap-3">
        <button className="btn-primary" onClick={save} disabled={busy}><Save size={15} />{busy ? "Saving…" : "Save"}</button>
        {msg && <p className={`text-sm ${msg.ok ? "text-good" : "text-accent-soft"}`}>{msg.text}</p>}
      </div>
    </section>
  );
}

/** PRD 3, ST-11.5: whether AI and email are connected on the server. */
function Connections() {
  const c = useConnections();
  const AI: Record<string, string> = { claude: "Anthropic Claude", deepseek: "DeepSeek", openai: "OpenAI" };
  const row = (ok: boolean | undefined, label: string, on: string, off: string) => (
    <li className="flex items-start gap-2.5">
      <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${c.isLoading ? "bg-faint" : ok ? "bg-good" : "bg-warn"}`} aria-hidden />
      <span><b>{label}</b><span className="block text-xs text-muted">{c.isLoading ? "Checking…" : ok ? on : off}</span></span>
    </li>
  );
  return (
    <section className="card mb-4 p-5">
      <h2 className="mb-3 font-bold">Connections</h2>
      <ul className="grid gap-3 sm:grid-cols-2">
        {row(!!c.data?.ai, "AI course builder", `Connected: ${AI[c.data?.ai ?? ""] ?? c.data?.ai}. Create with AI and AI-drafted assessment questions work.`,
          c.data?.reachable === false ? "The server can't be reached right now." : "Not connected. Add ANTHROPIC_API_KEY or DEEPSEEK_API_KEY on the server; courses can still be built by hand.")}
        {row(c.data?.email, "Email", "Connected. Invitations, enrollment notices and nudges are emailed.",
          "Not connected. Invitation links are shown to copy, and nudges open your own email app.")}
      </ul>
    </section>
  );
}
