// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Account, in tabs: Profile (name, email, the theme of this browser), Security (how you sign in),
// Computers, Invites, and Your data (export, delete the account).
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { toast } from '../../../vendor/mypi-client/apps/web/src/ui/Toast.js';
import { ThemeChoice } from '../../../vendor/mypi-client/apps/web/src/ui/ThemeChoice.js';
import { api } from './api.js';
import { Computers } from './Computers.js';
import { InvitePeople } from './InvitePeople.js';
import { useAction, useApp, useLoad, useTitle } from './hooks.js';
import { serverName } from './shell.js';
import { to, type AccountTab } from './routes.js';
import type { Room } from './types.js';
import { ConfirmButton, ErrorNote, Field, Section, TypeToConfirm, Used, Waiting } from './ui.js';

const leave = (url: string) => window.location.assign(url);

/** Change the name teammates see next to your notes. */
function Name() {
  const { me, reloadMe } = useApp();
  const action = useAction();
  const [name, setName] = useState(me.user.name);
  const save = (event: FormEvent) => {
    event.preventDefault();
    void action.run(async () => {
      await api.post('account/name', { name });
      toast('Name changed.');
      await reloadMe();
    });
  };
  return (
    <form className="form-row" onSubmit={save}>
      <Field label="Name" hint="Teammates see it next to your notes.">
        <input
          value={name}
          maxLength={60}
          autoComplete="name"
          onChange={(event) => setName(event.target.value)}
          required
        />
      </Field>
      <button disabled={!name.trim() || name.trim() === me.user.name} aria-disabled={action.busy}>
        Change name
      </button>
      <ErrorNote text={action.error} />
    </form>
  );
}
/** Change the password, or set one for an account that signed up with GitHub. */
function PasswordForm({ onDone }: { onDone: () => void }) {
  const { me, reloadMe } = useApp();
  const action = useAction();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const has = me.user.password;
  const save = (event: FormEvent) => {
    event.preventDefault();
    void action.run(async () => {
      await api.post('account/password', { current, next });
      toast(has ? 'Password changed. Your other browsers are signed out.' : 'Password set.');
      await reloadMe();
      onDone();
    });
  };
  return (
    <>
      <form className="form-grid" onSubmit={save}>
        {has && (
          <Field label="Current password">
            <input
              type="password"
              autoComplete="current-password"
              value={current}
              onChange={(event) => setCurrent(event.target.value)}
              required
            />
          </Field>
        )}
        <Field label="New password" hint="10 characters or more.">
          <input
            type="password"
            autoComplete="new-password"
            minLength={10}
            value={next}
            onChange={(event) => setNext(event.target.value)}
            required
          />
        </Field>
        <div className="actions">
          <button className="primary" aria-disabled={action.busy}>
            {has ? 'Change password' : 'Set password'}
          </button>
          <button type="button" onClick={onDone}>
            Cancel
          </button>
        </div>
      </form>
      <p className="muted small">
        {has ? 'Your other browsers are signed out. Your computers stay signed in.' : ''}
      </p>
      <ErrorNote text={action.error} />
    </>
  );
}
/** What a link keeps, said before the button that makes one. */
const KEEPS =
  'MyPi keeps your GitHub account’s number and login until you unlink it or delete your account.';
/**
 * The password, asked for in the row before a trip to GitHub: where a linked account can sign in,
 * linking one is as much as setting a password.
 */
function LinkPassword({
  question,
  yes,
  busy,
  onLink,
  onCancel,
}: {
  question?: string;
  yes: string;
  busy: boolean;
  onLink: (password: string) => void;
  onCancel: () => void;
}) {
  const [password, setPassword] = useState('');
  return (
    <form
      className="type-confirm"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) onLink(password);
      }}
    >
      {question && <p className="small">{question}</p>}
      <Field
        label="Your MyPi password"
        hint="A linked GitHub account can sign in as you, so MyPi asks first."
      >
        <input
          type="password"
          autoComplete="current-password"
          autoFocus
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          required
        />
      </Field>
      <div className="actions">
        <button className={question ? 'danger' : 'primary'} aria-disabled={busy}>
          {yes}
        </button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
/**
 * The GitHub account linked to you (0.34): link one through this server's GitHub App, see which
 * it is, link another, or unlink it. Without an App, MyPi Cloud's "Connect GitHub" links one by
 * signing in with GitHub instead. One linked before shows, and can be unlinked, on any server.
 */
