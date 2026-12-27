// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Operator → Sign in with GitHub (0.35.1): the two keys of the server's OAuth app on GitHub. They are pasted
// here and work at once. The secret goes to the server and never comes back.
import { useState, type FormEvent } from 'react';
import { toast } from '../../../../vendor/mypi-client/apps/web/src/ui/Toast.js';
import { api } from '../api.js';
import { plural } from '../format.js';
import { useAction, useLoad } from '../hooks.js';
import type { GithubSignInStatus } from '../types.js';
import { ConfirmButton, CopyField, ErrorNote, Field, Section, Waiting } from '../ui.js';

const NEW_APP = 'https://github.com/settings/applications/new';
const WHERE = 'admin/github-signin';
function Keys({
  replacing,
  onSaved,
  onCancel,
}: {
  replacing: boolean;
  onSaved: (status: GithubSignInStatus) => void;
  onCancel?: () => void;
}) {
  const action = useAction();
  const [id, setId] = useState('');
  const [secret, setSecret] = useState('');
  const save = (event: FormEvent) => {
    event.preventDefault();
    void action.run(async () => {
      const status = await api.post<GithubSignInStatus>(WHERE, { id, secret });
      setSecret('');
      onSaved(status);
    });
  };
  return (
    <form className="stack" onSubmit={save} autoComplete="off">
      <div className="form-grid">
        <Field label="Client ID">
          <input
            value={id}
            onChange={(event) => setId(event.target.value)}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            required
          />
        </Field>
        <Field label="Client secret">
          <input
            type="password"
            value={secret}
            onChange={(event) => setSecret(event.target.value)}
            autoComplete="new-password"
            required
          />
        </Field>
      </div>
      <div className="actions">
        <button className="primary" aria-disabled={action.busy}>
          {replacing ? 'Replace the keys' : 'Save the keys'}
        </button>
        {onCancel && (
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
      <p className="muted small">
        They work at once: no restart is needed. The server keeps the secret in a file of its own,
        and never shows it again.
      </p>
      <ErrorNote text={action.error} />
    </form>
  );
}
export function GithubSignIn({ onChanged }: { onChanged: () => void }) {
  const loaded = useLoad(() => api.get<GithubSignInStatus>(WHERE), 'github-signin');
  const action = useAction();
  const [replacing, setReplacing] = useState(false);
  const status = loaded.data;
  const saved = (next: GithubSignInStatus) => {
    loaded.set(next);
    setReplacing(false);
    toast(
      next.checked
        ? 'Saved. GitHub knows these keys.'
        : 'Saved. GitHub did not say whether it knows them: try signing in.',
    );
    onChanged();
  };
  const remove = () =>
    void action.run(async () => {
      const next = await api.del<GithubSignInStatus>(WHERE);
      loaded.set(next);
      toast(
        next.closed
          ? 'Removed. Sign-up is back to “With a code”, since Open needs GitHub.'
          : 'Removed.',
      );
      onChanged();
    });
  if (!status)
    return (
      <Section title="Sign in with GitHub">
        <Waiting error={loaded.error} retry={() => void loaded.reload()} />
      </Section>
    );
  const locked = status.only
    ? `${plural(status.only, 'person', 'people')} can sign in only with GitHub, and would be locked out.`
    : '';
  return (
    <Section title="Sign in with GitHub">
      {status.problem && (
        <p className="notice error" role="alert">
          Signing in with GitHub is off. {status.problem}
        </p>
      )}
      {status.set ? (
        <>
          <ul className="rows" aria-label="Sign in with GitHub">
            <li className="row">
              <span className="row-main">
                <strong>It is set up</strong>
                <span className="small muted">
                  Client ID <code>{status.id}</code>
                </span>
                {status.source === 'env' && (
                  <span className="small muted">
                    The keys come from the server’s settings file, which wins. Change them there.
                  </span>
                )}
              </span>
              {status.source === 'file' && !replacing && (
                <span className="row-side">
                  <button className="small" onClick={() => setReplacing(true)}>
                    Replace
                  </button>
                  <ConfirmButton
                    label="Remove"
                    question={`Remove the keys? ${locked}`.trim()}
                    yes="Yes, remove them"
                    small
                    danger
                    busy={action.busy}
                    onConfirm={remove}
                  />
                </span>
              )}
            </li>
          </ul>
          <ErrorNote text={action.error} />
          {replacing && <Keys replacing onSaved={saved} onCancel={() => setReplacing(false)} />}
          <CopyField label="Its callback address on GitHub" value={status.callback} />
        </>
      ) : (
        <>
          <ol className="steps">
            <li>
              Open{' '}
              <a href={NEW_APP} target="_blank" rel="noreferrer">
                a new OAuth app on GitHub
              </a>
              . It is under Settings → Developer settings → OAuth Apps → New OAuth App.
            </li>
            <li>
              Give it a name people will know, such as MyPi Cloud. Enter these two addresses there:
              <CopyField label="Homepage URL" value={new URL(status.callback).origin} />
              <CopyField label="Authorization callback URL" value={status.callback} />
            </li>
            <li>
              Press Register application, then Generate a new client secret. Paste both keys here:
            </li>
          </ol>
          <Keys replacing={false} onSaved={saved} />
        </>
      )}
      <p className="muted small">
        MyPi asks GitHub for a person’s name and email address, and nothing of their repositories.
        This is not the GitHub App for pull requests, which is further down.
      </p>
    </Section>
  );
}
