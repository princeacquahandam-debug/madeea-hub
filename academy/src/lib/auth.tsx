import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { Session } from "@supabase/supabase-js";
import { HUB_URL, supabase } from "./supabase";
import type { Me } from "./api";

interface AuthState {
  session: Session | null;
  me: Me | null;
  loading: boolean;
  isStaff: boolean;
  isAdmin: boolean;
  /** Why the person was just signed out (shown on the sign-in page), if any. */
  notice: string | null;
  /** How this session signed in (made_ea, password, invite, reset), once known. */
  method: string | null;
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
}

const Ctx = createContext<AuthState | null>(null);

/** Set by the invite page so the sign-in that follows is logged as "invite". */
export const HINT_KEY = "madeea-academy-signin-hint";

/* Why acad_session_check (0112) ended a session, in plain words. */
const REASONS: Record<string, string> = {
  ended: "You were signed out of Executive OS, so you're signed out of the academy too.",
  password_off: "Password sign-in is for academy admins only. Use Continue with Made/EA.",
  expired: "Your session has ended. Sign in again to continue.",
};

const RECHECK_MS = 5 * 60 * 1000;

/** Where a sign-out may hand back to: this site, or the Hub under any of its addresses. */
export function safeNext(next: string | null): string | null {
  if (!next) return null;
  if (next.startsWith("/") && !next.startsWith("//")) return next;
  try {
    const u = new URL(next);
    const ok = new Set([new URL(HUB_URL).origin, "https://hub.madeea.io", "https://hub.madeeas.com", "https://madeea-hub.vercel.app", window.location.origin]);
    return ok.has(u.origin) ? u.toString() : null;
  } catch { return null; }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [method, setMethod] = useState<string | null>(null);
  const sessionRef = useRef<Session | null>(null);

  const loadMe = async (s: Session | null) => {
    if (!s) { setMe(null); return; }
    const { data, error } = await supabase.rpc("acad_me");
    setMe(error ? null : (data as Me));
  };

  /* Abder's Phase 1 sign-in rules, enforced: a session signed out elsewhere,
     a password sign-in when passwords are for admins only, or a session older
     than the length set in Studio ends here. The first check of a new session
     also logs the sign-in and copies name, role, job title and department from
     Executive OS. A missing function (0112 not run) or a network blip never
     signs anyone out. */
  const check = async () => {
    if (!sessionRef.current) return;
    let hint: string | null = null;
    try { hint = sessionStorage.getItem(HINT_KEY); } catch { /* private mode */ }
    const { data, error } = await supabase.rpc("acad_session_check", { p_hint: hint });
    if (error || !data) return;
    try { sessionStorage.removeItem(HINT_KEY); } catch { /* private mode */ }
    const r = data as { ok: boolean; reason?: string; method?: string };
    if (r.ok) setMethod(r.method ?? null);
    if (r.ok || !r.reason || !REASONS[r.reason]) return;
    await supabase.auth.signOut({ scope: "local" });
    setMe(null);
    setNotice(REASONS[r.reason]);
  };

  useEffect(() => {
    let alive = true;
    supabase.auth.getSession().then(async ({ data }) => {
      if (!alive) return;
      sessionRef.current = data.session;
      setSession(data.session);
      await loadMe(data.session);
      if (data.session) await check();
      if (alive) setLoading(false);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((e, s) => {
      sessionRef.current = s;
      setSession(s);
      if (e === "SIGNED_IN") setNotice(null);
      // Defer: calling Supabase inside this callback can deadlock the client.
      setTimeout(() => { void loadMe(s); if (e === "SIGNED_IN") void check(); }, 0);
    });
    const onVisible = () => { if (document.visibilityState === "visible") void check(); };
    document.addEventListener("visibilitychange", onVisible);
    const timer = window.setInterval(() => { void check(); }, RECHECK_MS);
    return () => {
      alive = false;
      sub.subscription.unsubscribe();
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(timer);
    };
  }, []);

  const value: AuthState = {
    session,
    me,
    loading,
    isStaff: me?.role === "trainer" || me?.role === "admin",
    isAdmin: me?.role === "admin",
    notice,
    method,
    refresh: () => loadMe(session),
    /* One sign-out for both apps (Abder's Phase 1). The academy ends its own
       session, then passes through Executive OS's /signout, which ends the
       Hub's session in this browser and sends the person back here to the
       sign-in page. */
    signOut: async () => {
      await supabase.auth.signOut({ scope: "local" });
      setMe(null);
      const back = `${window.location.origin}/`;
      window.location.href = `${HUB_URL}/signout?next=${encodeURIComponent(back)}`;
    },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAuth outside AuthProvider");
  return v;
}
