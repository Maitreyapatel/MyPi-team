// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// The frame around every screen: the client's shell (vendored) with the cloud's model, the page
// for the current route, and the footer. Today's data is read here once and shared with the shell.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Shell } from '../../../vendor/mypi-client/apps/web/src/shell/Shell.js';
import { ToastHost } from '../../../vendor/mypi-client/apps/web/src/ui/Toast.js';
import { Account } from './Account.js';
import { AgentsPage, ExpertPage } from './agents/Agents.js';
import { api, onServerUpdate } from './api.js';
import { BoardPage } from './board/Board.js';
import { ResultsPage } from './results/Results.js';
import { GoalPage } from './board/Goal.js';
import { MemoryHistory, MemoryHome, MemoryKept } from './Memory.js';
import { AppContext, useApp, useLoad, useRoute, useTitle, type App as AppValue } from './hooks.js';
import { Operator } from './Operator.js';
import { PeoplePage } from './people/People.js';
import { PersonPage } from './people/Person.js';
import { ThreadPage } from './people/Thread.js';
import { YourMyPiPage } from './people/YourMyPi.js';
import { Project } from './Project.js';
import { researchTarget, to, type Route } from './routes.js';
import { Projects } from './Projects.js';
import { Search } from './Search.js';
import { cloudModel, serverName } from './shell.js';
import { Team } from './Team.js';
import { Teams } from './Teams.js';
import { TodayContext, useToday } from './today/load.js';
import { Today } from './Today.js';
import type { Me } from './types.js';
import { Logo, Waiting } from './ui.js';
import { WorkPage } from './work/Work.js';

function Missing() {
  useTitle('Not found');
  return (
    <div className="center">
      <h1>Nothing here</h1>
      <p className="muted">This page does not exist, or the link is old.</p>
      <p>
        <a className="button" href={to.home()}>
          Go to Today
        </a>
      </p>
    </div>
  );
}
/** A run Today lists: off to its result here, or to the page of the computer that runs it. */
function Forward({ target }: { target: string | null }) {
  useEffect(() => {
    if (target) location.replace(target);
  }, [target]);
  return target ? <p className="muted waiting">Opening…</p> : <Missing />;
}
function Page({ route }: { route: Route }) {
  const { me } = useApp();
  switch (route.page) {
    case 'home':
      return <Today />;
    case 'projects':
      return <Projects />;
    case 'memory':
      return <MemoryHome />;
    case 'memory-history':
      return (
        <MemoryHistory key={`${route.project}:${route.q}`} project={route.project} q={route.q} />
      );
    case 'memory-kept':
      return <MemoryKept />;
    case 'teams':
      return <Teams />;
    case 'project':
      return <Project key={route.id} route={route} />;
    case 'team':
      return <Team key={route.team} team={route.team} tab={route.tab} />;
    case 'people':
      return <PeoplePage />;
    case 'person':
      return <PersonPage key={route.person} id={route.person} />;
    case 'thread':
      return <ThreadPage key={route.thread} id={route.thread} />;
    case 'your-mypi':
      return <YourMyPiPage />;
    case 'agents':
      return <AgentsPage key={route.project ?? ''} project={route.project} />;
    case 'expert':
      return <ExpertPage key={route.uid} uid={route.uid} />;
    case 'search':
      return <Search q={route.q} />;
    case 'account':
      return <Account tab={route.tab} />;
    case 'operator':
      return me.user.operator ? <Operator /> : <Missing />;
    case 'work':
      return <WorkPage route={route} />;
    case 'board':
      return <BoardPage show={route.show} />;
    case 'goal':
      return <GoalPage key={route.goal} id={route.goal} />;
    case 'results':
      return <ResultsPage team={route.team} weeks={route.weeks} project={route.project} />;
    case 'research':
      return <Forward target={researchTarget(route.ref)} />;
    case 'missing':
      return <Missing />;
  }
}
/** Where the route points, without its filters: focus moves to the page when this changes. */
const place = (route: Route) => {
  switch (route.page) {
    case 'project':
      return `p/${route.id}`;
    case 'team':
      return `t/${route.team}`;
    case 'person':
      return `person/${route.person}`;
    case 'thread':
      return `thread/${route.thread}`;
    case 'board':
      return `board/${route.show ?? ''}`;
    case 'goal':
      return `goal/${route.goal}`;
    case 'results':
      return `results/${route.team ?? ''}`;
    case 'expert':
      return `agents/${route.uid}`;
    default:
      return route.page;
  }
};

/** The page in the shell, with Today's data for both. */
function Framed({ route }: { route: Route }) {
  const { me } = useApp();
  const today = useToday(me.user.id, me.defaultComputer ?? null);
  const projects = useLoad(
    () => api.get<{ projects: { id: string; name: string }[] }>('projects').then((r) => r.projects),
    `rail-projects:${me.teams.map((t) => t.id).join(',')}`,
  );
  const [updatedTo, setUpdatedTo] = useState<string | null>(null);
  useEffect(() => onServerUpdate(setUpdatedTo), []);
  const here = place(route);
  const first = useRef(true);
  useEffect(() => {
    // After moving to another page, start at its top: for the eyes and for the keyboard.
    if (first.current) first.current = false;
    else {
      window.scrollTo(0, 0);
      document.getElementById('main')?.focus({ preventScroll: true });
    }
  }, [here]);
  const merged = today.merged;
  const model = cloudModel({
    me,
    views: today.views,
    projects: projects.data,
    today: merged && {
      needs: merged.feed.needs.length,
      working: merged.working,
      projects: merged.projects,
    },
    route,
  });
  const { server } = me;
  return (
    <TodayContext.Provider value={today}>
      <button className="skip" onClick={() => document.getElementById('main')?.focus()}>
        Skip to the page
      </button>
      <Shell model={model}>
        {updatedTo && (
          <div className="update-banner" role="status">
            <span>
              {serverName(me)} was updated to version {updatedTo}. Reload to use it.
            </span>
            <button className="primary" onClick={() => window.location.reload()}>
              Reload
            </button>
          </div>
        )}
        <div id="main" className="page" tabIndex={-1}>
          <Page route={route} />
        </div>
        <footer className="foot small muted">
          <span>
            {server.name} · {server.version}
          </span>
          <a href="/privacy">Privacy</a>
          <a href="/terms">Terms</a>
        </footer>
      </Shell>
    </TodayContext.Provider>
  );
}
export function App() {
  const me = useLoad(() => api.get<Me>('me'), 'me');
  const route = useRoute();
  const reloadMe = me.reload;
  const value = useMemo<AppValue | null>(
    () => (me.data ? { me: me.data, reloadMe } : null),
    [me.data, reloadMe],
  );
  if (!value)
    return (
      <div className="center boot">
        <Logo />
        <Waiting error={me.error} retry={() => void me.reload()} />
      </div>
    );
  return (
    <AppContext.Provider value={value}>
      <Framed route={route} />
      <ToastHost />
    </AppContext.Provider>
  );
}
