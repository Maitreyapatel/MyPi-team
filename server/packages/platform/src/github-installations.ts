// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Which installations of the MyPi GitHub App serve which teams (0.33).
//
// An installation is "the App on one GitHub account". A team's owner connects one to their team
// (github-connect.ts); from then on the server knows which installation posts for that team's
// projects. No mapping from project to installation is stored: a project's key is its repository
// (`github.com/acme/api`), and its team's connected installation whose account is `acme` serves
// it, when that repository is on the team's list.
//
// The list is the rule that keeps a connection small: a connection gives a team no more than the
// person who connected could reach on GitHub. GitHub lists an installation for anyone who can
// reach one repository it covers, so when a person connects, the server asks GitHub which
// repositories of that installation this person can reach, and keeps those for the team
// (`team_github_repos`). Only they count. Three tables hold all this: ids, names and times.
// Never a token, a key or a code.
//
// A repository is known by GitHub's own number for it, kept beside its name on the list. A name
// can pass to another repository: its owner renames one and makes a new one under the old name,
// or an account takes a name another account gave up. The number never passes on. So a name on a
// list counts only while GitHub shows that same number under it, and what is kept about a
// repository is filed under the number.
import type { Ctx } from './ctx.js';
import { audit, now, transaction, type Db, type Row } from './db.js';
import {
  dropInstallationToken,
  github,
  GithubError,
  githubLinks,
  heldInstallationTokens,
  isName,
  type GithubCall,
  type GithubCtx,
  type GithubRequest,
  type GithubRoots,
} from './github-app.js';

/** One installation, as GitHub describes it in a person's list or in an event. */
export interface Installation {
  /** GitHub's number for it, as digits. */
  id: string;
  /** The account's name on GitHub (`acme`). */
  account: string;
  kind: 'user' | 'organisation';
  /** Whether it covers every repository of the account, or the ones its owner selected. */
  repos: 'all' | 'selected';
  suspended: boolean;
}
/** A number from GitHub that JSON and the database both hold exactly: at most fifteen digits. */
const ID = /^[1-9]\d{0,14}$/;
/** One of GitHub's numbers (an installation's, an account's) as digits, or null when it is not one. */
export function githubNumber(value: unknown): string | null {
  const text = typeof value === 'number' || typeof value === 'string' ? String(value) : '';
  return ID.test(text) ? text : null;
}
/** GitHub's installation number as digits, or null when it is not one. */
export const installationId = githubNumber;
/**
 * Read one installation from what GitHub sent. Null unless it names an account. With `appId`, it
 * must also be an installation of that App.
 */
export function readInstallation(value: unknown, appId?: string): Installation | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const id = installationId(raw.id);
  const account = raw.account as { login?: unknown; type?: unknown } | null | undefined;
  const login = account && typeof account.login === 'string' ? account.login : '';
  if (!id || !isName(login) || login.length > 100) return null;
  if (appId !== undefined && String(raw.app_id ?? '') !== appId) return null;
  return {
    id,
    account: login,
    kind: account?.type === 'Organization' ? 'organisation' : 'user',
    repos: raw.repository_selection === 'selected' ? 'selected' : 'all',
    suspended: !!raw.suspended_at,
  };
}

type Store = Pick<Ctx, 'db'>;
/**
 * An installation as the activity log names it. An organisation's name is kept. A personal
 * account's name is a person's GitHub login, so the log keeps only its kind and GitHub's number:
 * the log outlives the connection, and that person's MyPi account.
 */
function accountOf(installation: string, kind: string, account: string) {
  return kind === 'organisation' ? { installation, account } : { installation, kind: 'user' };
}
/**
 * Installations no team is connected to any more go: the server keeps nothing it does not use.
 * Whoever calls this in a running server calls `dropForgottenTokens` after it.
 */
export function forgetUnusedInstallations(db: Db): string[] {
  return (
    db
      .prepare(
        'DELETE FROM github_installations WHERE id NOT IN (SELECT installation FROM team_github) RETURNING id',
      )
      .all() as Row[]
  ).map((row) => String(row.id));
}
/** Whether a team is connected to this installation and GitHub has not said it is gone. */
const inUse = (db: Db, id: string) =>
  !!db.prepare('SELECT 1 FROM github_installations WHERE id = ? AND removed IS NULL').get(id);
/**
 * A token is held in memory only for an installation a team is connected to. One whose
 * installation was forgotten or is gone is dropped here: after a team or an account is deleted,
 * after a connection changes, and every hour for what another program changed in the database
 * (`mypi-cloud users delete`). Dropped, not revoked: GitHub ends it within the hour.
 * Returns how many went.
 */
export function dropForgottenTokens(ctx: Store & Pick<Ctx, 'githubApp'>): number {
  let dropped = 0;
  for (const id of heldInstallationTokens(ctx))
    if (!inUse(ctx.db, id)) {
      dropInstallationToken(ctx, id);
      dropped++;
    }
  return dropped;
}
/**
 * An account is about to be deleted: the connections of its own GitHub accounts go, in every team,
 * as a disconnect takes them. Only an account's owner on GitHub can connect a personal account
 * (github-connect.ts), so a personal installation this person connected has their GitHub login as
 * its name. Called before `forgetConnector`, which takes their name off what stays. The caller
 * then forgets unused installations, what no team counts any more, and dropped tokens.
 * Returns how many connections went.
 */
export function forgetOwnAccounts(db: Db, user: string): number {
  const gone = db
    .prepare(
      `DELETE FROM team_github WHERE "by" = ? AND installation IN (
         SELECT id FROM github_installations WHERE kind != 'organisation')
       RETURNING team, installation`,
    )
    .all(user) as Row[];
  for (const row of gone)
    audit(db, null, 'github.disconnect', {
      target: String(row.team),
      detail: { installation: String(row.installation), kind: 'user' },
    });
  return gone.length;
}
/**
 * A deleted account is no longer named as the one who connected. The connections stay with their
 * teams. The repositories it showed leave every list: nobody who is an owner showed them now.
 */
