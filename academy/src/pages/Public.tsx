import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { CheckCircle2, ChevronDown, ChevronUp, LogIn, Search, XCircle } from "lucide-react";
import { supabase, HUB_URL } from "@/lib/supabase";
import { HINT_KEY, safeNext } from "@/lib/auth";
import { Wordmark } from "@/components/Shell";

/**
 * Abder's sign-in and public screens (PRD 1 of 3, 16 Nov 2026; Phase 1 design
 * in the roadmap): Sign in, Forgot password, Accept invitation / set a new
 * password, and the public Verify certificate page. One layout for all four:
 * the striped orange brand panel beside the form, stacked on phones.
 */

/** After sign-in, admins land in Studio and learners on My Learning (SI-1.4). */
export const LAND_FLAG = "madeea-academy-land";
export function markLanding() {
  try { sessionStorage.setItem(LAND_FLAG, "1"); } catch { /* private mode */ }
}

function AuthLayout({ headline, sub, children }: { headline: ReactNode; sub: string; children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col bg-bg lg:flex-row">
      <section className="auth-stripes relative flex flex-col justify-between bg-accent px-6 py-6 text-on-accent lg:w-[42%] lg:px-12 lg:py-10">
        <Wordmark light />
        <div className="mt-8 lg:mt-0">
          <h1 className="text-[28px] font-extrabold leading-tight lg:text-4xl">{headline}</h1>
          <p className="mt-3 max-w-sm text-sm opacity-90">{sub}</p>
        </div>
        <p className="mt-6 text-xs opacity-80">Learning paths · Knowledge checks · Certificates</p>
      </section>
      <section className="flex flex-1 items-start justify-center px-6 py-10 lg:items-center">
        <div className="w-full max-w-sm">{children}</div>
      </section>
    </div>
  );
}

// ── Sign in (/login) ─────────────────────────────────────────────────────────
export function Login({ notice }: { notice?: string }) {
  const [showEmail, setShowEmail] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    // SI-1.2: trimmed and matched without case.
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim().toLowerCase(), password });
    setBusy(false);
    if (error) {
      // SI-1.3: one message that never says whether the email or the password was wrong.
      setErr(/rate|too many/i.test(error.message) ? "Too many attempts. Wait a few minutes, then try again." : "That email and password don't match. Check both and try again.");
      return;
    }
    markLanding();
  };

  return (
    <AuthLayout headline={<>One login for your<br />whole workday.</>} sub="Sign in with your Made/EA account to continue your learning paths, take knowledge checks and earn certificates.">
      <p className="eyebrow">MadeEA Academy</p>
      <h2 className="mb-5 mt-1 text-2xl font-extrabold">Sign in</h2>
      {notice && <p className="mb-4 rounded-lg bg-warn/15 px-3 py-2 text-sm text-warn">{notice}</p>}
      <a className="btn-primary h-10 w-full" href={`${HUB_URL}/academy-sso`}><LogIn size={16} />Continue with Made/EA</a>
      <p className="mt-2 text-center text-xs text-muted">Use your Executive OS account. If you're already signed in there, you go straight in.</p>
      <div className="my-5 flex items-center gap-3 text-xs text-faint"><span className="h-px flex-1 bg-border" />or<span className="h-px flex-1 bg-border" /></div>
      <button className="btn w-full" onClick={() => setShowEmail(!showEmail)} aria-expanded={showEmail}>
        Sign in with email and password {showEmail ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
      </button>
      {showEmail && (
        <form onSubmit={submit} className="mt-4 space-y-3">
          <div>
            <label className="label" htmlFor="email">Work email</label>
            <input id="email" className="input" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div>
            <label className="label" htmlFor="pw">Password</label>
            <input id="pw" className="input" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
          {err && <p role="alert" className="text-sm text-accent-soft">{err}</p>}
          <button className="btn-primary w-full" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
          <Link to="/forgot" className="block text-sm font-medium text-accent-soft hover:underline">Forgot your password?</Link>
        </form>
      )}
      <p className="mt-5 text-xs text-faint">Same email and password as Executive OS. New here? Your academy admin sets up your account.</p>
    </AuthLayout>
  );
}

