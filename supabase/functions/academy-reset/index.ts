// Supabase Edge Function: academy-reset  (self-contained. Paste as-is)
// POST { email } -> { ok: true }   always the same answer
//
// The Academy's Forgot password page (Abder's PRD 1, screen 2, 30 Nov 2026).
//
//  SI-2.2  The answer is identical whether or not the email has an account,
//          and takes about the same time, so the page can't be used to find
//          accounts.
//  SI-2.3  A reset link is sent ONLY to accounts that have already set a
//          password. Someone invited who never finished setting up gets
//          nothing; their admin sends a new invitation instead. Checked with
//          acad_reset_allowed (0112), which only this function may call.
//  SI-2.4  The link works once and expires after 2 hours: Supabase Auth's
//          email link expiry is set to 7200 seconds (Authentication, Email,
//          "Email OTP Expiration"), and Supabase marks a link used the moment
//          it is opened.
//  SI-2.5  A new request cancels any earlier unused link: Supabase keeps one
//          reset token per person and replaces it on every request.
//
// The email itself is Supabase's own reset email, sent through the project's
// SMTP (Resend, mail.madeea.io), so nothing new is configured for mail.
//
// Deploy with Verify JWT OFF: it is called by people who are signed out.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const URL = Deno.env.get("SUPABASE_URL")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ACADEMY_URL = (Deno.env.get("ACADEMY_URL") ?? "https://academy.madeea.io").replace(/\/$/, "");

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const ALLOWED_ORIGINS = new Set([
  "https://academy.madeea.io",
  ...(Deno.env.get("APP_ORIGINS") ?? "").split(",").map((o) => o.trim()).filter(Boolean),
]);
function withAllowedOrigin(req: Request, res: Response): Response {
  if (res.headers.get("Access-Control-Allow-Origin") !== "*") return res;
  const headers = new Headers(res.headers);
  const origin = req.headers.get("Origin") ?? "";
  if (ALLOWED_ORIGINS.has(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.append("Vary", "Origin");
  } else {
    headers.delete("Access-Control-Allow-Origin");
  }
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const MIN_MS = 1500; // every answer takes at least this long, sent or not
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

Deno.serve(async (req) => withAllowedOrigin(req, await handle(req)));

async function handle(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const started = Date.now();
  try {
    const body = (await req.json().catch(() => ({}))) as { email?: unknown };
    const email = String(body.email ?? "").trim().toLowerCase();
    if (EMAIL_RE.test(email) && email.length <= 254) {
      const admin = createClient(URL, SERVICE, { auth: { persistSession: false } });
      const { data: allowed } = await admin.rpc("acad_reset_allowed", { p_email: email });
      if (allowed === true) {
        const anon = createClient(URL, ANON, { auth: { persistSession: false } });
        await anon.auth.resetPasswordForEmail(email, { redirectTo: `${ACADEMY_URL}/reset` });
      }
    }
  } catch {
    // Same answer whatever went wrong.
  }
  const left = MIN_MS - (Date.now() - started);
  if (left > 0) await sleep(left);
  return json({ ok: true });
}
