// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Teams: the teams you are in, and making a new one.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { toast } from '../../../vendor/mypi-client/apps/web/src/ui/Toast.js';
import { api, part } from './api.js';
import { plural, roleName } from './format.js';
import { go, useAction, useApp, useLoad, useTitle } from './hooks.js';
import { to } from './routes.js';
import type { TeamDetail, TeamWorkspace } from './types.js';
import { ErrorNote, Field, Waiting } from './ui.js';

function NewTeam({ onDone }: { onDone: () => void }) {
  const { reloadMe } = useApp();
  const [name, setName] = useState('');
  const action = useAction();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void action.run(async () => {
      const team = await api.post<TeamWorkspace>('teams', { name: name.trim() });
      await reloadMe();
      toast(`Team ${team.name} created.`);
      go(to.team(team.slug, 'invites'));
    });
  };
  return (
    <form className="card new-team" onSubmit={submit}>
      <h2>New team</h2>
      <p className="muted small">People you invite see the projects you put in it.</p>
      <Field label="Team name">
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          minLength={2}
          maxLength={60}
          required
          autoFocus
        />
      </Field>
      <ErrorNote text={action.error} />
      <div className="actions">
        <button className="primary" disabled={name.trim().length < 2} aria-disabled={action.busy}>
          Create team
        </button>
        <button type="button" onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}
export function Teams() {
  const { me } = useApp();
  useTitle('Teams');
  const cloud = me.server.mode === 'cloud';
  const teams = me.teams.filter((team) => !team.personal);
  const key = teams.map((team) => team.id).join(',');
  const details = useLoad(
    () => Promise.all(teams.map((team) => api.get<TeamDetail>(`teams/${part(team.id)}`))),
    `teams:${key}`,
  );
  const [creating, setCreating] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const giveBack = useRef(false);
  useEffect(() => {
    // When the form closes, the keyboard's focus returns to the button that opened it.
    if (!creating && giveBack.current) {
      giveBack.current = false;
      button.current?.focus();
    }
  }, [creating]);
  return (
    <>
      <div className="page-head with-action">
        <h1>Teams</h1>
        {cloud && !creating && (
          <button ref={button} onClick={() => setCreating(true)}>
            New team
          </button>
        )}
      </div>
      {creating && (
        <NewTeam
          onDone={() => {
            giveBack.current = true;
            setCreating(false);
          }}
        />
      )}
      {!details.data ? (
        <Waiting error={details.error} retry={() => void details.reload()} />
      ) : details.data.length ? (
        <ul className="rows">
          {details.data.map(({ team, members, projects, handbook }) => (
            <li key={team.id} className="row">
              <span className="row-main">
                <a href={to.team(team.slug)}>
                  <strong>{team.name}</strong>
                </a>
                <span className="small muted">
                  {plural(members.length, 'person', 'people')} ·{' '}
                  {plural(projects.length, 'project')}
                  {handbook ? ` · ${plural(handbook.notes, 'handbook note')}` : ''} · you are{' '}
                  {roleName(team.role)}
                </span>
              </span>
              <span className="row-side">
                <a className="button small" href={to.team(team.slug)}>
                  Open
                </a>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">
          You are in no team yet.{' '}
          {cloud ? 'Make one, or open an invite link someone sent you.' : 'Ask for an invite link.'}
        </p>
      )}
    </>
  );
}
