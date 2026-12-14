// Supabase Edge Function: academy-ai  (self-contained. Paste as-is)
//
// Create with AI for Academy Studio (Abder's PRD 3, screen 3 and ST-7.5; 11 Dec 2026).
//   POST { action: "status" }                                  -> { ok, ai: "claude"|"deepseek"|"openai"|null, email: boolean }
//   POST { action: "outline", topic, audience, level, modules, lessons, notes?, sources? }
//        -> { ok, outline: { title, description, objectives[], modules: [{ title, summary, lessons: [title] }] } }
//   POST { action: "module", course: { title, audience, level, description }, module: { title, summary, lessons[] },
//          position, total, notes?, sources? }
//        -> { ok, module: { lessons: [{ title, minutes, markdown }], flashcards: [{ front, back }],
//                           questions: [{ prompt, choices[4], correct_index, explanation }] (5) } }
//   POST { action: "questions", path_id, count (3..40) }
//        -> { ok, questions: [{ prompt, choices[4], correct_index, explanation, difficulty }] }
//
// One module per request (ST-3.4), so no single call runs long. The function
// only writes text back; Studio saves it as the signed-in admin, so the usual
// row-level security still decides what they can change.
//
// Provider (ST-3.6): Anthropic Claude when ANTHROPIC_API_KEY is set, else
// DeepSeek when DEEPSEEK_API_KEY is set, else the OpenAI key Executive OS
// already uses. With none, "status" says so and Studio shows a notice.
//
// Security: deploy with Verify JWT OFF (browser CORS preflight). Every action
// checks the caller's own token: Academy trainers and admins only.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import Anthropic from "npm:@anthropic-ai/sdk@1.19.0";

