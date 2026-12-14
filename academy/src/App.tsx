import { useEffect, type ReactNode } from "react";
import { Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "@/lib/auth";
import { useMyProfile } from "@/lib/api";
import { getThemeChoice, setThemeChoice } from "@/lib/theme";
import { Loading, Shell } from "@/components/Shell";
import Sso from "@/pages/Sso";
import { AcceptInvite, Forgot, LAND_FLAG, Login, SetPassword, SignOutPage, Verify } from "@/pages/Public";
import Home from "@/pages/Home";
import PathPage from "@/pages/PathPage";
import Player from "@/pages/Player";
import Exam from "@/pages/Exam";
import Profile from "@/pages/Profile";
import { CertificateList, CertificateView } from "@/pages/Certificates";
import { CourseList, Reports, Reviews, StudioOverview } from "@/pages/studio/Studio";
import CourseEditor from "@/pages/studio/CourseEditor";
import CreateWithAI from "@/pages/studio/CreateWithAI";
import { PathEditor, PathList } from "@/pages/studio/Paths";
import Learners from "@/pages/studio/Learners";
import Settings from "@/pages/studio/Settings";

function StaffOnly({ children, admin = false }: { children: ReactNode; admin?: boolean }) {
  const { isStaff, isAdmin } = useAuth();
  if (admin ? !isAdmin : !isStaff) return <Navigate to="/" replace />;
  return <>{children}</>;
}

/** SI-1.4: straight after signing in, admins and trainers land in Studio; learners on My Learning. */
function useLanding() {
  const { me, isStaff } = useAuth();
  const nav = useNavigate();
  const { pathname } = useLocation();
  useEffect(() => {
    if (!me?.role) return;
    let flag = false;
    try { flag = sessionStorage.getItem(LAND_FLAG) === "1"; sessionStorage.removeItem(LAND_FLAG); } catch { /* private mode */ }
    if (flag && isStaff && pathname === "/") nav("/studio", { replace: true });
  }, [me?.role, isStaff, pathname, nav]);
}

/** LE-9.2: the theme chosen in Profile is saved to the account and follows the person to every device. */
function useAccountTheme(enabled: boolean) {
  const profile = useMyProfile(enabled);
  const theme = profile.data?.theme;
  useEffect(() => {
    if (theme && theme !== getThemeChoice()) setThemeChoice(theme);
  }, [theme]);
}

export default function App() {
  const { session, me, loading, signOut, notice } = useAuth();
  const { pathname } = useLocation();
  useLanding();
  useAccountTheme(!!session && !!me?.role);

  // Public screens (Abder's PRD 1): open to anyone, signed in or not.
  if (pathname === "/sso") return <Sso />;
  if (pathname === "/verify" || pathname.startsWith("/verify/")) {
    return <Routes><Route path="/verify" element={<Verify />} /><Route path="/verify/:code" element={<Verify />} /></Routes>;
  }
  if (pathname === "/forgot") return <Forgot />;
  if (pathname === "/reset") return <SetPassword mode="reset" />;
  if (pathname === "/invite" || pathname.startsWith("/invite/")) {
    return <Routes><Route path="/invite" element={<AcceptInvite />} /><Route path="/invite/:token" element={<AcceptInvite />} /></Routes>;
  }
  // One sign-out for both apps: Executive OS sends people through here.
  if (pathname === "/signout") return <SignOutPage />;

  if (loading) return <Loading />;
  if (!session) return <Login notice={notice ?? undefined} />;
  if (session && me && !me.role) {
    // Signed in, but not a member of a MadeEA workspace (e.g. a client portal account).
    return (
      <div className="grid min-h-screen place-items-center px-4">
        <div className="card max-w-sm p-6 text-center">
          <p className="font-semibold">The Academy is for the MadeEA team</p>
          <p className="mt-1 text-sm text-muted">This account ({me.email}) isn't part of a MadeEA workspace.</p>
          <button className="btn mt-4" onClick={signOut}>Sign out</button>
        </div>
      </div>
    );
  }
  if (!me) return <Loading />;

  return (
    <Routes>
      {/* Focus mode: no site chrome around the content. */}
      <Route path="/learn/:pathId/:courseId" element={<Player />} />
      <Route path="/learn/:courseId" element={<Player />} />
      <Route path="/assessment/:pathId" element={<Exam />} />
      <Route path="/exam/:pathId" element={<Exam />} />
      <Route path="/studio/courses/:courseId/preview" element={<StaffOnly><Player preview /></StaffOnly>} />
      {/* PRD 3 addresses: /preview/[course] and /studio/courses/new. */}
      <Route path="/preview/:courseId" element={<StaffOnly><Player preview /></StaffOnly>} />
      <Route path="*" element={
        <Shell>
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/paths/:id" element={<PathPage />} />
            <Route path="/certificates" element={<CertificateList />} />
            <Route path="/certificates/:code" element={<CertificateView />} />
            <Route path="/certificate/:code" element={<CertificateView />} />
            <Route path="/profile" element={<Profile />} />
            <Route path="/studio" element={<StaffOnly><StudioOverview /></StaffOnly>} />
            <Route path="/studio/create" element={<StaffOnly><CreateWithAI /></StaffOnly>} />
            <Route path="/studio/courses/new" element={<StaffOnly><CreateWithAI /></StaffOnly>} />
            <Route path="/studio/courses" element={<StaffOnly><CourseList /></StaffOnly>} />
            <Route path="/studio/courses/:id" element={<StaffOnly><CourseEditor /></StaffOnly>} />
            <Route path="/studio/paths" element={<StaffOnly><PathList /></StaffOnly>} />
            <Route path="/studio/paths/:id" element={<StaffOnly><PathEditor /></StaffOnly>} />
            <Route path="/studio/learners" element={<StaffOnly><Learners /></StaffOnly>} />
            <Route path="/studio/reports" element={<StaffOnly><Reports /></StaffOnly>} />
            <Route path="/studio/reviews" element={<StaffOnly><Reviews /></StaffOnly>} />
            <Route path="/studio/settings" element={<StaffOnly admin><Settings /></StaffOnly>} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Shell>
      } />
    </Routes>
  );
}
