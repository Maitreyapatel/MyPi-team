// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Projects: every project you can see, grouped by where it lives (Private first, then each team).
import { useId } from 'react';
import { api, part } from './api.js';
import { useApp, useLoad, useTitle } from './hooks.js';
import { to } from './routes.js';
import type { TeamDetail } from './types.js';
import { ErrorNote, ProjectCards, Waiting } from './ui.js';

function Group({ detail }: { detail: TeamDetail }) {
  const { team, projects, me: own, handbook } = detail;
  const id = useId();
  return (
    <section className="workspace" aria-labelledby={id}>
      <div className="workspace-head">
        <h2 id={id}>{team.personal ? 'Private' : team.name}</h2>
        <span className="muted small">
          {team.personal ? 'only you' : <a href={to.team(team.slug)}>team</a>}
          {own && (
            <>
              {' · '}
              <a href={to.team(team.slug, 'about')}>about you</a>
            </>
          )}
          {handbook && (
            <>
              {' · '}
              <a href={to.team(team.slug, 'handbook')}>handbook</a>
            </>
          )}
        </span>
      </div>
      {projects.length ? (
        <ProjectCards projects={projects} />
      ) : (
        <p className="muted hint">
          {team.personal
            ? 'A repository or folder you use MyPi in shows up here by itself.'
            : 'None yet. A private project’s Settings say how to move it here.'}
        </p>
      )}
    </section>
  );
}
export function Projects() {
  const { me } = useApp();
  useTitle('Projects');
  const key = me.teams.map((team) => team.id).join(',');
  const details = useLoad(
    () => Promise.all(me.teams.map((team) => api.get<TeamDetail>(`teams/${part(team.id)}`))),
    `projects:${key}`,
  );
  return (
    <>
      <div className="page-head">
        <h1>Projects</h1>
      </div>
      {!details.data ? (
        <Waiting error={details.error} retry={() => void details.reload()} />
      ) : (
        <div className="stack-lg">
          <ErrorNote text={details.error} />
          {details.data.map((detail) => (
            <Group key={detail.team.id} detail={detail} />
          ))}
        </div>
      )}
    </>
  );
}