export function forgetConnector(db: Db, user: string) {
  db.prepare('UPDATE team_github SET "by" = NULL WHERE "by" = ?').run(user);
  offTheLists(db, '"by" = ?', user);
}
/**
 * A person is no longer an owner of a team: they left or were removed, were made a member or an
 * admin, or deleted their account. The repositories they showed leave that team's lists (the
 * second security review, finding 8): a list holds only what the team's owners showed. What
 * another owner showed stays. Returns how many went.
 */
export function formerOwner(db: Db, team: string, user: string): number {
  if (isOwner(db, team, user)) return 0;
  return offTheLists(db, 'team = ? AND "by" = ?', team, user);
}
/**
 * A list's rows that no owner of the team showed: the person who showed them deleted the account
 * or stopped being an owner before that took them off. A reading of the list drops them.
 */
const NOT_AN_OWNERS = `team = ? AND installation = ? AND ("by" IS NULL OR "by" NOT IN (
  SELECT user FROM team_members WHERE team = ? AND role = 'owner'))`;
/** A page of a person's repositories is a hundred; this many pages are read, and no more. */
export const REPO_PAGES = 30;
/** As many repositories as one reading of a person's list keeps. */
export const REPO_LIMIT = REPO_PAGES * 100;
/**
 * A repository as the lists hold it: `owner/name` in lower case. Null when it is not exactly an
 * owner and a name.
 */
export function repoKey(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 300) return null;
  const [owner = '', name = '', ...more] = value.split('/');
  return !more.length && isName(owner) && isName(name) ? `${owner}/${name}`.toLowerCase() : null;
}
/** One repository as GitHub listed it for a person: its name now, and GitHub's number for it. */
export interface Listed {
  /** `owner/name`, lower case. */
  repo: string;
  /** GitHub's own number for the repository, as digits. */
  id: string;
}
/** Read one entry of a list of repositories. Null without a whole name and one of GitHub's numbers. */
export function readListed(value: unknown): Listed | null {
  const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const repo = repoKey(raw.full_name);
  const id = githubNumber(raw.id);
  return repo && id ? { repo, id } : null;
}
/**
 * Whether GitHub says, in a person's list, that they can write to a repository: `push`,
 * `maintain` or `admin` is true in its `permissions`. Read access is not enough: a team must post
 * only where its connecting person could write (the second security review, finding 1).
 */
export function canWrite(value: unknown): boolean {
  const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const can = raw.permissions;
  if (!can || typeof can !== 'object' || Array.isArray(can)) return false;
  const said = can as Record<string, unknown>;
  return said.push === true || said.maintain === true || said.admin === true;
}
/** What one person could reach of an installation, as GitHub listed it for them just now. */
export interface Reached {
  repos: Listed[];
  /** How many GitHub said there were; more than `repos` when the reading stopped at its limit. */
  total: number;
}
/**
 * The person stopped being an owner of the team while GitHub was answering. Nothing was written.
 */
export class NotAnOwner extends Error {
  constructor() {
    super('You are no longer an owner of this team, so nothing was connected or changed.');
    this.name = 'NotAnOwner';
  }
}
const isOwner = (db: Db, team: string, user: string) =>
  (
    db.prepare('SELECT role FROM team_members WHERE team = ? AND user = ?').get(team, user) as
      | Row
      | undefined
  )?.role === 'owner';
/**
 * Asking GitHub takes time, and the team can change hands meanwhile. So the check that the person
 * owns the team is made once more, in the same transaction that writes.
 */
function stillOwner(db: Db, team: string, user: string) {
  if (!isOwner(db, team, user)) throw new NotAnOwner();
}
/**
 * Connect an installation to a team, or read its list again. The caller has checked that GitHub
 * listed the installation and these repositories for `by`. That `by` owns the team is checked
 * here, at the moment of writing: `NotAnOwner` is thrown otherwise, and nothing is written.
 *
 * Every repository the person can write to now is on the team's list, shown by them, with
 * GitHub's number for it. One that the same person showed before and cannot write to now is taken
 * off. What another owner showed stays; what no owner of the team showed (an account deleted, an
 * owner who is one no more) goes. A name GitHub now lists under another number gets that number:
 * it is another repository, and this person reaches it.
 */
