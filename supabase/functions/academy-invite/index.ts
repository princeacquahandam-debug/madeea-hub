// Supabase Edge Function: academy-invite  (self-contained. Paste as-is)
//
// Academy invitations (Abder's PRD 1, screen 3 "Accept invitation", 30 Nov 2026):
//   POST { action: "create", email, full_name?, role?, send_email? }   (Academy admin, Bearer token)
//     -> { ok, link, emailed, email_error? }
//   POST { action: "check", token }                                     (anyone)
//     -> { ok: true, email, full_name } | { ok: false, reason: "expired" | "used" | "invalid" }
//   POST { action: "accept", token, full_name, password }               (anyone holding the link)
//   POST { action: "enroll", path_id, emails, send_email? }              (Academy admin or trainer; PRD 3 ST-7.6)
//   POST { action: "nudge", user_ids }                                   (Academy admin or trainer; PRD 3 ST-8.4)
//     -> { ok: true, token_hash }   the page signs in with verifyOtp(token_hash)
//
// ═══ WHY THE ACADEMY KEEPS ITS OWN LINK ═══════════════════════════════════
// PRD 1 says an invitation link works once and lasts 14 days (SI-3.3), and
// that a new invitation cancels the old link. Supabase's own email links
// expire with the project's OTP setting, which can't go past 24 hours and is
// set to 2 hours for password resets (SI-2.4). So the link here is the
// Academy's: 32 random bytes in acad_invites (0112), valid 14 days, marked used
// the moment it's accepted. Admins can read it in Studio to copy and send it
// another way when email isn't set up (SI-3.6).
//
// Email: sent through Resend (the same sending key the Hub's Supabase SMTP
// uses) when RESEND_API_KEY is set. Without it, nothing is emailed and Studio
// shows the link to copy, as PRD 1 describes.
//
// Security:
//  - Deploy with Verify JWT OFF (browser CORS preflight). "create" checks the
//    caller's own token: they must be an Academy admin.
//  - Creating a brand-new account also makes it an Executive OS team member
//    (the Academy is staff-only), so that needs an Executive OS Owner or Admin.
//    An Academy-only admin can invite existing team members only.
//  - People who already have a password are told to use Continue with Made/EA
//    instead, so an invitation can never overwrite a working password.
//  - check/accept need the token itself; it is 32 random bytes (256 bits).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const URL = Deno.env.get("SUPABASE_URL")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ACADEMY_URL = (Deno.env.get("ACADEMY_URL") ?? "https://academy.madeea.io").replace(/\/$/, "");
const RESEND_KEY = Deno.env.get("RESEND_API_KEY") ?? "";
const MAIL_FROM = Deno.env.get("ACADEMY_MAIL_FROM") ?? "MadeEA Academy <no-reply@mail.madeea.io>";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const ALLOWED_ORIGINS = new Set([
  "https://hub.madeea.io",
  "https://hub.madeeas.com",
  "https://madeea-hub.vercel.app",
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
const RANK: Record<string, number> = { owner: 40, admin: 30, manager: 20, employee: 10, ea: 10 };
const ROLES = new Set(["learner", "trainer", "admin"]);

function newToken(): string {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

async function sendInviteEmail(to: string, name: string, inviter: string, academy: string, link: string, pathTitle: string | null = null): Promise<string | null> {
  if (!RESEND_KEY) return "Email isn't set up yet (RESEND_API_KEY). Copy the link instead.";
  const hello = name ? `Hi ${esc(name.split(" ")[0])},` : "Hi,";
  const html = `<!doctype html><html><body style="margin:0;background:#F5F5F4;font-family:Figtree,Segoe UI,Arial,sans-serif;color:#1C1917">
<div style="max-width:520px;margin:0 auto;padding:32px 20px">
<div style="background:#ffffff;border:1px solid #E7E4E1;border-radius:12px;padding:28px">
<p style="margin:0 0 4px;font-size:12px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:#D4502A">${esc(academy)}</p>
<h1 style="margin:0 0 16px;font-size:22px">You're invited to the academy</h1>
<p style="margin:0 0 12px;line-height:1.6">${hello}</p>
<p style="margin:0 0 20px;line-height:1.6">${esc(inviter)} has invited you to ${esc(academy)}${pathTitle ? ` to take <b>${esc(pathTitle)}</b>` : ""}. Set your name and a password to start your learning paths. It takes less than a minute.</p>
<p style="margin:0 0 24px"><a href="${link}" style="display:inline-block;background:#D4502A;color:#ffffff;text-decoration:none;font-weight:700;padding:12px 20px;border-radius:8px">Accept invitation</a></p>
<p style="margin:0 0 6px;font-size:13px;color:#6B6560">The link works once and expires in 14 days. If the button doesn't work, copy this address into your browser:</p>
<p style="margin:0;font-size:13px;word-break:break-all;color:#6B6560">${link}</p>
</div>
<p style="margin:16px 0 0;font-size:12px;color:#6B6560;text-align:center">If you weren't expecting this, you can ignore this email.</p>
</div></body></html>`;
  const text = `${hello.replace(/&#39;/g, "'")}\n\n${inviter} has invited you to ${academy}. Set your name and a password to start your learning paths:\n\n${link}\n\nThe link works once and expires in 14 days.`;
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${RESEND_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: MAIL_FROM, to: [to], subject: `You're invited to ${academy}`, html, text }),
    });
    if (!r.ok) return `The email didn't send (${r.status}). Copy the link instead.`;
    return null;
  } catch {
    return "The email didn't send. Copy the link instead.";
  }
}

