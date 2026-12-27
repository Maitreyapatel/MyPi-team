// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// What the server keeps about a pull request (0.33): when it was opened, marked ready, first
// approved, merged and closed, its newest commit and its branch's name. The team's page counts
// with these times, and the evidence card finds its pull request here.
//
// Rule 1 of the team plan: work is counted, people are not. GitHub sends far more with every
// event and every list: a title, a description, labels, review text, and who did what. The two
// readers below take the fields named in them and nothing else, so none of that can reach a
// table, a log or an answer.
import type { Ctx } from './ctx.js';
import { memberProjects, type Db, type Row } from './db.js';
import { countedThrough, githubNumber, plainKey } from './github-installations.js';

type Store = Pick<Ctx, 'db'>;
/** One pull request, as kept. Times are milliseconds. */
export interface Pull {
  /**
   * GitHub's own number for the repository, as digits: what the row is filed under. A name can
   * pass to another repository; this cannot.
   */
  repoId: string;
  /** The repository as a project's key names it: `github.com/acme/api`. */
  repo: string;
  number: number;
  opened: number;
  /** When it was marked ready for review: `opened` when it never was a draft, null while it is one. */
  ready: number | null;
  /** The first approval. */
  approved: number | null;
  merged: number | null;
  closed: number | null;
  /** Its newest commit. */
  head: string;
  /** The name of its branch. */
  branch: string;
  /** That branch lives in another repository (a fork), so the name is not this repository's. */
  fork: boolean;
  draft: boolean;
  /** GitHub's own time of its last change. */
  updated: number;
  /** It was read from GitHub at connect time, not first seen as an event. */
  before: boolean;
  /**
   * Whether its repository is private, as GitHub said when this row last changed: true for
   * private, false for public or internal, null when GitHub did not say. Only `true` says it is
   * private.
   */
  private: boolean | null;
}
/** What one event or one list entry says about a pull request. */
export type PullSeen = Pick<
  Pull,
  | 'number'
  | 'opened'
  | 'merged'
  | 'closed'
  | 'head'
  | 'branch'
  | 'fork'
  | 'draft'
  | 'updated'
  | 'private'
>;

/** One of GitHub's times (`2026-12-19T10:00:00Z`) in milliseconds, or null. */
export function githubTime(value: unknown): number | null {
  if (typeof value !== 'string' || value.length > 40) return null;
  const at = Date.parse(value);
  return Number.isFinite(at) && at > 0 ? at : null;
}
const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const BRANCH = /^[^\s\p{Cc}]{1,255}$/u;
const part = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
/**
 * Read a pull request as GitHub sends it in an event or a list. Only what `PullSeen` names is
 * taken. Null when it is not a whole pull request.
 *
 * `repository`: the event's own `repository` part, which says whether the repository is private.
 * Without it (a list has none) the pull request's `base.repo` is asked. Only a real true or
 * false counts: anything else is "GitHub did not say".
 */
export function readPull(value: unknown, repository?: unknown): PullSeen | null {
  const raw = part(value);
  const head = part(raw.head);
  const number = raw.number;
  const opened = githubTime(raw.created_at);
  const updated = githubTime(raw.updated_at);
  if (
    typeof number !== 'number' ||
    !Number.isInteger(number) ||
    number < 1 ||
    number > 2_000_000_000 ||
    opened === null ||
    updated === null ||
    typeof head.sha !== 'string' ||
    !SHA.test(head.sha) ||
    typeof head.ref !== 'string' ||
    !BRANCH.test(head.ref)
  )
    return null;
  // The branch is this repository's own when both ends name the same repository.
  const from = part(head.repo);
  const into = part(part(raw.base).repo);
  const same =
    typeof from.id === 'number' && typeof into.id === 'number'
      ? from.id === into.id
      : typeof from.full_name === 'string' &&
        typeof into.full_name === 'string' &&
        from.full_name.toLowerCase() === into.full_name.toLowerCase();
  return {
    number,
    opened,
    merged: githubTime(raw.merged_at),
    closed: githubTime(raw.closed_at),
    head: head.sha,
    branch: head.ref,
    fork: !same,
    draft: raw.draft === true,
    updated,
    private: isPrivate(repository === undefined ? into : repository),
  };
}
/**
 * GitHub's number for the repository a listed pull request belongs to (`base.repo.id`), or null.
 * A reading compares it with the number on the team's list: the name it asked under may have
 * passed to another repository.
 */
