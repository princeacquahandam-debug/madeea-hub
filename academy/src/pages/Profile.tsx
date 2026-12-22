import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Check, Eye, Flame, KeyRound, Monitor, Moon, Star, Sun, Users } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { fmtDate, useCourses, useMyCertificates, useMyProfile, useMyReviews, useMyProgressRows, useMyQuizAttempts, useMyAllExams } from "@/lib/api";
import { lessonsThisWeek, streakOf } from "@/lib/progress";
import { errText, supabase } from "@/lib/supabase";
import { setThemeChoice, type ThemeChoice } from "@/lib/theme";
import { Loading, PageTitle } from "@/components/Shell";
import { Stars } from "@/components/RateCourse";
import { DeleteAccountCard } from "@/components/DeleteAccount";

/** Profile & settings (Learner PRD 06.9, LE-9.1 to 9.4). */
export default function Profile() {
  const { me, refresh } = useAuth();
  const qc = useQueryClient();
  const profile = useMyProfile();
  const certs = useMyCertificates();
  const rows = useMyProgressRows();
  const attempts = useMyQuizAttempts();
  const exams = useMyAllExams();
  const reviews = useMyReviews();
  const courses = useCourses();

  const [name, setName] = useState("");
  const [job, setJob] = useState("");
  const [dept, setDept] = useState("");
  const [bio, setBio] = useState("");
  const [goal, setGoal] = useState(5);
  const [theme, setTheme] = useState<ThemeChoice>("system");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const p = profile.data;
  const base = useMemo(() => ({
    name: me?.name ?? "", job: p?.job_title ?? "", dept: p?.department ?? "", bio: p?.bio ?? "", goal: p?.weekly_goal ?? 5,
  }), [me?.name, p]);
  useEffect(() => {
    if (!p) return;
    setName(base.name); setJob(base.job); setDept(base.dept); setBio(base.bio); setGoal(base.goal); setTheme(p.theme);
  }, [p, base]);

  if (profile.isLoading) return <Loading />;
  const dirty = name !== base.name || job !== base.job || dept !== base.dept || bio !== base.bio || goal !== base.goal;
  const jobShown = p?.hub_job_title ?? job;
  const deptShown = p?.hub_department ?? dept;
  const initials = (name || me?.email || "?").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join("");
  const streak = streakOf([...(rows.data ?? []).map((r) => r.completed_at), ...(attempts.data ?? []).map((a) => a.created_at), ...(exams.data ?? []).map((e) => e.submitted_at ?? e.started_at)]);
  const week = lessonsThisWeek(rows.data ?? []);

  const save = async () => {
    const clean = name.trim().replace(/\s+/g, " ").slice(0, 80);
    if (!clean) { setMsg({ ok: false, text: "Type your full name first: it's shown on your certificates." }); return; }
    if (!Number.isInteger(goal) || goal < 1 || goal > 50) { setMsg({ ok: false, text: "Set a weekly goal between 1 and 50 lessons." }); return; }
    setBusy(true); setMsg(null);
    try {
      if (clean !== base.name) {
        const { data: u } = await supabase.auth.getUser();
        const { error: e1 } = await supabase.auth.updateUser({ data: { full_name: clean } });
        if (e1) throw e1;
        const initialsOf = clean.split(" ").slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("");
        if (u.user) { const { error: e2 } = await supabase.from("profiles").update({ full_name: clean, initials: initialsOf }).eq("id", u.user.id); if (e2) throw e2; }
        await refresh();
      }
      const { error } = await supabase.rpc("acad_save_profile", { p: {
        bio: bio.trim(), weekly_goal: goal,
        ...(p?.hub_job_title ? {} : { job_title: job.trim() }),
        ...(p?.hub_department ? {} : { department: dept.trim() }),
      } });
      if (error) throw error;
      await qc.invalidateQueries({ queryKey: ["my-profile"] });
      setMsg({ ok: true, text: "Saved." });
    } catch (e) {
      setMsg({ ok: false, text: errText(e as { message: string }) });
    } finally {
      setBusy(false);
    }
  };

  // LE-9.2: applies at once and is saved to the account, so every device follows it.
  const pickTheme = (t: ThemeChoice) => {
    setTheme(t); setThemeChoice(t);
    void supabase.rpc("acad_save_profile", { p: { theme: t } }).then(() => qc.invalidateQueries({ queryKey: ["my-profile"] }));
  };

  const courseTitle = (id: string) => courses.data?.find((c) => c.id === id)?.title ?? "Course";

  return (
    <div className="pb-20">
      <PageTitle eyebrow="Account" title="Profile & settings" sub="Tell your academy a little about yourself and choose how you like to learn." />

      <div className="card mb-4 flex flex-wrap items-center gap-4 p-4">
        <span className="grid h-14 w-14 shrink-0 place-items-center rounded-full bg-accent-bg text-lg font-bold text-accent-soft">{initials}</span>
        <div className="min-w-0 flex-1 basis-56">
          <p className="text-lg font-bold">{name || "Your name"}</p>
          <p className="truncate text-sm text-muted">{me?.email}</p>
          <p className="text-xs text-faint">{[jobShown, deptShown, p?.member_since ? `Member since ${fmtDate(p.member_since)}` : null].filter(Boolean).join(" · ")}</p>
        </div>
        <div className="grid grid-cols-4 gap-4 text-center">
          <Mini n={certs.data?.length ?? 0} label="Certificates" />
          <Mini n={rows.data?.length ?? 0} label="Lessons" />
          <Mini n={streak} label="Day streak" />
          <Mini n={reviews.data?.length ?? 0} label="Reviews" />
        </div>
      </div>

      <section className="card mb-4 p-5">
        <h2 className="mb-3 flex items-center gap-2 font-bold"><Users size={16} className="text-accent-soft" />About you</h2>
        <div className="space-y-3">
          <div><label className="label" htmlFor="pf-name">Full name (shown on certificates)</label><input id="pf-name" className="input" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} /></div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="pf-job">Job title</label>
              <input id="pf-job" className="input" maxLength={80} value={p?.hub_job_title ?? job} disabled={!!p?.hub_job_title} placeholder="e.g. Executive Assistant" onChange={(e) => setJob(e.target.value)} />
              {p?.hub_job_title && <p className="mt-1 text-[11px] text-faint">From Executive OS. Change it there.</p>}
            </div>
            <div>
              <label className="label" htmlFor="pf-dept">Department</label>
              <input id="pf-dept" className="input" maxLength={80} value={p?.hub_department ?? dept} disabled={!!p?.hub_department} placeholder="e.g. Operations" onChange={(e) => setDept(e.target.value)} />
              {p?.hub_department && <p className="mt-1 text-[11px] text-faint">From Executive OS. Change it there.</p>}
            </div>
          </div>
          <div>
            <label className="label" htmlFor="pf-bio">About me</label>
            <textarea id="pf-bio" className="textarea" rows={3} maxLength={300} placeholder="A sentence about your role and what you want to learn" value={bio} onChange={(e) => setBio(e.target.value)} />
          </div>
          <p className="text-xs text-faint">Academy admins can see your job title and department in their reports.</p>
        </div>
      </section>

      <div className="mb-4 grid gap-4 lg:grid-cols-2">
        <section className="card p-5">
          <h2 className="mb-3 flex items-center gap-2 font-bold"><Flame size={16} className="text-accent-soft" />Weekly learning goal</h2>
          <label className="label" htmlFor="pf-goal">Lessons per week</label>
          <input id="pf-goal" type="number" min={1} max={50} className="input w-32" value={goal} onChange={(e) => setGoal(Math.round(Number(e.target.value) || 0))} />
          <div className="mt-4 flex items-baseline justify-between text-sm"><span className="text-muted">This week</span><span className="num font-bold">{week}/{base.goal}</span></div>
          <div className="bar mt-1"><span style={{ width: `${Math.min(100, Math.round((week * 100) / Math.max(base.goal, 1)))}%`, background: week >= base.goal ? "rgb(var(--c-good))" : undefined }} /></div>
        </section>
        <section className="card p-5">
          <h2 className="mb-3 flex items-center gap-2 font-bold"><Eye size={16} className="text-accent-soft" />Appearance</h2>
          <div className="inline-flex rounded-lg bg-surface-2 p-1" role="radiogroup" aria-label="Theme">
            {([["system", "System", Monitor], ["light", "Light", Sun], ["dark", "Dark", Moon]] as const).map(([v, label, Icon]) => (
              <button key={v} role="radio" aria-checked={theme === v} onClick={() => pickTheme(v)}
                className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm ${theme === v ? "bg-surface font-semibold shadow-sm" : "text-muted hover:text-text"}`}>
                <Icon size={14} />{label}
              </button>
            ))}
          </div>
          <p className="mt-2 text-xs text-faint">System follows your device. Your choice is saved to your account, so it follows you to every device.</p>
        </section>
      </div>

      <PasswordCard hasPassword={!!p?.has_password} email={me?.email ?? ""} />

      <section className="card mb-4 p-5">
        <h2 className="mb-3 flex items-center gap-2 font-bold"><Star size={16} className="text-accent-soft" />Your reviews</h2>
        {!reviews.data?.length ? (
          <p className="text-sm text-muted">When you finish a course you can rate it. Your ratings show here.</p>
        ) : (
          <ul className="divide-y divide-border">
            {reviews.data.map((r) => (
              <li key={r.id} className="py-2.5">
                <div className="flex flex-wrap items-center gap-2 text-sm"><span className="font-semibold">{courseTitle(r.course_id)}</span><Stars n={r.rating} /><span className="text-xs text-faint">{fmtDate(r.created_at)}</span></div>
                {r.comment && <p className="mt-0.5 text-sm text-muted">{r.comment}</p>}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* App Store / Google Play: account deletion from inside the app (0119). */}
      <DeleteAccountCard userId={me?.user_id} />

      {/* The save bar from the design: always in reach, says whether anything is unsaved. */}
      <div className="fixed inset-x-0 bottom-16 z-20 px-3 lg:bottom-4 lg:left-60">
        <div className="card mx-auto flex max-w-3xl items-center gap-3 px-4 py-2.5 shadow-lg">
          <p className={`min-w-0 flex-1 truncate text-sm ${msg && !msg.ok ? "text-accent-soft" : "text-muted"}`} role="status">
            {msg && !msg.ok ? msg.text : dirty ? "You have unsaved changes" : "All changes saved"}
          </p>
          <button className="btn-primary" onClick={save} disabled={busy || !dirty}><Check size={15} />{busy ? "Saving…" : "Save profile"}</button>
        </div>
      </div>
    </div>
  );
}

function Mini({ n, label }: { n: number; label: string }) {
  return <div><p className="num text-lg font-bold">{n}</p><p className="text-[11px] text-muted">{label}</p></div>;
}

/** LE-9.3: a new password needs the current one. */
function PasswordCard({ hasPassword, email }: { hasPassword: boolean; email: string }) {
  const [cur, setCur] = useState("");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const change = async () => {
    setMsg(null);
    if (pw.length < 8) { setMsg({ ok: false, text: "Use at least 8 characters for the new password." }); return; }
    if (pw !== pw2) { setMsg({ ok: false, text: "The two new passwords don't match." }); return; }
    if (pw === cur) { setMsg({ ok: false, text: "The new password is the same as the current one." }); return; }
    setBusy(true);
    const { data, error } = await supabase.rpc("acad_check_password", { p_current: cur });
    if (error) { setBusy(false); setMsg({ ok: false, text: errText(error) }); return; }
    if (data !== "ok") {
      setBusy(false);
      setMsg({ ok: false, text: data === "locked" ? "Too many wrong tries. Wait 15 minutes, then try again." : data === "none" ? "This account has no password yet." : "Your current password isn't right." });
      return;
    }
    const { error: e2 } = await supabase.auth.updateUser({ password: pw });
    setBusy(false);
    if (e2) { setMsg({ ok: false, text: errText(e2) }); return; }
    setCur(""); setPw(""); setPw2("");
    setMsg({ ok: true, text: "Password changed. It's the same password for Executive OS." });
  };

  return (
    <section className="card mb-4 p-5">
      <h2 className="mb-1 flex items-center gap-2 font-bold"><KeyRound size={16} className="text-accent-soft" />Password</h2>
      {!hasPassword ? (
        <p className="text-sm text-muted">You sign in with your Made/EA account, so there's no Academy password to change. To set one for {email}, use Executive OS, Settings → Account.</p>
      ) : (
        <>
          <p className="mb-3 text-sm text-muted">One password for the Academy and Executive OS.</p>
          <form className="grid gap-3 sm:grid-cols-3" onSubmit={(e) => { e.preventDefault(); void change(); }}>
            <input type="email" className="hidden" autoComplete="username" value={email} readOnly />
            <div><label className="label" htmlFor="pw-cur">Current password</label><input id="pw-cur" type="password" className="input" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} /></div>
            <div><label className="label" htmlFor="pw-new">New password</label><input id="pw-new" type="password" className="input" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></div>
            <div><label className="label" htmlFor="pw-new2">New password again</label><input id="pw-new2" type="password" className="input" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} /></div>
            <div className="flex flex-wrap items-center gap-3 sm:col-span-3">
              <button className="btn-primary" type="submit" disabled={busy || !cur || !pw || !pw2}>{busy ? "Changing…" : "Change password"}</button>
              {msg && <p className={`text-sm ${msg.ok ? "text-good" : "text-accent-soft"}`} role="status">{msg.text}</p>}
            </div>
          </form>
        </>
      )}
    </section>
  );
}