// ── Forgot password (/forgot) ────────────────────────────────────────────────
export function Forgot() {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    // SI-2.2: the same confirmation whatever happens, so the page can't be used to find accounts.
    // academy-reset sends the link only to accounts that have set a password (SI-2.3).
    await supabase.functions.invoke("academy-reset", { body: { email: email.trim().toLowerCase() } }).catch(() => undefined);
    setBusy(false);
    setSent(true);
  };

  return (
    <AuthLayout headline={<>Reset your<br />password.</>} sub="Enter the email you use for the academy and we'll send you a link to choose a new password.">
      <p className="eyebrow">Account</p>
      <h2 className="mb-5 mt-1 text-2xl font-extrabold">Forgot password</h2>
      {sent ? (
        <div role="status" className="rounded-lg bg-good/10 px-3 py-3 text-sm">
          <p className="font-semibold text-good">Check your email</p>
          <p className="mt-1 text-muted">If that email has an academy account with a password, a link to choose a new one is on its way. It works once and expires in 2 hours. Asking again cancels any earlier link.</p>
          <p className="mt-2 text-muted">Never set a password? Ask your academy admin for a new invitation.</p>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-3">
          <div>
            <label className="label" htmlFor="femail">Work email</label>
            <input id="femail" className="input" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <button className="btn-primary w-full" disabled={busy}>{busy ? "Sending…" : "Send reset link"}</button>
        </form>
      )}
      <Link to="/" className="mt-4 block text-sm font-medium text-accent-soft hover:underline">Back to sign in</Link>
    </AuthLayout>
  );
}