export const baseRepoId = (value: unknown): string | null =>
  githubNumber(part(part(part(value).base).repo).id);
/**
 * What one of GitHub's descriptions of a repository says about it being private. Where GitHub
 * says its `visibility`, only `private` is private: GitHub calls an internal repository private
 * too, and the whole enterprise can read it.
 */
function isPrivate(repository: unknown): boolean | null {
  const raw = part(repository);
  if (typeof raw.visibility === 'string') return raw.visibility === 'private';
  return typeof raw.private === 'boolean' ? raw.private : null;
}
/**
 * Read a review as GitHub sends it: when it was submitted, if it is an approval. Its text and
 * its author are not looked at.
 */
export function readApproval(value: unknown): number | null {
  const raw = part(value);
  return typeof raw.state === 'string' && raw.state.toLowerCase() === 'approved'
    ? githubTime(raw.submitted_at)
    : null;
}

const toPull = (row: Row): Pull => ({
  repoId: String(row.repo_id),
  repo: String(row.repo),
  number: Number(row.number),
  opened: Number(row.opened),
  ready: row.ready == null ? null : Number(row.ready),
  approved: row.approved == null ? null : Number(row.approved),
  merged: row.merged == null ? null : Number(row.merged),
  closed: row.closed == null ? null : Number(row.closed),
  head: String(row.head),
  branch: String(row.branch),
  fork: !!row.fork,
  draft: !!row.draft,
  updated: Number(row.updated),
  before: !!row.before,
  private: row.private == null ? null : !!row.private,
});
/**
 * For whom a lookup is made: always a team. A row is filed under GitHub's number for its
 * repository, and two teams can hold one name for two repositories. A lookup answers only from
 * the numbers on that team's own lists, for a key one of that team's projects has.
 */
export interface PullAsk {
  team: string;
}
/** Where a repository's rows are filed: GitHub's number for it, and its key as known now. */
export interface Filed {
  repoId: string;
  repo: string;
}
/** The numbers a team counts under one key: nearly always one. */
function numbersOf(db: Db, key: string, team: string): string[] {
  const through = countedThrough(db, key).filter((one) => one.team === team);
  // A connection that works now comes first.
  through.sort((a, b) => Number(b.live) - Number(a.live));
  return [...new Set(through.map((one) => one.repoId))];
}
/**
 * A stored pull request by its number, for a team, or null. `repo` is a project's key, such as
 * `github.com/acme/api`. Whoever calls this has checked that the person may see that project.
 */
export function pullByNumber(ctx: Store, repo: string, number: number, ask: PullAsk): Pull | null {
  const key = plainKey(repo);
  for (const id of numbersOf(ctx.db, key, ask.team)) {
    const row = ctx.db
      .prepare('SELECT * FROM github_pulls WHERE repo_id = ? AND number = ? AND repo = ?')
      .get(id, number, key) as Row | undefined;
    if (row) return toPull(row);
  }
  return null;
}
/**
 * The stored pull request of a branch of this repository, for a team, or null: an open one
 * first, then the newest. A pull request from a fork never matches, because its branch name is
 * another repository's: anyone can open one there under any name.
 */
export function pullFor(ctx: Store, repo: string, branch: string, ask: PullAsk): Pull | null {
  const key = plainKey(repo);
  for (const id of numbersOf(ctx.db, key, ask.team)) {
    const row = ctx.db
      .prepare(
        `SELECT * FROM github_pulls WHERE repo_id = ? AND repo = ? AND branch = ? AND fork = 0
         ORDER BY closed IS NOT NULL, number DESC LIMIT 1`,
      )
      .get(id, key, branch) as Row | undefined;
    if (row) return toPull(row);
  }
  return null;
}
/**
 * The pull requests of the repositories a team counts: on one of its lists, and the key of one
 * of its projects. Newest first within a repository. `since`: only those opened from then on.
 * `user`: only for the projects that person is a member of, which is what a page may show them.
 */
