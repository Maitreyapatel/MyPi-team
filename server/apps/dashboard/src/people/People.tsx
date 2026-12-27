// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// People (0.35, `#/people`): who is in your teams, by name, and whether each one's MyPi answers. Then the
// threads that are open. It counts nothing about a person, and does not say when they were last
// here. The client's own page (vendored people/People.tsx) with the server's data.
import { takesWords } from '../../../../vendor/mypi-client/apps/web/src/people/model.js';
import { Mark, ThreadRows } from '../../../../vendor/mypi-client/apps/web/src/people/parts.js';
import { api } from '../api.js';
import { useApp, useEvery, useLoad, useTitle } from '../hooks.js';
import { to } from '../routes.js';
import type { PeopleTeam, PeopleView } from '../types.js';
import { ErrorNote, Waiting } from '../ui.js';
import { EVERY, lineOf } from './model.js';

/** You first, then the others by name, as they come. */
function Rows({ people, me }: { people: PeopleTeam['people']; me: string }) {
  const rows = [...people.filter((p) => p.id === me), ...people.filter((p) => p.id !== me)];
  return (
    <ul className="person-rows">
      {rows.map((p) => {
        const you = p.id === me;
        return (
          <li key={p.id}>
            <a className="person-row" href={you ? to.yourMyPi() : to.person(p.id)}>
              <Mark name={p.name} mypi={you} />
              <span className="person-main">
                <strong>{you ? 'You: Your MyPi' : p.name}</strong>
                <span className={p.on ? 'small good' : 'small muted'}>{takesWords(p, you)}</span>
              </span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}
export function PeoplePage() {
  const { me } = useApp();
  useTitle('People');
  const people = useLoad(() => api.get<PeopleView>('people'), 'people');
  useEvery(EVERY, () => void people.reload());
  if (!people.data) return <Waiting error={people.error} retry={() => void people.reload()} />;
  const { teams, threads } = people.data;
  if (!teams.length)
    return (
      <section className="people">
        <h1>People</h1>
        <div className="empty">
          <p>You are not in a team yet. Your teammates and their MyPis show here.</p>
          <p>
            <a href={to.teams()}>Teams</a> says how to start or join one.
          </p>
        </div>
      </section>
    );
  const one = teams.length === 1 ? teams[0]! : null;
  const mayInvite = (id: string) => me.teams.find((team) => team.id === id)?.role !== 'member';
  return (
    <section className="people">
      <header className="today-head">
        <h1>People</h1>
        <p className="muted">
          {one ? `${one.team.name} · ` : ''}Ask a teammate&apos;s MyPi, or ask for work.
        </p>
      </header>
      <ErrorNote text={people.error} />
      <div className="people-grid">
        <div className="people-teams">
          {teams.map(({ team, people: inTeam }) => (
            <section key={team.id} aria-label={team.name}>
              {!one && <h2>{team.name}</h2>}
              <Rows people={inTeam} me={me.user.id} />
              {inTeam.length < 2 && (
                <p className="small muted">
                  Nobody else is here yet.{' '}
                  {mayInvite(team.id) && (
                    <a href={to.team(team.id, 'invites')}>Invite a teammate</a>
                  )}
                </p>
              )}
            </section>
          ))}
        </div>
        <section className="today-part" aria-labelledby="people-open">
          <h2 id="people-open">Open threads</h2>
          {threads.length ? (
            <ThreadRows
              threads={threads.map((t) => lineOf(t, me.user.id, me.teams))}
              hrefOf={to.thread}
              withName
            />
          ) : (
            <p className="muted">Nothing is open. Choose a person to ask.</p>
          )}
        </section>
      </div>
    </section>
  );
}