// ── Accept invitation / set a new password (/invite, /reset) ────────────────
export function SetPassword({ mode }: { mode: "invite" | "reset" }) {
  const nav = useNavigate();
  const [state, setState] = useState<"checking" | "ready" | "bad">("checking");
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const ran = useRef(false);

  useEffect(() => {
    if (ran.current) return;
    ran.current = true;
    (async () => {
      // The link brings a one-time session in the URL fragment (or a code in the query).
      const hash = new URLSearchParams(window.location.hash.slice(1));
      const query = new URLSearchParams(window.location.search);
      history.replaceState(null, "", window.location.pathname);
      if (hash.get("error") || query.get("error")) { setState("bad"); return; }
      const access = hash.get("access_token");
      const refresh = hash.get("refresh_token");
      const code = query.get("code");
      const tokenHash = query.get("token_hash");
      if (tokenHash) {
        const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: query.get("type") === "invite" ? "invite" : "recovery" });
        if (error) { setState("bad"); return; }
      } else if (access && refresh) {
        const { error } = await supabase.auth.setSession({ access_token: access, refresh_token: refresh });
        if (error) { setState("bad"); return; }
      } else if (code) {
        const { error } = await supabase.auth.exchangeCodeForSession(code);
        if (error) { setState("bad"); return; }
      }
      const { data } = await supabase.auth.getUser();
      if (!data.user) { setState("bad"); return; }
      setEmail(data.user.email ?? "");
      const { data: pr } = await supabase.from("profiles").select("full_name").eq("id", data.user.id).maybeSingle();
      setName(pr?.full_name ?? (data.user.user_metadata?.full_name as string | undefined) ?? "");
      setState("ready");
    })();
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (pw.length < 8) { setErr("Use at least 8 characters."); return; }
    if (pw !== pw2) { setErr("The two passwords don't match."); return; }
    setBusy(true);
    const clean = name.trim().replace(/\s+/g, " ").slice(0, 80);
    const { data: u } = await supabase.auth.getUser();
    const { error } = await supabase.auth.updateUser({ password: pw, data: clean ? { full_name: clean } : undefined });
    if (!error && clean && u.user) {
      const initials = clean.split(" ").slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("");
      await supabase.from("profiles").update({ full_name: clean, initials }).eq("id", u.user.id);
    }
    setBusy(false);
    if (error) { setErr(/same|different/i.test(error.message) ? "Choose a password you haven't used here before." : error.message); return; }
    markLanding();
    nav("/", { replace: true });
    window.location.reload();
  };

  const isInvite = mode === "invite";
  return (
    <AuthLayout
      headline={isInvite ? <>Welcome to<br />MadeEA Academy.</> : <>Choose a new<br />password.</>}
      sub={isInvite ? "Set up your account to start your learning paths. It takes less than a minute." : "Pick a new password for the academy. You'll be signed in straight after."}
    >
      <p className="eyebrow">{isInvite ? "Accept invitation" : "Account"}</p>
      <h2 className="mb-5 mt-1 text-2xl font-extrabold">{isInvite ? "Create your account" : "Set a new password"}</h2>
      {state === "checking" && <p className="text-sm text-muted">Checking your link…</p>}
      {state === "bad" && (
        <div role="alert" className="rounded-lg bg-warn/15 px-3 py-3 text-sm">
          <p className="font-semibold text-warn">This link has expired or was already used</p>
          <p className="mt-1 text-muted">{isInvite ? "Ask your academy admin to send you a new invitation." : <>Request a new one from <Link to="/forgot" className="font-medium text-accent-soft underline">Forgot password</Link>, or ask your academy admin.</>}</p>
        </div>
      )}
      {state === "ready" && (
        <form onSubmit={submit} className="space-y-3">
          <div>
            <label className="label" htmlFor="iemail">Email</label>
            <input id="iemail" className="input opacity-80" value={email} readOnly />
          </div>
          <div>
            <label className="label" htmlFor="iname">Full name (shown on certificates)</label>
            <input id="iname" className="input" autoComplete="name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          </div>
          <div>
            <label className="label" htmlFor="ipw">Password · at least 8 characters</label>
            <input id="ipw" className="input" type="password" autoComplete="new-password" required value={pw} onChange={(e) => setPw(e.target.value)} />
          </div>
          <div>
            <label className="label" htmlFor="ipw2">Confirm password</label>
            <input id="ipw2" className="input" type="password" autoComplete="new-password" required value={pw2} onChange={(e) => setPw2(e.target.value)} />
          </div>
          {err && <p role="alert" className="text-sm text-accent-soft">{err}</p>}
          <button className="btn-primary w-full" disabled={busy}>{busy ? "Saving…" : isInvite ? "Join the academy" : "Save and sign in"}</button>
        </form>
      )}
    </AuthLayout>
  );
}

// ── Verify certificate (/verify, /verify/:code) ──────────────────────────────
interface Verified { code: string; awarded_to: string; path: string; issued_at: string; score: number | null; academy: string }