const URL = Deno.env.get("SUPABASE_URL")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
const ANTHROPIC_KEY = Deno.env.get("ANTHROPIC_API_KEY") ?? "";
const DEEPSEEK_KEY = Deno.env.get("DEEPSEEK_API_KEY") ?? "";
const OPENAI_KEY = Deno.env.get("OPENAI_API_KEY") ?? "";
const RESEND_KEY = Deno.env.get("RESEND_API_KEY") ?? "";
const PROVIDER = ANTHROPIC_KEY ? "claude" : DEEPSEEK_KEY ? "deepseek" : OPENAI_KEY ? "openai" : null;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const ALLOWED_ORIGINS = new Set([
  "https://academy.madeea.io",
  "https://hub.madeea.io",
  ...(Deno.env.get("APP_ORIGINS") ?? "").split(",").map((o) => o.trim()).filter(Boolean),
]);
function withAllowedOrigin(req: Request, res: Response): Response {
  const headers = new Headers(res.headers);
  const origin = req.headers.get("Origin") ?? "";
  if (ALLOWED_ORIGINS.has(origin)) { headers.set("Access-Control-Allow-Origin", origin); headers.append("Vary", "Origin"); }
  else headers.delete("Access-Control-Allow-Origin");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

const MAX_SOURCES = 120_000;
const clip = (s: unknown, n: number) => String(s ?? "").trim().slice(0, n);
const LEVELS = new Set(["beginner", "intermediate", "advanced"]);

// ── the model call ─────────────────────────────────────────────────────────
let anthropic: Anthropic | null = null;

async function ask(system: string, user: string, maxTokens: number): Promise<unknown> {
  let text = "";
  if (PROVIDER === "claude") {
    anthropic ??= new Anthropic({ apiKey: ANTHROPIC_KEY });
    const msg = await anthropic.beta.messages.stream({
      model: "claude-opus-5-5",
      max_tokens: maxTokens,
      output_config: { effort: "medium" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system,
      messages: [{ role: "user", content: user }],
    } as never).finalMessage();
    if (msg.stop_reason === "refusal") throw new Error("The AI declined to write this. Try rewording the topic.");
    if (msg.stop_reason === "max_tokens") throw new Error("The AI ran out of room. Try fewer lessons per module.");
    text = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("");
  } else if (PROVIDER) {
    const deep = PROVIDER === "deepseek";
    const res = await fetch(deep ? "https://api.deepseek.com/chat/completions" : "https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${deep ? DEEPSEEK_KEY : OPENAI_KEY}` },
      body: JSON.stringify({
        model: deep ? "deepseek-chat" : "gpt-4.1-mini",
        max_tokens: Math.min(maxTokens, deep ? 8000 : 16000),
        temperature: 0.5,
        response_format: { type: "json_object" },
        messages: [{ role: "system", content: system }, { role: "user", content: user }],
      }),
    });
    if (!res.ok) throw new Error(`The AI service answered ${res.status}. Try again in a minute.`);
    const data = await res.json();
    if (data?.choices?.[0]?.finish_reason === "length") throw new Error("The AI ran out of room. Try fewer lessons per module.");
    text = String(data?.choices?.[0]?.message?.content ?? "");
  } else {
    throw new Error("No AI key is set on the server.");
  }
  const start = text.indexOf("{"), end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("The AI's answer couldn't be read. Try again.");
  try { return JSON.parse(text.slice(start, end + 1)); }
  catch { throw new Error("The AI's answer couldn't be read. Try again."); }
}

// ── shaping what comes back ────────────────────────────────────────────────
type Q = { prompt: string; choices: string[]; correct_index: number; explanation: string; difficulty?: string };
function cleanQuestions(raw: unknown, withDifficulty = false): Q[] {
  const list = Array.isArray(raw) ? raw : [];
  const out: Q[] = [];
  for (const r of list as Record<string, unknown>[]) {
    const choices = (Array.isArray(r?.choices) ? r.choices : []).map((c) => clip(c, 300)).filter(Boolean).slice(0, 6);
    const ci = Number(r?.correct_index);
    const prompt = clip(r?.prompt, 600);
    if (!prompt || choices.length < 2 || !Number.isInteger(ci) || ci < 0 || ci >= choices.length) continue;
    const q: Q = { prompt, choices, correct_index: ci, explanation: clip(r?.explanation, 800) };
    if (withDifficulty) q.difficulty = ["easy", "medium", "hard"].includes(String(r?.difficulty)) ? String(r.difficulty) : "medium";
    out.push(q);
  }
  return out;
}

const STYLE = `Write in plain, warm British English for busy working adults. Short sentences. No jargon without a one-line explanation.
Lesson bodies are simple Markdown: ## headings, short paragraphs, bullet lists, **bold** for key terms, and a short "Example" section with a realistic workplace scene. No HTML, no tables, no images, no links unless they are in the source documents.
Only state facts you are confident are true, or that come from the source documents when they are given. Never invent company policies, laws, figures or names.
Reply with one JSON object only, no other text.`;

function sourceBlock(sources: string) {
  return sources ? `\n\nSource documents (the course must be based on these; quote their facts, policies and terms):\n<<<\n${sources}\n>>>` : "";
}

// ── handler ────────────────────────────────────────────────────────────────
Deno.serve(async (req) => withAllowedOrigin(req, await handle(req)));

async function handle(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    const auth = req.headers.get("Authorization") ?? "";
    if (!auth.startsWith("Bearer ")) return json({ error: "Sign in first." }, 401);
    const asUser = createClient(URL, ANON, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
    const { data: me } = await asUser.rpc("acad_me");
    const role = (me as { role?: string } | null)?.role;
    if (role !== "admin" && role !== "trainer") return json({ error: "Only academy admins and trainers can use this." }, 403);

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action ?? "");

    if (action === "status") return json({ ok: true, ai: PROVIDER, email: !!RESEND_KEY });
    if (!PROVIDER) return json({ error: "AI generation needs ANTHROPIC_API_KEY, DEEPSEEK_API_KEY or OPENAI_API_KEY on the server. Build the course by hand meanwhile." }, 503);

    const sources = String(body.sources ?? "");
    if (sources.length > MAX_SOURCES) return json({ error: `The documents hold too much text (${sources.length.toLocaleString()} characters; up to ${MAX_SOURCES.toLocaleString()}). Upload fewer or shorter files.` }, 400);
    const notes = clip(body.notes, 2000);

    // ── 1. outline (ST-3.3)
    if (action === "outline") {
      const topic = clip(body.topic, 300);
      if (!topic && !sources) return json({ error: "Give a topic or upload documents first." }, 400);
      const level = LEVELS.has(String(body.level)) ? String(body.level) : "beginner";
      const nMods = Math.min(10, Math.max(1, Number(body.modules) || 4));
      const nLessons = Math.min(8, Math.max(1, Number(body.lessons) || 3));
      const system = `You design short workplace training courses for MadeEA Academy, the training academy of an executive assistant agency.
${STYLE}`;
      const user = `Plan a ${level} course.
Topic: ${topic || "take it from the source documents"}
Audience: ${clip(body.audience, 200) || "new team members"}
Modules: exactly ${nMods}. Lessons per module: exactly ${nLessons}.${notes ? `\nExtra instructions from the admin: ${notes}` : ""}${sourceBlock(sources)}

Return JSON: {"title": "course title, under 70 characters", "description": "2 sentences on what the learner will be able to do", "objectives": ["3 to 5 learning objectives, each starting with a verb"], "modules": [{"title": "module title", "summary": "1 sentence", "lessons": ["lesson title", ...]}]}`;
      const o = (await ask(system, user, 6000)) as Record<string, unknown>;
      const modules = (Array.isArray(o?.modules) ? o.modules : []).slice(0, nMods).map((m: Record<string, unknown>, i: number) => ({
        title: clip(m?.title, 140) || `Module ${i + 1}`,
        summary: clip(m?.summary, 400),
        lessons: (Array.isArray(m?.lessons) ? m.lessons : []).map((l) => clip(typeof l === "object" && l ? (l as { title?: string }).title : l, 140)).filter(Boolean).slice(0, nLessons),
      })).filter((m) => m.lessons.length);
      if (!modules.length) return json({ error: "The AI didn't return an outline. Try again." }, 502);
      return json({ ok: true, outline: {
        title: clip(o?.title, 160) || topic.slice(0, 160),
        description: clip(o?.description, 800),
        objectives: (Array.isArray(o?.objectives) ? o.objectives : []).map((x) => clip(x, 200)).filter(Boolean).slice(0, 8),
        modules,
      } });
    }

    // ── 2. one module: lessons, flashcards and a 5-question check (ST-3.4)
    if (action === "module") {
      const c = (body.course ?? {}) as Record<string, unknown>;
      const m = (body.module ?? {}) as Record<string, unknown>;
      const lessons = (Array.isArray(m.lessons) ? m.lessons : []).map((l) => clip(l, 140)).filter(Boolean).slice(0, 8);
      if (!clip(m.title, 140) || !lessons.length) return json({ error: "The module needs a title and at least one lesson." }, 400);
      const system = `You write one module of a workplace training course for MadeEA Academy, the training academy of an executive assistant agency.
${STYLE}`;
      const user = `Course: ${clip(c.title, 160)} (${LEVELS.has(String(c.level)) ? c.level : "beginner"} level)
Audience: ${clip(c.audience, 200) || "new team members"}
Course description: ${clip(c.description, 800)}
This is module ${Number(body.position) || 1} of ${Number(body.total) || 1}: "${clip(m.title, 140)}". ${clip(m.summary, 400)}
Write these lessons, in this order: ${lessons.map((l, i) => `${i + 1}. ${l}`).join("; ")}.${notes ? `\nExtra instructions from the admin: ${notes}` : ""}${sourceBlock(sources)}

Each lesson: 250 to 450 words of Markdown, ending with a short "Example" section.
Then 4 to 8 flashcards (a term or question on the front, a one or two sentence answer on the back).
Then exactly 5 multiple-choice knowledge-check questions on this module only, each with 4 answers, one correct, and a one-sentence explanation of why it is right. Vary where the correct answer sits.

Return JSON: {"lessons": [{"title": "...", "minutes": 5 to 15, "markdown": "..."}], "flashcards": [{"front": "...", "back": "..."}], "questions": [{"prompt": "...", "choices": ["...","...","...","..."], "correct_index": 0, "explanation": "..."}]}`;
      const r = (await ask(system, user, 16000)) as Record<string, unknown>;
      const outLessons = (Array.isArray(r?.lessons) ? r.lessons : []).map((l: Record<string, unknown>, i: number) => ({
        title: clip(l?.title, 140) || lessons[i] || `Lesson ${i + 1}`,
        minutes: Math.min(60, Math.max(3, Math.round(Number(l?.minutes) || 10))),
        markdown: String(l?.markdown ?? "").trim().slice(0, 20000),
      })).filter((l) => l.markdown);
      const cards = (Array.isArray(r?.flashcards) ? r.flashcards : []).map((f: Record<string, unknown>) => ({ front: clip(f?.front, 300), back: clip(f?.back, 600) }))
        .filter((f) => f.front && f.back).slice(0, 12);
      const qs = cleanQuestions(r?.questions).slice(0, 5);
      if (!outLessons.length) return json({ error: "The AI didn't return any lessons for this module. Try again." }, 502);
      return json({ ok: true, module: { lessons: outLessons, flashcards: cards, questions: qs } });
    }

    // ── 3. final assessment questions from the path's courses (ST-7.5)
    if (action === "questions") {
      const pathId = String(body.path_id ?? "");
      const count = Math.min(40, Math.max(3, Math.round(Number(body.count) || 10)));
      const { data: pcs } = await asUser.from("acad_path_courses").select("course_id, position").eq("path_id", pathId).order("position");
      const ids = (pcs ?? []).map((x: { course_id: string }) => x.course_id);
      if (!ids.length) return json({ error: "Add courses to the path first: the questions are drawn from them." }, 400);
      const { data: courses } = await asUser.from("acad_courses").select("id, title").in("id", ids);
      const { data: mods } = await asUser.from("acad_modules").select("id, course_id, title, position").in("course_id", ids).order("position");
      const mids = (mods ?? []).map((m: { id: string }) => m.id);
      const { data: les } = mids.length ? await asUser.from("acad_lessons").select("module_id, title, blocks, position").in("module_id", mids).order("position") : { data: [] };
      const { data: cards } = mids.length ? await asUser.from("acad_flashcards").select("module_id, front, back").in("module_id", mids) : { data: [] };
      let digest = "";
      for (const cid of ids) {
        const course = (courses ?? []).find((c: { id: string }) => c.id === cid);
        digest += `\n# Course: ${course?.title ?? ""}\n`;
        for (const m of (mods ?? []).filter((x: { course_id: string }) => x.course_id === cid)) {
          digest += `\n## Module: ${m.title}\n`;
          for (const l of (les ?? []).filter((x: { module_id: string }) => x.module_id === m.id)) {
            const text = ((l.blocks ?? []) as { type: string; md?: string }[]).filter((b) => b.type === "text").map((b) => b.md ?? "").join("\n");
            digest += `\n### ${l.title}\n${text.slice(0, 4000)}\n`;
          }
          for (const f of (cards ?? []).filter((x: { module_id: string }) => x.module_id === m.id)) digest += `- ${f.front}: ${f.back}\n`;
        }
      }
      if (digest.length > MAX_SOURCES) {
        return json({ error: `These courses hold too much text for one request (${digest.length.toLocaleString()} characters; up to ${MAX_SOURCES.toLocaleString()}). Write some questions by hand, or draft them per course.` }, 400);
      }
      const system = `You write final assessment questions for a learning path at MadeEA Academy, the training academy of an executive assistant agency.
Only ask about what the course content below actually teaches. Plain British English. Reply with one JSON object only, no other text.`;
      const user = `Write exactly ${count} multiple-choice questions covering every course in a balanced way, roughly a third easy, a third medium and a third hard (hard ones test applying the knowledge to a realistic workplace situation). Each has 4 answers, one correct, and a one-sentence explanation. Vary where the correct answer sits. Avoid "all of the above".

Course content:
<<<
${digest}
>>>

Return JSON: {"questions": [{"prompt": "...", "choices": ["...","...","...","..."], "correct_index": 0, "explanation": "...", "difficulty": "easy|medium|hard"}]}`;
      const r = (await ask(system, user, 16000)) as Record<string, unknown>;
      const qs = cleanQuestions(r?.questions, true).slice(0, count);
      if (!qs.length) return json({ error: "The AI didn't return any questions. Try again." }, 502);
      return json({ ok: true, questions: qs });
    }

    return json({ error: "Unknown action." }, 400);
  } catch (e) {
    return json({ error: String(e instanceof Error ? e.message : e) }, 500);
  }
}