export function connectInstallation(
  db: Db,
  team: string,
  found: Installation,
  by: string,
  reached: Reached,
): { connected: boolean; added: number; removed: number } {
  return transaction(db, () => {
    stillOwner(db, team, by);
    db.prepare(
      `INSERT INTO github_installations(id, account, kind, repos, suspended, created)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET account = excluded.account, kind = excluded.kind,
         repos = excluded.repos, suspended = excluded.suspended, removed = NULL`,
    ).run(found.id, found.account, found.kind, found.repos, found.suspended ? 1 : 0, now());
    // An installation of the same account that GitHub said was gone gives way to this one.
    db.prepare(
      `DELETE FROM team_github WHERE team = ? AND installation IN (
         SELECT id FROM github_installations WHERE removed IS NOT NULL AND account = ? COLLATE NOCASE)`,
    ).run(team, found.account);
    const connected =
      Number(
        db
          .prepare(
            'INSERT INTO team_github(team, installation, "by", created) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING',
          )
          .run(team, found.id, by, now()).changes,
      ) > 0;
    db.prepare(
      'UPDATE team_github SET refreshed = ?, total = ? WHERE team = ? AND installation = ?',
    ).run(now(), reached.total, team, found.id);
    const before = new Map(
      (
        db
          .prepare('SELECT repo, "by" FROM team_github_repos WHERE team = ? AND installation = ?')
          .all(team, found.id) as Row[]
      ).map((row) => [String(row.repo), row.by == null ? null : String(row.by)]),
    );
    const put = db.prepare(
      `INSERT INTO team_github_repos(team, installation, repo, repo_id, "by", proved)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(team, installation, repo) DO UPDATE SET repo_id = excluded.repo_id,
         "by" = excluded."by", proved = excluded.proved`,
    );
    // Only an entry with a whole name and one of GitHub's numbers counts.
    const reachable = new Map<string, string>();
    for (const one of reached.repos) {
      const repo = repoKey(one.repo);
      const id = githubNumber(one.id);
      if (repo && id) reachable.set(repo, id);
    }
    const at = now();
    let added = 0;
    for (const [repo, id] of reachable) {
      put.run(team, found.id, repo, id, by, at);
      if (!before.has(repo)) added++;
    }
    const drop = db.prepare(
      'DELETE FROM team_github_repos WHERE team = ? AND installation = ? AND repo = ?',
    );
    let removed = 0;
    for (const [repo, shownBy] of before)
      if (shownBy === by && !reachable.has(repo))
        removed += Number(drop.run(team, found.id, repo).changes);
    // What no owner of the team showed goes too.
    removed += offTheLists(db, NOT_AN_OWNERS, team, found.id, team);
    if (connected)
      audit(db, by, 'github.connect', {
        target: team,
        detail: { ...accountOf(found.id, found.kind, found.account), repositories: added },
      });
    // Counts only: the names of repositories stay out of the audit.
    else
      audit(db, by, 'github.refresh', {
        target: team,
        detail: { installation: found.id, added, removed },
      });
    forgetUnusedInstallations(db);
    // A list that got shorter, or a removed installation that gave way, may leave a repository
    // no team counts any more.
    forgetUncounted(db);
    return { connected, added, removed };
  });
}
/**
 * A person reads a connection's list again, and GitHub no longer lists that installation for
 * them: they reach nothing of it now. What they showed before is taken off the team's list, and
 * so is what no owner of the team showed; what another owner showed stays. Returns how many went, or null when the team has no such connection.
 * Throws `NotAnOwner`, and changes nothing, when the person no longer owns the team.
 */
export function reachesNothing(
  db: Db,
  team: string,
  installation: string,
  by: string,
): number | null {
  return transaction(db, () => {
    stillOwner(db, team, by);
    const has = db
      .prepare('SELECT 1 FROM team_github WHERE team = ? AND installation = ?')
      .get(team, installation);
    if (!has) return null;
    const removed =
      Number(
        db
          .prepare('DELETE FROM team_github_repos WHERE team = ? AND installation = ? AND "by" = ?')
          .run(team, installation, by).changes,
      ) + offTheLists(db, NOT_AN_OWNERS, team, installation, team);
    // Nothing of theirs was on the list: nothing changed, so there is nothing to record.
    if (removed) {
      audit(db, by, 'github.refresh', {
        target: team,
        detail: { installation, added: 0, removed },
      });
      forgetUncounted(db);
    }
    return removed;
  });
}
/**
 * Take an installation away from a team. Other teams keep theirs. Nothing is asked of GitHub: the
 * App stays installed there until the account's owner removes it. Returns the account's name, or
 * null when the team had no such connection.
 */
export function disconnectInstallation(
  ctx: Store & Pick<Ctx, 'githubApp'>,
  team: string,
  installation: string,
  by: string,
): { account: string; org: boolean } | null {
  const gone = transaction(ctx.db, () => {
    const row = ctx.db
      .prepare(
        `SELECT g.account, g.kind FROM team_github t JOIN github_installations g ON g.id = t.installation
         WHERE t.team = ? AND t.installation = ?`,
      )
      .get(team, installation) as Row | undefined;
    if (!row) return null;
    ctx.db
      .prepare('DELETE FROM team_github WHERE team = ? AND installation = ?')
      .run(team, installation);
    audit(ctx.db, by, 'github.disconnect', {
      target: team,
      detail: accountOf(installation, String(row.kind), String(row.account)),
    });
    forgetUnusedInstallations(ctx.db);
    // Its list went with it: what no other team counts is not kept.
    forgetUncounted(ctx.db);
    return { account: String(row.account), org: row.kind === 'organisation' };
  });
  if (gone) dropForgottenTokens(ctx);
  return gone;
}

// ─── What GitHub says about an installation later ───────────────────────────────────────────────
//
// An event is only a hint that something changed: its body can be an old one sent again. What an
// installation is now is what GitHub itself answers when asked (`installationAsked`), or what it
// answers to a call made for that installation (`githubFor`).

/**
 * GitHub itself answered that the App is gone from an account. That ends every team's hold on
 * it: the installation's lists go, and with them what was kept about repositories no team counts
 * any more. Its token is dropped. The row and the teams' connections stay, marked, so a team's
 * page can say what happened. Connecting again after a new install reads the list again.
 * Returns whether a known installation changed.
 */
export function installationRemoved(
  ctx: Store & Pick<Ctx, 'githubApp'>,
  id: string | number,
): boolean {
  const key = installationId(id);
  if (!key) return false;
  dropInstallationToken(ctx, key);
  return transaction(ctx.db, () => {
    const marked =
      Number(
        ctx.db
          .prepare('UPDATE github_installations SET removed = ? WHERE id = ? AND removed IS NULL')
          .run(now(), key).changes,
      ) > 0;
    // Every time, not only the first: a list row must never outlive its installation.
    offTheLists(ctx.db, 'installation = ?', key);
    // Nor a rule line that waits under it (0.34).
    forgetUncountedRuleWaits(ctx.db);
    return marked;
  });
}
/** What GitHub answered about an installation: gone, paused by the account's owner, or working. */
export type InstallationState = 'removed' | 'suspended' | 'working';
/**
 * Ask GitHub, as the App, what one installation is now, and keep the answer. 404: it is removed.
 * `suspended_at` set: it is suspended. Otherwise it works, under the account name, kind and
 * repository choice GitHub gave. Only an installation a team connected is asked about: null for
 * any other, and no call is made. A call that fails in another way throws, and changes nothing.
 */