export function Verify() {
  const { code } = useParams();
  const nav = useNavigate();
  const [typed, setTyped] = useState(code ?? "");
  const [state, setState] = useState<"idle" | "checking" | "found" | "none">(code ? "checking" : "idle");
  const [cert, setCert] = useState<Verified | null>(null);

  useEffect(() => {
    if (!code) { setState("idle"); setCert(null); return; }
    setTyped(code);
    setState("checking");
    supabase.rpc("acad_verify_certificate", { p_code: code }).then(({ data, error }) => {
      if (error || !data) { setCert(null); setState("none"); return; }
      setCert(data as Verified);
      setState("found");
    });
  }, [code]);

  const lookUp = (e: FormEvent) => {
    e.preventDefault();
    const c = typed.trim().toUpperCase().replace(/\s+/g, "");
    if (c) nav(`/verify/${encodeURIComponent(c)}`);
  };

  const row = (k: string, v: ReactNode, mono = false) => (
    <div className="flex items-center justify-between gap-4 border-b border-border py-2.5 text-sm last:border-0">
      <span className="text-muted">{k}</span><span className={`text-right font-semibold ${mono ? "num" : ""}`}>{v}</span>
    </div>
  );

  return (
    <AuthLayout headline={<>Certificate<br />verification.</>} sub="Check that a MadeEA Academy certificate is genuine.">
      <form onSubmit={lookUp} className="mb-5 flex gap-2">
        <label className="sr-only" htmlFor="vcode">Verification ID</label>
        <input id="vcode" className="input num uppercase" placeholder="MA-XXXX-XXXX" value={typed} onChange={(e) => setTyped(e.target.value)} />
        <button className="btn shrink-0"><Search size={15} />Check</button>
      </form>
      {state === "idle" && <p className="text-sm text-muted">Type the verification ID printed on the certificate, or open the link from it.</p>}
      {state === "checking" && <p className="text-sm text-muted">Checking…</p>}
      {state === "none" && (
        <div role="status" className="flex gap-3 rounded-xl bg-surface-2 p-4">
          <XCircle className="shrink-0 text-accent-soft" size={22} />
          <div>
            <p className="font-bold">No certificate found</p>
            <p className="mt-0.5 text-sm text-muted">Check the ID and try again. It looks like <span className="num whitespace-nowrap">MA-7F3K-2Q9D</span>.</p>
          </div>
        </div>
      )}
      {state === "found" && cert && (
        <>
          <div role="status" className="mb-3 flex gap-3 rounded-xl bg-good/10 p-4">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-good text-white"><CheckCircle2 size={20} /></span>
            <div>
              <p className="eyebrow">Verified</p>
              <p className="font-bold">Valid {cert.academy} certificate</p>
              <p className="text-sm text-muted">This completion record matches our registry.</p>
            </div>
          </div>
          <div className="card px-4 py-1">
            {row("Awarded to", cert.awarded_to)}
            {row("Learning path", cert.path)}
            {row("Date awarded", new Date(cert.issued_at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }))}
            {row("Final assessment", cert.score != null ? `${cert.score}%` : "Not part of this path")}
            {row("Verification ID", cert.code, true)}
          </div>
        </>
      )}
      <Link to="/" className="mt-5 block text-sm font-medium text-accent-soft hover:underline">Go to the academy</Link>
    </AuthLayout>
  );
}

// ── Accept invitation (/invite/:token) ───────────────────────────────────────
/**
 * PRD 1, screen 3. The link is the academy's own (academy-invite, 0112): it
 * works once and lasts 14 days. Name, password and confirm; on success the
 * person is signed in and lands on their home page for their role (SI-3.5).
 */