function GithubRow() {
  const { me, reloadMe } = useApp();
  const action = useAction();
  const [asking, setAsking] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const giveBack = useRef(false);
  useEffect(() => {
    // Cancelled: the keyboard's focus returns to the button that asked.
    if (!asking && giveBack.current) {
      giveBack.current = false;
      trigger.current?.focus();
    }
  }, [asking]);
  const { user, github, server } = me;
  const linked = github.connected;
  if (!github.link && !github.enabled && !linked) return null;
  const account = github.login ? `@${github.login}` : 'your GitHub account';
  const replacing = `Replace ${account} with another GitHub account?`;
  // Where a linked account is a way to sign in, the account's password is asked for first.
  const ask = github.enabled && user.password;
  const link = (password?: string) =>
    void action.run(async () => {
      const { url } = await api.post<{ url: string }>('account/github/link', {
        ...(linked ? { replace: true } : {}),
        ...(password === undefined ? {} : { password }),
      });
      // GitHub asks who the person is, and sends them back to this page.
      globalThis.location.assign(url);
    });
  const unlink = () =>
    void action.run(async () => {
      await api.del('account/github');
      toast('GitHub is unlinked.');
      await reloadMe();
    });
  // On MyPi Cloud, a person without a password signs in with GitHub only.
  const only = server.mode === 'cloud' && !user.password;
  return (
    <li className="row">
      <span className="row-main">
        <strong>GitHub</strong>
        <span className="small muted">
          {!linked
            ? 'Not linked'
            : github.login
              ? `Linked to GitHub as @${github.login}.`
              : 'Linked to GitHub.'}
        </span>
        {!linked && <span className="small muted">{KEEPS}</span>}
        {github.enabled && (
          <span className="small muted">
            On MyPi Cloud, a linked account is also a way to sign in.
          </span>
        )}
        {linked && only && <span className="small muted">To unlink it, set a password first.</span>}
      </span>
      {!asking && (
        <span className="row-side">
          {(!linked || (ask && github.link)) && (
            <button
              ref={trigger}
              className="small"
              aria-disabled={action.busy}
              onClick={() => (ask ? setAsking(true) : link())}
            >
              {linked ? 'Link another' : github.link ? 'Link GitHub' : 'Connect GitHub'}
            </button>
          )}
          {linked && github.link && !ask && (
            <ConfirmButton
              label="Link another"
              question={replacing}
              yes="Yes, link another"
              small
              busy={action.busy}
              onConfirm={() => link()}
            />
          )}
          {linked && !only && (
            <ConfirmButton
              label="Unlink"
              question={`Unlink ${account}?`}
              yes="Yes, unlink"
              small
              danger
              busy={action.busy}
              onConfirm={unlink}
            />
          )}
        </span>
      )}
      {asking && (
        <LinkPassword
          {...(linked ? { question: replacing } : {})}
          yes={linked ? 'Yes, link another' : 'Continue to GitHub'}
          busy={action.busy}
          onLink={link}
          onCancel={() => {
            giveBack.current = true;
            action.clear();
            setAsking(false);
          }}
        />
      )}
      <ErrorNote text={action.error} />
    </li>
  );
}
function Security() {
  const { me } = useApp();
  const { user } = me;
  const [changing, setChanging] = useState(false);
  return (
    <Section title="How you sign in">
      <ul className="rows">
        <li className="row">
          <span className="row-main">
            <strong>Email and password</strong>
            <span className="small muted">{user.password ? user.email : 'No password set'}</span>
          </span>
          {!changing && (
            <span className="row-side">
              <button className="small" onClick={() => setChanging(true)}>
                {user.password ? 'Change password' : 'Set a password'}
              </button>
            </span>
          )}
        </li>
        {changing && (
          <li className="row">
            <PasswordForm onDone={() => setChanging(false)} />
          </li>
        )}
        <GithubRow />
      </ul>
    </Section>
  );
}
/** How much of what an account may store is used. On a server without that limit: nothing. */
function StoredHere() {
  const loaded = useLoad(() => api.get<{ room: Room | null }>('account/room'), 'room');
  const room = loaded.data?.room;
  if (loaded.data && !room) return null;
  // To one decimal while it is little, so a new account does not read 0 MB.
  const mb = (bytes: number) =>
    `${(bytes / 1_000_000).toFixed(bytes < 10_000_000 && bytes % 1_000_000 ? 1 : 0)} MB`;
  return (
    <Section title="What you store here">
      {!room ? (
        <Waiting error={loaded.error} retry={() => void loaded.reload()} />
      ) : (
        <>
          <Used
            label="Your account"
            used={room.used}
            most={room.most}
            says={`${mb(room.used)} of ${mb(room.most)}`}
          />
          <p className="muted small">
            When it is full, nothing is deleted. What is new waits on your computers until there is
            room. Delete notes or results you no longer need, or{' '}
            <a href="/contact">reach out to us</a>.
          </p>
        </>
      )}
    </Section>
  );
}
function DeleteAccount() {
  const { me } = useApp();
  const action = useAction();
  const remove = () =>
    void action.run(async () => {
      await api.post('account/delete', { confirm: me.user.email });
      leave('/deleted');
    });
  return (
    <Section title="Delete my account" danger>
      <p>This cannot be undone. Here is what happens:</p>
      <ul className="consequences">
        {me.server.mode === 'cloud' ? (
          <>
            <li>
              Your private workspace is deleted, with every project in it, notes about you and
              session summaries included.
            </li>
            <li>You leave your teams. A team where you are the only person is deleted.</li>
          </>
        ) : (
          <li>You leave {serverName(me)}. Notes about you were never here.</li>
        )}
        <li>Your threads with teammates are deleted, for them too.</li>
        <li>
          Notes, comments and run results you shared with teams stay. They show “Former member” as
          their author.
        </li>
        <li>
          Evidence cards you posted stay with their teams as “Former member”. A card already on
          GitHub keeps your name until MyPi writes it again.
        </li>
        <li>
          Your personal GitHub account is disconnected everywhere you connected it. Other GitHub
          connections you made stay with their teams, without your name. The repositories you showed
          leave their lists.
        </li>
        <li>Every computer and browser is signed out. Notes on your computers stay there.</li>
        <li>
          Daily copies of the server keep deleted data for up to 14 days, and copies from before an
          update for up to 30.
        </li>
      </ul>
      <TypeToConfirm
        word={me.user.email}
        label={`Type your email address (${me.user.email}) to confirm`}
        button="Delete my account"
        busy={action.busy}
        onConfirm={remove}
      />
      <ErrorNote text={action.error} />
    </Section>
  );
}
const TABS: { tab: AccountTab; label: string }[] = [
  { tab: 'profile', label: 'Profile' },
  { tab: 'security', label: 'Security' },
  { tab: 'computers', label: 'Computers' },
  { tab: 'invites', label: 'Invites' },
  { tab: 'data', label: 'Your data' },
];
export function Account({ tab }: { tab: AccountTab }) {
  const { me } = useApp();
  useTitle('Account');
  const action = useAction();
  const { user, server } = me;
  const signOut = () =>
    void action.run(async () => {
      await api.post('signout');
      leave('/');
    });
  const tabs = TABS.filter((t) => t.tab !== 'invites' || server.mode === 'cloud');
  return (
    <>
      <div className="page-head with-action">
        <h1>Account</h1>
        <button aria-disabled={action.busy} onClick={signOut}>
          Sign out
        </button>
      </div>
      <ErrorNote text={action.error} />
      <nav className="tabs" aria-label="Account sections">
        {tabs.map((t) => (
          <a key={t.tab} href={to.account(t.tab)} aria-current={tab === t.tab ? 'page' : undefined}>
            {t.label}
          </a>
        ))}
      </nav>
      <div className="stack-lg">
        {tab === 'profile' && (
          <Section title="Profile">
            <Name />
            <dl className="about">
              <dt>Email</dt>
              <dd>{user.email}</dd>
              <dt>Server</dt>
              <dd>
                {server.name} · {server.url}
              </dd>
            </dl>
          </Section>
        )}
        {tab === 'profile' && (
          <Section title="Appearance">
            <div className="setting">
              <span>
                <strong>Theme</strong>
                <span className="muted small">
                  Auto follows your system. Your choice is kept in this browser.
                </span>
              </span>
              <ThemeChoice />
            </div>
          </Section>
        )}
        {tab === 'security' && <Security />}
        {tab === 'computers' && <Computers />}
        {tab === 'invites' && <InvitePeople />}
        {tab === 'data' && (
          <>
            <StoredHere />
            <Section title="Download your data">
              <p>
                One JSON file with everything you can see: projects, notes
                {me.server.mode === 'cloud' ? ', notes about you, session summaries' : ''}, runs and
                comments.
              </p>
              <div>
                <a className="button" href={api.file('account/export')} download>
                  Download
                </a>
              </div>
            </Section>
            <DeleteAccount />
          </>
        )}
      </div>
    </>
  );
}
