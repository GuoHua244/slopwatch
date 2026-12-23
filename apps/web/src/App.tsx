import { useEffect, useState } from "react";
import { createAuthApi, createReviewApi } from "./api";
import { clearToken, storedToken } from "./auth";
import { useSessions } from "./hooks/useSessions";
import { useTeams } from "./hooks/useTeams";
import { clock } from "./lib/format";
import type { Route } from "./lib/router";
import { useHashRoute } from "./lib/router";
import { BackToTop } from "./views/BackToTop";
import { CompareView } from "./views/CompareView";
import { DeveloperDetail } from "./views/DeveloperDetail";
import { FeedbackModal } from "./views/FeedbackModal";
import { LeaderboardView } from "./views/LeaderboardView";
import { AdminView } from "./views/AdminView";
import { MeView } from "./views/MeView";
import { NotAuthorized } from "./views/NotAuthorized";
import { SessionDetail } from "./views/SessionDetail";
import { SessionList } from "./views/SessionList";
import { Select } from "./views/Select";
import { SignInGate, type Role } from "./views/SignIn";
import { WeeklyReportView } from "./views/WeeklyReportView";

/** Saved-token lifecycle: anon → checking (verifying against /me) → signed-in. */
type AuthState =
  | { status: "anon" }
  | { status: "checking" }
  | { status: "signed-in"; user: string; role: Role };

export const App = () => {
  const [auth, setAuth] = useState<AuthState>(() =>
    storedToken() ? { status: "checking" } : { status: "anon" },
  );
  // verify the persisted token once on load; a stale token falls back to the gate
  useEffect(() => {
    if (!storedToken()) return;
    void createReviewApi(storedToken)
      .me()
      .then((info) =>
        setAuth({
          status: "signed-in",
          user: info.user,
          role: info.role,
        }),
      )
      .catch(() => {
        clearToken();
        setAuth({ status: "anon" });
      });
  }, []);
  const { route, sessionId, userId } = useHashRoute();

  // Every route — admin included — now sits behind the one user-token gate;
  // the role decides what renders inside.
  const signedIn = auth.status === "signed-in";
  if (!signedIn) {
    return auth.status === "checking" ? (
      <p className="empty">verifying saved token…</p>
    ) : (
      <SignInGate
        onSignedIn={(user, role) =>
          setAuth({ status: "signed-in", user, role })
        }
      />
    );
  }
  return (
    <Dashboard
      user={auth.user}
      role={auth.role}
      route={route}
      sessionId={sessionId}
      userId={userId}
      onSignOut={() => {
        // ADR 0011: a password session dies server-side too; a token
        // bearer is a harmless no-op. Best-effort either way.
        const token = storedToken();
        if (token) void createAuthApi().logout(token);
        clearToken();
        setAuth({ status: "anon" });
      }}
    />
  );
};

