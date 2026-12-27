// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Operator → Team size (0.35.1): a team has up to ten people. One team may have more, when they reached out.
import { useState, type FormEvent } from 'react';
import { toast } from '../../../../vendor/mypi-client/apps/web/src/ui/Toast.js';
import { api } from '../api.js';
import { teamOf } from '../format.js';
import { useAction } from '../hooks.js';
import type { TeamSize } from '../types.js';
import { ErrorNote, Field, Section } from '../ui.js';

export function TeamSizes({ sizes, onChanged }: { sizes: TeamSize[]; onChanged: () => void }) {
  const action = useAction();
  const [team, setTeam] = useState('');
  const [people, setPeople] = useState('25');
  const change = (which: string, most: number | null) =>
    action.run(async () => {
      const now = await api.post<TeamSize>('admin/team-size', { team: which, people: most });
      toast(`${now.name} can have up to ${now.most} people.`);
      onChanged();
    });
  const save = (event: FormEvent) => {
    event.preventDefault();
    void change(teamOf(team), Number(people)).then((done) => done && setTeam(''));
  };
  return (
    <Section title="Team size">
      <p className="muted small">
        A team can have up to 10 people. Here you give one team another number. A team that is
        larger keeps its people.
      </p>
      <form className="form-grid" onSubmit={save}>
        <Field label="Team (its page’s address)">
          <input
            value={team}
            onChange={(event) => setTeam(event.target.value)}
            autoCapitalize="off"
            spellCheck={false}
            required
          />
        </Field>
        <Field label="People, at most">
          <input
            type="number"
            min={1}
            max={1000}
            value={people}
            onChange={(event) => setPeople(event.target.value)}
            required
          />
        </Field>
        <button className="primary" aria-disabled={action.busy}>
          Change
        </button>
      </form>
      <ErrorNote text={action.error} />
      {sizes.length > 0 && (
        <ul className="rows" aria-label="Teams with a size of their own">
          {sizes.map((size) => (
            <li key={size.slug} className="row">
              <span className="row-main">
                <strong>{size.name}</strong>
                <span className="small muted">
                  {size.slug} · {size.people} of {size.most} people
                </span>
              </span>
              <span className="row-side">
                <button
                  className="small"
                  aria-disabled={action.busy}
                  onClick={() => void change(size.slug, null)}
                >
                  As any team
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