export async function installationAsked(
  ctx: Store & GithubCtx,
  id: string | number,
): Promise<InstallationState | null> {
  const key = installationId(id);
  const app = ctx.githubApp;
  if (!key || !app) return null;
  if (!ctx.db.prepare('SELECT 1 FROM github_installations WHERE id = ?').get(key)) return null;
  let data: unknown;
  try {
    ({ data } = await github(ctx, 'installation', { params: { installation_id: key } }));
  } catch (error) {
    if (!(error instanceof GithubError) || error.call !== 'installation' || error.status !== 404)
      throw error;
    installationRemoved(ctx, key);
    return 'removed';
  }
  const seen = readInstallation(data, app.id);
  if (!seen || seen.id !== key)
    throw new GithubError('installation', 0, 'GitHub’s answer could not be read.');
  return transaction(ctx.db, () => {
    installationIs(ctx, seen);
    installationSuspended(ctx, key, seen.suspended);
    // GitHub has it, so it is not gone. Its lists were emptied when it was marked: an owner
    // reads them again.
    ctx.db.prepare('UPDATE github_installations SET removed = NULL WHERE id = ?').run(key);
    return seen.suspended ? 'suspended' : 'working';
  });
}
/** GitHub says an account's owner paused the App there, or let it go on. */
export function installationSuspended(
  ctx: Store & Pick<Ctx, 'githubApp'>,
  id: string | number,
  suspended: boolean,
): boolean {
  const key = installationId(id);
  if (!key) return false;
  if (suspended) dropInstallationToken(ctx, key);
  return (
    Number(
      ctx.db
        .prepare('UPDATE github_installations SET suspended = ? WHERE id = ? AND suspended != ?')
        .run(suspended ? 1 : 0, key, suspended ? 1 : 0).changes,
    ) > 0
  );
}
/**
 * Something GitHub answered names an installation: the answer itself, or its `installation`
 * part. A known one gets its account's name, kind and repository choice refreshed (accounts are
 * renamed). An unknown one is not added: only a team's owner connects one. Removal and suspension
 * have their own functions above. Not for an event's body: that can be an old one sent again.
 */
export function installationSeen(ctx: Store, payload: unknown): boolean {
  const part = (payload as { installation?: unknown } | null)?.installation;
  const seen = readInstallation(part && typeof part === 'object' ? part : payload);
  return seen ? installationIs(ctx, seen) : false;
}
/** A known installation gets the account name, kind and repository choice GitHub gave for it. */
function installationIs(ctx: Store, seen: Installation): boolean {
  return (
    Number(
      ctx.db
        .prepare(
          `UPDATE github_installations SET account = ?, kind = ?, repos = ?
           WHERE id = ? AND (account != ? OR kind != ? OR repos != ?)`,
        )
        .run(seen.account, seen.kind, seen.repos, seen.id, seen.account, seen.kind, seen.repos)
        .changes,
    ) > 0
  );
}

// ─── Which installation serves a project ────────────────────────────────────────────────────────

/** Why no installation serves a project. The reasons are tried in this order. */
export type NotServed = 'no-app' | 'not-github' | 'not-connected' | 'suspended' | 'not-covered';
export type Served =
  | {
      installation: string;
      account: string;
      owner: string;
      repo: string;
      /**
       * GitHub's number for the repository the team was shown to reach under that name. The name
       * may have passed to another repository since: whoever acts on GitHub for this project
       * compares this number with the one GitHub gives (a pull request's `base.repo.id`) first.
       */
      repoId: string;
      reason: null;
    }
  | { installation: null; reason: NotServed };
/**
 * The repository a project's key names on this server's GitHub, or null: `github.com/acme/api`
 * is `acme` and `api`. A folder, another code host or a longer path is no repository there.
 */
export function repositoryOf(
  roots: GithubRoots,
  remote: string,
): { owner: string; repo: string } | null {
  const web = new URL(roots.web);
  const slash = remote.indexOf('/');
  // A key may carry the port git is reached at; the website's host is what counts.
  const host = remote.slice(0, Math.max(slash, 0)).replace(/:\d+$/, '');
  if (host.toLowerCase() !== web.hostname.toLowerCase()) return null;
  let rest = remote.slice(slash + 1);
  // A company's GitHub may live under a path of its host.
  const under = web.pathname.replace(/^\/+|\/+$/g, '');
  if (under) {
    if (!rest.toLowerCase().startsWith(`${under.toLowerCase()}/`)) return null;
    rest = rest.slice(under.length + 1);
  }
  const [owner = '', repo = '', ...more] = rest.split('/');
  return !more.length && isName(owner) && isName(repo) ? { owner, repo } : null;
}
/** A team's connection for one account name, whatever its case. A working one comes first. */
function connectionFor(db: Db, team: string, owner: string) {
  return db
    .prepare(
      `SELECT g.id, g.account, g.suspended FROM team_github t
       JOIN github_installations g ON g.id = t.installation
       WHERE t.team = ? AND g.removed IS NULL AND g.account = ? COLLATE NOCASE
       ORDER BY g.suspended, t.created LIMIT 1`,
    )
    .get(team, owner) as Row | undefined;
}
function serves(ctx: Store & Pick<Ctx, 'githubApp'>, team: string, remote: string): Served {
  const no = (reason: NotServed): Served => ({ installation: null, reason });
  if (!ctx.githubApp) return no('no-app');
  const repository = repositoryOf(ctx.githubApp, remote);
  if (!repository) return no('not-github');
  const found = connectionFor(ctx.db, team, repository.owner);
  if (!found) return no('not-connected');
  if (found.suspended) return no('suspended');
  // The account is connected, but nobody who connected it could reach this repository.
  const covered = ctx.db
    .prepare(
      'SELECT repo_id FROM team_github_repos WHERE team = ? AND installation = ? AND repo = ?',
    )
    .get(team, String(found.id), `${repository.owner}/${repository.repo}`.toLowerCase()) as
    | Row
    | undefined;
  if (!covered) return no('not-covered');
  return {
    installation: String(found.id),
    account: String(found.account),
    ...repository,
    repoId: String(covered.repo_id),
    reason: null,
  };
}
/**
 * The installation that serves a project (by its id), or null with the reason: this server has
 * no App, the project is not a repository on this server's GitHub, its team has not connected
 * that account (or GitHub said the installation is gone), the account's owner suspended it, or
 * the repository is not on the team's list for that connection.
 *
 * The list is what a person could reach when they last read it. GitHub may since have taken the
 * repository out of the installation: it then answers 404 to the call itself, and the caller
 * says so with `repositoryGone`. The name may also have passed to another repository: `repoId`
 * is the number the team was shown, and the caller compares it with what GitHub answers.
 */
