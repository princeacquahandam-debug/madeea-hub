import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Check, Eraser, KeyRound, PenLine, Save, ShieldCheck, Upload, Users } from "lucide-react";
import { HUB_URL } from "@/lib/supabase";
import { useSettings } from "@/lib/api";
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
      <SingleSignOn />
      {msg && <p className={`mb-4 rounded-lg px-3 py-2 text-sm ${msg.ok ? "bg-good/15 text-good" : "bg-accent/15 text-accent-soft"}`}>{msg.text}</p>}
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="card space-y-3 p-5">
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
        <section className="card p-5">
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
 * Abder's Phase 1 "Studio Settings: the connection and who gets which role".
 * The Academy already shares Executive OS's sign-in (his option B: both apps on
 * the same identity service, Supabase), so this section shows how it works
 * today rather than fields to configure.
 */
function SingleSignOn() {
  const tick = (t: string) => <li className="flex items-start gap-2"><Check size={15} className="mt-0.5 shrink-0 text-good" />{t}</li>;
  return (
    <div className="mb-5 grid gap-4 lg:grid-cols-2">
      <section className="card p-5 lg:col-span-2">
        <div className="mb-3 flex items-center gap-2">
          <KeyRound size={16} className="text-accent-soft" /><h2 className="font-bold">Single sign-on</h2>
          <span className="chip-good ml-auto"><Check size={11} />Connected</span>
        </div>
        <div className="flex flex-wrap items-center gap-3 rounded-lg bg-surface-2 px-4 py-3">
          <span className="grid h-9 w-9 place-items-center rounded-lg bg-accent-strong text-sm font-extrabold text-on-accent">M</span>
          <div className="min-w-0 flex-1">
            <p className="font-semibold">Made/EA Executive OS</p>
            <p className="text-xs text-muted">Same accounts as Executive OS · "Continue with Made/EA" and Learn → MadeEA Academy sign people in with no second password</p>
          </div>
          <a href={`${HUB_URL}/academy-sso`} className="btn">Test sign-in</a>
        </div>
      </section>
      <section className="card p-5">
        <div className="mb-3 flex items-center gap-2"><Users size={16} className="text-accent-soft" /><h2 className="font-bold">Accounts and roles</h2></div>
        <ul className="mb-4 space-y-1.5 text-sm">
          {tick("Everyone with an Executive OS team account can open the academy; no separate invitation")}
          {tick("Name and email come from Executive OS")}
          {tick("Removed from Executive OS means no access to the academy")}
          {tick("Client portal accounts can't sign in")}
        </ul>
        <table className="w-full text-sm">
          <thead><tr className="text-left text-xs uppercase tracking-wide text-faint"><th className="pb-2 font-semibold">Executive OS role</th><th className="pb-2 font-semibold">Academy role</th></tr></thead>
          <tbody>
            <tr className="border-t border-border"><td className="py-2">Owner, Admin</td><td><span className="chip-accent">Admin</span></td></tr>
            <tr className="border-t border-border"><td className="py-2">Manager, Team member</td><td><span className="chip">Learner</span></td></tr>
          </tbody>
        </table>
        <p className="mt-3 text-xs text-faint">To make someone a trainer or admin in the academy only, change their role in Learners. Their Executive OS role stays the same.</p>
      </section>
      <section className="card p-5">
        <div className="mb-3 flex items-center gap-2"><ShieldCheck size={16} className="text-accent-soft" /><h2 className="font-bold">Sign-in rules</h2></div>
        <ul className="space-y-1.5 text-sm">
          {tick("Made/EA sign-in for everyone, plus email and password (the Executive OS password)")}
          {tick("Passwords are set and changed in Executive OS; the academy stores none of its own")}
          {tick("Forgot password sends a one-time link that expires; repeated failed sign-ins are slowed down")}
        </ul>
        <p className="mt-3 rounded-lg bg-surface-2 px-3 py-2 text-xs text-muted">Signing out of the academy doesn't sign people out of Executive OS yet. A single sign-out for both is on the roadmap.</p>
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
