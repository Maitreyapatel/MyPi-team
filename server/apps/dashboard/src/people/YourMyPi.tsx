// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Your MyPi (0.35, `#/you/agent`), to read only: whether it is on in each of your teams, and what it takes
// there. It is changed at your computer, which has your page, your rules and what it did. The words
// are the client's own (vendored people/YourMyPi.tsx, for a browser that may not change them).
import { Mark, SwitchText } from '../../../../vendor/mypi-client/apps/web/src/people/parts.js';
import { andList } from '../../../../vendor/mypi-client/apps/web/src/sync.js';
import { api } from '../api.js';
import { useEvery, useLoad, useTitle } from '../hooks.js';
import { to } from '../routes.js';
import type { PeopleView } from '../types.js';
import { ErrorNote, Waiting } from '../ui.js';
import { YourComputer } from './computers.js';
import { EVERY } from './model.js';

export function YourMyPiPage() {
  useTitle('Your MyPi');
  const people = useLoad(() => api.get<PeopleView>('people'), 'people');
  useEvery(EVERY, () => void people.reload());
  if (!people.data) return <Waiting error={people.error} retry={() => void people.reload()} />;
  const { teams } = people.data;
  const named = (on: boolean) => teams.filter((t) => t.yours.on === on).map((t) => t.team.name);
  const [on, off] = [named(true), named(false)];
  return (
    <section className="people my-mypi">
      <header className="project-head">
        <p className="crumb small">
          <a href={to.people()}>People</a>
        </p>
        <div className="person-name">
          <Mark name="" mypi />
          <h1>Your MyPi</h1>
        </div>
        {teams.length > 0 && (
          <p className="project-sub">
            {on.length > 0 && <span className="good">On in {andList(on)}</span>}
            {off.length > 0 && <span>Off in {andList(off)}</span>}
          </p>
        )}
      </header>
      <ErrorNote text={people.error} />
      {teams.length ? (
        <section className="my-teams" aria-label="In your team">
          <div className="notice small">
            <p>
              {on.length ? 'Change this' : 'Turn it on'} at your computer:{' '}
              <code>mypi team agent{on.length ? '' : ' on'}</code>
            </p>
            <p>
              The page about you, your rules and what it did are on{' '}
              <YourComputer route="team/agent" hash={to.yourMyPi()} />.
            </p>
          </div>
          {teams.map(({ team, yours }) => (
            <SwitchText key={team.id} team={{ name: team.name, ...yours }} />
          ))}
        </section>
      ) : (
        <div className="empty">
          <p>Your MyPi answers your teammates. You are not in a team yet.</p>
          <p>
            <a href={to.teams()}>Teams</a> says how to start or join one.
          </p>
        </div>
      )}
    </section>
  );
}
