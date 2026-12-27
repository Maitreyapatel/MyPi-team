// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Operator → Who may sign up (0.35.1): everyone, whoever has a code, or nobody; and how many in a day.
import { useState, type FormEvent } from 'react';
import { toast } from '../../../../vendor/mypi-client/apps/web/src/ui/Toast.js';
import { api } from '../api.js';
import { useAction } from '../hooks.js';
import type { SignupStatus, WhoMay } from '../types.js';
import { ErrorNote, Field, Section } from '../ui.js';

const CHOICES: { who: WhoMay; title: string; text: string }[] = [
  {
    who: 'open',
    title: 'Open',
    text: 'Anyone with a GitHub account can sign up. GitHub has checked their address.',
  },
  {
    who: 'code',
    title: 'With a code',
    text: 'Someone needs a code from you, or an invite from a teammate.',
  },
  {
    who: 'closed',
    title: 'Closed',
    text: 'Nobody new comes in, not with a code or an invite either.',
  },
];
/** What Open still needs, each with where to do it. */
const NEEDS = {
  github: 'Set up “Sign in with GitHub” below. It is how a new person’s address is checked.',
  name: 'Say who runs this server, below. The privacy page and the terms name them.',
};
export function SignUp({ signup, onChanged }: { signup: SignupStatus; onChanged: () => void }) {
  const action = useAction();
  const [who, setWho] = useState(signup.who);
  const [perDay, setPerDay] = useState(String(signup.perDay));
  // Another change on this page may have closed it: the choice shown follows the server's.
  const [seen, setSeen] = useState(signup);
  if (seen.who !== signup.who || seen.perDay !== signup.perDay) {
    setSeen(signup);
    setWho(signup.who);
    setPerDay(String(signup.perDay));
  }
  const save = (event: FormEvent) => {
    event.preventDefault();
    void action.run(async () => {
      await api.post('admin/signup', { who, perDay: Number(perDay) });
      toast('Saved.');
      onChanged();
    });
  };
  const missing = signup.missing.map((need) => NEEDS[need]);
  const waits = signup.who === 'open' && signup.now !== 'open';
  return (
    <Section title="Who may sign up">
      {waits && (
        <p className="notice warn" role="alert">
          You chose Open. Until this is done, people need a code: {missing.join(' ')}
        </p>
      )}
      {!signup.seesCallers && (
        <p className="notice warn" role="status">
          This server does not see people’s network addresses, so its limits for one network count
          everyone together. Start it with <code>--ip-header</code> or <code>--trust-proxy</code>.
        </p>
      )}
      <form className="stack" onSubmit={save}>
        <fieldset className="choices">
          <legend className="field-label">New accounts</legend>
          {CHOICES.map((choice) => {
            const off = choice.who === 'open' && signup.who !== 'open' && missing.length > 0;
            return (
              <label key={choice.who}>
                <input
                  type="radio"
                  name="who"
                  value={choice.who}
                  checked={who === choice.who}
                  disabled={off}
                  onChange={() => setWho(choice.who)}
                />
                <span>
                  <strong>{choice.title}</strong>
                  <span className="small muted">{choice.text}</span>
                  {off && <span className="small">First: {missing.join(' ')}</span>}
                </span>
              </label>
            );
          })}
        </fieldset>
        <Field
          label="New accounts a day, at most"
          hint={`${signup.today} in the last 24 hours. People with a code or an invite may go to twice the number.`}
        >
          <input
            type="number"
            min={1}
            max={10_000}
            value={perDay}
            onChange={(event) => setPerDay(event.target.value)}
            required
          />
        </Field>
        <div>
          <button className="primary" aria-disabled={action.busy}>
            Save
          </button>
        </div>
        <ErrorNote text={action.error} />
      </form>
      <p className="muted small">
        Everyone who has an account signs in as always, whatever you choose here.
      </p>
    </Section>
  );
}
