import { useEffect, useRef, useState, type ReactNode } from "react";
import { NavLink, Link, useLocation } from "react-router-dom";
import {
  ArrowLeft, Award, BarChart3, BookOpen, ChevronDown, ExternalLink, LayoutDashboard, LogOut,
  Route as RouteIcon, Settings as SettingsIcon, Sparkles, Star, User, Users,
} from "lucide-react";
import { useAuth } from "@/lib/auth";
import { HUB_URL } from "@/lib/supabase";
import { useLearning } from "@/lib/progress";
import { watchSystemTheme } from "@/lib/theme";

/** The MADE/EA ACADEMY wordmark from Abder's designs. */
export function Wordmark({ light = false }: { light?: boolean }) {
  return (
    <span className="inline-flex flex-col leading-none">
      <span className={`text-[17px] font-extrabold tracking-tight ${light ? "text-white" : "text-text"}`}>
        MADE<span className={light ? "text-white/70" : "text-accent"}>/</span>EA
      </span>
      <span className={`mt-0.5 text-[9px] font-bold tracking-[0.32em] ${light ? "text-white/80" : "text-accent"}`}>ACADEMY</span>
    </span>
  );
}

type Item = { to: string; label: string; icon: typeof BookOpen; end?: boolean; adminOnly?: boolean };
type Group = { title?: string; items: Item[] };

const studioGroups: Group[] = [
  { items: [{ to: "/studio", label: "Dashboard", icon: LayoutDashboard, end: true }] },
  { title: "Content", items: [
    { to: "/studio/courses", label: "Courses", icon: BookOpen },
    { to: "/studio/paths", label: "Learning Paths", icon: RouteIcon },
  ] },
  { title: "People", items: [
    { to: "/studio/learners", label: "Learners", icon: Users },
    { to: "/studio/reports", label: "Reports", icon: BarChart3 },
    { to: "/studio/reviews", label: "Reviews", icon: Star },
  ] },
  { title: "Academy", items: [{ to: "/studio/settings", label: "Settings", icon: SettingsIcon, adminOnly: true }] },
];

const linkCls = ({ isActive }: { isActive: boolean }) =>
  `flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm ${isActive ? "bg-accent-bg font-semibold text-accent-soft" : "text-muted hover:bg-surface-2 hover:text-text"}`;

/** Learner sidebar: Overview, each assigned learning path with its progress, Certificates, Profile. */
function LearnerNav({ onPick }: { onPick: () => void }) {
  const L = useLearning();
  // LE-1.7: My Learning paths with their progress.
  return (
    <>
      <NavLink to="/" end className={linkCls} onClick={onPick}><LayoutDashboard size={16} />Overview</NavLink>
      <p className="eyebrow mb-1 mt-5 px-2.5">Learning paths</p>
      {!L.loading && L.paths.length === 0 && <p className="px-2.5 text-xs text-faint">None assigned yet</p>}
      {L.paths.map((s) => (
        <NavLink key={s.path.id} to={`/paths/${s.path.id}`} className={linkCls} onClick={onPick} title={s.path.title}>
          <RouteIcon size={16} className="shrink-0" /><span className="min-w-0 flex-1 truncate">{s.path.title}</span>
          <span className="num text-[11px] text-faint">{s.pct}%</span>
        </NavLink>
      ))}
      <p className="eyebrow mb-1 mt-5 px-2.5">Achievements</p>
      <NavLink to="/certificates" className={linkCls} onClick={onPick}><Award size={16} /><span className="flex-1">Certificates</span>{L.certs.length > 0 && <span className="num text-[11px] text-faint">{L.certs.length}</span>}</NavLink>
      <p className="eyebrow mb-1 mt-5 px-2.5">Account</p>
      <NavLink to="/profile" className={linkCls} onClick={onPick}><User size={16} />Profile</NavLink>
    </>
  );
}

