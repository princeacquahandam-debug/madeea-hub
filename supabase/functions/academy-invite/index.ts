// Supabase Edge Function: academy-invite  (self-contained. Paste as-is)
//
// Academy invitations (Abder's PRD 1, screen 3 "Accept invitation", 30 Nov 2026):
//   POST { action: "create", email, full_name?, role?, send_email? }   (Academy admin, Bearer token)
//     -> { ok, link, emailed, email_error? }
//   POST { action: "check", token }                                     (anyone)
//     -> { ok: true, email, full_name } | { ok: false, reason: "expired" | "used" | "invalid" }
//   POST { action: "accept", token, full_name, password }               (anyone holding the link)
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

async function sendInviteEmail(to: string, name: string, inviter: string, academy: string, link: string): Promise<string | null> {
  if (!RESEND_KEY) return "Email isn't set up yet (RESEND_API_KEY). Copy the link instead.";
  const hello = name ? `Hi ${esc(name.split(" ")[0])},` : "Hi,";
  const html = `<!doctype html><html><body style="margin:0;background:#F5F5F4;font-family:Figtree,Segoe UI,Arial,sans-serif;color:#1C1917">
<div style="max-width:520px;margin:0 auto;padding:32px 20px">
<div style="background:#ffffff;border:1px solid #E7E4E1;border-radius:12px;padding:28px">
<p style="margin:0 0 4px;font-size:12px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:#D4502A">${esc(academy)}</p>
<h1 style="margin:0 0 16px;font-size:22px">You're invited to the academy</h1>
<p style="margin:0 0 12px;line-height:1.6">${hello}</p>
<p style="margin:0 0 20px;line-height:1.6">${esc(inviter)} has invited you to ${esc(academy)}. Set your name and a password to start your learning paths. It takes less than a minute.</p>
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

    // ── create: an Academy admin invites someone
    if (action === "create") {
      const auth = req.headers.get("Authorization") ?? "";
      if (!auth.startsWith("Bearer ")) return json({ error: "Sign in first." }, 401);
      const asUser = createClient(URL, ANON, { global: { headers: { Authorization: auth } } });
      const { data: u } = await asUser.auth.getUser();
      if (!u?.user) return json({ error: "Sign in first." }, 401);
      const { data: me } = await asUser.rpc("acad_me");
      if ((me as { role?: string } | null)?.role !== "admin") return json({ error: "Only academy admins can invite people." }, 403);
      const ws = (me as { workspace_id: string }).workspace_id;
      const inviterName = String((me as { name?: string }).name ?? "").trim() || "Your academy admin";

      const { data: mine } = await admin.from("memberships").select("role").eq("workspace_id", ws).eq("user_id", u.user.id).maybeSingle();
      const myRank = RANK[String(mine?.role ?? "")] ?? 0;

      const addr = String(body.email ?? "").trim().toLowerCase();
      if (!EMAIL_RE.test(addr)) return json({ error: "Enter a valid email address." }, 400);
      const fullName = String(body.full_name ?? "").trim().replace(/\s+/g, " ").slice(0, 80);
      const role = String(body.role ?? "learner");
      if (!ROLES.has(role)) return json({ error: "Choose Learner, Trainer or Admin." }, 400);

      // Already using Executive OS with a password: no invitation needed.
      const { data: hasPw } = await admin.rpc("acad_reset_allowed", { p_email: addr });
      if (hasPw === true) {
        return json({ error: "This person already has an Executive OS account with a password. They can open the academy with Continue with Made/EA, no invitation needed." }, 409);
      }

      const { data: targetId, error: lookupErr } = await admin.rpc("auth_user_id_by_email", { addr });
      if (lookupErr) return json({ error: lookupErr.message }, 500);
      let userId = targetId as string | null;

      if (userId) {
        const { data: seat } = await admin.from("memberships").select("user_id").eq("workspace_id", ws).eq("user_id", userId).maybeSingle();
        if (!seat) {
          if (myRank < RANK.admin) return json({ error: "Only an Executive OS Owner or Admin can add someone new. Ask them, or add the person in Executive OS first." }, 403);
          const { error: seatErr } = await admin.from("memberships").insert({ workspace_id: ws, user_id: userId, role: "ea" });
          if (seatErr) return json({ error: /client/i.test(seatErr.message) ? "That address belongs to a client portal account, which can't join the academy." : seatErr.message }, 400);
        }
      } else {
        if (myRank < RANK.admin) return json({ error: "Only an Executive OS Owner or Admin can add someone new. Ask them, or add the person in Executive OS first." }, 403);
        // Same path as invite-member: the invites row decides the seat (handle_new_user), then the account.
        const { error: invErr } = await admin.from("invites").upsert({
          email: addr, workspace_id: ws, role: "ea", invited_by: u.user.id,
          created_at: new Date().toISOString(),
          expires_at: new Date(Date.now() + 14 * 86400000).toISOString(),
          accepted_at: null,
        }, { onConflict: "email" });
        if (invErr) return json({ error: invErr.message }, 400);
        const { data: created, error: cErr } = await admin.auth.admin.createUser({
          email: addr, email_confirm: true, ...(fullName ? { user_metadata: { full_name: fullName } } : {}),
        });
        if (cErr || !created?.user?.id) {
          await admin.from("invites").delete().eq("email", addr).is("accepted_at", null);
          return json({ error: cErr?.message ?? "Couldn't create the account." }, 400);
        }
        userId = created.user.id;
      }

      // Academy role: learners follow the Executive OS mapping; others are set here.
      if (role !== "learner") {
        await admin.from("acad_members").upsert({ workspace_id: ws, user_id: userId, role, updated_at: new Date().toISOString() }, { onConflict: "workspace_id,user_id" });
      }

      // A new invitation cancels any earlier unused one for the same person.
      await admin.from("acad_invites").update({ revoked_at: new Date().toISOString() })
        .eq("workspace_id", ws).eq("email", addr).is("used_at", null).is("revoked_at", null);

      const token = newToken();
      const { data: row, error: insErr } = await admin.from("acad_invites").insert({
        workspace_id: ws, user_id: userId, email: addr, full_name: fullName || null, role, token, created_by: u.user.id,
      }).select("id").single();
      if (insErr || !row) return json({ error: insErr?.message ?? "Couldn't save the invitation." }, 500);

      const link = `${ACADEMY_URL}/invite/${token}`;
      let emailed = false;
      let emailError: string | null = null;
      if (body.send_email !== false) {
        const { data: st } = await admin.from("acad_settings").select("academy_name").eq("workspace_id", ws).maybeSingle();
        emailError = await sendInviteEmail(addr, fullName, inviterName, st?.academy_name ?? "MadeEA Academy", link);
        emailed = !emailError;
        if (emailed) await admin.from("acad_invites").update({ emailed_at: new Date().toISOString() }).eq("id", row.id);
      }
      return json({ ok: true, link, emailed, ...(emailError ? { email_error: emailError } : {}) });
    }

    return json({ error: "Unknown action." }, 400);
  } catch (e) {
    return json({ error: String(e instanceof Error ? e.message : e) }, 500);
  }
}
