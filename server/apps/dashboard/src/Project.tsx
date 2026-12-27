// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// A project's page (0.29), as on the client: its name, who can see it, and four tabs. Overview says
// what goes on, Work lists its runs and your sessions in it, Knowledge has its notes and what its
// runs tried, and Settings has its people and the computers that have it. A run's result opens
// under Work.
import { useState } from 'react';
import { api, part } from './api.js';
import { visibility } from './format.js';
import { useLoad, useTitle } from './hooks.js';
import { NotePage } from './NotePage.js';
import { Notes } from './Notes.js';
import { ProjectComputers } from './ProjectComputers.js';
import { ProjectOverview } from './ProjectOverview.js';
import { People } from './ProjectPeople.js';
import { to, type ProjectTab, type Route } from './routes.js';
import { RunPage } from './Run.js';
import { ProjectTried } from './tried/Tried.js';
import type { ProjectDetail } from './types.js';
import { ProjectSource, Unavailable, Waiting } from './ui.js';
import { ProjectWork } from './work/Work.js';

type ProjectRoute = Extract<Route, { page: 'project' }>;
const TABS: [ProjectTab, string][] = [
  ['overview', 'Overview'],
  ['work', 'Work'],
  ['knowledge', 'Knowledge'],
  ['settings', 'Settings'],
];
export function Project({ route }: { route: ProjectRoute }) {
  const id = route.id;
  const detail = useLoad(() => api.get<ProjectDetail>(`projects/${part(id)}`), `project:${id}`);
  // One owner for the tab's title: an open result adds its name, and leaving it takes it away.
  const [runName, setRunName] = useState<string | null>(null);
  const name = detail.data?.project.name;
  const failed = !detail.data && !!detail.error;
  useTitle(
    failed
      ? 'Project not available'
      : name
        ? route.run && runName
          ? `${runName} · ${name}`
          : name
        : 'Project',
  );
  if (!detail.data)
    return (
      <>
        <nav className="crumbs small" aria-label="Where you are">
          <a href={to.home()}>Today</a>
        </nav>
        {failed ? (
          <Unavailable
            title="This project is not available"
            error={detail.error}
            retry={() => void detail.reload()}
          />
        ) : (
          <Waiting error="" />
        )}
      </>
    );
  const { project, team } = detail.data;
  // Your own project and a handbook have their own tab on the workspace's page.
  const back =
    project.remote === 'me:'
      ? 'about'
      : project.remote.startsWith('handbook:')
        ? 'handbook'
        : 'projects';
  const reload = () => void detail.reload();
  return (
    <section className="project">
      <nav className="crumbs small" aria-label="Where you are">
        <a href={to.home()}>Today</a>
        <span aria-hidden="true">/</span>
        <a href={to.team(team.slug, back)}>{team.personal ? 'Private' : team.name}</a>
      </nav>
      <header className="project-head">
        <h1>{project.name}</h1>
        <p className="project-sub">
          <span>
            <span className={team.personal ? 'badge' : 'badge team'}>
              {team.personal ? 'private' : 'team'}
            </span>{' '}
            {visibility(team)}
          </span>
          <ProjectSource remote={project.remote} />
        </p>
        <nav className="tabs" aria-label="Project pages">
          {TABS.map(([tab, label]) => (
            <a
              key={tab}
              href={to.project(id, tab)}
              // A result is under Work, and every change under Overview: the tab stays marked.
              aria-current={route.tab === tab ? 'page' : undefined}
            >
              {label}
            </a>
          ))}
        </nav>
      </header>
      {route.tab === 'overview' && <ProjectOverview detail={detail.data} all={route.activity} />}
      {route.tab === 'work' &&
        (route.run ? (
          <RunPage key={route.run} detail={detail.data} uid={route.run} onName={setRunName} />
        ) : (
          <ProjectWork detail={detail.data} choice={route.work} />
        ))}
      {route.tab === 'knowledge' &&
        (route.note ? (
          <NotePage key={route.note} detail={detail.data} uid={route.note} onChanged={reload} />
        ) : route.tried ? (
          <ProjectTried detail={detail.data} />
        ) : (
          <Notes
            detail={detail.data}
            status={route.status}
            q={route.q}
            topic={route.topic}
            computer={route.computer}
            onChanged={reload}
          />
        ))}
      {route.tab === 'settings' && (
        <People detail={detail.data}>
          <ProjectComputers detail={detail.data} />
        </People>
      )}
    </section>
  );
}