function StudioNav({ onPick }: { onPick: () => void }) {
  const { isAdmin } = useAuth();
  return (
    <>
      {studioGroups.map((g, gi) => {
        const items = g.items.filter((i) => !i.adminOnly || isAdmin);
        if (!items.length) return null;
        return (
          <div key={gi}>
            {g.title && <p className="eyebrow mb-1 mt-5 px-2.5">{g.title}</p>}
            {items.map((n) => (
              <NavLink key={n.to} to={n.to} end={n.end} className={linkCls} onClick={onPick}><n.icon size={16} />{n.label}</NavLink>
            ))}
          </div>
        );
      })}
      <Link to="/studio/create" onClick={onPick} className="btn-primary mt-6 w-full justify-start"><Sparkles size={15} />Create with AI</Link>
    </>
  );
}

/**
 * Studio on phones (Studio Screens deck, phone slides): the sidebar becomes a
 * row of tabs under the header that scrolls sideways. The open tab is kept in view.
 */
function StudioTabs() {
  const { isAdmin } = useAuth();
  const { pathname } = useLocation();
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [pathname]);
  const items = studioGroups.flatMap((g) => g.items).filter((i) => !i.adminOnly || isAdmin);
  return (
    <nav ref={ref} aria-label="Studio" className="no-print flex gap-1 overflow-x-auto border-t border-border px-3 py-2 [scrollbar-width:none] lg:hidden">
      {items.map((n) => (
        <NavLink key={n.to} to={n.to} end={n.end}
          className={({ isActive }) => `flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm ${isActive ? "bg-accent-bg font-semibold text-accent-soft" : "text-muted"}`}>
          <n.icon size={15} />{n.label}
        </NavLink>
      ))}
      <NavLink to="/studio/create"
        className={({ isActive }) => `flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm ${isActive ? "bg-accent-bg font-semibold text-accent-soft" : "text-muted"}`}>
        <Sparkles size={15} />Create with AI
      </NavLink>
    </nav>
  );
}

/** Account menu: who is signed in, how, and the way back to Executive OS (Abder's Phase 1 design). */
function AccountMenu() {
  const { me, signOut, method } = useAuth();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  const name = me?.name ?? me?.email ?? "";
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join("") || "?";
  const item = "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-surface-2";
  return (
    <div className="relative" ref={ref}>
      <button className="flex items-center gap-2 rounded-lg px-1.5 py-1 hover:bg-surface-2" onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open}>
        <span className="grid h-7 w-7 place-items-center rounded-full bg-accent-bg text-[11px] font-bold text-accent-soft">{initials}</span>
        <span className="hidden max-w-[9rem] truncate text-sm font-medium sm:inline">{name.split(" ")[0]}</span>
        <ChevronDown size={14} className="text-faint" />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 z-50 mt-1 w-64 rounded-xl border border-border bg-surface p-2 shadow-lg">
          <div className="px-2 py-1.5">
            <p className="truncate font-semibold">{me?.name ?? "Signed in"}</p>
            <p className="truncate text-xs text-muted">{me?.email}</p>
            {method === "password" || method === "reset"
              ? <span className="chip mt-2">Signed in with email and password</span>
              : <span className="chip-good mt-2">Signed in with MADE/EA</span>}
          </div>
          <div className="my-1 border-t border-border" />
          <a href={HUB_URL} className={item} role="menuitem"><ExternalLink size={14} />Back to Executive OS</a>
          <Link to="/profile" onClick={() => setOpen(false)} className={item} role="menuitem"><User size={14} />Profile &amp; settings</Link>
          <Link to="/certificates" onClick={() => setOpen(false)} className={item} role="menuitem"><Award size={14} />My certificates</Link>
          <button onClick={signOut} className={item} role="menuitem" title="Signs you out of the academy and Executive OS"><LogOut size={14} /><span>Sign out<span className="block text-xs text-faint">Of the academy and Executive OS</span></span></button>
        </div>
      )}
    </div>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const { isStaff } = useAuth();
  const { pathname } = useLocation();
  const inStudio = pathname.startsWith("/studio");
  useEffect(() => watchSystemTheme(), []);

  const nav = inStudio ? <StudioNav onPick={() => {}} /> : <LearnerNav onPick={() => {}} />;

  return (
    <div className="min-h-screen lg:flex">
      {/* Sidebar on wide screens. */}
      <aside className="no-print sticky top-0 hidden h-screen w-60 shrink-0 flex-col overflow-y-auto border-r border-border bg-surface px-3 py-4 lg:flex">
        <Link to={inStudio ? "/studio" : "/"} className="mb-6 px-2.5"><Wordmark /></Link>
        <nav className="flex flex-col">{nav}</nav>
      </aside>

      <div className="min-w-0 flex-1">
        <header className="no-print sticky top-0 z-30 border-b border-border bg-surface/95 backdrop-blur">
          <div className="flex h-14 items-center gap-2 px-4 lg:px-6">
            {/* Phones: learners get the bottom bar, the Studio gets a row of tabs under the header. */}
            <Link to={inStudio ? "/studio" : "/"} className="lg:hidden"><Wordmark /></Link>
            <div className="flex-1" />
            {isStaff && (
              <div className="flex rounded-lg border border-border p-0.5 text-sm">
                <Link to="/studio" className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 ${inStudio ? "bg-surface-2 font-semibold" : "text-muted"}`}><Sparkles size={13} /><span className="hidden sm:inline">Studio</span></Link>
                <Link to="/" className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 ${!inStudio ? "bg-surface-2 font-semibold" : "text-muted"}`}><BookOpen size={13} /><span className="hidden sm:inline">My Learning</span></Link>
              </div>
            )}
            <a href={HUB_URL} className="btn hidden md:inline-flex" title="Back to Executive OS (MadeEA Hub)"><ArrowLeft size={14} />Executive OS</a>
            <AccountMenu />
          </div>
          {inStudio && <StudioTabs />}
        </header>
        <main className={`mx-auto max-w-6xl px-4 py-6 lg:px-8 ${inStudio ? "" : "pb-24 lg:pb-6"}`}>{children}</main>
      </div>
      {!inStudio && <BottomNav />}
    </div>
  );
}

