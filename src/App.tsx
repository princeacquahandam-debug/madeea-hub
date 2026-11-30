import { lazy, Suspense, useEffect, useRef } from "react";
import { BrowserRouter, Routes, Route, Navigate, Link, useLocation, useNavigate } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AuthProvider, useAuth } from "@/hooks/useAuth";
import { useClientUser } from "@/hooks/useClientUser";
import { useMyRole } from "@/data/hooks";
import { ACADEMY_URL } from "@/lib/academy";
import { MadelineProvider } from "@/hooks/useMadeline";
import { AppShell } from "@/components/layout/AppShell";
// Login and Dashboard are eager: Login is the gate before the shell, and
// Dashboard is the "/" landing route. Keeping it eager means the first paint
// never suspends (instant, no shimmer flash on cold load).
import Login from "@/pages/Login";
import ResetPassword from "@/pages/ResetPassword";
import Dashboard from "@/pages/Dashboard";

// Every other routed page is code-split into its own chunk, so the first load
// only downloads the shell + Dashboard instead of one ~1MB bundle. While a
// chunk streams in, AppShell's Suspense boundary shows the shimmer skeleton.
const Tasks = lazy(() => import("@/pages/Tasks"));
const EodReports = lazy(() => import("@/pages/EodReports"));
const Inbox = lazy(() => import("@/pages/Inbox"));
const ClientMessages = lazy(() => import("@/pages/ClientMessages"));
const Approvals = lazy(() => import("@/pages/Approvals"));
const Screenshots = lazy(() => import("@/pages/Screenshots"));
const ClientVault = lazy(() => import("@/pages/ClientVault"));
const Sops = lazy(() => import("@/pages/Sops"));
const AutomationPage = lazy(() => import("@/pages/Automation"));
const Integrations = lazy(() => import("@/pages/Integrations"));
const Settings = lazy(() => import("@/pages/Settings"));
const Admin = lazy(() => import("@/pages/Admin"));
const Changelog = lazy(() => import("@/pages/Changelog"));
/* Deliberately NOT imported. See the notes beside the routes below. Every one
   of these pages is still in src/pages; only the route and the nav entry are
   gone, so restoring one is two lines.

   10 Aug audit §7:  Focus, VoiceNotes, MemoryHelper, DecisionHelper, Homework
   09 Aug direction: CommunicationStudio, BookkeepingAI, InvestorUpdate, Travel,
                     EmailHelper, MeetingHelper, DailyBriefing               */
const Scoreboard = lazy(() => import("@/pages/Scoreboard"));
const Time = lazy(() => import("@/pages/Time"));
const Videos = lazy(() => import("@/pages/Videos"));
const Uploads = lazy(() => import("@/pages/Uploads"));
const Saved = lazy(() => import("@/pages/Saved"));
const Workspace = lazy(() => import("@/pages/Workspace"));
const Routines = lazy(() => import("@/pages/Routines"));
const Credentials = lazy(() => import("@/pages/Credentials"));
const Notes = lazy(() => import("@/pages/Notes"));
const Academy = lazy(() => import("@/pages/Academy"));
const MeetingIntelligence = lazy(() => import("@/pages/MeetingIntelligence"));
const Calendar = lazy(() => import("@/pages/Calendar"));

/* Both documents live in one module; each route takes one of its named exports. */
const Privacy = lazy(() => import("@/pages/Legal").then((m) => ({ default: m.Privacy })));
const Terms = lazy(() => import("@/pages/Legal").then((m) => ({ default: m.Terms })));
const ClientPortal = lazy(() => import("@/pages/ClientPortal"));
const AcademySso = lazy(() => import("@/pages/AcademySso"));

const queryClient = new QueryClient();

/** Ends this browser's Hub session, then returns to the Academy (or home). */
function SignOutRelay() {
  const { signOut } = useAuth();
  const ran = useRef(false);
  useEffect(() => {
    if (ran.current) return;
    ran.current = true;
    const raw = new URLSearchParams(window.location.search).get("next");
    let next = "/";
    try {
      if (raw) {
        const u = new URL(raw, window.location.origin);
        if ([new URL(ACADEMY_URL).origin, window.location.origin].includes(u.origin)) next = u.toString();
      }
    } catch { /* keep "/" */ }
    signOut({ relay: false }).catch(() => undefined).finally(() => window.location.replace(next));
  }, [signOut]);
  return <div className="flex h-screen items-center justify-center text-faint">Signing you out…</div>;
}