export function installationFor(ctx: Store & Pick<Ctx, 'githubApp'>, project: string): Served {
  if (!ctx.githubApp) return { installation: null, reason: 'no-app' };
  const row = ctx.db.prepare('SELECT team, remote FROM projects WHERE id = ?').get(project) as
    | Row
    | undefined;
  if (!row) return { installation: null, reason: 'not-github' };
  return serves(ctx, String(row.team), String(row.remote));
}
/**
 * The teams whose list holds this repository for this installation, under this name and with
 * this number of GitHub's: an event about it counts for them and for no other team. `repo` is
 * `owner/name` in any case; `repoId` is the number GitHub sent with it.
 */
export function teamsCovering(
  ctx: Store,
  installation: string | number,
  repo: string,
  repoId: string | number,
): string[] {
  const id = installationId(installation);
  const key = repoKey(repo);
  const number = githubNumber(repoId);
  if (!id || !key || !number) return [];
  return (
    ctx.db
      .prepare(
        `SELECT team FROM team_github_repos WHERE installation = ? AND repo = ? AND repo_id = ?
         ORDER BY team`,
      )
      .all(id, key, number) as Row[]
  ).map((row) => String(row.team));
}
/** Take rows off the lists, and forget what no team counts any more of the repositories they named. */
function offTheLists(db: Db, where: string, ...values: (string | number)[]): number {
  return transaction(db, () => {
    const gone = db
      .prepare(`DELETE FROM team_github_repos WHERE ${where} RETURNING repo_id`)
      .all(...values) as Row[];
    if (gone.length) forgetNumbers(db, [...new Set(gone.map((row) => String(row.repo_id)))]);
    return gone.length;
  });
}
/**
 * GitHub answers 404 for a repository's name under an installation: that name goes from every
 * team's list of that installation. Returns how many lists held it.
 */
export function repositoryGone(ctx: Store, installation: string | number, repo: string): number {
  const id = installationId(installation);
  const key = repoKey(repo);
  if (!id || !key) return 0;
  return offTheLists(ctx.db, 'installation = ? AND repo = ?', id, key);
}
/**
 * GitHub says a repository (by its number) left an installation: it goes from every team's list
 * of that installation, under whatever name. Returns how many lists held it.
 */
export function repositoryLeft(
  ctx: Store,
  installation: string | number,
  repoId: string | number,
): number {
  const id = installationId(installation);
  const number = githubNumber(repoId);
  if (!id || !number) return 0;
  return offTheLists(ctx.db, 'installation = ? AND repo_id = ?', id, number);
}
/**
 * One call from the fixed list, as an installation: the door the posting items use. It opens
 * only for an installation a team is connected to: for any other no call is made, and a token
 * still held for it is dropped. When GitHub says the installation is gone, it is marked removed
 * here, so no caller has to remember. A token GitHub stopped accepting is asked for again, once.
 */
export async function githubFor<T = unknown>(
  ctx: Store & GithubCtx,
  installation: string | number,
  name: GithubCall,
  request: Omit<GithubRequest, 'installation' | 'userToken'> = {},
): Promise<{ status: number; data: T }> {
  const id = installationId(installation);
  if (!id || !inUse(ctx.db, id)) {
    if (id) dropInstallationToken(ctx, id);
    throw new GithubError(name, 0, 'No team is connected to that installation on GitHub.');
  }
  const call = () => github<T>(ctx, name, { ...request, installation });
  const gone = (error: unknown) =>
    error instanceof GithubError && error.call === 'installationToken' && error.status === 404;
  try {
    return await call();
  } catch (error) {
    if (gone(error)) installationRemoved(ctx, installation);
    const stale =
      error instanceof GithubError && error.call !== 'installationToken' && error.status === 401;
    if (!stale) throw error;
    dropInstallationToken(ctx, installation);
    try {
      return await call();
    } catch (again) {
      if (gone(again)) installationRemoved(ctx, installation);
      throw again;
    }
  }
}
/** Said when `trimToSelected` could not read an installation's list whole. */
export const NOT_TRIMMED =
  'GitHub could not say which repositories an installation reaches now. No list changed. The next event for it asks again.';
/**
 * An installation that covers only the repositories its account's owner selected: each
 * repository on a list of it that it no longer reaches goes from every team's list of it.
 *
 * GitHub names no repository as removed when an owner narrows the App from all of an account's
 * repositories to selected ones (B5, finding F1). So the installation is asked, with its own
 * token, which repositories it reaches (`installationRepos`). Only GitHub's number is read from
 * each. Nothing is added from that answer: a list holds only what a person showed they reach.
 *
 * Asked only for a connected installation that works and covers selected repositories, and has
 * a list: 0 for any other, and no call is made. A row shown while the answer was read stays.
 * Null, with a log line, and nothing taken off when the answer could not be read whole: a call
 * failed, GitHub has more than one reading takes, or an entry has no number. Never throws for
 * GitHub's sake. Returns how many rows went.
 */
