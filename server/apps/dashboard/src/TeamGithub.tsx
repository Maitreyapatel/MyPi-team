// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// A team's Settings: GitHub. Whether this server has a GitHub App, which GitHub accounts the team
// is connected to, how many repositories each connection covers, and which of the team's projects
// they serve. A connection covers what the person who connected it could write to on GitHub, so a
// project can be on a connected account and still not be served: then an owner who can write to
// it reads the list again. An owner connects, refreshes and disconnects, and is told why a project
// is not served. Every other member sees the connections without the buttons, and one sentence
// for a project that is not served, whatever the reason. The names on a list are never shown,
// only how many there are.
import { useState } from 'react';
import { toast } from '../../../vendor/mypi-client/apps/web/src/ui/Toast.js';
import { api, part } from './api.js';
import { day } from './format.js';
import { useAction, useApp, useLoad } from './hooks.js';
import { to } from './routes.js';
import type { GithubConnection, TeamGithub as Github, TeamWorkspace } from './types.js';
import { ConfirmButton, ErrorNote, Section, Waiting } from './ui.js';

/** What a member who is no owner reads for a project that is not served, whatever the reason. */
const NOT_SERVED =
  'MyPi does not post on this repository yet. A team owner can see why on this page.';
/** What a connection keeps, said before the button that makes one. */
const KEEPS =
  'MyPi keeps the names of the repositories you can write to on the account you connect.';
/** The account in a project's address: `github.com/acme/api` is on `acme`. */
const accountOf = (remote: string) => remote.split('/').at(-2) ?? '';
const list = (names: string[]) => names.join(', ');
const repositories = (n: number) =>
  `${n.toLocaleString()} ${n === 1 ? 'repository' : 'repositories'}`;
/** A day and the time of day: reading a list again shows at once. */
const moment = (at: number) =>
  new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function Connection({
  connection,
  serves,
  missing,
  limit,
  personal,
  owner,
  canRefresh,
  busy,
  onRefresh,
  onDisconnect,
}: {
  connection: GithubConnection;
  /** The team's projects this connection serves. */
  serves: string[];
  /** The team's projects on this account that are not on its list. */
  missing: string[];
  limit: number;
  personal: boolean;
  owner: boolean;
  canRefresh: boolean;
  busy: boolean;
  onRefresh: () => void;
  onDisconnect: () => void;
}) {
  const { account, since, by, suspended, removed, repos, manage, covers, refreshed, total } =
    connection;
  return (
    <li className="row">
      <span className="row-main">
        <strong>{account}</strong>
        <span className="small muted">
          Connected {day(since)}
          {by ? ` by ${by}` : ''}.
        </span>
        {removed ? (
          <span className="small">
            MyPi was removed from this account on GitHub. Nothing is posted for it.
          </span>
        ) : (
          <>
            <span className="small">
              {covers ? `Covers ${repositories(covers)}.` : 'Covers no repository yet.'}
              {refreshed ? ` The list was read ${moment(refreshed)}.` : ''}
              {connection.partial &&
                total !== null &&
                ` GitHub listed ${total.toLocaleString()}; MyPi read the first ${limit.toLocaleString()}.`}
            </span>
            {suspended ? (
              <span className="small">
                Suspended on GitHub. Nothing is posted until the account’s owner lets it go on.
              </span>
            ) : (
              <span className="small">
                {serves.length
                  ? `Serves ${list(serves)}.`
                  : personal
                    ? 'Serves none of your projects yet.'
                    : 'Serves no project of this team yet.'}
                {repos === 'selected' && ' Only the repositories its owner selected on GitHub.'}
              </span>
            )}
            {missing.length > 0 && (
              <span className="small">
                {missing.length === 1
                  ? `${missing[0]} is not on the list. An owner who can write to it on GitHub presses Refresh repositories.`
                  : `Not on the list: ${list(missing)}. An owner who can write to them on GitHub presses Refresh repositories.`}
              </span>
            )}
          </>
        )}
      </span>
      {/* Only an owner gets controls: read the list again, change the App on GitHub, Disconnect. */}
      {owner && (
        <span className="row-side connection-actions">
          {canRefresh && !removed && (
            <button className="small" aria-disabled={busy} onClick={onRefresh}>
              Refresh repositories
            </button>
          )}
          {manage && !removed && (
            <a className="button small" href={manage} rel="noreferrer">
              On GitHub
            </a>
          )}
          <ConfirmButton
            label="Disconnect"
            question={`Disconnect ${account}?`}
            yes="Yes, disconnect"
            small
            danger
            busy={busy}
            onConfirm={onDisconnect}
          />
        </span>
      )}
    </li>
  );
}

