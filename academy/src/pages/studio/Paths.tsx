import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Award, ArrowDown, ArrowLeft, ArrowUp, BookOpen, Check, Copy, GraduationCap, Loader2, Mail, Plus, Route as RouteIcon, Save, Sparkles, Trash2, UserMinus, Users, X } from "lucide-react";
import { ago, callFn, fmtDate, plural, useConnections, useCourses, usePathCourses, usePathLearners, usePathReport, usePaths, usePeople, type AnswerKey, type Audience, type Path, type Question } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { errText, supabase } from "@/lib/supabase";
import { Empty, Loading, PageTitle } from "@/components/Shell";
import { QuestionList, questionProblems, type DraftQuestion } from "@/components/QuestionEditor";
import { cleanQuestion } from "./CourseEditor";

export function PathList() {
  const paths = usePaths();
  const pcs = usePathCourses();
  const report = usePathReport();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [err, setErr] = useState<string | null>(null);
  if (paths.isLoading) return <Loading />;

  const create = async () => {
    const { data, error } = await supabase.from("acad_paths").insert({ title: "New learning path" }).select("id").single();
    if (error) { setErr(errText(error)); return; }
    await qc.invalidateQueries({ queryKey: ["paths"] });
    nav(`/studio/paths/${data.id}`);
  };

  return (
    <>
      <PageTitle eyebrow="Learning paths" title="Learning Paths" sub="A learning path is a guided sequence of courses with an optional final assessment. Enroll learners into a path."
        actions={<button className="btn-primary" onClick={create}><Plus size={15} />New learning path</button>} />
      {err && <p className="mb-4 text-sm text-accent-soft">{err}</p>}
      {!paths.data?.length ? <Empty icon={RouteIcon} title="No learning paths yet">Publish a course, then create a path and assign it.</Empty> : (
        <div className="grid gap-3 md:grid-cols-2">
          {paths.data.map((p) => (
            <Link key={p.id} to={`/studio/paths/${p.id}`} className="card flex flex-col gap-1.5 p-4 hover:border-accent">
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  {p.kind && <p className="text-xs font-semibold uppercase tracking-wide text-faint">{p.kind}</p>}
                  <p className="font-bold">{p.title}</p>
                </div>
                <span className={p.status === "published" ? "chip-good" : "chip"}>{p.status === "published" ? "Live" : "Draft"}</span>
              </div>
              {p.description && <p className="line-clamp-2 text-sm text-muted">{p.description}</p>}
              <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-faint">
                <span className="flex items-center gap-1"><BookOpen size={12} />{plural((pcs.data ?? []).filter((x) => x.path_id === p.id).length, "course")}</span>
                <span className="flex items-center gap-1"><GraduationCap size={12} />{p.has_final ? `Final assessment · pass ${p.pass_pct}%` : "No final assessment"}</span>
              </p>
              <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-faint">
                <span className="flex items-center gap-1"><Users size={12} />{p.audience === "all" ? "Open to all" : "By enrollment"}{(() => { const r = report.data?.find((x) => x.path_id === p.id); return r ? ` · ${r.assigned} enrolled` : ""; })()}</span>
                <span className="flex items-center gap-1"><Award size={12} />{plural(report.data?.find((x) => x.path_id === p.id)?.completed ?? 0, "certificate")}</span>
              </p>
              <p className="text-xs text-faint">Updated {fmtDate(p.updated_at)}</p>
            </Link>
          ))}
        </div>
      )}
    </>
  );
}

interface PDraft { path: Path; courseIds: string[]; audience: Audience[]; bank: DraftQuestion[] }

async function loadPath(id: string): Promise<PDraft | null> {
  const { data: path } = await supabase.from("acad_paths").select("*").eq("id", id).maybeSingle();
  if (!path) return null;
  const [pc, au, qs] = await Promise.all([
    supabase.from("acad_path_courses").select("*").eq("path_id", id).order("position"),
    supabase.from("acad_path_audience").select("*").eq("path_id", id),
    supabase.from("acad_questions").select("*").eq("path_id", id).order("position"),
  ]);
  const questions = (qs.data as Question[]) ?? [];
  const keys = questions.length ? ((await supabase.from("acad_answer_keys").select("*").in("question_id", questions.map((q) => q.id))).data as AnswerKey[]) ?? [] : [];
  const keyOf = new Map(keys.map((k) => [k.question_id, k]));
  return {
    path: path as Path,
    courseIds: ((pc.data as { course_id: string }[]) ?? []).map((x) => x.course_id),
    audience: (au.data as Audience[]) ?? [],
    bank: questions.map((q) => ({ id: q.id, kind: "choice", prompt: q.prompt, choices: q.choices, explanation: q.explanation ?? "", difficulty: q.difficulty,
      correct_index: keyOf.get(q.id)?.correct_index ?? null, model_answer: "" })),
  };
}