/** Everything behind the gate: header, live feed, and the role-scoped routes. */
const Dashboard = ({
  user,
  role,
  route,
  sessionId,
  userId,
  onSignOut,
}: {
  user: string;
  role: Role;
  route: Route;
  sessionId: string | null;
  userId: string | null;
  onSignOut: () => void;
}) => {
  const isAdmin = role === "admin";
  const [teamFilter, setTeamFilter] = useState<string>("all");
  const feed = useSessions(
    teamFilter === "all" ? null : teamFilter,
    5000,
    true,
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // ADR 0009: the global feedback entry — feature suggestions have no session
  // to anchor to, so the header is where they start.
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [feedbackSent, setFeedbackSent] = useState(false);

  // Team-scoped DRI filter: the roster feeds the admin's sessions dropdown.
  // Members see only their own sessions, so the filter (and the roster) is
  // admin-only UI; the hook itself polls slowly and keeps the last roster
  // across errors.
  const teams = useTeams();

  // Follow the newest session until the operator picks one.
  useEffect(() => {
    if (selectedId === null && feed.sessions.length > 0)
      setSelectedId(feed.sessions[0]!.session_id);
  }, [selectedId, feed.sessions]);

  // A hash deep link (e.g. from the admin sessions panel) wins over the default.
  useEffect(() => {
    if (sessionId !== null) setSelectedId(sessionId);
  }, [sessionId]);

  // The browser tab mirrors the route so history entries read at a glance.
  useEffect(() => {
    const label =
      route === "leaderboard"
        ? userId
          ? "Developer"
          : "Leaderboard"
        : route === "weekly"
          ? "Weekly report"
          : route === "compare"
            ? "Models"
            : route === "admin"
              ? "Admin"
              : route === "me"
                ? "Me"
                : "Sessions";
    document.title = `${label} · slopwatch`;
  }, [route, userId]);

  const selected =
    feed.sessions.find((s) => s.session_id === selectedId) ?? null;

  return (
    <>
      <header>
        <a className="brand" href="#/sessions">
          <span className="pulse" />
          slopwatch
        </a>
        <nav className="menu">
          <a href="#/sessions" className={route === "sessions" ? "active" : ""}>
            Sessions
          </a>
          <a href="#/compare" className={route === "compare" ? "active" : ""}>
            Models
            <span className="nav-new">new</span>
          </a>
          {isAdmin && (
            <a
              href="#/weekly"
              className={route === "weekly" ? "active" : ""}
              title="The team's week rolled up and critiqued by your own LLM key"
            >
              Weekly
              <span className="nav-new">new</span>
            </a>
          )}
          {isAdmin && (
            <a
              href="#/leaderboard"
              className={route === "leaderboard" ? "active" : ""}
            >
              Leaderboard
            </a>
          )}
          {isAdmin && (
            <a href="#/admin" className={route === "admin" ? "active" : ""}>
              Admin
            </a>
          )}
          <a href="#/me" className={route === "me" ? "active" : ""}>
            Me
          </a>
        </nav>
        <button className="nav-feedback" onClick={() => setFeedbackOpen(true)}>
          Feedback
        </button>
        {feedbackSent && (
          <span className="chip chip-live">✓ feedback sent</span>
        )}
        <span className={`live-pill ${feed.status}`}>
          {feed.status === "live" && <span className="pulse" />}
          {feed.status === "live"
            ? `live · ${feed.lastUpdated ? clock(feed.lastUpdated.toISOString()) : ""}`
            : feed.status === "down"
              ? "connection lost"
              : "connecting…"}
        </span>
        {/* The avatar chip is the human anchor — profile, usage, and sign-out live behind it. */}
        <a className="user-chip" href="#/me" title="My profile">
          <span className="avatar">{user.slice(0, 1).toUpperCase()}</span>
          <span className="chip-name">{user}</span>
        </a>
      </header>
      {feedbackOpen && (
        <FeedbackModal
          sessionId={null}
          onClose={() => setFeedbackOpen(false)}
          onSent={() => {
            setFeedbackOpen(false);
            setFeedbackSent(true);
            setTimeout(() => setFeedbackSent(false), 4000);
          }}
        />
      )}
      {route === "leaderboard" ? (
        isAdmin ? (
          <main className="full">
            <section>
              <div className="stage">
                {userId ? (
                  <DeveloperDetail userId={userId} />
                ) : (
                  <>
                    <h2 className="page-title">Developer leaderboard</h2>
                    <p className="page-sub">
                      Local-day spend ranks first; click a column header to
                      re-sort, a row to open the developer's history.
                    </p>
                    <LeaderboardView sessions={feed.sessions} />
                  </>
                )}
              </div>
            </section>
          </main>
        ) : (
          <NotAuthorized route="leaderboard" />
        )
      ) : route === "compare" ? (
        <main className="full">
          <section>
            <div className="stage">
              <h2 className="page-title">Model comparison</h2>
              <p className="page-sub">
                Two models side by side over the same window — what the team's
                real workloads actually cost each in tokens and requests.
              </p>
              <CompareView />
            </div>
          </section>
        </main>
      ) : route === "weekly" ? (
        isAdmin ? (
          <main className="full">
            <section>
              <div className="stage">
                <h2 className="page-title">Weekly report</h2>
                <p className="page-sub">
                  The team's week rolled up and critiqued — one stored report
                  per run, kept for reference.
                </p>
                <WeeklyReportView />
              </div>
            </section>
          </main>
        ) : (
          <NotAuthorized route="weekly" />
        )
      ) : route === "admin" ? (
        isAdmin ? (
          <main className="full">
            <section>
              <div className="stage">
                <AdminView user={user} />
              </div>
            </section>
          </main>
        ) : (
          <NotAuthorized route="admin" />
        )
      ) : route === "me" ? (
        <main className="full">
          <section>
            <div className="stage narrow">
              <MeView onSignOut={onSignOut} />
            </div>
          </section>
        </main>
      ) : (
        <main>
          <aside>
            {isAdmin && (
              <div className="rail-head">
                <span className="rail-count">
                  {feed.sessions.length}{" "}
                  {feed.sessions.length === 1 ? "session" : "sessions"}
                </span>
                <div className="filter-pill">
                  <svg
                    width="11"
                    height="11"
                    viewBox="0 0 12 12"
                    fill="none"
                    aria-hidden
                  >
                    <path
                      d="M1.5 2.5h9L7.3 6.4v3.2L4.7 8.2V6.4L1.5 2.5Z"
                      stroke="currentColor"
                      strokeWidth="1.1"
                      strokeLinejoin="round"
                    />
                  </svg>
                  <Select
                    label="Filter sessions by team"
                    value={teamFilter}
                    onChange={(next) => {
                      setTeamFilter(next);
                      setSelectedId(null);
                    }}
                    options={[
                      { value: "all", label: "All teams" },
                      ...teams.map((t) => ({
                        value: t.id,
                        label: t.name,
                      })),
                      { value: "unassigned", label: "Unassigned" },
                    ]}
                  />
                </div>
              </div>
            )}
            <SessionList
              sessions={feed.sessions}
              selectedId={selectedId}
              onSelect={setSelectedId}
            />
          </aside>
          <section>
            <div className="stage">
              {selected ? (
                <SessionDetail key={selected.session_id} summary={selected} />
              ) : (
                <p className="empty">
                  No sessions yet — they appear here as agents work.
                </p>
              )}
            </div>
          </section>
        </main>
      )}
      {/* One rocket for the whole dashboard. Full-width routes scroll the
          document; the viewport-locked sessions route scrolls the stage
          column — keyed by route so the button re-targets on navigation. */}
      <BackToTop key={route} />
    </>
  );
};
