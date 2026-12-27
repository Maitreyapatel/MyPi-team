// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Operator: what people wrote through Reach out, who may sign up, signing in with GitHub, who runs this
// server, how much is on it, team sizes, codes for new accounts, and the MyPi GitHub App.
import { useState, type FormEvent } from 'react';
import { api } from './api.js';
import { day, expiry, when } from './format.js';
import { useAction, useApp, useLoad, useTitle } from './hooks.js';
import type { GithubAppStatus, Overview } from './types.js';
import { GithubSignIn } from './operator/GithubSignIn.js';
import { Requests } from './operator/Requests.js';
import { SignUp } from './operator/SignUp.js';
import { TeamSizes } from './operator/TeamSizes.js';
import { WhoRuns } from './operator/WhoRuns.js';
import { CopyField, ErrorNote, Field, Section, Waiting } from './ui.js';

type Count =
  | 'accounts'
  | 'newAccounts'
  | 'teams'
  | 'projects'
  | 'notes'
  | 'runs'
  | 'activeComputers';
const COUNTS: { key: Count; label: string }[] = [
  { key: 'accounts', label: 'Accounts' },
  { key: 'newAccounts', label: 'New this week' },
  { key: 'teams', label: 'Teams' },
  { key: 'projects', label: 'Projects' },
  { key: 'notes', label: 'Notes' },
  { key: 'runs', label: 'Run results' },
  { key: 'activeComputers', label: 'Computers active this week' },
];
function NewCode({ onMade }: { onMade: () => void }) {
  const [label, setLabel] = useState('');
  const [uses, setUses] = useState(1);
  const [days, setDays] = useState(30);
  const [code, setCode] = useState('');
  const action = useAction();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void action.run(async () => {
      const made = await api.post<{ code: string }>('admin/codes', {
        label: label.trim(),
        uses,
        ...(days > 0 ? { days } : {}),
      });
      setCode(made.code);
      setLabel('');
      onMade();
    });
  };
  return (
    <>
      <form className="form-grid" onSubmit={submit}>
        <Field label="Label (who it is for)">
          <input value={label} maxLength={80} onChange={(event) => setLabel(event.target.value)} />
        </Field>
        <Field label="Sign-ups it allows">
          <input
            type="number"
            min={1}
            max={1000}
            value={uses}
            onChange={(event) => setUses(Math.max(1, Number(event.target.value) || 1))}
          />
        </Field>
        <Field label="Days it works (0: no end)">
          <input
            type="number"
            min={0}
            max={365}
            value={days}
            onChange={(event) => setDays(Math.max(0, Number(event.target.value) || 0))}
          />
        </Field>
        <button className="primary" aria-disabled={action.busy}>
          Create beta code
        </button>
      </form>
      <ErrorNote text={action.error} />
      {code && (
        <div className="card kept made">
          <CopyField label="New beta code" value={code} />
          <p className="small">Copy it now. It is shown only once: the server keeps a hash.</p>
        </div>
      )}
    </>
  );
}
/** The daily copies: a failing one (a disk that is not mounted) shows at the top of the page. */
function Backups({ backups }: { backups: Overview['backups'] }) {
  const failing = backups.filter((b) => !b.ok);
  return (
    <Section title="Daily copies">
      {failing.map((b) => (
        <p key={b.target} className="notice error" role="alert">
          The daily copy to <code>{b.target}</code> failed on {day(b.at)}: {b.error}{' '}
          {b.lastCopy ? `The last copy there is from ${day(b.lastCopy)}.` : ''} Fix the folder or
          the server’s <code>--backup-to</code>, then restart it.
        </p>
      ))}
      {backups.length ? (
        <ul className="rows" aria-label="Daily copies">
          {backups.map((b) => (
            <li key={b.target} className="row">
              <span className="row-main">
                <strong>
                  <code>{b.target}</code>
                </strong>
              </span>
              <span className="badge">{b.ok ? `Copied ${day(b.at)}` : `Failed ${day(b.at)}`}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted small">
          No daily copy yet. The first one is made a second after start.
        </p>
      )}
    </Section>
  );
}
/**
 * Leave for GitHub with a form post: GitHub takes an App's manifest only that way. The server
 * lets an operator's page post to that one address; `refused` runs when the browser says no.
 */
function postForm(action: string, fields: Record<string, string>, refused: () => void) {
  const form = document.createElement('form');
  form.method = 'post';
  form.action = action;
  form.hidden = true;
  for (const [name, value] of Object.entries(fields)) {
    const input = document.createElement('input');
    input.type = 'hidden';
    input.name = name;
    input.value = value;
    form.append(input);
  }
  document.body.append(form);
  const blocked = (event: SecurityPolicyViolationEvent) => {
    if (event.effectiveDirective !== 'form-action') return;
    document.removeEventListener('securitypolicyviolation', blocked);
    form.remove();
    refused();
  };
  document.addEventListener('securitypolicyviolation', blocked);
  form.submit();
}
/** The MyPi GitHub App: create it with one button, or see the one that is set. */
function GithubApp() {
  const status = useLoad(() => api.get<GithubAppStatus>('admin/github'), 'github-app');
  const action = useAction();
  const [stale, setStale] = useState(false);
  const app = status.data;
  const create = () =>
    void action.run(async () => {
      setStale(false);
      const made = await api.post<{ action: string; manifest: unknown }>('admin/github/manifest');
      postForm(made.action, { manifest: JSON.stringify(made.manifest) }, () => setStale(true));
    });
  return (
    <Section title="GitHub App">
      {!app ? (
        <Waiting error={status.error} retry={() => void status.reload()} />
      ) : app.set ? (
        <>
          <ul className="rows" aria-label="GitHub App">
            <li className="row">
              <span className="row-main">
                <strong>{app.name}</strong>
                <span className="small muted">
                  On {app.host}.{' '}
                  {app.source === 'env'
                    ? 'Its settings come from the server’s environment.'
                    : 'Its settings are in files on this server.'}
                </span>
              </span>
              {app.settings && (
                <a className="button small" href={app.settings} rel="noreferrer">
                  Its settings on GitHub
                </a>
              )}
            </li>
          </ul>
          {app.warning && (
            <p className="notice warn" role="status">
              {app.warning} Cards cannot be posted until this is fixed.
            </p>
          )}
          {app.install && <CopyField label="A team installs it from" value={app.install} />}
          <p className="small" role="status">
            {app.events?.last
              ? `GitHub last sent an event on ${when(app.events.last)}.`
              : `No event has arrived from GitHub yet. It sends them to ${window.location.origin}/github/webhook.`}
          </p>
          {app.events?.failed && (
            <p className="notice warn" role="status">
              An event from GitHub ({app.events.failedEvent ?? 'other'}) could not be handled on{' '}
              {when(app.events.failed)}. The server’s log has a line about it. To send it again,
              open the App’s settings on GitHub, then Advanced.
            </p>
          )}
          {app.starts && app.starts.reading + app.starts.failed + app.starts.done > 0 && (
            <p className={app.starts.failed ? 'notice warn' : 'small muted'} role="status">
              Starting points (the 30 days before a repository was connected): {app.starts.done}{' '}
              read, {app.starts.reading} being read, {app.starts.failed} not read.{' '}
              {app.starts.failed > 0 &&
                `The newest reason: ${app.starts.reason ?? 'not known.'} A team’s owner tries again with “Refresh repositories”.`}
            </p>
          )}
          <p className="muted small">
            It can see pull requests and checks, never a repository’s files.{' '}
            {app.public === false &&
              'It was created private. Until you make it public in its settings on GitHub, only the account that owns it can install it.'}
          </p>
        </>
      ) : app.problem ? (
        <p className="notice error" role="alert">
          The GitHub App is off. {app.problem}
        </p>
      ) : (
        <>
          <p className="muted small">
            The GitHub App posts MyPi’s evidence card and its check on pull requests. It can see
            pull requests and checks, never a repository’s files.
          </p>
          <div>
            <button className="primary" aria-disabled={action.busy} onClick={create}>
              Create the GitHub App
            </button>
          </div>
          <p className="muted small">
            GitHub asks you to confirm on {app.host}. It then hands the App’s key straight to this
            server.
          </p>
          <ErrorNote text={action.error} />
          {stale && (
            <p className="notice warn" role="status">
              This page was opened before it could do that. Reload it, then press the button again.
            </p>
          )}
        </>
      )}
    </Section>
  );
}
const size = (bytes: number) =>
  bytes < 1_000_000_000
    ? `${(bytes / 1_000_000).toFixed(0)} MB`
    : `${(bytes / 1_000_000_000).toFixed(1)} GB`;
/** Why the server turns people or changes away, when its disk is short. */
function ShortOfRoom({ disk }: { disk: NonNullable<Overview['disk']> }) {
  if (disk.free === null || disk.free >= disk.forNew) return null;
  return (
    <p className="notice error" role="alert">
      Only {size(disk.free)} are free on the server’s disk.{' '}
      {disk.free < disk.forAll
        ? 'Nothing new is stored until there is more. What people send waits on their computers.'
        : `New accounts wait until ${size(disk.forNew)} are free.`}
    </p>
  );
}
export function Operator() {
  useTitle('Operator');
  const { me } = useApp();
  const overview = useLoad(() => api.get<Overview>('admin/overview'), 'overview');
  const reload = () => void overview.reload();
  const { signup, disk, teamSizes, whoRuns } = overview.data ?? {};
  return (
    <>
      <div className="page-head">
        <span className="eyebrow">Operator</span>
        <h1>This server</h1>
        <p className="muted">Counts, settings and requests. This page shows nobody’s notes.</p>
      </div>
      {!overview.data ? (
        <Waiting error={overview.error} retry={() => void overview.reload()} />
      ) : (
        <div className="stack-lg">
          {disk && <ShortOfRoom disk={disk} />}
          <Backups backups={overview.data.backups} />
          {signup && <Requests closed={signup.now === 'closed'} who={whoRuns} />}
          {signup && <SignUp signup={signup} onChanged={reload} />}
          {signup && <GithubSignIn onChanged={reload} />}
          {whoRuns && <WhoRuns whoRuns={whoRuns} cloud={!!signup} onChanged={reload} />}
          <Section title="Overview">
            <dl className="stats">
              {COUNTS.map(({ key, label }) => (
                <div key={key} className="card stat">
                  <dt>{label}</dt>
                  <dd>{overview.data![key].toLocaleString()}</dd>
                </div>
              ))}
              {disk && (
                <div className="card stat">
                  <dt>Stored here</dt>
                  <dd>{size(disk.data)}</dd>
                </div>
              )}
              {disk && disk.free !== null && (
                <div className="card stat">
                  <dt>Free on the disk</dt>
                  <dd>{size(disk.free)}</dd>
                </div>
              )}
            </dl>
          </Section>
          {teamSizes && <TeamSizes sizes={teamSizes} onChanged={reload} />}
          <GithubApp />
          <Section title="MyPi on computers used this week">
            <p className="muted small">
              When no computer runs an old version any more, the server can stop answering it.
            </p>
            {overview.data.clients.length ? (
              <ul className="rows" aria-label="MyPi versions">
                {overview.data.clients.map((row) => (
                  <li key={row.client} className="row">
                    <span className="row-main">
                      <strong>{row.client.replace(/^mypi\//, 'MyPi ')}</strong>
                    </span>
                    <span className="badge">
                      {row.computers} {row.computers === 1 ? 'computer' : 'computers'}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted small">No computer was used this week.</p>
            )}
          </Section>
          {/* On a team's own server people come by an invite: a code would lead nowhere. */}
          {me.server.mode === 'cloud' && (
            <Section title="Beta codes">
              <p className="muted small">
                A beta code lets a person create an account. An invite from a teammate also works.
                {signup?.now === 'closed' &&
                  ' New accounts are closed, so neither works until you change that above.'}
              </p>
              <NewCode onMade={() => void overview.reload()} />
              {overview.data.codes.length ? (
                <ul className="rows" aria-label="Beta codes">
                  {overview.data.codes.map((code, index) => (
                    <li key={`${code.created}-${index}`} className="row">
                      <span className="row-main">
                        <strong>{code.label || 'No label'}</strong>
                        <span className="small muted">
                          Made {day(code.created)} ·{' '}
                          {code.expires ? expiry(code.expires) : 'no end date'}
                        </span>
                      </span>
                      <span className="badge">
                        {code.used} of {code.uses} used
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted small">No beta codes yet.</p>
              )}
            </Section>
          )}
        </div>
      )}
    </>
  );
}