/**
 * Learning path editor (Abder, 16 Nov): pick courses; optional final
 * assessment with pass mark, time limit and attempts; a question bank by
 * difficulty that each attempt draws from at random; who it's for.
 */
export function PathEditor() {
  const { id } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const courses = useCourses();
  const people = usePeople();
  const q = useQuery({ queryKey: ["path-draft", id], enabled: !!id, queryFn: () => loadPath(id!), refetchOnWindowFocus: false });
  const [d, setD] = useState<PDraft | null>(null);
  const [orig, setOrig] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [aud, setAud] = useState({ kind: "user" as Audience["kind"], value: "" });
  const [base, setBase] = useState<PDraft | null>(null);
  const learners = usePathLearners(d?.path.status === "published" ? id : undefined);
  const [aiCount, setAiCount] = useState(15);
  const [aiBusy, setAiBusy] = useState(false);
  const conn = useConnections();

  useEffect(() => { if (q.data) { setD(q.data); setOrig(JSON.stringify(q.data)); setBase(q.data); } }, [q.data]);
  const dirty = useMemo(() => !!d && JSON.stringify(d) !== orig, [d, orig]);
  const regions = useMemo(() => [...new Set((people.data ?? []).map((p) => p.region).filter(Boolean) as string[])], [people.data]);
  const teams = useMemo(() => [...new Set((people.data ?? []).map((p) => p.team).filter(Boolean) as string[])], [people.data]);

  if (q.isLoading || courses.isLoading || (!d && q.data)) return <Loading />;
  if (!d) return <p className="py-16 text-center text-muted">Learning path not found.</p>;
  const p = d.path;
  const setP = (patch: Partial<Path>) => setD({ ...d, path: { ...p, ...patch } });
  const all = courses.data ?? [];
  const chosen = d.courseIds.map((cid) => all.find((c) => c.id === cid)).filter((c): c is NonNullable<typeof c> => !!c);
  const available = all.filter((c) => !d.courseIds.includes(c.id));
  const counts = { easy: 0, medium: 0, hard: 0 };
  d.bank.forEach((b) => counts[b.difficulty]++);
  // Name plus email: two accounts can share a name (16 Nov testing).
  const personName = (uid: string) => { const x = people.data?.find((y) => y.user_id === uid); return x ? `${x.name} (${x.email})` : "Someone"; };

  const save = async (status?: "draft" | "published") => {
    if (!p.title.trim()) { setMsg({ ok: false, text: "The path needs a title." }); return; }
    for (const b of d.bank) { const pr = questionProblems(b); if (pr) { setMsg({ ok: false, text: `Question bank: ${pr}.` }); return; } }
    const next = status ?? p.status;
    if (next === "published") {
      if (!chosen.length) { setMsg({ ok: false, text: "Add at least one course before publishing." }); return; }
      const drafts = chosen.filter((c) => c.status !== "published");
      if (drafts.length) { setMsg({ ok: false, text: `Publish these courses first: ${drafts.map((c) => c.title).join(", ")}.` }); return; }
      if (p.has_final && d.bank.length < p.exam_size) { setMsg({ ok: false, text: `The final assessment asks ${p.exam_size} questions but the bank has ${d.bank.length}. Add more or lower the number.` }); return; }
      if (p.audience === "selected" && !d.audience.length) { setMsg({ ok: false, text: "Choose who this path is for, or set it to everyone." }); return; }
    }
    setBusy(true); setMsg(null);
    try {
      const before = base ?? q.data!;
      const { error: pe } = await supabase.from("acad_paths").update({
        title: p.title.trim(), kind: p.kind?.trim() || null, description: p.description?.trim() || null, status: next,
        has_final: p.has_final, pass_pct: p.pass_pct, time_limit_min: p.time_limit_min, attempts_allowed: p.attempts_allowed,
        exam_size: p.exam_size, audience: p.audience, due_days: p.due_days, updated_at: new Date().toISOString(),
        published_at: next === "published" ? p.published_at ?? new Date().toISOString() : p.published_at,
      }).eq("id", p.id);
      if (pe) throw pe;

      const { error: dc } = await supabase.from("acad_path_courses").delete().eq("path_id", p.id);
      if (dc) throw dc;
      if (d.courseIds.length) {
        const { error } = await supabase.from("acad_path_courses").insert(d.courseIds.map((course_id, i) => ({ path_id: p.id, course_id, position: i })));
        if (error) throw error;
      }
      // Only the changes, so everyone keeps their enrollment date (stalled-learner rule, ST-8.4).
      const akey = (a: Audience) => `${a.kind}:${a.value.toLowerCase()}`;
      const had = new Set(before.audience.map(akey)), now = new Set(d.audience.map(akey));
      for (const a of before.audience.filter((x) => !now.has(akey(x)))) {
        const { error } = await supabase.from("acad_path_audience").delete().eq("path_id", p.id).eq("kind", a.kind).eq("value", a.value);
        if (error) throw error;
      }
      const added = d.audience.filter((x) => !had.has(akey(x))).map((a) => ({ path_id: p.id, kind: a.kind, value: a.value }));
      if (added.length) { const { error } = await supabase.from("acad_path_audience").insert(added); if (error) throw error; }
      const keep = new Set(d.bank.map((b) => b.id));
      const gone = before.bank.filter((b) => !keep.has(b.id)).map((b) => b.id);
      if (gone.length) { const { error } = await supabase.from("acad_questions").delete().in("id", gone); if (error) throw error; }
      if (d.bank.length) {
        const rows = d.bank.map((b, i) => ({ b, i, c: cleanQuestion(b) }));
        const { error } = await supabase.from("acad_questions").upsert(rows.map(({ b, i, c }) => ({
          id: b.id, module_id: null, path_id: p.id, kind: "choice", prompt: b.prompt.trim(), choices: c.choices,
          explanation: b.explanation.trim() || null, difficulty: b.difficulty, position: i,
        })));
        if (error) throw error;
        const { error: ke } = await supabase.from("acad_answer_keys").upsert(rows.map(({ b, c }) => ({ question_id: b.id, correct_index: c.correct_index, model_answer: null })));
        if (ke) throw ke;
      }
      await qc.invalidateQueries();
      const fresh = await loadPath(p.id);
      if (fresh) { setD(fresh); setOrig(JSON.stringify(fresh)); setBase(fresh); }
      setMsg({ ok: true, text: next === "published" ? "Live. It now shows on the learners' overview." : status === "draft" ? "Taken offline (draft)." : "Saved." });
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!confirm(`Delete "${p.title}"? Certificates and exam results for it go too.`)) return;
    const { error } = await supabase.from("acad_paths").delete().eq("id", p.id);
    if (error) { setMsg({ ok: false, text: errText(error) }); return; }
    await qc.invalidateQueries();
    nav("/studio/paths");
  };

  // After enrolling or removing someone on the server: take the fresh list, keep any other unsaved edits.
  const refreshAudience = async () => {
    const fresh = await loadPath(p.id);
    if (!fresh) return;
    setD((cur) => (cur ? { ...cur, audience: fresh.audience } : cur));
    setOrig((o) => { try { return JSON.stringify({ ...JSON.parse(o), audience: fresh.audience }); } catch { return o; } });
    setBase((b) => (b ? { ...b, audience: fresh.audience } : fresh));
    await qc.invalidateQueries({ queryKey: ["path-learners", p.id] });
    await qc.invalidateQueries({ queryKey: ["people"] });
    await qc.invalidateQueries({ queryKey: ["path-report"] });
  };

  // ST-7.5: AI drafts 3 to 40 questions from the path's courses, added to the bank for review.
  const draftQuestions = async () => {
    setAiBusy(true); setMsg(null);
    try {
      const r = await callFn<{ questions: { prompt: string; choices: string[]; correct_index: number; explanation: string; difficulty: "easy" | "medium" | "hard" }[] }>("academy-ai", { action: "questions", path_id: p.id, count: aiCount });
      const add: DraftQuestion[] = r.questions.map((x) => ({ id: crypto.randomUUID(), kind: "choice", prompt: x.prompt, choices: x.choices, explanation: x.explanation ?? "", difficulty: x.difficulty, correct_index: x.correct_index, model_answer: "" }));
      setD((cur) => (cur ? { ...cur, bank: [...cur.bank, ...add] } : cur));
      setMsg({ ok: true, text: `Added ${plural(add.length, "question")} drafted by AI. Check each one, then Save.` });
    } catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) }); }
    setAiBusy(false);
  };

  const num = (v: string, min: number, max: number) => { const n = Number(v); return v === "" || !Number.isFinite(n) ? null : Math.min(max, Math.max(min, Math.round(n))); };

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Link to="/studio/paths" className="btn-ghost -ml-2"><ArrowLeft size={15} />Learning paths</Link>
        <span className={p.status === "published" ? "chip-good" : "chip"}>{p.status === "published" ? "Live" : "Draft"}</span>
        {dirty && <span className="chip-warn">Unsaved changes</span>}
        <div className="flex-1" />
        <button className="btn" onClick={() => save()} disabled={busy || !dirty}><Save size={15} />{busy ? "Saving…" : "Save"}</button>
        {p.status === "published"
          ? <button className="btn" onClick={() => save("draft")} disabled={busy}>Take offline</button>
          : <button className="btn-primary" onClick={() => save("published")} disabled={busy}>Save and publish</button>}
      </div>
      {msg && <p className={`mb-4 rounded-lg px-3 py-2 text-sm ${msg.ok ? "bg-good/15 text-good" : "bg-accent/15 text-accent-soft"}`}>{msg.text}</p>}

      <section className="card mb-4 space-y-3 p-5">
        <div className="grid gap-3 md:grid-cols-[1fr_14rem]">
          <div>
            <label className="label" htmlFor="pt">Title</label>
            <input id="pt" className="input !h-11 text-lg font-bold" value={p.title} onChange={(e) => setP({ title: e.target.value })} />
          </div>
          <div>
            <label className="label" htmlFor="pk">Type</label>
            <input id="pk" className="input !h-11" list="path-kinds" placeholder="e.g. Onboarding" value={p.kind ?? ""} onChange={(e) => setP({ kind: e.target.value })} />
            <datalist id="path-kinds"><option value="Onboarding" /><option value="Client ready" /><option value="Skills" /><option value="Compliance" /><option value="Refresher" /></datalist>
          </div>
        </div>
        <div>
          <label className="label" htmlFor="pd">Description</label>
          <textarea id="pd" className="textarea" rows={2} value={p.description ?? ""} onChange={(e) => setP({ description: e.target.value })} />
        </div>
        <div className="flex items-center gap-2">
          <label className="text-sm text-muted" htmlFor="due">Due within</label>
          <input id="due" type="number" min={1} max={365} className="input !h-8 !w-20" placeholder="—" value={p.due_days ?? ""} onChange={(e) => setP({ due_days: num(e.target.value, 1, 365) })} />
          <span className="text-sm text-muted">days (optional)</span>
        </div>
      </section>

      <section className="card mb-4 p-5">
        <h2 className="mb-3 font-bold">Courses, in order</h2>
        {chosen.length === 0 && <p className="mb-3 text-sm text-muted">No courses yet.</p>}
        <ol className="mb-3 space-y-1.5">
          {chosen.map((c, i) => (
            <li key={c.id} className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm">
              <span className="w-5 text-faint">{i + 1}</span>
              <span className="flex-1 font-semibold">{c.title}</span>
              {c.status !== "published" && <span className="chip-warn">Draft</span>}
              <button className="btn-ghost !h-7" disabled={i === 0} aria-label="Move up" onClick={() => { const n = [...d.courseIds]; [n[i - 1], n[i]] = [n[i], n[i - 1]]; setD({ ...d, courseIds: n }); }}><ArrowUp size={14} /></button>
              <button className="btn-ghost !h-7" disabled={i === chosen.length - 1} aria-label="Move down" onClick={() => { const n = [...d.courseIds]; [n[i + 1], n[i]] = [n[i], n[i + 1]]; setD({ ...d, courseIds: n }); }}><ArrowDown size={14} /></button>
              <button className="btn-ghost !h-7" aria-label="Remove" onClick={() => setD({ ...d, courseIds: d.courseIds.filter((x) => x !== c.id) })}><X size={14} /></button>
            </li>
          ))}
        </ol>
        {available.length > 0 && (
          <select className="input !w-auto" value="" onChange={(e) => e.target.value && setD({ ...d, courseIds: [...d.courseIds, e.target.value] })}>
            <option value="">+ Add a course…</option>
            {available.map((c) => <option key={c.id} value={c.id}>{c.title}{c.status !== "published" ? " (draft)" : ""}</option>)}
          </select>
        )}
      </section>

      <section className="card mb-4 p-5">
        <label className="flex items-center gap-2 font-bold">
          <input type="checkbox" checked={p.has_final} onChange={(e) => setP({ has_final: e.target.checked })} />
          Final assessment
        </label>
        <p className="mb-3 mt-1 text-sm text-muted">{p.has_final ? "Unlocks when every lesson is done. Each attempt draws its questions at random from the bank below, spread across easy, medium and hard." : "Without one, learners get their certificate as soon as every lesson is done."}</p>
        {p.has_final && (
          <>
            <div className="mb-4 grid gap-3 sm:grid-cols-4">
              <div><label className="label">Pass mark (%)</label><input type="number" min={1} max={100} className="input" value={p.pass_pct} onChange={(e) => setP({ pass_pct: num(e.target.value, 1, 100) ?? 70 })} /></div>
              <div><label className="label">Questions per attempt</label><input type="number" min={1} max={200} className="input" value={p.exam_size} onChange={(e) => setP({ exam_size: num(e.target.value, 1, 200) ?? 20 })} /></div>
              <div><label className="label">Time limit (minutes)</label><input type="number" min={1} max={600} className="input" placeholder="None" value={p.time_limit_min ?? ""} onChange={(e) => setP({ time_limit_min: num(e.target.value, 1, 600) })} /></div>
              <div><label className="label">Attempts allowed</label><input type="number" min={1} max={50} className="input" placeholder="Unlimited" value={p.attempts_allowed ?? ""} onChange={(e) => setP({ attempts_allowed: num(e.target.value, 1, 50) })} /></div>
            </div>
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <h3 className="font-bold">Question bank</h3>
              <span className="chip">{d.bank.length} questions</span>
              <span className="text-xs text-faint">easy {counts.easy} · medium {counts.medium} · hard {counts.hard}</span>
              <div className="flex-1" />
              <label className="sr-only" htmlFor="aic">How many questions</label>
              <select id="aic" className="input !h-9 !w-auto" value={aiCount} onChange={(e) => setAiCount(Number(e.target.value))}>{[3, 5, 10, 15, 20, 30, 40].map((n) => <option key={n} value={n}>{n} questions</option>)}</select>
              <button className="btn" onClick={draftQuestions} disabled={aiBusy || !chosen.length || conn.data?.ai == null} title={conn.data?.ai == null ? "AI isn't connected on the server" : !chosen.length ? "Add courses first" : "Drafted from the courses in this path"}>
                {aiBusy ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}{aiBusy ? "Drafting…" : "Draft with AI"}
              </button>
            </div>
            {d.bank.length < p.exam_size && <p className="mb-2 text-sm text-warn">The bank needs at least {p.exam_size} questions (one attempt's worth). A bank several times bigger keeps attempts different.</p>}
            <QuestionList items={d.bank} onChange={(bank) => setD({ ...d, bank })} allowText={false} showDifficulty />
          </>
        )}
      </section>

      <section className="card mb-4 p-5">
        <h2 className="mb-1 font-bold">Who can take it</h2>
        <p className="mb-3 text-sm text-muted">{p.audience === "all" ? "Everyone in the academy sees this path once it is live." : "Only people enrolled here, or in a chosen region or team, see this path."}</p>
        <div className="mb-3 flex gap-4 text-sm">
          <label className="flex items-center gap-2"><input type="radio" checked={p.audience === "all"} onChange={() => setP({ audience: "all" })} />Open to everyone</label>
          <label className="flex items-center gap-2"><input type="radio" checked={p.audience === "selected"} onChange={() => setP({ audience: "selected" })} />By enrollment only</label>
        </div>
        {p.audience === "selected" && (
          <>
            <div className="mb-3 flex flex-wrap gap-1.5">
              {d.audience.length === 0 && <span className="text-sm text-muted">Nobody chosen yet.</span>}
              {d.audience.map((a) => (
                <span key={`${a.kind}:${a.value}`} className="chip-accent">
                  {a.kind === "user" ? personName(a.value) : `${a.kind === "region" ? "Region" : "Team"}: ${a.value}`}
                  <button aria-label="Remove" onClick={() => setD({ ...d, audience: d.audience.filter((x) => !(x.kind === a.kind && x.value === a.value)) })}><X size={12} /></button>
                </span>
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              <select className="input !w-auto" value={aud.kind} onChange={(e) => setAud({ kind: e.target.value as Audience["kind"], value: "" })}>
                <option value="user">Person</option><option value="region">Region</option><option value="team">Team</option>
              </select>
              {aud.kind === "user" ? (
                <select className="input !w-auto" value={aud.value} onChange={(e) => setAud({ ...aud, value: e.target.value })}>
                  <option value="">Choose…</option>
                  {(people.data ?? []).filter((x) => !d.audience.some((a) => a.kind === "user" && a.value === x.user_id)).map((x) => <option key={x.user_id} value={x.user_id}>{x.name} ({x.email})</option>)}
                </select>
              ) : (
                <input className="input !w-48" list={`aud-${aud.kind}`} placeholder={aud.kind === "region" ? "e.g. UK" : "e.g. Operations"} value={aud.value} onChange={(e) => setAud({ ...aud, value: e.target.value })} />
              )}
              <datalist id="aud-region">{regions.map((r) => <option key={r} value={r} />)}</datalist>
              <datalist id="aud-team">{teams.map((t) => <option key={t} value={t} />)}</datalist>
              <button className="btn" disabled={!aud.value.trim()} onClick={() => {
                const v = aud.value.trim();
                if (!d.audience.some((a) => a.kind === aud.kind && a.value.toLowerCase() === v.toLowerCase())) setD({ ...d, audience: [...d.audience, { path_id: p.id, kind: aud.kind, value: v }] });
                setAud({ ...aud, value: "" });
              }}><Plus size={14} />Add</button>
            </div>
            <p className="mt-2 text-xs text-faint">Regions and teams are set per person on the Learners page.</p>
          </>
        )}
      </section>

      <EnrollSection pathId={p.id} open={p.audience === "all"} live={p.status === "published"} dirty={dirty} onChanged={refreshAudience}
        audience={d.audience} people={people.data ?? []} learners={learners.data ?? []} />

      <button className="btn-ghost text-accent-soft" onClick={remove}><Trash2 size={14} />Delete learning path</button>
    </>
  );
}

type EnrollResult = { email: string; status: "enrolled" | "invited" | "already" | "error"; emailed?: boolean; link?: string; error?: string };
type PersonLite = { user_id: string; name: string; email: string };
type LearnerLite = { user_id: string; name: string; email: string; status: string; progress: number; last_active: string | null; invite_pending: boolean; how: string };

/**
 * Enroll by pasting emails, and the people enrolled (PRD 3, ST-7.6 to ST-7.8).
 * New people get an invitation and existing people a notification. Without
 * email set up, the invitation links are shown to copy.
 */
function EnrollSection({ pathId, open, live, dirty, onChanged, audience, people, learners }: {
  pathId: string; open: boolean; live: boolean; dirty: boolean; onChanged: () => Promise<void>;
  audience: Audience[]; people: PersonLite[]; learners: LearnerLite[];
}) {
  const { isAdmin } = useAuth();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [results, setResults] = useState<EnrollResult[] | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  const enroll = async () => {
    setBusy(true); setErr(null); setResults(null);
    try {
      const r = await callFn<{ results: EnrollResult[] }>("academy-invite", { action: "enroll", path_id: pathId, emails: text, send_email: true });
      setResults(r.results);
      if (r.results.some((x) => x.status !== "error")) setText(r.results.filter((x) => x.status === "error").map((x) => x.email).join("\n"));
      await onChanged();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    setBusy(false);
  };

  const removePerson = async (uid: string, name: string) => {
    if (!window.confirm(`Remove ${name} from this path? Their progress on the courses is kept, but the path no longer shows for them${open ? " unless it's open to everyone" : ""}.`)) return;
    setRemoving(uid);
    const { error } = await supabase.from("acad_path_audience").delete().eq("path_id", pathId).eq("kind", "user").eq("value", uid);
    setRemoving(null);
    if (error) { setErr(errText(error)); return; }
    await onChanged();
  };

  const copy = async (link: string) => {
    try { await navigator.clipboard.writeText(link); setCopied(link); setTimeout(() => setCopied(null), 2000); }
    catch { window.prompt("Copy this link:", link); }
  };

  const enrolled = audience.filter((a) => a.kind === "user");
  const who = (uid: string) => people.find((x) => x.user_id === uid);
  const row = (uid: string) => learners.find((x) => x.user_id === uid);
  const STATUS: Record<string, string> = { not_started: "Not started", in_progress: "In progress", completed: "Completed" };

  return (
    <section className="card mb-4 p-5">
      <h2 className="mb-1 flex items-center gap-2 font-bold"><Mail size={16} className="text-accent-soft" />Enroll people</h2>
      <p className="mb-3 text-sm text-muted">Paste email addresses, one per line or separated by commas. People already in the academy are enrolled and emailed; new people get an invitation{isAdmin ? "" : " (academy admins only)"}.</p>
      {dirty && <p className="mb-2 text-xs text-warn">You have unsaved changes above. They stay as they are; only the enrollments change.</p>}
      <textarea className="textarea num" rows={3} placeholder={"name@company.com\nanother@company.com"} value={text} onChange={(e) => setText(e.target.value)} aria-label="Email addresses" />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button className="btn-primary" onClick={enroll} disabled={busy || !text.trim()}>{busy ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />}{busy ? "Enrolling…" : "Enroll"}</button>
        {!live && <span className="text-xs text-faint">The path is a draft: enrolled people see it once you publish.</span>}
      </div>
      {err && <p role="alert" className="mt-2 text-sm text-accent-soft">{err}</p>}
      {results && (
        <ul className="mt-3 space-y-1.5" aria-live="polite">
          {results.map((r) => (
            <li key={r.email} className="rounded-lg border border-border px-3 py-2 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 truncate font-medium">{r.email}</span>
                <span className={r.status === "error" ? "chip-warn" : "chip-good"}>
                  {r.status === "enrolled" ? (r.emailed ? "Enrolled · notified" : "Enrolled") : r.status === "invited" ? (r.emailed ? "Invited · email sent" : "Invited") : r.status === "already" ? "Already enrolled" : "Not enrolled"}
                </span>
              </div>
              {r.error && <p className="mt-1 text-xs text-muted">{r.error}</p>}
              {r.link && !r.emailed && (
                <div className="mt-1.5 flex gap-2">
                  <input className="input !h-8 num text-xs" readOnly value={r.link} onFocus={(e) => e.currentTarget.select()} aria-label={`Invitation link for ${r.email}`} />
                  <button className="btn !h-8 shrink-0" onClick={() => void copy(r.link!)}>{copied === r.link ? <><Check size={13} />Copied</> : <><Copy size={13} />Copy link</>}</button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      <h3 className="mb-2 mt-5 font-bold">Enrolled {enrolled.length ? <span className="chip ml-1">{enrolled.length}</span> : null}</h3>
      {open && <p className="mb-2 text-sm text-muted">This path is open to everyone{live && learners.length ? `: ${learners.length} ${learners.length === 1 ? "person" : "people"} can take it` : ""}. People enrolled here also get it if you switch to enrollment only.</p>}
      {enrolled.length === 0 ? <p className="text-sm text-muted">Nobody enrolled by name yet.</p> : (
        <ul className="divide-y divide-border">
          {enrolled.map((a) => {
            const pe = who(a.value), lr = row(a.value);
            const name = pe?.name ?? lr?.name ?? "Someone";
            return (
              <li key={a.value} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                <div className="min-w-0 flex-1"><p className="truncate font-medium">{name}</p><p className="truncate text-xs text-faint">{pe?.email ?? lr?.email}{a.enrolled_at ? ` · enrolled ${fmtDate(a.enrolled_at)}` : ""}</p></div>
                {lr && <span className="text-xs text-faint">{STATUS[lr.status] ?? ""} · {lr.progress}%{lr.last_active ? ` · active ${ago(lr.last_active)}` : ""}</span>}
                {lr?.invite_pending && <span className="chip">Invite pending</span>}
                <button className="btn-ghost !h-8 text-accent-soft" onClick={() => removePerson(a.value, name)} disabled={removing === a.value} aria-label={`Remove ${name}`}><UserMinus size={14} />Remove</button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
