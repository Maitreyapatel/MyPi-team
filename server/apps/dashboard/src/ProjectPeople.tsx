// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// A project's Settings (who is in it, where it lives, the computers that have it, moving it,
// stopping its sync), and what changed in it (its Overview).
import { useMemo, useState, type ReactNode } from 'react';
import { toast } from '../../../vendor/mypi-client/apps/web/src/ui/Toast.js';
import { api, part } from './api.js';
import {
  activityText,
  day,
  MOVE_WHERE,
  MOVE_WHY,
  moveCommand,
  projectKeyAllows,
  visibility,
} from './format.js';
import { go, useAction, useApp, useLoad } from './hooks.js';
import { to } from './routes.js';
import type { ActivityRow, ProjectDetail } from './types.js';
import { Ago, CopyField, ErrorNote, Section, TypeToConfirm, Waiting } from './ui.js';

/** This many changes on the Overview: All activity has the last 100. */
const FEW = 8;

/** How to move the project into a team: with a computer, which knows the notes to leave out. */
function MoveToTeam() {
  const { me } = useApp();
  const teams = me.teams.filter((team) => !team.personal);
  const [slug, setSlug] = useState(teams[0]?.slug ?? '');
  return (
    <Section title="Move to a team">
      {teams.length ? (
        <div className="stack">
          <p>
            Everyone in the team will see this project: its notes, run results and comments. Notes
            from runs and the web will wait for a teammate’s OK again.
          </p>
          <p>{MOVE_WHY}</p>
          {teams.length > 1 && (
            <div className="form-row">
              <label htmlFor="move-team" className="field-label">
                Team
              </label>
              <select id="move-team" value={slug} onChange={(event) => setSlug(event.target.value)}>
                {teams.map((t) => (
                  <option key={t.id} value={t.slug}>
                    {t.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          <CopyField label={`${MOVE_WHERE}, run`} value={moveCommand(slug)} />
          <p className="muted small">A project cannot move back to your private workspace.</p>
        </div>
      ) : (
        <p className="muted">
          You are not in a team yet. Create one on <a href={to.teams()}>Teams</a>, then move this
          project into it.
        </p>
      )}
    </Section>
  );
}
function StopSyncing({ detail }: { detail: ProjectDetail }) {
  const { project, team } = detail;
  const { me } = useApp();
  // On a team's own server nothing is in a cloud.
  const copy = me.server.mode === 'cloud' ? 'cloud copy' : 'server’s copy';
  const action = useAction();
  const stop = () =>
    void action.run(async () => {
      await api.del(`projects/${part(project.id)}`);
      toast(`Stopped syncing ${project.name}.`);
      go(to.home());
    });
  return (
    <Section title="Stop syncing" danger>
      {team.personal ? (
        <p>
          This deletes the {copy} of this project: its notes, run results and session summaries. It
          stays off on all your computers, until you run <code>mypi cloud on</code> in its folder.
        </p>
      ) : (
        <p>
          This deletes the {copy} of this project for everyone in {team.name}: its notes, run
          results, votes and comments.
        </p>
      )}
      <p className="muted small">
        Notes already on a computer stay on that computer. Daily copies of the server keep deleted
        data for up to 14 days, and copies from before an update for up to 30.
      </p>
      <TypeToConfirm
        word={project.name}
        label={`Type the project name (${project.name}) to confirm`}
        button={`Stop syncing and delete the ${copy}`}
        busy={action.busy}
        onConfirm={stop}
      />
      <ErrorNote text={action.error} />
    </Section>
  );
}
/** A project's Settings. `children` go after its people, before moving and stopping it. */
export function People({ detail, children }: { detail: ProjectDetail; children?: ReactNode }) {
  const { me } = useApp();
  const { project, team, members } = detail;
  const owner = project.role === 'owner';
  const allows = projectKeyAllows(project.remote);
  const handbook = project.remote.startsWith('handbook:');
  return (
    <div className="stack-lg">
      <Section title="Where this project lives">
        <p>
          {team.personal ? (
            'This project is in your private workspace. '
          ) : (
            <>
              This project is in the team <a href={to.team(team.slug)}>{team.name}</a>.{' '}
            </>
          )}
          {visibility(team, handbook ? 'handbook' : 'project')}
        </p>
        <p className="muted small">
          The people who operate this server can read what is stored here.{' '}
          <a href="/privacy">Privacy</a>
        </p>
      </Section>
      <Section title="People">
        <ul className="rows">
          {members.map((person) => (
            <li key={person.id} className="row">
              <span className="row-main">
                <span>
                  <strong>{person.name}</strong>
                  {person.id === me.user.id && <span className="muted"> (you)</span>}
                </span>
                <span className="small muted">In this project since {day(person.joined)}</span>
              </span>
              <span className={person.role === 'owner' ? 'badge pinned' : 'badge'}>
                {person.role}
              </span>
            </li>
          ))}
        </ul>
        {!team.personal && (
          <p className="muted small">
            People join through the team. Invite them on the{' '}
            <a href={to.team(team.slug)}>{team.name} page</a>.
          </p>
        )}
      </Section>
      {children}
      {owner && team.personal && me.server.mode === 'cloud' && allows.move && <MoveToTeam />}
      {allows.stop &&
        (owner ? (
          <StopSyncing detail={detail} />
        ) : (
          <p className="muted small">Only a project owner can stop syncing this project.</p>
        ))}
    </div>
  );
}
/** The latest changes in a project, newest first: a few, or `all` (the last 100). */
export function Activity({ detail, all = false }: { detail: ProjectDetail; all?: boolean }) {
  const id = detail.project.id;
  const list = useLoad(
    () =>
      api.get<{ activity: ActivityRow[] }>(`projects/${part(id)}/activity`).then((r) => r.activity),
    `activity:${id}`,
  );
  const names = useMemo(() => new Map(detail.members.map((m) => [m.id, m.name])), [detail.members]);
  if (!list.data) return <Waiting error={list.error} retry={() => void list.reload()} />;
  if (!list.data.length) return <p className="muted">Nothing has happened here yet.</p>;
  const shown = all ? list.data : list.data.slice(0, FEW);
  return (
    <>
      <ul className="activity">
        {shown.map((row) => {
          // For changes to people, the target is a person's id.
          const about = row.action.startsWith('member.') && row.target ? names.get(row.target) : '';
          return (
            <li key={row.seq}>
              <span>
                <strong>{row.actor ?? 'Someone'}</strong> {activityText(row.action)}
                {about && about !== row.actor ? ` (${about})` : ''}
              </span>
              <span className="small muted">
                <Ago at={row.at} />
              </span>
            </li>
          );
        })}
      </ul>
      {all ? (
        <p className="small muted">
          The last 100 changes, newest first. Votes are not listed.{' '}
          <a href={to.project(id)}>Back to the overview</a>
        </p>
      ) : (
        list.data.length > FEW && (
          <p className="small">
            <a href={to.activity(id)}>All activity</a>
          </p>
        )
      )}
    </>
  );
}
