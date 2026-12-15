import { useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { AlertCircle, ArrowDown, ArrowUp, Check, Eye, FileText, Loader2, PenLine, Plus, RefreshCw, Sparkles, Trash2, Upload, X } from "lucide-react";
import { LEVELS, callFn, plural, useConnections, type Level } from "@/lib/api";
import { errText, supabase } from "@/lib/supabase";
import { ACCEPT, MAX_FILES, extractText, pdfTitles } from "@/lib/docs";
import { PageTitle } from "@/components/Shell";

interface OutlineModule { id: string; title: string; summary: string; lessons: string[] }
interface Outline { title: string; description: string; objectives: string[]; modules: OutlineModule[] }
interface GenModule {
  lessons: { title: string; minutes: number; markdown: string }[];
  flashcards: { front: string; back: string }[];
  questions: { prompt: string; choices: string[]; correct_index: number; explanation: string }[];
}
interface Doc { name: string; chars: number; text: string; title?: string }
type ModState = { status: "waiting" | "writing" | "done" | "error"; error?: string; secs?: number; lessons?: number; cards?: number; questions?: number };

const AI_NAME: Record<string, string> = { claude: "Anthropic Claude", deepseek: "DeepSeek", openai: "OpenAI" };

/**
 * Create with AI (PRD 3, screen 3). Topic, audience, level and notes, or up to
 * 4 documents; the AI proposes an outline the admin can change; then each
 * module is written in its own request with lessons, flashcards and a
 * 5-question check, with progress shown and any module regenerated on its own.
 * The course is saved as a draft, marked "AI", and opens in the editor.
 */
/** A course topic from a document: its first real line, else the file name. */
function topicFrom(text: string, file: string): string {
  const line = text.split(/\r?\n/).map((l) => l.replace(/^[#*\-\s\d.]+/, "").trim()).find((l) => l.length >= 4 && l.length <= 140 && /[a-z]/i.test(l));
  if (line) return line.slice(0, 140);
  // No clear title line: the opening words, up to the first full stop.
  const words = text.replace(/\s+/g, " ").trim().split(" ").slice(0, 14).join(" ");
  const lead = words.split(/(?<=[.!?])\s/)[0];
  return (lead.length >= 4 ? lead : file.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ")).slice(0, 140);
}

export default function CreateWithAI() {
  const nav = useNavigate();
  const qc = useQueryClient();
  const conn = useConnections();
  const fileRef = useRef<HTMLInputElement>(null);
  const [topic, setTopic] = useState("");
  const [audience, setAudience] = useState("");
  const [level, setLevel] = useState<Level>("beginner");
  const [modules, setModules] = useState(4);
  const [lessons, setLessons] = useState(3);
  const [extra, setExtra] = useState("");
  const [docs, setDocs] = useState<Doc[]>([]);
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [outline, setOutline] = useState<Outline | null>(null);
  const [courseId, setCourseId] = useState<string | null>(null);
  const [moduleIds, setModuleIds] = useState<string[]>([]);
  const [states, setStates] = useState<ModState[]>([]);

  const ai = conn.data?.ai ?? null;
  const noAi = !conn.isLoading && !ai;
  const sources = docs.map((d) => `### ${d.name}\n${d.text}`).join("\n\n");
  const building = states.some((s) => s.status === "writing");
  const allDone = states.length > 0 && states.every((s) => s.status === "done");

  const addFiles = async (list: FileList | null) => {
    if (!list?.length) return;
    setErr(null);
    const files = [...list];
    if (docs.length + files.length > MAX_FILES) { setErr(`Up to ${MAX_FILES} documents. Remove one first.`); return; }
    setReading(true);
    const next = [...docs];
    for (const f of files) {
      try {
        const text = await extractText(f);
        next.push({ name: f.name, chars: text.length, text: text, title: pdfTitles.get(f) });
      } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    }
    setDocs(next);
    setReading(false);
    // ST-3.2 / screens deck: "Filled in from your documents". Use the first
    // document's opening line (usually its title) unless a topic is typed.
    if (!topic.trim() && next.length) setTopic(next[0].title ?? topicFrom(next[0].text, next[0].name));
  };

  const startBlank = async () => {
    const title = topic.trim() || outline?.title || "";
    if (!title) { setErr("Give the course a topic first: it becomes the course title."); return; }
    setBusy(true); setErr(null);
    try {
      const desc = [audience.trim() && `For ${audience.trim()}.`, extra.trim()].filter(Boolean).join(" ") || null;
      const { data: course, error } = await supabase.from("acad_courses")
        .insert({ title: title.slice(0, 160), description: desc, level, icon: "sparkles", status: "draft", audience: audience.trim() || null }).select("id").single();
      if (error) throw error;
      const mods = Array.from({ length: modules }, (_, i) => ({ course_id: course.id, title: `Module ${i + 1}`, position: i }));
      const { data: made, error: e2 } = await supabase.from("acad_modules").insert(mods).select("id, position");
      if (e2) throw e2;
      const rows = (made ?? []).flatMap((m) => Array.from({ length: lessons }, (_, j) => ({
        module_id: m.id, title: `Lesson ${j + 1}`, minutes: 10, position: j, blocks: [{ type: "text", md: "" }],
      })));
      if (rows.length) { const { error: e3 } = await supabase.from("acad_lessons").insert(rows); if (e3) throw e3; }
      await qc.invalidateQueries({ queryKey: ["courses"] });
      nav(`/studio/courses/${course.id}`);
    } catch (e) { setErr(errText(e)); setBusy(false); }
  };

  // Step 1: the outline (ST-3.3)
  const draftOutline = async () => {
    if (!topic.trim() && !docs.length) { setErr("Type a topic or upload documents first."); return; }
    setBusy(true); setErr(null);
    try {
      const r = await callFn<{ outline: Omit<Outline, "modules"> & { modules: Omit<OutlineModule, "id">[] } }>("academy-ai", {
        action: "outline", topic: topic.trim(), audience: audience.trim(), level, modules, lessons, notes: extra.trim(), sources,
      });
      setOutline({ ...r.outline, modules: r.outline.modules.map((m) => ({ ...m, id: crypto.randomUUID() })) });
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    setBusy(false);
  };

  // Step 2: save the course as a draft, then write each module in turn (ST-3.4, ST-3.5)
  const writeModule = async (o: Outline, cid: string, mid: string, i: number) => {
    const t0 = Date.now();
    setStates((s) => s.map((x, j) => (j === i ? { status: "writing" } : x)));
    try {
      const m = o.modules[i];
      const r = await callFn<{ module: GenModule }>("academy-ai", {
        action: "module", position: i + 1, total: o.modules.length, notes: extra.trim(), sources,
        course: { title: o.title, audience: audience.trim(), level, description: o.description },
        module: { title: m.title, summary: m.summary, lessons: m.lessons },
      });
      const g = r.module;
      // Replace whatever this module had (a regenerate starts clean).
      for (const t of ["acad_lessons", "acad_flashcards", "acad_questions"] as const) {
        const { error } = await supabase.from(t).delete().eq("module_id", mid);
        if (error) throw error;
      }
      const { error: le } = await supabase.from("acad_lessons").insert(g.lessons.map((l, j) => ({
        module_id: mid, title: l.title, minutes: l.minutes, position: j, blocks: [{ type: "text", md: l.markdown }],
      })));
      if (le) throw le;
      if (g.flashcards.length) {
        const { error } = await supabase.from("acad_flashcards").insert(g.flashcards.map((f, j) => ({ module_id: mid, front: f.front, back: f.back, position: j })));
        if (error) throw error;
      }
      if (g.questions.length) {
        const qs = g.questions.map((q, j) => ({ id: crypto.randomUUID(), module_id: mid, path_id: null, kind: "choice", prompt: q.prompt, choices: q.choices, explanation: q.explanation || null, difficulty: "medium", position: j }));
        const { error } = await supabase.from("acad_questions").insert(qs);
        if (error) throw error;
        const { error: ke } = await supabase.from("acad_answer_keys").insert(qs.map((q, j) => ({ question_id: q.id, correct_index: g.questions[j].correct_index, model_answer: null })));
        if (ke) throw ke;
      }
      await supabase.from("acad_courses").update({ updated_at: new Date().toISOString() }).eq("id", cid);
      setStates((s) => s.map((x, j) => (j === i ? { status: "done", secs: Math.round((Date.now() - t0) / 1000), lessons: g.lessons.length, cards: g.flashcards.length, questions: g.questions.length } : x)));
    } catch (e) {
      setStates((s) => s.map((x, j) => (j === i ? { status: "error", error: e instanceof Error ? e.message : String(e) } : x)));
    }
  };

  const build = async () => {
    if (!outline) return;
    const o = { ...outline, title: outline.title.trim(), modules: outline.modules.map((m) => ({ ...m, title: m.title.trim(), lessons: m.lessons.map((l) => l.trim()).filter(Boolean) })) };
    if (!o.title) { setErr("The course needs a title."); return; }
    if (!o.modules.length || o.modules.some((m) => !m.title || !m.lessons.length)) { setErr("Every module needs a title and at least one lesson."); return; }
    setErr(null); setBusy(true);
    try {
      const { data: course, error } = await supabase.from("acad_courses").insert({
        title: o.title.slice(0, 160), description: o.description || null, level, icon: "sparkles", status: "draft",
        audience: audience.trim() || null, objectives: o.objectives.filter(Boolean).join("\n") || null, ai_generated: true,
      }).select("id").single();
      if (error) throw error;
      const { data: made, error: me } = await supabase.from("acad_modules")
        .insert(o.modules.map((m, i) => ({ course_id: course.id, title: m.title.slice(0, 140), position: i }))).select("id, position");
      if (me) throw me;
      const ids = [...(made ?? [])].sort((a, b) => a.position - b.position).map((m) => m.id);
      setOutline(o); setCourseId(course.id); setModuleIds(ids);
      setStates(o.modules.map(() => ({ status: "waiting" })));
      await qc.invalidateQueries({ queryKey: ["courses"] });
      setBusy(false);
      for (let i = 0; i < ids.length; i++) await writeModule(o, course.id, ids[i], i);
      await qc.invalidateQueries();
    } catch (e) { setErr(errText(e)); setBusy(false); }
  };

  const regen = async (i: number) => { if (outline && courseId) { await writeModule(outline, courseId, moduleIds[i], i); await qc.invalidateQueries(); } };

  const setMod = (i: number, patch: Partial<OutlineModule>) => outline && setOutline({ ...outline, modules: outline.modules.map((m, j) => (j === i ? { ...m, ...patch } : m)) });

  // ── Step 3: writing the modules ─────────────────────────────────────────
  if (outline && courseId) {
    const doneN = states.filter((s) => s.status === "done").length;
    return (
      <>
        <PageTitle eyebrow="AI course builder" title={outline.title} sub="Saved as a draft. Each module is written in its own request, usually 30 to 90 seconds each. Nothing goes live until you publish it." />
        <div className="card mb-4 max-w-3xl p-5">
          <div className="mb-3 flex items-center gap-3">
            <div className="bar flex-1"><span style={{ width: `${Math.round((doneN * 100) / states.length)}%` }} /></div>
            <span className="num text-sm text-muted">{doneN}/{states.length} modules</span>
          </div>
          <ol className="divide-y divide-border">
            {outline.modules.map((m, i) => {
              const s = states[i];
              return (
                <li key={m.id} className="flex items-center gap-3 py-3">
                  <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-surface-2 text-xs font-bold">
                    {s.status === "done" ? <Check size={14} className="text-good" /> : s.status === "writing" ? <Loader2 size={14} className="animate-spin text-accent-soft" /> : s.status === "error" ? <AlertCircle size={14} className="text-accent-soft" /> : i + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold">{m.title}</p>
                    <p className="text-xs text-faint" aria-live="polite">
                      {s.status === "waiting" && "Waiting"}
                      {s.status === "writing" && `Writing ${m.lessons.length} lessons, flashcards and a 5-question check…`}
                      {s.status === "done" && `${plural(s.lessons ?? 0, "lesson")} · ${plural(s.cards ?? 0, "flashcard")} · ${plural(s.questions ?? 0, "question")} · ${s.secs}s`}
                      {s.status === "error" && <span className="text-accent-soft">{s.error}</span>}
                    </p>
                  </div>
                  {(s.status === "done" || s.status === "error") && (
                    <button className="btn !h-8" onClick={() => regen(i)} disabled={building} title="Write this module again from scratch">
                      <RefreshCw size={13} />{s.status === "error" ? "Try again" : "Regenerate"}
                    </button>
                  )}
                </li>
              );
            })}
          </ol>
          <div className="mt-4 flex flex-wrap justify-end gap-2 border-t border-border pt-4">
            <Link to={`/preview/${courseId}`} className={`btn ${building ? "pointer-events-none opacity-50" : ""}`}><Eye size={15} />Preview as learner</Link>
            <Link to={`/studio/courses/${courseId}`} className={`btn-primary ${building ? "pointer-events-none opacity-50" : ""}`}><PenLine size={15} />{allDone ? "Review and edit the course" : "Open the editor"}</Link>
          </div>
        </div>
        <p className="max-w-3xl text-xs text-faint">AI drafts can be confidently wrong. Have someone who knows the subject read every lesson before you publish.</p>
      </>
    );
  }

  // ── Step 2: review the outline ─────────────────────────────────────────
  if (outline) {
    return (
      <>
        <PageTitle eyebrow="AI course builder" title="Check the outline" sub="Change anything you like. The lessons are only written once you continue." />
        <div className="card max-w-3xl space-y-4 p-5">
          <div><label className="label" htmlFor="ot">Course title</label><input id="ot" className="input !h-11 text-lg font-bold" value={outline.title} onChange={(e) => setOutline({ ...outline, title: e.target.value })} /></div>
          <div><label className="label" htmlFor="od">Description</label><textarea id="od" className="textarea" rows={2} value={outline.description} onChange={(e) => setOutline({ ...outline, description: e.target.value })} /></div>
          <div><label className="label" htmlFor="oo">Learning objectives · one per line</label>
            <textarea id="oo" className="textarea" rows={Math.max(3, outline.objectives.length)} value={outline.objectives.join("\n")} onChange={(e) => setOutline({ ...outline, objectives: e.target.value.split("\n") })} /></div>
          <div className="space-y-3">
            {outline.modules.map((m, i) => (
              <section key={m.id} className="rounded-xl border border-border p-3">
                <div className="mb-2 flex items-center gap-2">
                  <span className="text-xs font-semibold text-faint">Module {i + 1}</span>
                  <input className="input !h-9 flex-1 font-semibold" value={m.title} onChange={(e) => setMod(i, { title: e.target.value })} aria-label={`Module ${i + 1} title`} />
                  <button className="btn-ghost" disabled={i === 0} aria-label="Move up" onClick={() => { const n = [...outline.modules]; [n[i - 1], n[i]] = [n[i], n[i - 1]]; setOutline({ ...outline, modules: n }); }}><ArrowUp size={14} /></button>
                  <button className="btn-ghost" disabled={i === outline.modules.length - 1} aria-label="Move down" onClick={() => { const n = [...outline.modules]; [n[i + 1], n[i]] = [n[i], n[i + 1]]; setOutline({ ...outline, modules: n }); }}><ArrowDown size={14} /></button>
                  <button className="btn-ghost" aria-label="Remove module" disabled={outline.modules.length === 1} onClick={() => setOutline({ ...outline, modules: outline.modules.filter((_, j) => j !== i) })}><Trash2 size={14} /></button>
                </div>
                <p className="mb-1 text-xs text-muted">{m.summary}</p>
                <ol className="space-y-1.5">
                  {m.lessons.map((l, li) => (
                    <li key={li} className="flex items-center gap-2">
                      <span className="w-5 text-xs text-faint">{li + 1}</span>
                      <input className="input !h-8 flex-1" value={l} onChange={(e) => setMod(i, { lessons: m.lessons.map((x, k) => (k === li ? e.target.value : x)) })} aria-label={`Lesson ${li + 1}`} />
                      <button className="btn-ghost !h-8" aria-label="Remove lesson" disabled={m.lessons.length === 1} onClick={() => setMod(i, { lessons: m.lessons.filter((_, k) => k !== li) })}><X size={13} /></button>
                    </li>
                  ))}
                </ol>
                {m.lessons.length < 8 && <button className="btn-ghost mt-1 !h-8 text-xs" onClick={() => setMod(i, { lessons: [...m.lessons, ""] })}><Plus size={13} />Add a lesson</button>}
              </section>
            ))}
            {outline.modules.length < 10 && <button className="btn" onClick={() => setOutline({ ...outline, modules: [...outline.modules, { id: crypto.randomUUID(), title: `Module ${outline.modules.length + 1}`, summary: "", lessons: ["Lesson 1"] }] })}><Plus size={14} />Add a module</button>}
          </div>
          {err && <p role="alert" className="text-sm text-accent-soft">{err}</p>}
          <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-4">
            <button className="btn" onClick={() => setOutline(null)} disabled={busy}>Back</button>
            <button className="btn" onClick={draftOutline} disabled={busy}><RefreshCw size={15} />New outline</button>
            <button className="btn-primary" onClick={build} disabled={busy}><Sparkles size={15} />{busy ? "Saving…" : `Write ${outline.modules.length} modules`}</button>
          </div>
        </div>
      </>
    );
  }

  // ── Step 1: the form ───────────────────────────────────────────────────
  return (
    <>
      <PageTitle eyebrow="AI course builder" title="Create a course with AI"
        sub="Describe what to teach or upload documents. The AI drafts the outline, lessons, flashcards and knowledge checks." />
      {noAi && (
        <div role="note" className="mb-5 flex max-w-3xl gap-3 rounded-xl border border-accent/30 bg-accent-bg px-4 py-3 text-sm">
          <AlertCircle size={18} className="mt-0.5 shrink-0 text-accent-soft" />
          <p>AI generation needs <b>ANTHROPIC_API_KEY</b> or <b>DEEPSEEK_API_KEY</b> in your server environment{conn.data?.reachable === false ? " (the AI service can't be reached right now)" : ""}, or build a course by hand with <b>Start blank instead</b>.</p>
        </div>
      )}

      <div className="card max-w-3xl space-y-4 p-5">
        <div>
          <p className="label">Source documents</p>
          <button type="button" onClick={() => fileRef.current?.click()} disabled={reading || docs.length >= MAX_FILES}
            className="flex w-full items-center gap-3 rounded-lg border border-dashed border-border bg-surface-2 px-4 py-3 text-left text-sm text-muted hover:border-accent disabled:opacity-60">
            {reading ? <Loader2 size={16} className="animate-spin" /> : <Upload size={16} />}
            <span><span className="block font-semibold text-text">{reading ? "Reading…" : "Upload documents"}</span><span className="text-xs">PDF, Word (.docx), TXT, Markdown or CSV. Up to 4 files, 4 MB each. The topic and lesson content come from these.</span></span>
          </button>
          <input ref={fileRef} type="file" multiple accept={ACCEPT} className="hidden" onChange={(e) => { void addFiles(e.target.files); e.target.value = ""; }} />
          {docs.length > 0 && (
            <ul className="mt-2 space-y-1">
              {docs.map((d, i) => (
                <li key={d.name + i} className="flex items-center gap-2 rounded-lg border border-border px-3 py-1.5 text-sm">
                  <FileText size={14} className="text-accent-soft" /><span className="min-w-0 flex-1 truncate">{d.name}</span>
                  <span className="text-xs text-faint">{d.chars.toLocaleString()} characters</span>
                  <button className="btn-ghost !h-7" aria-label={`Remove ${d.name}`} onClick={() => setDocs(docs.filter((_, j) => j !== i))}><X size={13} /></button>
                </li>
              ))}
            </ul>
          )}
          {docs.length > 0 && <p className="mt-1 text-xs text-faint">Only the text is sent to the AI provider. Check your documents don't hold anything that shouldn't leave the company.</p>}
        </div>
        <div>
          <label className="label" htmlFor="topic">Course topic</label>
          <textarea id="topic" className="textarea" rows={2} placeholder={docs.length ? "Filled in from your documents, or type it yourself" : "e.g. Inbox management for executive assistants"} value={topic} onChange={(e) => setTopic(e.target.value)} />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div><label className="label" htmlFor="aud">Audience</label><input id="aud" className="input" placeholder="e.g. New front-desk staff" value={audience} onChange={(e) => setAudience(e.target.value)} /></div>
          <div><label className="label" htmlFor="lvl">Level</label>
            <select id="lvl" className="input" value={level} onChange={(e) => setLevel(e.target.value as Level)}>{LEVELS.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}</select></div>
          <div><label className="label" htmlFor="mods">Modules</label>
            <select id="mods" className="input" value={modules} onChange={(e) => setModules(Number(e.target.value))}>{[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => <option key={n} value={n}>{n}</option>)}</select></div>
          <div><label className="label" htmlFor="les">Lessons per module</label>
            <select id="les" className="input" value={lessons} onChange={(e) => setLessons(Number(e.target.value))}>{[1, 2, 3, 4, 5, 6, 7, 8].map((n) => <option key={n} value={n}>{n}</option>)}</select></div>
        </div>
        <div>
          <label className="label" htmlFor="extra">Extra instructions (optional)</label>
          <textarea id="extra" className="textarea" rows={3} placeholder="Tone, company policies to follow, regional context, things to avoid…" value={extra} onChange={(e) => setExtra(e.target.value)} />
        </div>
        {err && <p role="alert" className="text-sm text-accent-soft">{err}</p>}
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
          {ai && <span className="mr-auto text-xs text-faint">Using {AI_NAME[ai] ?? ai}</span>}
          <button className="btn" onClick={startBlank} disabled={busy}><PenLine size={15} />Start blank instead</button>
          <button className="btn-primary" onClick={draftOutline} disabled={busy || reading || noAi || conn.isLoading}>
            {busy ? <Loader2 size={15} className="animate-spin" /> : <Sparkles size={15} />}{busy ? "Drafting the outline…" : "Generate course"}
          </button>
        </div>
      </div>
      <p className="mt-3 max-w-3xl text-xs text-faint">The AI proposes an outline first, so you can change it before any lesson is written. The course is saved as a draft.</p>
    </>
  );
}