export function TeamGithub({ team }: { team: TeamWorkspace }) {
  const { me } = useApp();
  const base = `teams/${part(team.id)}/github`;
  const status = useLoad(() => api.get<Github>(base), `team-github:${team.id}`);
  const action = useAction();
  /** The account just disconnected, and where MyPi is removed from it on GitHub. */
  const [left, setLeft] = useState<{ account: string; uninstall: string | null } | null>(null);
  const owner = team.role === 'owner';
  const github = status.data;
  /** Connect an account, or with a connection: read its list of repositories again. */
  const connect = (connection?: GithubConnection) =>
    void action.run(async () => {
      const { url } = await api.post<{ url: string }>(
        `${base}/connect`,
        connection && { installation: connection.installation },
      );
      // GitHub asks who the person is, and sends them back to this team's Settings.
      globalThis.location.assign(url);
    });
  const disconnect = (connection: GithubConnection) =>
    void action.run(async () => {
      const gone = await api.post<{ account: string; uninstall: string | null }>(
        `${base}/disconnect`,
        { installation: connection.installation },
      );
      setLeft(gone);
      toast(`${gone.account} is disconnected.`);
      await status.reload();
    });
  const unconnected = (github?.projects ?? [])
    .filter((project) => project.reason === 'not-connected')
    .map((project) => `${project.name} (${accountOf(project.remote)})`);
  /** A member who is no owner is not told why: these get one sentence each. */
  const unserved = (github?.projects ?? []).filter((project) => project.reason === 'not-served');
  /** The projects on a connection's account that are not on its list. */
  const missingFrom = (connection: GithubConnection) =>
    connection.removed
      ? []
      : (github?.projects ?? [])
          .filter(
            (project) =>
              project.reason === 'not-covered' &&
              accountOf(project.remote).toLowerCase() === connection.account.toLowerCase(),
          )
          .map((project) => project.name);
  return (
    <Section title="GitHub">
      {!github ? (
        <Waiting error={status.error} retry={() => void status.reload()} />
      ) : (
        <>
          {left && (
            <p className="notice" role="status">
              {left.account} is disconnected. MyPi is still installed there.{' '}
              {left.uninstall ? (
                <a href={left.uninstall} rel="noreferrer">
                  Remove it on GitHub
                </a>
              ) : (
                'The account’s owner removes it in the account’s settings on GitHub.'
              )}
            </p>
          )}
          {!github.app && !github.connections.length ? (
            <p className="muted">
              GitHub is not set up on this server yet; its operator can set it up.{' '}
              {me.user.operator && <a href={to.operator()}>Open the Operator page</a>}
            </p>
          ) : !github.connections.length ? (
            <>
              <p>
                Connecting lets MyPi post its evidence card and its check on{' '}
                {team.personal ? 'your private projects’' : 'this team’s'} pull requests. MyPi can
                see pull requests and checks on GitHub, never a repository’s files.
              </p>
              {owner ? (
                <>
                  <p className="muted small">{KEEPS}</p>
                  <div>
                    <button
                      className="primary"
                      aria-disabled={action.busy}
                      onClick={() => connect()}
                    >
                      Connect GitHub
                    </button>
                  </div>
                </>
              ) : (
                <p className="muted small">A team owner can connect GitHub.</p>
              )}
            </>
          ) : (
            <>
              {!github.app && (
                <p className="notice warn" role="status">
                  This server’s GitHub App is off, so nothing is posted.
                </p>
              )}
              <ul className="rows" aria-label="Connected GitHub accounts">
                {github.connections.map((connection) => (
                  <Connection
                    key={connection.installation}
                    connection={connection}
                    serves={github.projects
                      .filter((project) => project.installation === connection.installation)
                      .map((project) => project.name)}
                    missing={missingFrom(connection)}
                    limit={github.limit}
                    personal={team.personal}
                    owner={owner}
                    canRefresh={github.app}
                    busy={action.busy}
                    onRefresh={() => connect(connection)}
                    onDisconnect={() => disconnect(connection)}
                  />
                ))}
              </ul>
              {unconnected.length > 0 && (
                <p className="small">
                  {unconnected.length === 1
                    ? `${unconnected[0]} is on a GitHub account that is not connected.`
                    : `On GitHub accounts that are not connected: ${list(unconnected)}.`}
                </p>
              )}
              {unserved.length > 0 && (
                <ul className="rows" aria-label="Projects MyPi does not post on yet">
                  {unserved.map((project) => (
                    <li className="row" key={project.id}>
                      <span className="row-main">
                        <strong>{project.name}</strong>
                        <span className="small">{NOT_SERVED}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {owner && github.app && (
                <>
                  <p className="muted small">{KEEPS}</p>
                  <div>
                    <button className="small" aria-disabled={action.busy} onClick={() => connect()}>
                      Connect another account
                    </button>
                  </div>
                </>
              )}
              <p className="muted small">
                A connection covers the repositories that the person who connected it could write to
                on GitHub. MyPi can see pull requests and checks there, never a repository’s files.
                Disconnecting stops MyPi posting here. It stays installed on GitHub until the
                account’s owner removes it there.
              </p>
            </>
          )}
          <ErrorNote text={action.error} />
        </>
      )}
    </Section>
  );
}