export function teamPulls(
  ctx: Store,
  team: string,
  options: { since?: number; user?: string } = {},
): Pull[] {
  const out: Pull[] = [];
  for (const { repoId, repo } of teamRepos(ctx.db, team, options.user))
    out.push(
      ...(
        ctx.db
          .prepare(
            `SELECT * FROM github_pulls WHERE repo_id = ? AND repo = ? AND opened >= ?
             ORDER BY number DESC`,
          )
          .all(repoId, repo, options.since ?? 0) as Row[]
      ).map(toPull),
    );
  return out;
}
/**
 * The repositories a team counts, by key: each key of its projects with the numbers its own
 * lists hold under that key's name. With `user`, of that person's projects only.
 */
export function teamRepos(db: Db, team: string, user?: string): Filed[] {
  const mine = user === undefined ? null : new Set(memberProjects(db, user));
  const keys = new Set<string>();
  for (const project of db
    .prepare('SELECT id, remote FROM projects WHERE team = ? AND merged_into IS NULL')
    .all(team) as Row[])
    if (!mine || mine.has(String(project.id))) keys.add(plainKey(String(project.remote)));
  return [...keys]
    .sort()
    .flatMap((repo) => numbersOf(db, repo, team).map((repoId) => ({ repoId, repo })));
}

/** What a writer did to a pull request's row. */
export type Saved = 'new' | 'changed' | 'same' | 'older';
/**
 * Keep what was seen of a pull request, filed under its repository's number. A row never moves
 * backwards: something older than what is stored (by GitHub's own time of the last change)
 * changes nothing, so an event that arrives late, or is sent again, is safe. Whether the
 * repository is private follows the same rule: the row holds what the newest thing seen said,
 * and "did not say" when that said nothing.
 *
 * `readyNow`: this is the event that marked it ready for review. `before`: it was read at connect
 * time; that is kept only on a row this call makes.
 */