/** Phone navigation from the design: Home, Path, Certs, Profile. */
function BottomNav() {
  const L = useLearning();
  const current = L.nextUp()?.path.id ?? L.paths.find((s) => s.status === "in_progress")?.path.id ?? L.paths[0]?.path.id;
  const { pathname } = useLocation();
  const item = (active: boolean) =>
    `flex flex-1 flex-col items-center gap-0.5 rounded-lg py-1.5 text-[10px] font-semibold ${active ? "bg-accent-bg text-accent-soft" : "text-muted"}`;
  return (
    <nav aria-label="Learner" className="no-print fixed inset-x-0 bottom-0 z-30 flex gap-1 border-t border-border bg-surface/95 px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-1.5 backdrop-blur lg:hidden">
      <Link to="/" className={item(pathname === "/")}><LayoutDashboard size={18} />Home</Link>
      <Link to={current ? `/paths/${current}` : "/"} className={item(pathname.startsWith("/paths"))}><RouteIcon size={18} />Path</Link>
      <Link to="/certificates" className={item(pathname.startsWith("/certificate"))}>
        <span className="relative"><Award size={18} />{L.certs.length > 0 && <span className="absolute -right-2 -top-1 grid h-3.5 min-w-3.5 place-items-center rounded-full bg-accent px-0.5 text-[8px] text-on-accent">{L.certs.length}</span>}</span>Certs
      </Link>
      <Link to="/profile" className={item(pathname === "/profile")}><User size={18} />Profile</Link>
    </nav>
  );
}

export function PageTitle({ title, sub, actions, eyebrow }: { title: string; sub?: ReactNode; actions?: ReactNode; eyebrow?: string }) {
  return (
    <div className="mb-5 flex flex-wrap items-end gap-3">
      <div className="min-w-0 flex-1">
        {eyebrow && <p className="eyebrow mb-1">{eyebrow}</p>}
        <h1 className="text-2xl font-extrabold">{title}</h1>
        {sub && <p className="mt-1 text-sm text-muted">{sub}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function Empty({ icon: Icon, title, children }: { icon: typeof BookOpen; title: string; children?: ReactNode }) {
  return (
    <div className="card flex flex-col items-center px-6 py-12 text-center">
      <Icon size={28} className="mb-3 text-faint" />
      <p className="font-semibold">{title}</p>
      {children && <div className="mt-1 max-w-md text-sm text-muted">{children}</div>}
    </div>
  );
}

export function Loading() {
  return <div className="py-16 text-center text-sm text-faint">Loading…</div>;
}