function Gate() {
  const { user, loading, recovering } = useAuth();
  const { data: clientId, isLoading: clientLoading } = useClientUser(!!user);
  const { pathname } = useLocation();
  const navigate = useNavigate();

  /* Signing out lands on the sign-in page's own address. The view changed but
     the address stayed on /inbox (or wherever), so the screen and the address
     disagreed (QA BUG-007). Only on an actual sign-out: opening a page while
     signed out keeps its address, so you land there after signing in. */
  const hadUser = useRef(false);
  useEffect(() => {
    if (user) { hadUser.current = true; return; }
    if (hadUser.current) {
      hadUser.current = false;
      if (pathname !== "/") navigate("/", { replace: true });
    }
    // Reacts to the sign-out itself, not to every page change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  /* ── PUBLIC, AND CHECKED BEFORE EVERY GATE BELOW ───────────────────────
     Not inside the routed tree, because that tree only renders once there is
     a session. A privacy policy reachable only after signing in is not
     reachable by the person deciding whether to sign in, and not reachable at
     all by a client whose data it describes.

     Above the loading check too, not just the user check: these two pages
     need nothing from the session, so making them wait on one would blank
     them for anybody whose token is slow to resolve. */
  if (pathname === "/privacy") return <Suspense fallback={null}><Privacy /></Suspense>;
  if (pathname === "/terms") return <Suspense fallback={null}><Terms /></Suspense>;
  /* One sign-out for both apps (Abder's Phase 1): MadeEA Academy sends
     people here when they sign out there. Public, so it works signed in or not. */
  if (pathname === "/signout") return <SignOutRelay />;

  if (loading) {
    return <div className="flex h-screen items-center justify-center text-faint">Loading…</div>;
  }
  /* BEFORE the user check, not after. A recovery link creates a real session,
     so `user` is set by the time this runs: ordering it the other way would
     drop the person straight onto the dashboard with the forgotten password
     still on the account. */
  if (recovering) return <ResetPassword />;
  if (!user) return <Login />;

  /* Which APP renders, not which page inside it — so it has to be settled
     before either one mounts. Falling through to <Routes> while this resolves
     would flash the agency shell at a client, and every panel in it would then
     deny: a client holds no membership, so my_workspace() is NULL and the
     workspace policies refuse the lot. See 0065. */
  if (clientLoading) {
    return <div className="flex h-screen items-center justify-center text-faint">Loading…</div>;
  }
  if (clientId) {
    /* The portal reads its own sections from the address (/tasks, /people…)
       and sends anything else, such as a staff address, back to / (QA BUG-007,
       BUG-022). See ClientPortal. */
    return (
      <Suspense fallback={null}>
        <ClientPortal clientId={clientId} />
      </Suspense>
    );
  }

  /* The Academy's "Continue with MadeEA Hub" lands here. No app chrome: it
     forwards straight on to academy.madeea.io, signed in. */
  if (pathname === "/academy-sso") return <Suspense fallback={null}><AcademySso /></Suspense>;

  return <StaffApp />;
}

/**
 * The agency app, drawn once the person's role is known.
 *
 * The sidebar, the admin menus and half the pages branch on the role. Drawing
 * them first and correcting a second later showed the owner a team member's
 * menu, and an EOD page that said "Sign in" (QA, 20 Nov 2026). A role that
 * still fails after its retries falls through: atLeast() is false for an
 * unknown role, so nothing extra is shown.
 */
function StaffApp() {
  const { isPending: rolePending } = useMyRole();
  if (rolePending) {
    return <div className="flex h-screen items-center justify-center text-faint">Loading…</div>;
  }
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route path="/" element={<Dashboard />} />
        <Route path="/academy" element={<Academy />} />
        <Route path="/calendar" element={<Calendar />} />
        <Route path="/tasks" element={<Tasks />} />
        <Route path="/eod" element={<EodReports />} />
        <Route path="/time" element={<Time />} />
        <Route path="/screenshots" element={<Screenshots />} />
        <Route path="/inbox" element={<Inbox />} />
        {/* The agency side of the portal's two channels (QA write test WA-03). */}
        <Route path="/client-messages" element={<ClientMessages />} />
        {/* Sign-off for "Needs approval" work (QA write test WA-14, 0110). */}
        <Route path="/approvals" element={<Approvals />} />
        {/* Kept, and redirecting rather than removed. Notifications, saved
            links, the command palette and anything a person bookmarked all
            point at the old path, and a rename that 404s them is not a rename,
            it is a break. */}
        <Route path="/communication" element={<Navigate to="/inbox" replace />} />
        <Route path="/meeting-intelligence" element={<MeetingIntelligence />} />
        <Route path="/clients" element={<ClientVault />} />
        <Route path="/notes" element={<Notes />} />
        <Route path="/sops" element={<Sops />} />
        <Route path="/videos" element={<Videos />} />
        <Route path="/uploads" element={<Uploads />} />
        <Route path="/saved" element={<Saved />} />
        <Route path="/workspace" element={<Workspace />} />
        <Route path="/routines" element={<Routines />} />
        <Route path="/credentials" element={<Credentials />} />
        <Route path="/automation" element={<AutomationPage />} />
        <Route path="/integrations" element={<Integrations />} />
        {/* Unmounted, not merely de-navved, a nav-only removal leaves the URL
            working. Reasoning for each sits beside the nav list in
            lib/constants.ts.

            10 Aug audit §7:  /focus /voice-notes /memory /decision /homework
            09 Aug direction: /studio /bookkeeping /investor-update /travel
                              /email-helper /meeting-helper /briefing

            /scoreboard stays: it is to be repurposed as the client proof
            surface, which is a build rather than a cut. */}
        <Route path="/scoreboard" element={<Scoreboard />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="/admin" element={<Admin />} />
        <Route path="/changelog" element={<Changelog />} />
        {/* A page, not a silent jump to the Dashboard: a typo or a stale
            bookmark should say so (QA BUG-006). Removed pages listed above
            land here too, with a way back. */}
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}

function NotFound() {
  return (
    <div className="mx-auto mt-16 max-w-sm text-center">
      <h1 className="text-lg font-semibold">Page not found</h1>
      <p className="mt-1.5 text-sm text-muted">This address isn't a page in the Hub. It may be a typo or an old link.</p>
      <Link to="/" className="btn-primary mt-5 inline-flex">Go to the Dashboard</Link>
    </div>
  );
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        {/* React Router 7 (19 Nov 2026, security update). The two v7 future
            flags this used to set are now simply how v7 behaves. */}
        <BrowserRouter basename={import.meta.env.BASE_URL}>
          {/* MadelineProvider needs the router (navigation) + query client
              (data), so it sits inside BrowserRouter and wraps the app. */}
          <MadelineProvider>
            <Gate />
          </MadelineProvider>
        </BrowserRouter>
      </AuthProvider>
    </QueryClientProvider>
  );
}