type Invite = {
  id: string; workspace_id: string; user_id: string | null; email: string; full_name: string | null; role: string;
  expires_at: string; used_at: string | null; revoked_at: string | null;
};

// deno-lint-ignore no-explicit-any
async function findInvite(admin: any, token: string) {
  if (!token || token.length < 30 || token.length > 100) return { inv: null, reason: "invalid" as const };
  const { data } = await admin.from("acad_invites")
    .select("id, workspace_id, user_id, email, full_name, role, expires_at, used_at, revoked_at")
    .eq("token", token).maybeSingle();
  const inv = data as Invite | null;
  if (!inv) return { inv: null, reason: "invalid" as const };
  if (inv.used_at) return { inv: null, reason: "used" as const };
  if (inv.revoked_at) return { inv: null, reason: "invalid" as const };
  if (new Date(inv.expires_at).getTime() < Date.now()) return { inv: null, reason: "expired" as const };
  return { inv, reason: null };
}


type Ctx = { ws: string; inviter: string; inviterName: string; myRank: number; academy: string };
type InviteResult = { userId: string; link: string; emailed: boolean; emailError: string | null } | { error: string; status: number };

// Creates (or replaces) an invitation for one person. Shared by "create" and "enroll".
// deno-lint-ignore no-explicit-any
async function createInvite(admin: any, ctx: Ctx, emailIn: string, nameIn: string, role: string, sendEmail: boolean, pathTitle: string | null): Promise<InviteResult> {
  const addr = emailIn.trim().toLowerCase();
  if (!EMAIL_RE.test(addr)) return { error: "Enter a valid email address.", status: 400 };
  const fullName = nameIn.trim().replace(/\s+/g, " ").slice(0, 80);
  if (!ROLES.has(role)) return { error: "Choose Learner, Trainer or Admin.", status: 400 };

  // Already using Executive OS with a password: no invitation needed.
  const { data: hasPw } = await admin.rpc("acad_reset_allowed", { p_email: addr });
  if (hasPw === true) {
    return { error: "This person already has an Executive OS account with a password. They can open the academy with Continue with Made/EA, no invitation needed.", status: 409 };
  }
  const { data: targetId, error: lookupErr } = await admin.rpc("auth_user_id_by_email", { addr });
  if (lookupErr) return { error: lookupErr.message, status: 500 };
  let userId = targetId as string | null;
  const notAllowed = { error: "Only an Executive OS Owner or Admin can add someone new. Ask them, or add the person in Executive OS first.", status: 403 };

  if (userId) {
    const { data: seat } = await admin.from("memberships").select("user_id").eq("workspace_id", ctx.ws).eq("user_id", userId).maybeSingle();
    if (!seat) {
      if (ctx.myRank < RANK.admin) return notAllowed;
      const { error: seatErr } = await admin.from("memberships").insert({ workspace_id: ctx.ws, user_id: userId, role: "ea" });
      if (seatErr) return { error: /client/i.test(seatErr.message) ? "That address belongs to a client portal account, which can't join the academy." : seatErr.message, status: 400 };
    }
  } else {
    if (ctx.myRank < RANK.admin) return notAllowed;
    // Same path as invite-member: the invites row decides the seat (handle_new_user), then the account.
    const { error: invErr } = await admin.from("invites").upsert({
      email: addr, workspace_id: ctx.ws, role: "ea", invited_by: ctx.inviter,
      created_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 14 * 86400000).toISOString(),
      accepted_at: null,
    }, { onConflict: "email" });
    if (invErr) return { error: invErr.message, status: 400 };
    const { data: created, error: cErr } = await admin.auth.admin.createUser({
      email: addr, email_confirm: true, ...(fullName ? { user_metadata: { full_name: fullName } } : {}),
    });
    if (cErr || !created?.user?.id) {
      await admin.from("invites").delete().eq("email", addr).is("accepted_at", null);
      return { error: cErr?.message ?? "Couldn't create the account.", status: 400 };
    }
    userId = created.user.id;
  }

  // Academy role: learners follow the Executive OS mapping; others are set here.
  if (role !== "learner") {
    await admin.from("acad_members").upsert({ workspace_id: ctx.ws, user_id: userId, role, updated_at: new Date().toISOString() }, { onConflict: "workspace_id,user_id" });
  }

  // A new invitation cancels any earlier unused one for the same person.
  await admin.from("acad_invites").update({ revoked_at: new Date().toISOString() })
    .eq("workspace_id", ctx.ws).eq("email", addr).is("used_at", null).is("revoked_at", null);

  const token = newToken();
  const { data: row, error: insErr } = await admin.from("acad_invites").insert({
    workspace_id: ctx.ws, user_id: userId, email: addr, full_name: fullName || null, role, token, created_by: ctx.inviter,
  }).select("id").single();
  if (insErr || !row) return { error: insErr?.message ?? "Couldn't save the invitation.", status: 500 };

  const link = `${ACADEMY_URL}/invite/${token}`;
  let emailError: string | null = null;
  let emailed = false;
  if (sendEmail) {
    emailError = await sendInviteEmail(addr, fullName, ctx.inviterName, ctx.academy, link, pathTitle);
    emailed = !emailError;
    if (emailed) await admin.from("acad_invites").update({ emailed_at: new Date().toISOString() }).eq("id", row.id);
  }
  return { userId: userId!, link, emailed, emailError };
}

