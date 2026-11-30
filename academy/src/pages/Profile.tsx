import { useState } from "react";
import { Check, ExternalLink, Monitor, Moon, Pencil, Sun } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { HUB_URL, errText, supabase } from "@/lib/supabase";
import { getThemeChoice, setThemeChoice, type ThemeChoice } from "@/lib/theme";
import { PageTitle } from "@/components/Shell";

/** Profile & settings (Abder's learner sidebar → Account → Profile). */
export default function Profile() {
  const { me, refresh } = useAuth();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(me?.name ?? "");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [theme, setTheme] = useState<ThemeChoice>(getThemeChoice());

  const saveName = async () => {
    const clean = name.trim().replace(/\s+/g, " ").slice(0, 80);
    if (!clean) { setMsg({ ok: false, text: "Type your name first." }); return; }
    setBusy(true); setMsg(null);
    const { data: u } = await supabase.auth.getUser();
    const { error: e1 } = await supabase.auth.updateUser({ data: { full_name: clean } });
    const initials = clean.split(" ").slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("");
    const { error: e2 } = u.user ? await supabase.from("profiles").update({ full_name: clean, initials }).eq("id", u.user.id) : { error: null };
    setBusy(false);
    if (e1 || e2) { setMsg({ ok: false, text: errText(e1 ?? e2) }); return; }
    await refresh();
    setEditing(false);
    setMsg({ ok: true, text: "Saved. Your name shows on certificates and in Executive OS." });
  };

  const pick = (t: ThemeChoice) => { setTheme(t); setThemeChoice(t); };
  const roleLabel = me?.role === "admin" ? "Academy admin" : me?.role === "trainer" ? "Trainer" : "Learner";
  const row = "flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-4 last:border-0";

  return (
    <>
      <PageTitle eyebrow="Account" title="Profile & settings" sub="Your details in the academy, and how it looks for you." />
      <div className="card mb-5 max-w-2xl">
        <div className={row}>
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold text-muted">Full name (shown on certificates)</p>
            {editing ? (
              <div className="mt-1 flex gap-2">
                <input className="input" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} autoFocus />
                <button className="btn-primary" onClick={saveName} disabled={busy}><Check size={15} />{busy ? "Saving…" : "Save"}</button>
                <button className="btn" onClick={() => { setEditing(false); setName(me?.name ?? ""); }}>Cancel</button>
              </div>
            ) : <p className="font-semibold">{me?.name ?? "Not set"}</p>}
          </div>
          {!editing && <button className="btn" onClick={() => setEditing(true)}><Pencil size={14} />Edit name</button>}
        </div>
        <div className={row}>
          <div><p className="text-xs font-semibold text-muted">Work email</p><p className="font-semibold">{me?.email}</p></div>
        </div>
        <div className={row}>
          <div><p className="text-xs font-semibold text-muted">Role</p><p className="font-semibold">{roleLabel}</p></div>
        </div>
        <div className={row}>
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold text-muted">Sign-in</p>
            <p className="font-semibold">Made/EA account, the same as Executive OS</p>
            <p className="text-sm text-muted">Change your password in Executive OS, under Settings → Account.</p>
          </div>
          <a className="btn" href={`${HUB_URL}/settings`}><ExternalLink size={14} />Open Executive OS</a>
        </div>
        {msg && <p className={`px-5 py-3 text-sm ${msg.ok ? "text-good" : "text-accent-soft"}`}>{msg.text}</p>}
      </div>

      <h2 className="mb-3 text-lg font-bold">Theme</h2>
      <div className="grid max-w-2xl gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Theme">
        {([["system", "Follow my device", Monitor], ["light", "Light", Sun], ["dark", "Dark", Moon]] as const).map(([v, label, Icon]) => (
          <button key={v} role="radio" aria-checked={theme === v} onClick={() => pick(v)}
            className={`card flex items-center gap-3 p-4 text-left ${theme === v ? "border-accent bg-accent-bg" : "hover:border-accent"}`}>
            <Icon size={18} className={theme === v ? "text-accent-soft" : "text-muted"} />
            <span className="font-semibold">{label}</span>
          </button>
        ))}
      </div>
    </>
  );
}
