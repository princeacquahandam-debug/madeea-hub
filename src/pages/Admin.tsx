import { useState } from "react";
import { useNavigate, Link } from "react-router-dom";
import { ShieldCheck, ArrowLeft, UserPlus, Trash2, ArrowUpCircle, ArrowDownCircle, Users, Lock } from "lucide-react";
import { PageHeader } from "@/components/ui";
import { JOB_FUNCTIONS, JOB_FUNCTION_LABEL, type JobFunction, memberTitle, ROLE_LABEL, ROLE_RANK, ROLE_BLURB, useGrantableRoles, useRoleCapabilities, type MemberRole, useMyRole, useWorkspaceMembers, useMemberMutations, useInviteMember, useTasks } from "@/data/hooks";
import { AssigneeAvatar } from "@/components/Assignee";
import { TimePolicyCard } from "@/components/TimePolicyCard";
import { CredentialsHandover, StartingPassword } from "@/components/StartingPassword";
import { MIN_PASSWORD, suggestPassword } from "@/lib/password";
import { teamWorkload, unassignedCount } from "@/lib/team";
import { useMemberTimeZones } from "@/data/memberTimeZones";
import { localTime, zoneOffset } from "@/lib/timezones";
import { zoneCity } from "@/lib/userTimeZone";
import { DeletionRequestsPanel } from "@/components/DeleteAccount";