function shell(academy: string, title: string, inner: string) {
  return `<!doctype html><html><body style="margin:0;background:#F5F5F4;font-family:Figtree,Segoe UI,Arial,sans-serif;color:#1C1917">
<div style="max-width:520px;margin:0 auto;padding:32px 20px">
<div style="background:#ffffff;border:1px solid #E7E4E1;border-radius:12px;padding:28px">
<p style="margin:0 0 4px;font-size:12px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:#D4502A">${esc(academy)}</p>
<h1 style="margin:0 0 16px;font-size:22px">${esc(title)}</h1>
${inner}
</div></div></body></html>`;
}
const button = (href: string, label: string) =>
  `<p style="margin:0 0 24px"><a href="${href}" style="display:inline-block;background:#D4502A;color:#ffffff;text-decoration:none;font-weight:700;padding:12px 20px;border-radius:8px">${esc(label)}</a></p>`;

async function resend(to: string, subject: string, html: string, text: string): Promise<string | null> {
  if (!RESEND_KEY) return "Email isn't set up yet (RESEND_API_KEY).";
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${RESEND_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: MAIL_FROM, to: [to], subject, html, text }),
    });
    return r.ok ? null : `The email didn't send (${r.status}).`;
  } catch {
    return "The email didn't send.";
  }
}