export function savePull(
  db: Db,
  { repoId, repo }: Filed,
  seen: PullSeen,
  how: { readyNow?: boolean; before?: boolean } = {},
): Saved {
  const old = db
    .prepare('SELECT * FROM github_pulls WHERE repo_id = ? AND number = ?')
    .get(repoId, seen.number) as Row | undefined;
  const was = old ? toPull(old) : null;
  if (was && seen.updated < was.updated) {
    // The event that marked it ready arrived after a later one. The row stays as it is, but it
    // is not a draft now, so this is when it stopped being one: closer than what was assumed.
    if (how.readyNow && !seen.draft)
      db.prepare(
        `UPDATE github_pulls SET ready = ?1 WHERE repo_id = ?2 AND number = ?3 AND draft = 0
         AND ready IS NOT NULL AND ready < ?1`,
      ).run(seen.updated, repoId, seen.number);
    return 'older';
  }
  // When it stopped being a draft: said by the event that did it. Else what is known. Else, for
  // one last seen as a draft, now (the event in between was missed), and for a new one, when it
  // opened.
  const ready = seen.draft
    ? null
    : how.readyNow
      ? seen.updated
      : !was
        ? seen.opened
        : was.draft
          ? seen.updated
          : (was.ready ?? seen.opened);
  if (!was) {
    db.prepare(
      `INSERT INTO github_pulls(repo_id, repo, number, opened, ready, merged, closed, head, branch,
         fork, draft, updated, "before", private) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      repoId,
      repo,
      seen.number,
      seen.opened,
      ready,
      seen.merged,
      seen.closed,
      seen.head,
      seen.branch,
      seen.fork ? 1 : 0,
      seen.draft ? 1 : 0,
      seen.updated,
      how.before ? 1 : 0,
      flag(seen.private),
    );
    return 'new';
  }
  const next = { ...was, ...seen, ready, repo };
  if ((Object.keys(next) as (keyof Pull)[]).every((field) => next[field] === was[field]))
    return 'same';
  db.prepare(
    `UPDATE github_pulls SET repo = ?, opened = ?, ready = ?, merged = ?, closed = ?, head = ?,
       branch = ?, fork = ?, draft = ?, updated = ?, private = ? WHERE repo_id = ? AND number = ?`,
  ).run(
    repo,
    seen.opened,
    ready,
    seen.merged,
    seen.closed,
    seen.head,
    seen.branch,
    seen.fork ? 1 : 0,
    seen.draft ? 1 : 0,
    seen.updated,
    flag(seen.private),
    repoId,
    seen.number,
  );
  return 'changed';
}
/** True, false or "not said", as the table holds it. */
const flag = (value: boolean | null) => (value === null ? null : value ? 1 : 0);
/**
 * Keep an approval's time when it is the first one: a later approval changes nothing, and an
 * earlier one that arrives late takes its place. Returns whether the row changed.
 */
export function saveApproval(db: Db, repoId: string, number: number, at: number): boolean {
  return (
    Number(
      db
        .prepare(
          `UPDATE github_pulls SET approved = ?1 WHERE repo_id = ?2 AND number = ?3
           AND (approved IS NULL OR approved > ?1)`,
        )
        .run(at, repoId, number).changes,
    ) > 0
  );
}

// ─── Where the card item hooks in ───────────────────────────────────────────────────────────────

/** A pull request's row changed because of an event. */
export interface PullChange {
  /** GitHub's number for the repository, as in `Pull.repoId`. */
  repoId: string;
  /** The repository's key, as in `Pull.repo`. */
  repo: string;
  number: number;
  /** Its newest commit and its branch, as stored now. */
  head: string;
  branch: string;
  /**
   * What happened: GitHub's own word for a pull request event (`opened`, `reopened`,
   * `ready_for_review`, `converted_to_draft`, `synchronize`, `edited`, `closed`), or `approved`
   * for a first approval.
   */
  action: string;
  /** The installation the event came through: the one to answer GitHub as. */
  installation: string;
}
export type PullHandler = (ctx: Ctx, change: PullChange) => void | Promise<void>;
const handlers = new Set<PullHandler>();
/**
 * Be told after a pull request's row changed because of an event from GitHub. The row is stored
 * by then, and GitHub has its answer or gets it without waiting for the handler.
 *
 * This is where the card item hooks in: it posts a waiting card when a pull request opens
 * (`opened`), and marks a card partial when a new commit arrives (`synchronize`: compare `head`
 * with the commit the card covers). Nothing here posts anything.
 *
 * Not told: rows read at connect time (the starting point), an event that changed nothing, and
 * one older than what is stored. Returns a function that stops the telling.
 */
export function onPull(handler: PullHandler): () => void {
  handlers.add(handler);
  return () => void handlers.delete(handler);
}
/**
 * GitHub said a repository was made public (the `repository` event, `publicized`). A hint only:
 * whoever acts on it asks GitHub first. Told only for a repository that counts through that
 * installation, by GitHub's number and its key as a project names it.
 */
export interface RepositoryChange {
  repoId: string;
  repo: string;
  installation: string;
  action: 'publicized';
}
export type RepositoryHandler = (ctx: Ctx, change: RepositoryChange) => Promise<void>;
const repositoryHandlers = new Set<RepositoryHandler>();
/** Be told when GitHub says a repository was made public. Returns a function that stops it. */
export function onRepository(handler: RepositoryHandler): () => void {
  repositoryHandlers.add(handler);
  return () => void repositoryHandlers.delete(handler);
}
/** Tell every handler, and resolve once all are done. A failure is each handler's own. */
export async function repositoryChanged(ctx: Ctx, change: RepositoryChange): Promise<void> {
  await Promise.allSettled([...repositoryHandlers].map((handler) => handler(ctx, change)));
}
const say = (text: string) => void process.stderr.write(`mypi server: ${text}\n`);
/** Tell every handler. A handler's failure is its own: it is logged in plain words and goes no further. */
export function pullChanged(ctx: Ctx, change: PullChange): void {
  const failed = () =>
    say('Something that follows a pull request event failed. The event itself was kept.');
  for (const handler of handlers) {
    try {
      const done = handler(ctx, change);
      if (done instanceof Promise) done.catch(failed);
    } catch {
      failed();
    }
  }
}