export function AcceptInvite() {
  const { token = "" } = useParams();
  const nav = useNavigate();
  const [state, setState] = useState<"checking" | "ready" | "expired" | "used" | "invalid" | "done">("checking");
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const ran = useRef(false);

  useEffect(() => {
    if (ran.current) return;
    ran.current = true;
    if (!token) { setState("invalid"); return; }
    supabase.functions.invoke("academy-invite", { body: { action: "check", token } }).then(({ data, error }) => {
      const r = data as { ok?: boolean; reason?: string; email?: string; full_name?: string } | null;
      if (error || !r) { setState("invalid"); return; }
      if (!r.ok) { setState(r.reason === "expired" ? "expired" : r.reason === "used" ? "used" : "invalid"); return; }
      setEmail(r.email ?? "");
      setName(r.full_name ?? "");
      setState("ready");
    });
  }, [token]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (!name.trim()) { setErr("Add your full name. It goes on your certificates."); return; }
    if (pw.length < 8) { setErr("Use at least 8 characters."); return; }
    if (pw !== pw2) { setErr("The two passwords don't match."); return; }
    setBusy(true);
    const { data, error } = await supabase.functions.invoke("academy-invite", { body: { action: "accept", token, full_name: name, password: pw } });
    let r = data as { ok?: boolean; reason?: string; error?: string; token_hash?: string | null } | null;
    if (error) {
      try { const ctx = (error as { context?: Response }).context; if (ctx) r = (await ctx.json()) as typeof r; } catch { /* keep r */ }
    }
    if (!r?.ok) {
      setBusy(false);
      if (r?.reason === "expired" || r?.reason === "used" || r?.reason === "invalid") { setState(r.reason); return; }
      setErr(r?.error ?? "Couldn't set up your account. Try again.");
      return;
    }
    if (r.token_hash) {
      try { sessionStorage.setItem(HINT_KEY, "invite"); } catch { /* private mode */ }
      const { error: sErr } = await supabase.auth.verifyOtp({ token_hash: r.token_hash, type: "email" });
      if (!sErr) {
        markLanding();
        nav("/", { replace: true });
        window.location.reload();
        return;
      }
    }
    setBusy(false);
    setState("done");
  };

  const bad = (title: string) => (
    <div role="alert" className="rounded-lg bg-warn/15 px-3 py-3 text-sm">
      <p className="font-semibold text-warn">{title}</p>
      <p className="mt-1 text-muted">Please contact your academy admin for a new invitation.</p>
    </div>
  );

  return (
    <AuthLayout headline={<>Welcome to<br />MadeEA Academy.</>} sub="Set up your account to start your learning paths. It takes less than a minute.">
      <p className="eyebrow">Accept invitation</p>
      <h2 className="mb-5 mt-1 text-2xl font-extrabold">Create your account</h2>
      {state === "checking" && <p className="text-sm text-muted">Checking your invitation…</p>}
      {state === "expired" && bad("This invitation has expired")}
      {state === "used" && bad("This invitation has already been used")}
      {state === "invalid" && bad("This invitation link isn't valid")}
      {state === "done" && (
        <div role="status" className="rounded-lg bg-good/10 px-3 py-3 text-sm">
          <p className="font-semibold text-good">Your account is ready</p>
          <p className="mt-1 text-muted">Sign in with {email} and the password you just chose.</p>
          <Link to="/" className="btn-primary mt-3 w-full">Go to sign in</Link>
        </div>
      )}
      {state === "ready" && (
        <form onSubmit={submit} className="space-y-3">
          <div>
            <label className="label" htmlFor="aemail">Email</label>
            <input id="aemail" className="input opacity-80" value={email} readOnly />
          </div>
          <div>
            <label className="label" htmlFor="aname">Full name (shown on certificates)</label>
            <input id="aname" className="input" autoComplete="name" required value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          </div>
          <div>
            <label className="label" htmlFor="apw">Password · at least 8 characters</label>
            <input id="apw" className="input" type="password" autoComplete="new-password" required value={pw} onChange={(e) => setPw(e.target.value)} />
          </div>
          <div>
            <label className="label" htmlFor="apw2">Confirm password</label>
            <input id="apw2" className="input" type="password" autoComplete="new-password" required value={pw2} onChange={(e) => setPw2(e.target.value)} />
          </div>
          {err && <p role="alert" className="text-sm text-accent-soft">{err}</p>}
          <button className="btn-primary w-full" disabled={busy}>{busy ? "Setting up…" : "Join the academy"}</button>
          <p className="text-xs text-faint">This link works once and expires 14 days after it was sent.</p>
        </form>
      )}
    </AuthLayout>
  );
}

// ── Sign out (/signout?next=…) ────────────────────────────────────────────────
/**
 * One sign-out for both apps (Abder's Phase 1). Executive OS sends people
 * here when they sign out there: the academy ends its own session in this
 * browser, then hands back to the address Executive OS gave (only its own
 * addresses are accepted).
 */
export function SignOutPage() {
  const ran = useRef(false);
  useEffect(() => {
    if (ran.current) return;
    ran.current = true;
    const next = safeNext(new URLSearchParams(window.location.search).get("next"));
    supabase.auth.signOut({ scope: "local" }).catch(() => undefined).finally(() => {
      window.location.replace(next ?? "/");
    });
  }, []);
  return <div className="grid min-h-screen place-items-center px-4 text-sm text-muted">Signing you out…</div>;
}