async function sendEnrollEmail(to: string, academy: string, inviter: string, path: string, link: string) {
  const html = shell(academy, "You have a new learning path", `<p style="margin:0 0 20px;line-height:1.6">${esc(inviter)} has enrolled you in <b>${esc(path)}</b>. Open it from the academy to start, or from Executive OS with Learn &gt; MadeEA Academy.</p>${button(link, "Open the learning path")}<p style="margin:0;font-size:13px;color:#6B6560;word-break:break-all">${link}</p>`);
  return resend(to, `New learning path: ${path}`, html, `${inviter} has enrolled you in ${path}.\n\nOpen it here: ${link}`);
}

async function sendNudgeEmail(to: string, name: string, academy: string, inviter: string, link: string) {
  const hello = name ? `Hi ${esc(name.split(" ")[0])},` : "Hi,";
  const html = shell(academy, "Your learning is waiting", `<p style="margin:0 0 12px;line-height:1.6">${hello}</p><p style="margin:0 0 20px;line-height:1.6">A quick reminder from ${esc(inviter)}: you have training waiting in ${esc(academy)}. Pick up exactly where you left off; most lessons take about ten minutes.</p>${button(link, "Continue learning")}`);
  return resend(to, `A reminder from ${academy}`, html, `${hello.replace(/&#39;/g, "'")}\n\nA quick reminder from ${inviter}: you have training waiting in ${academy}.\n\n${link}`);
}

Deno.serve(async (req) => withAllowedOrigin(req, await handle(req)));