function fmtDate(s: string) {
  const d = new Date(s);
  return isNaN(d.getTime()) ? "-" : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

export default function Admin() {
  const nav = useNavigate();
  const { data: role, isLoading: roleLoading } = useMyRole();
  const { data: grantable = [] } = useGrantableRoles();
  const { data: capabilities = [] } = useRoleCapabilities();
  const { data: members = [], isLoading } = useWorkspaceMembers();
  /* Each person's zone from Settings, so booking a handover across the team
     does not start with "what time is it for you?" (Reich's testing, 20 Oct 2026). */
  const { data: memberZones = {} } = useMemberTimeZones(members.map((m) => m.user_id));
  const { setRole, remove, setFunction, setDetails } = useMemberMutations();
  const invite = useInviteMember();
  const [inviteRole, setInviteRole] = useState<MemberRole>("employee");
  const { data: tasks = [], isLoading: tasksLoading } = useTasks();
  const workload = teamWorkload(members, tasks);
  const unclaimed = unassignedCount(tasks);

  const [email, setEmail] = useState("");
  // Their name (QA write test WA-07): it used to be guessed from the address.
  const [fullName, setFullName] = useState("");
  /* The password the new teammate starts with. Suggested up front rather than
     left blank: this field is filled in by somebody inventing a password for
     another person under time pressure, which is how "Welcome123" gets typed
     eleven times. See src/lib/password.ts. */
  const [password, setPassword] = useState(suggestPassword());
  const [mode, setMode] = useState<"invite" | "reset">("invite");
  /* What actually worked, kept out of the form so that clearing the form on
     success cannot take the only copy of the password with it. No email is sent
     any more, so this is the one place it is ever shown. */
  const [sent, setSent] = useState<{ email: string; password: string } | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // UI gate only. RLS is the real boundary (admins-only writes, workspace isolation).
  // Nothing renders until the role is known (the shell shows a skeleton), so
  // the panel never flashes for an account that can't use it.
  if (roleLoading) return null;
  if (!["owner", "admin"].includes(role ?? "")) {
    return (
      <div className="mx-auto max-w-md pt-10 text-center">
        <div className="card p-8">
          <Lock size={28} className="mx-auto text-faint" />
          <h2 className="mt-3 font-display text-xl">Admins only</h2>
          <p className="mt-2 text-sm text-muted">This area is for workspace administrators. Ask an admin if you need access.</p>
          <button className="btn-primary mt-5" onClick={() => nav("/")}>Back to app</button>
        </div>
      </div>
    );
  }

  const ownerCount = members.filter((m) => m.role === "owner").length;
  /* Counted by rank rather than by an equality test, so an owner is included
     in "admins or above" instead of vanishing from both tallies. */
  const adminCount = members.filter((m) => ROLE_RANK[m.role] >= 30).length;
  // By job once 0098 has run (an EA can be a manager); by access level before.
  const eaCount = members.filter((m) => (m.job_function ? m.job_function === "ea" : ROLE_RANK[m.role] <= 10)).length;
  const openTasks = members.reduce((n, m) => n + m.open_tasks, 0);

  async function sendInvite(e: React.FormEvent) {
    e.preventDefault();
    const addr = email.trim();
    /* Said out loud (QA write test WA-19): an empty or malformed address used
       to do nothing at all when Create account was clicked. */
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr)) {
      setNotice({ kind: "err", text: addr ? `"${addr}" isn't an email address.` : "Type their email address first." });
      return;
    }
    if (password.length < MIN_PASSWORD) return;
    setNotice(null);
    setSent(null);
    try {
      const res = await invite.mutateAsync({ email: addr, password, role: inviteRole, mode, full_name: mode === "invite" ? fullName : undefined });
      /* Names the role that was actually chosen. This said "They'll join as an
         EA" regardless, left over from when the function hardcoded that role,
         so choosing Owner and being told EA was the expected outcome. */
      const asRole = ROLE_LABEL[inviteRole] ?? inviteRole;
      setNotice({
        kind: "ok",
        text: res?.reset
          ? `New password set for ${addr}. Nothing else about their account changed — tell them what it is.`
          : res?.reinstated
            ? `${addr} already had an account, so they were added straight back as ${asRole}, with the password below.`
            : `${addr} can sign in now, as ${asRole}. Nothing was emailed, so send them the credentials below.`,
      });
      setSent({ email: addr, password });
      setEmail("");
      setFullName("");
    } catch (err) {
      /* Say what went wrong. The previous message was a fixed sentence claiming
         the invite function was not deployed, printed for every failure
         including "That person is already a member", which is a 409 from a
         function that had been live for days. */
      const e = err as Error & { missing?: boolean };
      setNotice({
        kind: "err",
        text: e.missing
          ? "Adding people isn't set up yet. Ask your admin."
          : e.message || "Could not create that account.",
      });
    }
  }

  function changeRole(user_id: string, role: MemberRole) {
    setNotice(null);
    setRole.mutate({ user_id, role }, {
      onError: () => setNotice({ kind: "err", text: "Couldn't update role. Your account may not have admin rights." }),
    });
  }

  function changeDetails(user_id: string, patch: { job_title?: string | null; is_partner?: boolean }) {
    setNotice(null);
    setDetails.mutate({ user_id, patch }, {
      onError: (e) => setNotice({ kind: "err", text: e instanceof Error ? e.message : "Couldn't save. Admin rights required." }),
    });
  }

  function changeFunction(user_id: string, job_function: JobFunction) {
    setNotice(null);
    setFunction.mutate({ user_id, job_function }, {
      onError: () => setNotice({ kind: "err", text: "Couldn't update their job. Your account may not have admin rights." }),
    });
  }

  function removeMember(user_id: string, name: string) {
    if (!window.confirm(`Remove ${name} from the workspace? They'll lose access immediately.`)) return;
    setNotice(null);
    remove.mutate({ user_id }, {
      onError: () => setNotice({ kind: "err", text: "Couldn't remove member. Admin rights required." }),
    });
  }

  return (
    <div>
      <PageHeader
        title="Admin Panel"
        subtitle="Manage team accounts, roles and access for your workspace"
        action={
          <button className="btn-ghost border border-border" onClick={() => nav("/")}>
            <ArrowLeft size={15} /> Switch to user view
          </button>
        }
      />

      {/* Stats */}
      <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          /* "—" until the team has loaded: it read 0 members, then 12 (QA re-test). */
          { label: "Team members", value: isLoading ? null : members.length, icon: Users },
          { label: "Admins & owners", value: isLoading ? null : adminCount, icon: ShieldCheck },
          { label: "EAs", value: isLoading ? null : eaCount, icon: Users },
          { label: "Open tasks", value: isLoading ? null : openTasks, icon: ArrowUpCircle },
        ].map((s) => (
          <div key={s.label} className="card p-4">
            <s.icon size={16} className="text-accent-soft" />
            <p className={`mt-2 font-display text-2xl ${s.value === null ? "text-faint" : ""}`}>{s.value ?? "—"}</p>
            <p className="text-xs text-faint">{s.label}</p>
          </div>
        ))}
      </div>

      {/* Invite */}
      <DeletionRequestsPanel />

            {/* Who is carrying what. Derived from real assignments, not a stored number. */}
      <section className="card mb-4 p-5">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-semibold">Team Workload</h2>
          {unclaimed > 0 && (
            <span className="pill bg-amber-500/15 text-amber-400">{unclaimed} unassigned</span>
          )}
        </div>
        {/* Loading first: it said "No team members yet" before the 12 arrived,
            and each person's counts would read 0 until the tasks did (QA round 2). */}
        {isLoading || tasksLoading ? (
          <p className="text-sm text-faint">Loading the team…</p>
        ) : workload.length === 0 ? (
          <p className="text-sm text-faint">No team members yet.</p>
        ) : (
          <div className="space-y-2">
            {workload.map((w) => (
              <div key={w.member.user_id} className="flex items-center gap-3 rounded-lg bg-surface-2 p-3">
                <AssigneeAvatar member={w.member} size="md" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">
                    {w.member.name}
                    {w.member.is_me && <span className="text-faint"> (you)</span>}
                  </p>
                  <p className="truncate text-xs text-faint">{memberTitle(w.member.role, w.member.job_function)}</p>
                </div>
                <div className="flex shrink-0 items-center gap-4 text-xs">
                  <span className="text-center">
                    <span className="block text-base font-semibold">{w.open}</span>
                    <span className="text-faint">open</span>
                  </span>
                  <span className="text-center">
                    <span className={`block text-base font-semibold ${w.overdue ? "text-red-400" : ""}`}>{w.overdue}</span>
                    <span className="text-faint">overdue</span>
                  </span>
                  <span className="text-center">
                    <span className={`block text-base font-semibold ${w.urgent ? "text-amber-400" : ""}`}>{w.urgent}</span>
                    <span className="text-faint">urgent</span>
                  </span>
                  <span className="text-center">
                    <span className="block text-base font-semibold text-emerald-400">{w.completedThisWeek}</span>
                    <span className="text-faint">done 7d</span>
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="card mb-5 p-5">
        <p className="field-label">Add a team member</p>
        <p className="mb-1 text-sm text-muted">
          You set their address and their first password, and they join this workspace
          at the role you choose. Nothing is emailed: pass the two on yourself, and they
          can change the password in Settings once they are in.
        </p>
        {/* The owner of the workspace came here looking for the client invite and
            found this one, which creates STAFF. The two are not interchangeable:
            a client must never hold a membership (0070), so there is no role on
            the picker below that produces a client. Say where it actually is. */}
        <p className="mb-3 text-sm text-faint">
          Giving a <span className="text-text">client</span> a login to their own portal is a
          different thing, and it lives in{" "}
          <Link to="/clients" className="text-accent hover:underline">Client Vault</Link>.{" "}
          Look for <span className="text-text">Give access</span> on their profile.
        </p>
        {/* Two modes, because everybody invited before this change is holding an
            account they cannot change the password of: they were mailed a link,
            signed in without ever choosing one, and the Settings form asks for
            the current password, as it must. "Set a password" is the way out,
            and it is a mode you pick rather than something re-inviting does
            behind your back. */}
        <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1">
          {mode === "reset" && <p className="text-sm font-semibold">Set a new password for an existing member</p>}
          {mode === "invite" ? (
            <button type="button" className="text-xs font-medium text-accent-soft hover:underline"
              onClick={() => { setMode("reset"); setNotice(null); setSent(null); }}>
              Already a member and can't sign in? Set a new password instead
            </button>
          ) : (
            <button type="button" className="text-xs font-medium text-accent-soft hover:underline"
              onClick={() => { setMode("invite"); setNotice(null); setSent(null); }}>
              Back to adding someone new
            </button>
          )}
        </div>

        <form onSubmit={sendInvite} className="flex flex-col gap-2 sm:flex-row">
          {mode === "invite" ? (
            <input
              className="input sm:w-48"
              aria-label="Their name"
              placeholder="Their name"
              maxLength={80}
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
            />
          ) : null}
          <input
            type="email"
            className="input flex-1"
            aria-label={mode === "reset" ? "Email address of the team member whose password to set" : "Email address of the team member to invite"}
            placeholder="name@company.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          {/* The list comes from the database, so it can only ever offer roles
              this account may actually grant. The server checks again. */}
          <label className="sr-only" htmlFor="invite-role">Role</label>
          <select
            id="invite-role"
            className="input w-full sm:w-40"
            value={inviteRole}
            disabled={mode === "reset"}
            title={mode === "reset" ? "Setting a password does not change anyone's role" : undefined}
            onChange={(e) => setInviteRole(e.target.value as MemberRole)}
          >
            {grantable.map((r) => (
              <option key={r} value={r}>{ROLE_LABEL[r] ?? r}</option>
            ))}
          </select>
          <button className="btn-primary" disabled={invite.isPending || password.length < MIN_PASSWORD}>
            <UserPlus size={15} />
            {invite.isPending ? "Working…" : mode === "reset" ? "Set password" : "Create account"}
          </button>
        </form>

        <div className="mt-2 max-w-sm">
          <StartingPassword
            id="invite-member-password"
            value={password}
            onChange={setPassword}
            label={mode === "reset" ? "New password" : "Starting password"}
            hint={
              mode === "reset"
                ? "Their old password stops working the moment you set this."
                : "No invite email is sent. Give them the address and this password yourself."
            }
          />
        </div>

        <p className="mt-2 text-xs text-faint">
          {mode === "reset"
            ? "Only their password changes. Their role, their seat and their work stay exactly as they are."
            : ROLE_BLURB[inviteRole]}
        </p>

        {notice && (
          <div className={`mt-3 max-w-xl rounded-lg border px-4 py-3 text-sm ${notice.kind === "ok" ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300" : "border-amber-500/30 bg-amber-500/10 text-amber-200"}`}>
            {notice.text}
          </div>
        )}
        {sent ? (
          <div className="mt-2 max-w-sm">
            <CredentialsHandover email={sent.email} password={sent.password} />
          </div>
        ) : null}
      </section>

      {/* Daily hours and the automatic break (19 Oct 2026). */}
      <TimePolicyCard />

      {/* Members */}
      <section className="card overflow-hidden">
        <div className="border-b border-border px-5 py-3">
          <p className="font-medium">Accounts</p>
        </div>

        {isLoading ? (
          <p className="px-5 py-6 text-sm text-faint">Loading team…</p>
        ) : (
          <div className="divide-y divide-border">
            {members.map((m) => {
              /* The database refuses to demote or remove the last owner. The
                 UI disables it too, so the failure is visible before the click
                 rather than as an error afterwards. */
              const lastOwner = m.role === "owner" && ownerCount <= 1;
              return (
                <div key={m.user_id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                  <div className="flex h-9 w-9 items-center justify-center rounded-full bg-accent/20 text-xs font-semibold text-accent-soft">
                    {m.initials}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-2 truncate text-sm font-medium">
                      {m.name}
                      {m.is_me && <span className="pill bg-surface-2 text-[10px] text-faint">You</span>}
                    </p>
                    {/* Job title and Partner (0112): copied to MadeEA Academy at each sign-in; Partners are Academy admins. */}
                    {m.job_function && (
                      <div className="mt-1 flex flex-wrap items-center gap-2">
                        <label className="sr-only" htmlFor={`title-${m.user_id}`}>Job title for {m.name}</label>
                        <input
                          id={`title-${m.user_id}`}
                          key={`title-${m.user_id}-${m.job_title ?? ""}`}
                          className="input h-7 w-44 py-0 text-xs"
                          placeholder="Job title"
                          maxLength={80}
                          defaultValue={m.job_title ?? ""}
                          onBlur={(e) => {
                            const v = e.target.value.trim();
                            if (v !== (m.job_title ?? "")) changeDetails(m.user_id, { job_title: v || null });
                          }}
                        />
                        <label className="flex items-center gap-1.5 text-xs text-muted" title="Partners are admins in MadeEA Academy">
                          <input type="checkbox" checked={!!m.is_partner} onChange={(e) => changeDetails(m.user_id, { is_partner: e.target.checked })} />
                          Partner
                        </label>
                      </div>
                    )}
                    <p className="text-xs text-faint">
                      Joined {fmtDate(m.joined_at)} · {m.open_tasks} open · {m.clients} clients
                      {memberZones[m.user_id] && (
                        <span title={memberZones[m.user_id]}>
                          {" "}· {zoneCity(memberZones[m.user_id])} ({zoneOffset(memberZones[m.user_id])}), {localTime(memberZones[m.user_id])} there
                        </span>
                      )}
                    </p>
                  </div>

                  <span className={`pill text-[10px] ${ROLE_RANK[m.role] >= 30 ? "bg-accent/15 text-accent-soft" : "bg-surface-2 text-muted"}`}>
                    {ROLE_LABEL[m.role] ?? m.role}
                  </span>

                  <div className="flex items-center gap-1.5">
                    {/* A picker over the roles this caller may actually grant,
                        not a promote/demote pair. The list comes from the
                        database, so it can never offer something the server
                        will refuse. */}
                    {/* What they do (0098), beside what they may access. */}
                    {m.job_function && (
                      <>
                        <label className="sr-only" htmlFor={`fn-${m.user_id}`}>Job for {m.name}</label>
                        <select
                          id={`fn-${m.user_id}`}
                          className="input h-8 w-auto py-0 text-xs"
                          value={m.job_function}
                          onChange={(e) => changeFunction(m.user_id, e.target.value as JobFunction)}
                        >
                          {JOB_FUNCTIONS.map((f) => <option key={f} value={f}>{JOB_FUNCTION_LABEL[f]}</option>)}
                        </select>
                      </>
                    )}
                    <label className="sr-only" htmlFor={`role-${m.user_id}`}>Role for {m.name}</label>
                    <select
                      id={`role-${m.user_id}`}
                      className="input h-8 w-auto py-0 text-xs"
                      value={m.role === "ea" ? "employee" : m.role}
                      disabled={lastOwner}
                      title={lastOwner ? "Appoint another owner before changing this one" : undefined}
                      onChange={(e) => changeRole(m.user_id, e.target.value as MemberRole)}
                    >
                      {grantable.map((r) => (
                        <option key={r} value={r}>{ROLE_LABEL[r] ?? r}</option>
                      ))}
                    </select>
                    <button
                      className="btn-ghost border border-border py-1 text-xs text-red-400 hover:bg-red-500/10 disabled:opacity-40"
                      disabled={m.is_me || lastOwner}
                      title={m.is_me ? "You can't remove yourself" : lastOwner ? "Appoint another owner first" : "Remove from workspace"}
                      onClick={() => removeMember(m.user_id, m.name)}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* What each role can do, read from the database rather than written
          here. A hand-maintained table of permissions is a document, and
          documents drift: the policies change and the table keeps reassuring
          people about access that no longer exists. */}
      {capabilities.length > 0 && (
        <section className="card mt-5 overflow-hidden">
          <div className="border-b border-border px-5 py-3">
            <h2 className="text-sm font-semibold">What each role can do</h2>
            <p className="mt-0.5 text-xs text-faint">
              These are the permissions every account actually has.
            </p>
          </div>
          <div className="grid gap-3 border-b border-border px-5 py-3 sm:grid-cols-2 lg:grid-cols-4">
            {(["owner", "admin", "manager", "employee"] as const).map((r) => (
              <div key={r}>
                <p className="text-xs font-semibold">{ROLE_LABEL[r]}</p>
                <p className="mt-0.5 text-[11.5px] leading-relaxed text-faint">{ROLE_BLURB[r]}</p>
              </div>
            ))}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[12.5px]">
              <thead>
                <tr className="border-b border-border text-faint">
                  <th scope="col" className="px-5 py-2 font-medium">Capability</th>
                  {(["owner", "admin", "manager", "employee"] as const).map((r) => (
                    <th key={r} scope="col" className="px-3 py-2 text-center font-medium">{ROLE_LABEL[r]}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {capabilities.map((c) => (
                  <tr key={c.capability} className="border-b border-border last:border-0">
                    <td className="px-5 py-1.5">{c.capability}</td>
                    {([c.owner, c.admin, c.manager, c.employee]).map((allowed, i) => (
                      <td key={i} className="px-3 py-1.5 text-center">
                        {/* A word as well as a mark, so the table survives
                            greyscale and a screen reader. */}
                        <span className={allowed ? "text-emerald-400" : "text-faint"}>
                          {allowed ? "Yes" : "No"}
                        </span>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <p className="mt-4 flex items-start gap-1.5 text-xs text-faint">
        <Lock size={12} className="mt-0.5 shrink-0" />
        <span>
          Nobody can grant a role above their own, the last owner cannot be demoted or removed, and each workspace is
          isolated. These permissions are enforced for every account, whatever this screen shows.
        </span>
      </p>
    </div>
  );
}
