// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Operator → Who runs this server (0.35.1): a name, where to write, and whose law holds. The privacy page
// and the terms show them.
import { useState, type FormEvent } from 'react';
import { toast } from '../../../../vendor/mypi-client/apps/web/src/ui/Toast.js';
import { api } from '../api.js';
import { useAction } from '../hooks.js';
import type { WhoRunsIt } from '../types.js';
import { ErrorNote, Field, Section } from '../ui.js';

export function WhoRuns({
  whoRuns,
  cloud,
  onChanged,
}: {
  whoRuns: WhoRunsIt;
  cloud: boolean;
  onChanged: () => void;
}) {
  const action = useAction();
  const [name, setName] = useState(whoRuns.name);
  const [write, setWrite] = useState(whoRuns.write);
  const [law, setLaw] = useState(whoRuns.law);
  const save = (event: FormEvent) => {
    event.preventDefault();
    void action.run(async () => {
      const saved = await api.post<WhoRunsIt>('admin/who-runs', { name, write, law });
      setName(saved.name);
      setWrite(saved.write);
      setLaw(saved.law);
      toast('Saved.');
      onChanged();
    });
  };
  return (
    <Section title="Who runs this server">
      <p className="muted small">
        The <a href="/privacy">privacy page</a> and the <a href="/terms">terms</a> show this.
      </p>
      <form className="stack" onSubmit={save}>
        <Field label="Name" hint="A person or an organisation.">
          <input value={name} maxLength={100} onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field
          label="Where to write"
          hint={`An email address, or a page that starts with https://.${cloud ? ' Empty: the Reach out form.' : ''}`}
        >
          <input
            value={write}
            maxLength={200}
            onChange={(event) => setWrite(event.target.value)}
            autoCapitalize="off"
            spellCheck={false}
          />
        </Field>
        {cloud && (
          <Field
            label="Whose law holds"
            hint="A state or a country, for the terms, such as “Oregon, USA”. Empty: the US state where that person lives."
          >
            <input value={law} maxLength={100} onChange={(event) => setLaw(event.target.value)} />
          </Field>
        )}
        <div>
          <button className="primary" aria-disabled={action.busy}>
            Save
          </button>
        </div>
        <ErrorNote text={action.error} />
      </form>
    </Section>
  );
}