async function handle(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action ?? "");
    const admin = createClient(URL, SERVICE, { auth: { persistSession: false } });

    // ── check: is this link still good? (the page asks before showing the form)
    if (action === "check") {
      const { inv, reason } = await findInvite(admin, String(body.token ?? ""));
      if (!inv) return json({ ok: false, reason });
      return json({ ok: true, email: inv.email, full_name: inv.full_name ?? "" });
    }

    // ── accept: set name and password, then sign in
    if (action === "accept") {
      const token = String(body.token ?? "");
      const pw = String(body.password ?? "");
      const name = String(body.full_name ?? "").trim().replace(/\s+/g, " ").slice(0, 80);
      if (pw.length < 8) return json({ ok: false, error: "Use at least 8 characters." }, 400);
      if (pw.length > 72) return json({ ok: false, error: "That password is too long. 72 characters at most." }, 400);
      if (!name) return json({ ok: false, error: "Add your full name. It goes on your certificates." }, 400);

      const { inv, reason } = await findInvite(admin, token);
      if (!inv || !inv.user_id) return json({ ok: false, reason: reason ?? "invalid" });

      // Single use: claim the link first, so two tabs can't both use it.
      const { data: claimed } = await admin.from("acad_invites")
        .update({ used_at: new Date().toISOString() })
        .eq("id", inv.id).is("used_at", null).is("revoked_at", null)
        .select("id");
      if (!claimed || claimed.length === 0) return json({ ok: false, reason: "used" });

      const { error: pwErr } = await admin.auth.admin.updateUserById(inv.user_id, {
        password: pw, email_confirm: true, user_metadata: { full_name: name },
      });
      if (pwErr) {
        await admin.from("acad_invites").update({ used_at: null }).eq("id", inv.id);
        return json({ ok: false, error: /weak|pwned|easy/i.test(pwErr.message) ? "Choose a stronger password." : pwErr.message }, 400);
      }
      const initials = name.split(" ").slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("");
      await admin.from("profiles").update({ full_name: name, initials }).eq("id", inv.user_id);

      const { data: link, error: linkErr } = await admin.auth.admin.generateLink({ type: "magiclink", email: inv.email });
      if (linkErr || !link?.properties?.hashed_token) {
        // The password is set; they can still sign in with it.
        return json({ ok: true, token_hash: null });
      }
      return json({ ok: true, token_hash: link.properties.hashed_token });
    }

    // Everything below needs a signed-in Academy admin or trainer.
    const auth = req.headers.get("Authorization") ?? "";
    if (!auth.startsWith("Bearer ")) return json({ error: "Sign in first." }, 401);
    const asUser = createClient(URL, ANON, { global: { headers: { Authorization: auth } } });
    const { data: u } = await asUser.auth.getUser();
    if (!u?.user) return json({ error: "Sign in first." }, 401);
    const { data: meRow } = await asUser.rpc("acad_me");
    const me = meRow as { role?: string; workspace_id: string; name?: string } | null;
    if (!me || (me.role !== "admin" && me.role !== "trainer")) return json({ error: "Only academy admins and trainers can do this." }, 403);
    const ws = me.workspace_id;
    const inviterName = String(me.name ?? "").trim() || "Your academy admin";
    const { data: mine } = await admin.from("memberships").select("role").eq("workspace_id", ws).eq("user_id", u.user.id).maybeSingle();
    const myRank = RANK[String(mine?.role ?? "")] ?? 0;
    const { data: st } = await admin.from("acad_settings").select("academy_name").eq("workspace_id", ws).maybeSingle();
    const academy = st?.academy_name ?? "MadeEA Academy";
    const ctx: Ctx = { ws, inviter: u.user.id, inviterName, myRank, academy };

    // ── create: an Academy admin invites someone (also "Resend": a new link cancels the old one)
    if (action === "create") {
      if (me.role !== "admin") return json({ error: "Only academy admins can invite people." }, 403);
      const r = await createInvite(admin, ctx, String(body.email ?? ""), String(body.full_name ?? ""), String(body.role ?? "learner"), body.send_email !== false, null);
      if ("error" in r) return json({ error: r.error }, r.status);
      return json({ ok: true, link: r.link, emailed: r.emailed, ...(r.emailError ? { email_error: r.emailError } : {}) });
    }

    // ── enroll: paste emails onto a learning path (PRD 3, ST-7.6 / ST-7.7)
    //   POST { action: "enroll", path_id, emails: string[] | string, send_email? }
    //   -> { ok, results: [{ email, status: "enrolled"|"invited"|"already"|"error", emailed?, link?, error? }] }
    // People already in Executive OS are enrolled and get a notification email.
    // New people get an invitation (Academy admins only) and are enrolled at once,
    // so the path is waiting for them when they accept.
    if (action === "enroll") {
      const pathId = String(body.path_id ?? "");
      const { data: path } = await admin.from("acad_paths").select("id, title, workspace_id, status").eq("id", pathId).maybeSingle();
      if (!path || path.workspace_id !== ws) return json({ error: "Learning path not found." }, 404);
      const raw = Array.isArray(body.emails) ? body.emails.join("\n") : String(body.emails ?? "");
      const emails = [...new Set(raw.split(/[\s,;]+/).map((e) => e.trim().toLowerCase().replace(/^<|>$/g, "")).filter(Boolean))];
      if (!emails.length) return json({ error: "Paste at least one email address." }, 400);
      if (emails.length > 200) return json({ error: "Up to 200 addresses at a time." }, 400);
      const sendEmail = body.send_email !== false;
      const link = `${ACADEMY_URL}/paths/${path.id}`;
      const results: Record<string, unknown>[] = [];
      for (const addr of emails) {
        if (!EMAIL_RE.test(addr)) { results.push({ email: addr, status: "error", error: "Not a valid email address." }); continue; }
        const { data: uid } = await admin.rpc("auth_user_id_by_email", { addr });
        let userId = uid as string | null;
        let seat = false;
        if (userId) {
          const { data: m } = await admin.from("memberships").select("user_id").eq("workspace_id", ws).eq("user_id", userId).maybeSingle();
          seat = !!m;
        }
        if (userId && seat) {
          const { data: had } = await admin.from("acad_path_audience").select("path_id").eq("path_id", path.id).eq("kind", "user").eq("value", userId).maybeSingle();
          if (!had) await admin.from("acad_path_audience").insert({ path_id: path.id, kind: "user", value: userId });
          let emailError: string | null = null;
          if (sendEmail && !had) emailError = await sendEnrollEmail(addr, academy, inviterName, path.title, link);
          results.push({ email: addr, status: had ? "already" : "enrolled", emailed: sendEmail && !had && !emailError, ...(emailError && !had ? { error: emailError } : {}) });
          continue;
        }
        if (me.role !== "admin") { results.push({ email: addr, status: "error", error: "Not in the academy yet. Only an academy admin can invite new people." }); continue; }
        const r = await createInvite(admin, ctx, addr, "", "learner", sendEmail, path.title);
        if ("error" in r) { results.push({ email: addr, status: "error", error: r.error }); continue; }
        userId = r.userId;
        await admin.from("acad_path_audience").upsert({ path_id: path.id, kind: "user", value: userId }, { onConflict: "path_id,kind,value", ignoreDuplicates: true });
        results.push({ email: addr, status: "invited", emailed: r.emailed, link: r.link, ...(r.emailError ? { error: r.emailError } : {}) });
      }
      // An open-to-everyone path stays open; a draft or "by enrollment" path gets the people listed.
      if (path.status === "published") {
        await admin.from("acad_paths").update({ updated_at: new Date().toISOString() }).eq("id", path.id);
      }
      return json({ ok: true, results, email_ready: !!RESEND_KEY });
    }

    // ── nudge: remind stalled learners by email (PRD 3, ST-8.4)
    //   POST { action: "nudge", user_ids: string[] }  -> { ok, sent, failed: [{ user_id, error }] }
    if (action === "nudge") {
      const ids = (Array.isArray(body.user_ids) ? body.user_ids : []).map(String).slice(0, 200);
      if (!ids.length) return json({ error: "Choose at least one person." }, 400);
      if (!RESEND_KEY) return json({ error: "Email isn't set up yet (RESEND_API_KEY).", email_ready: false }, 503);
      const { data: seats } = await admin.from("memberships").select("user_id").eq("workspace_id", ws).in("user_id", ids);
      const inWs = new Set((seats ?? []).map((s: { user_id: string }) => s.user_id));
      let sent = 0;
      const failed: { user_id: string; error: string }[] = [];
      for (const id of ids) {
        if (!inWs.has(id)) { failed.push({ user_id: id, error: "Not in this workspace." }); continue; }
        const { data: who } = await admin.auth.admin.getUserById(id);
        const email = who?.user?.email;
        if (!email) { failed.push({ user_id: id, error: "No email address." }); continue; }
        const { data: prof } = await admin.from("profiles").select("full_name").eq("id", id).maybeSingle();
        const e = await sendNudgeEmail(email, String(prof?.full_name ?? ""), academy, inviterName, ACADEMY_URL);
        if (e) failed.push({ user_id: id, error: e }); else sent++;
      }
      return json({ ok: true, sent, failed });
    }

    return json({ error: "Unknown action." }, 400);
  } catch (e) {
    return json({ error: String(e instanceof Error ? e.message : e) }, 500);
  }
}