export async function trimToSelected(
  ctx: Store & GithubCtx,
  installation: string | number,
): Promise<number | null> {
  const id = installationId(installation);
  const narrowed = () =>
    !!ctx.db
      .prepare(
        `SELECT 1 FROM github_installations
         WHERE id = ? AND repos = 'selected' AND suspended = 0 AND removed IS NULL`,
      )
      .get(id);
  if (!id || !narrowed()) return 0;
  if (!ctx.db.prepare('SELECT 1 FROM team_github_repos WHERE installation = ? LIMIT 1').get(id))
    return 0;
  const began = now();
  const reached = new Set<string>();
  const unread = () => {
    process.stderr.write(`mypi server: ${NOT_TRIMMED}\n`);
    return null;
  };
  // A token made before the owner's change might still reach what it did then: a new one.
  dropInstallationToken(ctx, id);
  /** One page of the list: its numbers, or 'all', or null when it cannot be read. */
  const pageOf = async (at: number) => {
    const { data } = await githubFor<Record<string, unknown> | null>(ctx, id, 'installationRepos', {
      query: { per_page: 100, page: at },
    });
    // It covers every repository again: there is nothing to take off.
    if (data?.repository_selection === 'all') return 'all' as const;
    if (data?.repository_selection !== 'selected' || !Array.isArray(data.repositories)) return null;
    const numbers: string[] = [];
    for (const entry of data.repositories as unknown[]) {
      const number = githubNumber((entry as { id?: unknown } | null)?.id);
      if (!number) return null;
      numbers.push(number);
    }
    const said = data.total_count;
    const count = typeof said === 'number' && Number.isInteger(said) && said >= 0 ? said : 0;
    return { numbers, count };
  };
  try {
    let seen = 0;
    let total = 0;
    let whole = false;
    let first = '';
    let at = 1;
    for (; at <= REPO_PAGES && !whole; at++) {
      const page = await pageOf(at);
      if (page === 'all') return 0;
      if (!page) return unread();
      if (at === 1) first = page.numbers.join(',');
      total = Math.max(total, page.count);
      for (const number of page.numbers) reached.add(number);
      seen += page.numbers.length;
      whole = page.numbers.length < 100 || (total > 0 && seen >= total);
    }
    // A list cut short proves nothing about what is past its end.
    if (!whole || total > seen) return unread();
    // Read over several pages: a change meanwhile shifts what each page holds, so a repository
    // could fall between two of them. The first page read again must be the same (the fourth review).
    if (at > 2) {
      const again = await pageOf(1);
      if (again === 'all') return 0;
      if (!again || again.numbers.join(',') !== first) return unread();
    }
  } catch {
    return unread();
  }
  return transaction(ctx.db, () => {
    // GitHub may have said otherwise meanwhile: what is held now decides.
    if (!narrowed()) return 0;
    const held = ctx.db
      .prepare(
        'SELECT DISTINCT repo_id FROM team_github_repos WHERE installation = ? AND proved < ?',
      )
      .all(id, began) as Row[];
    let gone = 0;
    for (const { repo_id } of held)
      if (!reached.has(String(repo_id)))
        gone += offTheLists(
          ctx.db,
          'installation = ? AND repo_id = ? AND proved < ?',
          id,
          String(repo_id),
          began,
        );
    return gone;
  });
}

// ─── Which repositories count ───────────────────────────────────────────────────────────────────
//
// The server keeps pull request times (github-pulls.ts) only for a repository that counts: it is
// on a team's list, and a project of that same team has it as its key. An App installed on every
// repository of an account must not make the server collect data about them all, and a person who
// can reach one repository of an account must learn nothing about its others.
//
// What is kept is filed under GitHub's number for the repository, with the key beside it. Both
// must hold for a team to count it, and to read it: the number is on that team's list under the
// name the key ends in, and the key is one of that team's projects.

/**
 * A project's key without the port git is reached at: `github.com:22/acme/api` is
 * `github.com/acme/api`. What is kept about a repository is filed under this, in lower case.
 */
export const plainKey = (remote: string) =>
  remote.toLowerCase().replace(/^([^/:]+):\d+(?=\/)/, '$1');
/** A repository of this server's GitHub as a project's key names it: `Acme/API` is `github.com/acme/api`. */
export function keyOf(roots: GithubRoots, repo: string): string | null {
  const name = repoKey(repo);
  if (!name) return null;
  const web = new URL(roots.web);
  const under = web.pathname.replace(/^\/+|\/+$/g, '');
  return `${web.hostname}${under ? `/${under}` : ''}/${name}`.toLowerCase();
}
/** The `owner/name` a key ends in, as the lists hold it. Null when the key is no repository's. */
export const nameOf = (key: string) => repoKey(key.split('/').slice(-2).join('/'));
const likeText = (text: string) => text.replace(/[\\%_]/g, '\\$&');
/**
 * The projects whose key names the same place as `remote`: that key, or one that differs only
 * by the port git is reached at. `github.com:22/acme/api` and `github.com/acme/api` are one
 * repository, so a team has one project for both. Of one team, of the projects one person is
 * in, or of all; a team's before a private workspace's. Merged projects are among them: their
 * rows keep their keys.
 */
