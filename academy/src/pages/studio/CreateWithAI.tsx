import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { AlertCircle, FilePlus2, PenLine, Sparkles, Upload } from "lucide-react";
import { LEVELS, type Level } from "@/lib/api";
import { errText, supabase } from "@/lib/supabase";
import { PageTitle } from "@/components/Shell";

/**
 * Create a course with AI (Abder's roadmap, "Real screens": type a topic or
 * upload documents and the course is drafted). The AI step needs Abder's flow
 * and prompts and an API key on the server, which aren't connected yet, so the
 * page says so plainly. "Start blank instead" builds the outline from the form
 * (modules and lessons) so the rest can be written by hand straight away.
 */
export default function CreateWithAI() {
  const nav = useNavigate();
  const qc = useQueryClient();
  const [topic, setTopic] = useState("");
  const [audience, setAudience] = useState("");
  const [level, setLevel] = useState<Level>("beginner");
  const [modules, setModules] = useState(4);
  const [lessons, setLessons] = useState(3);
  const [extra, setExtra] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const startBlank = async () => {
    const title = topic.trim();
    if (!title) { setErr("Give the course a topic first: it becomes the course title."); return; }
    setBusy(true); setErr(null);
    try {
      const desc = [audience.trim() && `For ${audience.trim()}.`, extra.trim()].filter(Boolean).join(" ") || null;
      const { data: course, error } = await supabase.from("acad_courses")
        .insert({ title: title.slice(0, 160), description: desc, level, icon: "sparkles", status: "draft" }).select("id").single();
      if (error) throw error;
      const mods = Array.from({ length: modules }, (_, i) => ({ course_id: course.id, title: `Module ${i + 1}`, position: i }));
      const { data: made, error: e2 } = await supabase.from("acad_modules").insert(mods).select("id, position");
      if (e2) throw e2;
      const rows = (made ?? []).flatMap((m) => Array.from({ length: lessons }, (_, j) => ({
        module_id: m.id, title: `Lesson ${j + 1}`, minutes: 10, position: j, blocks: [{ type: "text", md: "" }],
      })));
      if (rows.length) {
        const { error: e3 } = await supabase.from("acad_lessons").insert(rows);
        if (e3) throw e3;
      }
      await qc.invalidateQueries({ queryKey: ["courses"] });
      nav(`/studio/courses/${course.id}`);
    } catch (e) {
      setErr(errText(e));
      setBusy(false);
    }
  };

  return (
    <>
      <PageTitle eyebrow="AI course builder" title="Create a course with AI"
        sub="Tell it what to teach, or upload documents and it will take the topic and the lessons from them." />
      <div role="note" className="mb-5 flex max-w-3xl gap-3 rounded-xl border border-accent/30 bg-accent-bg px-4 py-3 text-sm">
        <AlertCircle size={18} className="mt-0.5 shrink-0 text-accent-soft" />
        <p>AI generation isn't connected yet: it needs Abder's course flow and prompts and an AI key on the server. Until then, <b>Start blank instead</b> builds the outline from this form, and you write the lessons in the course editor.</p>
      </div>

      <div className="card max-w-3xl space-y-4 p-5">
        <div>
          <p className="label">Source documents</p>
          <div className="flex items-center gap-3 rounded-lg border border-dashed border-border bg-surface-2 px-4 py-3 text-sm text-muted opacity-70">
            <Upload size={16} />
            <div><p className="font-semibold">Upload documents</p><p className="text-xs">PDF, Word (.docx) or text; up to 4 files, 4 MB each. Available once AI is connected.</p></div>
          </div>
        </div>
        <div>
          <label className="label" htmlFor="topic">Course topic</label>
          <textarea id="topic" className="textarea" rows={2} placeholder="e.g. Inbox management for executive assistants" value={topic} onChange={(e) => setTopic(e.target.value)} />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="aud">Audience</label>
            <input id="aud" className="input" placeholder="e.g. New front-desk staff" value={audience} onChange={(e) => setAudience(e.target.value)} />
          </div>
          <div>
            <label className="label" htmlFor="lvl">Level</label>
            <select id="lvl" className="input" value={level} onChange={(e) => setLevel(e.target.value as Level)}>
              {LEVELS.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="mods">Modules</label>
            <select id="mods" className="input" value={modules} onChange={(e) => setModules(Number(e.target.value))}>
              {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="les">Lessons per module</label>
            <select id="les" className="input" value={lessons} onChange={(e) => setLessons(Number(e.target.value))}>
              {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </div>
        </div>
        <div>
          <label className="label" htmlFor="extra">Extra instructions (optional)</label>
          <textarea id="extra" className="textarea" rows={3} placeholder="Tone, company policies to follow, regional context, things to avoid…" value={extra} onChange={(e) => setExtra(e.target.value)} />
        </div>
        {err && <p role="alert" className="text-sm text-accent-soft">{err}</p>}
        <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-4">
          <button className="btn" onClick={startBlank} disabled={busy}><PenLine size={15} />{busy ? "Creating…" : "Start blank instead"}</button>
          <button className="btn-primary" disabled title="Needs Abder's AI flow and an API key on the server"><Sparkles size={15} />Generate course</button>
        </div>
      </div>
      <p className="mt-3 flex max-w-3xl items-center gap-2 text-xs text-faint"><FilePlus2 size={13} />The course is created as a draft. Nothing is published until you choose Save and publish in the editor.</p>
    </>
  );
}