export function sameKey(db: Db, remote: string, of: { team?: string; user?: string } = {}): Row[] {
  const key = plainKey(remote);
  const slash = key.indexOf('/');
  // A project names the repository by exactly this key, or by it with a port after the host.
  const ported =
    slash < 0 ? likeText(key) : `${likeText(key.slice(0, slash))}:%${likeText(key.slice(slash))}`;
  const found = db
    .prepare(
      `SELECT p.id, p.team, p.remote, p.merged_into FROM projects p JOIN teams t ON t.id = p.team
       WHERE (?1 IS NULL OR p.team = ?1)
         AND (?2 IS NULL OR EXISTS (
           SELECT 1 FROM members m WHERE m.project = p.id AND m.user = ?2))
         AND (p.remote = ?3 OR p.remote LIKE ?4 ESCAPE '\\')
       ORDER BY t.personal`,
    )
    .all(of.team ?? null, of.user ?? null, key, ported) as Row[];
  return found.filter((project) => plainKey(String(project.remote)) === key);
}
/**
 * Whether a team already has a project for the repository this key names: one under exactly this
 * key, or one under a key that differs only by git's port. A project that was merged away keeps
 * only its own exact key: its repository can be a project again under the other spelling.
 */
export const keyTaken = (db: Db, remote: string, team: string) =>
  sameKey(db, remote, { team }).some(
    (project) => project.merged_into == null || String(project.remote) === remote,
  );
/** One way a repository counts: a team with it on a list, and the installation of that list. */
export interface Counted {
  team: string;
  installation: string;
  /** GitHub's number for the repository that list holds under the key's name. */
  repoId: string;
  /** Whether that installation works now: GitHub did not say it was removed or suspended. */
  live: boolean;
}
/**
 * The connections a key counts through. Both must hold for a team: the key's name is on its
 * list, and one of its projects has that key. With `installation`, only the lists of that one.
 * Each says which repository (GitHub's number) its list holds under that name: two lists can
 * hold one name for two repositories, and each team reads only its own.
 */
export function countedThrough(db: Db, key: string, installation?: string | number): Counted[] {
  const name = nameOf(key);
  const only = installation === undefined ? null : installationId(installation);
  if (!name || (installation !== undefined && !only) || plainKey(key) !== key) return [];
  const lists = `SELECT r.team, r.installation, r.repo_id, g.removed, g.suspended
    FROM github_installations g
    JOIN team_github_repos r ON r.installation = g.id AND r.repo = ?`;
  const listed = (
    only
      ? db.prepare(`${lists} WHERE g.id = ? ORDER BY r.team`).all(name, only)
      : db.prepare(`${lists} ORDER BY r.team, r.installation`).all(name)
  ) as Row[];
  const works = new Map<string, boolean>();
  const worksOn = (team: string) => {
    if (!works.has(team))
      works.set(
        team,
        sameKey(db, key, { team }).some((project) => project.merged_into == null),
      );
    return works.get(team)!;
  };
  return listed
    .filter((row) => worksOn(String(row.team)))
    .map((row) => ({
      team: String(row.team),
      installation: String(row.installation),
      repoId: String(row.repo_id),
      live: row.removed == null && !row.suspended,
    }));
}
/**
 * GitHub itself just said that, under this installation, this name is the repository with this
 * number (a signed event, or its own list of pull requests). A list row of that installation
 * holding the name for another number is stale: what that team was shown to reach is another
 * repository. Such rows go, and nothing counts through them.
 *
 * Returns the connections the repository counts through now, for this installation (the name
 * and the number are on a team's list, and a project of that team has the key), and how many
 * stale rows went.
 */
export function countedAs(
  db: Db,
  roots: GithubRoots,
  installation: string | number,
  repo: string,
  repoId: string | number,
): { through: Counted[]; stale: number } {
  const id = installationId(installation);
  const name = repoKey(repo);
  const number = githubNumber(repoId);
  const key = name ? keyOf(roots, name) : null;
  if (!id || !name || !number || !key) return { through: [], stale: 0 };
  return transaction(db, () => {
    const stale = offTheLists(
      db,
      'installation = ? AND repo = ? AND repo_id != ?',
      id,
      name,
      number,
    );
    const through = countedThrough(db, key, id).filter((one) => one.repoId === number);
    return { through, stale };
  });
}
/**
 * GitHub said which key a repository (by its number) has now: what is kept about it is filed
 * under that key from here on. After a rename the rows follow the repository, not the old name.
 */
export function keptUnder(db: Db, repoId: string, key: string) {
  db.prepare('UPDATE github_pulls SET repo = ?1 WHERE repo_id = ?2 AND repo != ?1').run(
    key,
    repoId,
  );
  db.prepare('UPDATE github_starts SET repo = ?1 WHERE repo_id = ?2 AND repo != ?1').run(
    key,
    repoId,
  );
}
const HELD = `SELECT repo_id, repo FROM github_starts WHERE_ UNION
  SELECT DISTINCT repo_id, repo FROM github_pulls WHERE_`;
/** Forget what is kept under each number and key that no team counts any more. */
function forgetHeld(db: Db, held: Row[]): number {
  let forgotten = 0;
  const seen = new Set<string>();
  for (const row of held) {
    const id = String(row.repo_id);
    const key = String(row.repo);
    if (seen.has(`${id} ${key}`)) continue;
    seen.add(`${id} ${key}`);
    if (countedThrough(db, key).some((through) => through.repoId === id)) continue;
    const pulls = db
      .prepare('DELETE FROM github_pulls WHERE repo_id = ? AND repo = ?')
      .run(id, key).changes;
    const starts = db
      .prepare('DELETE FROM github_starts WHERE repo_id = ? AND repo = ?')
      .run(id, key).changes;
    if (Number(pulls) + Number(starts)) forgotten++;
  }
  return forgotten;
}
/**
 * Whatever is kept about repositories no team counts any more goes: their pull requests and their
 * starting points. Called wherever a list gets shorter, a connection or a team goes, or a project
 * leaves, moves or is deleted. With `keys`, only what is kept under those keys is looked at.
 * Returns how many repositories were forgotten.
 */
export function forgetUncounted(db: Db, keys?: string[]): number {
  forgetUncountedRuleWaits(db);
  if (!keys) return forgetHeld(db, db.prepare(HELD.replaceAll('WHERE_', '')).all() as Row[]);
  const under = db.prepare(HELD.replaceAll('WHERE_', 'WHERE repo = ?1'));
  return forgetHeld(
    db,
    [...new Set(keys)].flatMap((key) => under.all(key) as Row[]),
  );
}
/** The same, for what is kept under these numbers of GitHub's. */
export function forgetNumbers(db: Db, ids: string[]): number {
  forgetUncountedRuleWaits(db);
  const under = db.prepare(HELD.replaceAll('WHERE_', 'WHERE repo_id = ?1'));
  return forgetHeld(
    db,
    [...new Set(ids)].flatMap((id) => under.all(id) as Row[]),
  );
}
/**
 * Rule lines that wait for their reviewer to link GitHub (0.34, github-rules.ts) go once no team
 * counts their repository through their installation: the App was uninstalled, the last team
 * disconnected, the project was deleted, or the repository left the lists. A link could add them
 * nowhere then. A suspended installation keeps its lists, and so its waiting lines. The table is
 * small (7 days of lines, within hourly limits), so it is read whole. Returns how many went.
 */
export function forgetUncountedRuleWaits(db: Db): number {
  const places = db
    .prepare('SELECT DISTINCT installation, repo, repo_id FROM github_rule_waits')
    .all() as Row[];
  const drop = db.prepare(
    'DELETE FROM github_rule_waits WHERE installation = ? AND repo = ? AND repo_id = ?',
  );
  let gone = 0;
  for (const place of places) {
    const [installation, key, repoId] = [place.installation, place.repo, place.repo_id].map(String);
    if (countedThrough(db, key!, installation).some((one) => one.repoId === repoId)) continue;
    gone += Number(drop.run(installation!, key!, repoId!).changes);
  }
  return gone;
}

// ─── What a team's page shows ───────────────────────────────────────────────────────────────────

/** What a member who is no owner is told when a project is not served, whatever the reason. */
export const NOT_SERVED = 'not-served';
/**
 * A team's GitHub connections and which of its projects they serve, for a member. Read from the
 * database only: GitHub is not asked. The projects are the ones this person can see. The names
 * on a connection's list are not given, only how many there are.
 *
 * Why a project is not served is told to the team's owners only: the reason says what the team
 * connected and what is on its list. Every other member gets one answer whatever the reason:
 * `not-served`. A member still sees that a project is served. So a member who makes a project
 * for a name learns whether that name is on the list; that is accepted (the runbook says why).
 */
export function teamGithub(
  ctx: Store & Pick<Ctx, 'githubApp' | 'githubSetup'>,
  team: string,
  user: string,
) {
  const app = ctx.githubApp;
  const roots = app ?? ctx.githubSetup.roots;
  const owner = isOwner(ctx.db, team, user);
  const rows = ctx.db
    .prepare(
      `SELECT g.id, g.account, g.kind, g.repos, g.suspended, g.removed, t.created, t.refreshed,
         t.total, u.name AS connector,
         (SELECT COUNT(*) FROM team_github_repos r
          WHERE r.team = t.team AND r.installation = t.installation) AS covers
       FROM team_github t JOIN github_installations g ON g.id = t.installation
       LEFT JOIN users u ON u.id = t."by"
       WHERE t.team = ? ORDER BY g.account COLLATE NOCASE, t.created`,
    )
    .all(team) as Row[];
  const projects = (
    ctx.db
      .prepare(
        `SELECT p.id, p.name, p.remote FROM projects p JOIN members m ON m.project = p.id AND m.user = ?
         WHERE p.team = ? AND p.merged_into IS NULL ORDER BY p.name COLLATE NOCASE`,
      )
      .all(user, team) as Row[]
  )
    .filter((p) => !!repositoryOf(roots, String(p.remote)))
    .map((p) => {
      const served = serves(ctx, team, String(p.remote));
      return {
        id: String(p.id),
        name: String(p.name),
        remote: String(p.remote),
        /** The connection that serves it, by its installation's id. */
        installation: served.installation,
        /**
         * Why none does. For an owner: `no-app`, `not-connected`, `suspended` or `not-covered`.
         * For every other member: `not-served`.
         */
        reason: served.reason === null || owner ? served.reason : NOT_SERVED,
      };
    });
  return {
    /** Whether this server has a GitHub App at all. */
    app: !!app,
    /** The GitHub it is on: github.com, or a company's own. */
    host: new URL(roots.web).host,
    /** As many repositories as one reading of a person's list keeps. */
    limit: REPO_LIMIT,
    connections: rows.map((row) => {
      const id = String(row.id);
      const account = String(row.account);
      return {
        installation: id,
        account,
        kind: String(row.kind),
        repos: String(row.repos),
        since: Number(row.created),
        /** Who connected it; null once that account is deleted. */
        by: row.connector == null ? null : String(row.connector),
        suspended: !!row.suspended,
        /** GitHub said the App was removed from this account. */
        removed: row.removed != null,
        /**
         * How many repositories are on the team's list for it. Their names are not given: a
         * member sees their own projects below, and no other repository's name.
         */
        covers: Number(row.covers),
        /** When the list was last read, and how many GitHub said that person could reach. */
        refreshed: row.refreshed == null ? null : Number(row.refreshed),
        total: row.total == null ? null : Number(row.total),
        /** That reading stopped at the limit: the list holds its first `limit` only. */
        partial: Number(row.total ?? 0) > REPO_LIMIT,
        /** Where the account's owner changes or removes the App on GitHub. */
        manage: app
          ? githubLinks(app).installation(id, { name: account, org: row.kind === 'organisation' })
          : null,
      };
    }),
    projects,
  };
}
