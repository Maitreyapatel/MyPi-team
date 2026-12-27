// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// The evidence card on GitHub (0.33, STEP1 E3, E12 and E13): one comment and one check run that
// the MyPi App writes on a pull request, from an evidence record a member's computer sent.
//
// The computer never sends text to post. It sends an evidence record and the code it judged the
// record against; the server checks both again, finds the pull request itself, renders the card
// with the vendored `renderCard`, and writes it as the installation that serves the project.
// Every GitHub call goes through `githubFor`, and so through the fixed list.
//
// The record is `EvidenceV1`, or (0.34, feature `evidence-2`) `EvidenceV2`: version 1 with the
// team rules for the changed files and who knows the area. The table keeps the record as sent;
// `renderCard` shows those lists only where the card shows notes as lines (a private repository),
// and keeps none of them in a card anyone can read.
//
// The rules that hold here (the first security review's, and E13):
// - The installation, the owner, the repository and its GitHub number come from one
//   `installationFor` answer for the project. Nothing about GitHub is ever taken from a request.
// - Before the first write, the pull request's `base.repo.id` from GitHub must be that number.
// - A comment is edited only when it is in that pull request's list, written by this App's bot.
// - A pull request's title is used to render a session's card, and kept nowhere.
// - A team's notes are shown as lines only where GitHub says the repository is private.
// - The second security review: a record's time, its person and its repeats come from this
//   server; one write at a time on a pull request, whichever team; a record whose commit is not
//   in the pull request is judged by the server; and every call counts in the installation's hour.
// - `repositoryGone` is said only on a 404 to the list of a repository's pull requests: that call
//   names nothing but the repository.
import {
  CARD_MARKER,
  cardStatus,
  cardSummary,
  EVIDENCE_LIMITS,
  evidenceProblem,
  readCard,
  renderCard,
  type CardNow,
  type CardStatus,
  type CardVerdict,
  type CardView,
  type CardWhy,
  type EvidenceFile,
  type Evidence,
  type EvidenceGap,
} from '@mypi/protocol';
import { fail, type Ctx } from './ctx.js';
import { audit, getMeta, now, role, setMeta, transaction, type Db, type Row } from './db.js';
import { GithubError, type GithubApp, type GithubCall } from './github-app.js';
import {
  countedThrough,
  githubFor,
  githubNumber,
  installationFor,
  nameOf,
  plainKey,
  repositoryGone,
  sameKey,
  type NotServed,
  type Served,
} from './github-installations.js';
import {
  baseRepoId,
  onPull,
  onRepository,
  pullByNumber,
  pullFor,
  readPull,
  type PullChange,
  type RepositoryChange,
} from './github-pulls.js';
import { spendInstallation } from './github-start.js';
import { evidenceJudge, NO_EVIDENCE } from './given-out.js';

/** The code on the computer when it judged the record: `EvidencePostBody['now']`. */
export interface CodeNow {
  head: string | null;
  files: EvidenceFile[];
  total: number;
}
/** One row of `github_cards`, as read. */
export interface Card {
  id: number;
  project: string;
  /** The project's key, `github.com/acme/api`. */
  repo: string;
  /** GitHub's number for the repository, as the team's list held it. */
  repoId: string;
  /** The pull request's number; null while the card waits for one. */
  number: number | null;
  branch: string;
  /** Who sent the evidence, and the sign-in (device) it came from. */
  author: string;
  device: string | null;
  /** The record as sent: version 1, or version 2 (0.34) with its rules and who knows the area. */
  evidence: Evidence;
  now: CodeNow;
  /** The pull request's newest commit when the card was last written. */
  head: string | null;
  status: CardStatus | null;
  why: CardWhy[];
  /** The server turned it partial after a push, and no computer sent it since. */
  marked: boolean;
  notes: 'lines' | 'count' | null;
  comment: string | null;
  checkRun: string | null;
  checkHead: string | null;
  created: number;
  changed: number;
  posts: number;
}
const DAY = 86_400_000;
/** How long a card waits for its branch's pull request. */
export const WAITING_DAYS = 30;
/** The check run's name on GitHub. */
export const CHECK_NAME = 'MyPi evidence';
/** Pages of 100 read of a pull request's commits, and of its comments. */
const COMMIT_PAGES = 3;
const COMMENT_PAGES = 10;
const PAGE = 100;
const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const OPENED = ['opened', 'reopened', 'ready_for_review'];

const say = (text: string) => void process.stderr.write(`mypi server: ${text}\n`);
const part = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
const sameCommit = (a: string | null | undefined, b: string | null | undefined) =>
  !!a && !!b && a.toLowerCase() === b.toLowerCase();
const parse = <T>(text: unknown, fallback: T): T => {
  try {
    return JSON.parse(String(text)) as T;
  } catch {
    return fallback;
  }
};
const toCard = (row: Row): Card => ({
  id: Number(row.id),
  project: String(row.project),
  repo: String(row.repo),
  repoId: String(row.repo_id),
  number: row.number == null ? null : Number(row.number),
  branch: String(row.branch),
  author: String(row.author),
  device: row.device == null ? null : String(row.device),
  evidence: parse<Evidence>(row.evidence, null as unknown as Evidence),
  now: parse<CodeNow>(row.now, { head: null, files: [], total: 0 }),
  head: row.head == null ? null : String(row.head),
  status: row.status == null ? null : (String(row.status) as CardStatus),
  why: parse<CardWhy[]>(row.why, []),
  marked: !!row.marked,
  notes: row.notes === 'lines' || row.notes === 'count' ? row.notes : null,
  comment: row.comment == null ? null : String(row.comment),
  checkRun: row.check_run == null ? null : String(row.check_run),
  checkHead: row.check_head == null ? null : String(row.check_head),
  created: Number(row.created),
  changed: Number(row.changed),
  posts: Number(row.posts),
});

// ─── The table ──────────────────────────────────────────────────────────────────────────────────

/** The card of one pull request of a project, or null. */
export function cardOfPull(db: Db, project: string, repoId: string, number: number): Card | null {
  const row = db
    .prepare('SELECT * FROM github_cards WHERE project = ? AND repo_id = ? AND number = ?')
    .get(project, repoId, number) as Row | undefined;
  return row ? toCard(row) : null;
}
/** A project's card for a pull request by its number, whichever repository number it is under. */
export function cardOfNumber(db: Db, project: string, number: number): Card | null {
  const row = db
    .prepare(
      'SELECT * FROM github_cards WHERE project = ? AND number = ? ORDER BY changed DESC LIMIT 1',
    )
    .get(project, number) as Row | undefined;
  return row ? toCard(row) : null;
}
/** A person's newest card for a branch of a project: posted or waiting. */
export function cardOfBranch(db: Db, project: string, author: string, branch: string): Card | null {
  const row = db
    .prepare(
      `SELECT * FROM github_cards WHERE project = ? AND author = ? AND branch = ?
       ORDER BY changed DESC, id DESC LIMIT 1`,
    )
    .get(project, author, branch) as Row | undefined;
  return row ? toCard(row) : null;
}
/** Cards that waited past their 30 days go. Looked for with every route call and every event. */
export function forgetOldWaiting(db: Db): number {
  return Number(
    db
      .prepare('DELETE FROM github_cards WHERE number IS NULL AND changed < ?')
      .run(now() - WAITING_DAYS * DAY).changes,
  );
}
/**
 * A project left its workspace (moved into a team, or merged into another project): its cards
 * go. They were written through the old workspace's connection; a card row is never shared
 * between teams. A deleted project's cards go with it (the foreign key).
 */
export function forgetProjectCards(db: Db, project: string): number {
  return Number(db.prepare('DELETE FROM github_cards WHERE project = ?').run(project).changes);
}
/** A person left a project, or was removed: their cards that wait for a pull request go. */
export function forgetWaitingOf(db: Db, project: string, user: string) {
  db.prepare('DELETE FROM github_cards WHERE project = ? AND author = ? AND number IS NULL').run(
    project,
    user,
  );
}
/** What a deleted account's name becomes, here as everywhere on this server. */
export const FORMER_MEMBER = 'Former member';
/**
 * An account is deleted. Its posted cards stay with their teams, as its records do: the author
 * reads as "Former member". Its waiting cards were never posted, and go. Its sign-ins are gone,
 * so no card names one any more.
 */
export function forgetAuthorCards(db: Db, user: string) {
  db.prepare('DELETE FROM github_cards WHERE author = ? AND number IS NULL').run(user);
  db.prepare('UPDATE github_cards SET device = NULL WHERE author = ?').run(user);
}
/** A deleted account's name as evidence holds it, and the projects it leaves (`nameToForget`). */
export interface NameToForget {
  name: string;
  /** Every project of the teams it is in, and each project it is a guest of. */
  projects: string[];
}
/** Asked while the account is still in its teams, and still has its name. */
export function nameToForget(db: Db, user: string): NameToForget {
  const row = db.prepare('SELECT name FROM users WHERE id = ?').get(user) as Row | undefined;
  return {
    name: String(row?.name ?? '').trim(),
    projects: (
      db
        .prepare(
          `SELECT p.id FROM projects p JOIN team_members t ON t.team = p.team WHERE t.user = ?1
           UNION SELECT project FROM members WHERE user = ?1`,
        )
        .all(user) as Row[]
    ).map((project) => String(project.id)),
  };
}
/**
 * An evidence record without a deleted account's name: "Former member" on a repeat, as a note's
 * author and as a rule's (version 2, 0.34). A teammate who knows the area is someone to ask, so a
 * deleted account is left out there. `mine`: it sent the record, so it is its person too; another
 * member's record keeps its person, even one of the same name. Null: nothing changes.
 */
export function withoutName(value: unknown, name: string, mine: boolean): Evidence | null {
  const e = value as Evidence | null | undefined;
  if (!e?.who || !Array.isArray(e.repeats) || !Array.isArray(e.relied?.shared)) return null;
  const named = (who: string | null) => !!name && who === name;
  const next = {
    ...e,
    who: { ...e.who, person: mine ? FORMER_MEMBER : e.who.person },
    repeats: e.repeats.map((r) => (named(r.by) ? { ...r, by: FORMER_MEMBER } : r)),
    relied: {
      ...e.relied,
      shared: e.relied.shared.map((n) => (named(n.author) ? { ...n, author: FORMER_MEMBER } : n)),
    },
    ...(e.v === 2 && Array.isArray(e.rules) && Array.isArray(e.knows)
      ? {
          rules: e.rules.map((r) => (named(r.author) ? { ...r, author: FORMER_MEMBER } : r)),
          knows: e.knows.filter((k) => !named(k.name)),
        }
      : {}),
  } as Evidence;
  return JSON.stringify(next) === JSON.stringify(e) ? null : next;
}
/**
 * An account is about to be deleted: its name leaves the evidence the server keeps and serves.
 * Its own cards, in any team, read "Former member" as their person, and as the name on a repeat
 * or a note's or rule's author. So do the cards of its teams' projects. Its name on another
 * member's card in a team it left before stays: evidence holds a name only, and that team is not
 * its own any more. Another member of the same name reads "Former member" too. Called while the
 * account is still in its teams. A comment already on GitHub keeps its names until the card is
 * written again. Research results have the same done to them (`forgetNameInRuns`, records.ts).
 */
export function forgetNameInCards(db: Db, user: string) {
  const { name, projects } = nameToForget(db, user);
  const cards = db
    .prepare(
      `SELECT id, author, evidence FROM github_cards
       WHERE author = ? OR project IN (SELECT value FROM json_each(?))`,
    )
    .all(user, JSON.stringify(projects)) as Row[];
  const write = db.prepare('UPDATE github_cards SET evidence = ? WHERE id = ?');
  for (const card of cards) {
    const next = withoutName(parse(card.evidence, null), name, String(card.author) === user);
    if (next) write.run(JSON.stringify(next), Number(card.id));
  }
}
/**
 * A team's cards in the projects a person is a member of, for their download: the posted ones,
 * and their own that wait. Without the sign-in that sent each one.
 */
export function teamCards(
  ctx: Pick<Ctx, 'db' | 'githubApp' | 'githubSetup'>,
  team: string,
  user: string,
) {
  const judge = evidenceJudge(ctx.db);
  return (
    ctx.db
      .prepare(
        `SELECT c.* FROM github_cards c JOIN projects p ON p.id = c.project
         WHERE p.team = ? AND (c.number IS NOT NULL OR (c.author = ? AND c.changed >= ?))
         ORDER BY c.id`,
      )
      .all(team, user, now() - WAITING_DAYS * DAY) as Row[]
  )
    .map(toCard)
    .filter((card) => role(ctx.db, card.project, user))
    .map((card) => ({
      project: card.project,
      branch: card.branch,
      author: card.author,
      ...cardState(ctx, card),
      evidence: card.evidence && judge(card.project, card.evidence),
      now: card.now,
      changed: card.changed,
    }));
}
/** Keep a card that waits for its branch's pull request: one for a project, branch and person. */
function storeWaiting(
  ctx: Ctx,
  card: Pick<
    Card,
    'project' | 'repo' | 'repoId' | 'branch' | 'author' | 'device' | 'evidence' | 'now'
  >,
): Card {
  const at = now();
  const id = transaction(ctx.db, () => {
    const old = ctx.db
      .prepare(
        'SELECT id FROM github_cards WHERE project = ? AND branch = ? AND author = ? AND number IS NULL',
      )
      .get(card.project, card.branch, card.author) as Row | undefined;
    const values = [
      card.repo,
      card.repoId,
      card.device,
      JSON.stringify(card.evidence),
      JSON.stringify(card.now),
      at,
    ] as const;
    if (old) {
      ctx.db
        .prepare(
          `UPDATE github_cards SET repo = ?, repo_id = ?, device = ?, evidence = ?, now = ?,
             changed = ?, head = NULL, status = NULL, why = '[]', marked = 0 WHERE id = ?`,
        )
        .run(...values, Number(old.id));
      return Number(old.id);
    }
    return Number(
      (
        ctx.db
          .prepare(
            `INSERT INTO github_cards(repo, repo_id, device, evidence, now, changed, project, branch,
               author, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
          )
          .get(...values, card.project, card.branch, card.author, at) as Row
      ).id,
    );
  });
  const stored = toCard(ctx.db.prepare('SELECT * FROM github_cards WHERE id = ?').get(id) as Row);
  tell(ctx, stored);
  return stored;
}

// ─── Notes that a team does not have (0.34.2) ───────────────────────────────────────────────────

/** Where the cards that still show such notes on GitHub are kept, in `meta` (`cardsToClean`). */
const TO_CLEAN = 'cards-to-clean';
/**
 * The ids of posted cards whose comment names notes their team does not have, from before 0.34.2, as
 * worked out once (card-clean.ts). A card leaves the list when its comment was made anew.
 */
export const cardsToClean = (db: Db): number[] | null => getMeta<number[]>(db, TO_CLEAN) ?? null;
export const keepToClean = (db: Db, ids: number[]) => setMeta(db, TO_CLEAN, ids);
/** Whether a card's comment, as it was last written, names a note that its team does not have now. */
export function namesOthers(db: Db, card: Card): boolean {
  if (card.number === null || card.notes !== 'lines' || !card.evidence) return false;
  return (
    evidenceJudge(db)(card.project, card.evidence) !== card.evidence ||
    !!cardsToClean(db)?.includes(card.id)
  );
}

// ─── What a computer is told ────────────────────────────────────────────────────────────────────

/** The comment's address on GitHub, built from the App's web root. Null while there is none. */
export function cardUrl(ctx: Pick<Ctx, 'githubApp' | 'githubSetup'>, card: Card): string | null {
  const name = nameOf(card.repo);
  if (card.number === null || !card.comment || !name) return null;
  const web = (ctx.githubApp ?? ctx.githubSetup.roots).web.replace(/\/+$/, '');
  return `${web}/${name}/pull/${card.number}#issuecomment-${card.comment}`;
}
/** `EvidenceStateAnswer`: what the server holds of a card, for its author's computer. */
export function cardState(ctx: Pick<Ctx, 'githubApp' | 'githubSetup'>, card: Card | null) {
  if (!card)
    return {
      state: 'none' as const,
      status: null,
      why: [] as CardWhy[],
      pr: null,
      url: null,
      head: null,
      marked: false,
    };
  const posted = card.number !== null && !!card.comment;
  return {
    state: posted ? ('posted' as const) : ('waiting' as const),
    status: posted ? card.status : null,
    why: posted ? card.why : [],
    pr: posted ? card.number : null,
    url: posted ? cardUrl(ctx, card) : null,
    head: posted ? card.head : null,
    marked: posted && card.marked,
  };
}
/**
 * The live event `evidence` (`EvidenceEvent`), to the project's computers: a card changed. A
 * computer acts only on its own person's cards.
 */
function tell(ctx: Ctx, card: Card) {
  const { state, status, pr, url, head, marked } = cardState(ctx, card);
  ctx.live.send(card.project, 'evidence', {
    author: card.author,
    branch: card.branch,
    state,
    status,
    pr,
    url,
    head,
    marked,
  });
}

// ─── Limits ─────────────────────────────────────────────────────────────────────────────────────

/**
 * Cards sent in an hour: for each person, for each team, and for each pull request in a project
 * (E13, and the second security review's note N1).
 */
export const CARD_LIMITS = { person: 30, team: 100, pull: 20 };
const HOUR = 3_600_000;
const MOST_COUNTERS = 20_000;
const counters = new WeakMap<Db, Map<string, { hour: number; n: number }>>();
/**
 * Count one more against an hourly limit; true once it is passed. Rules from reviews keep their
 * own limits here too (github-rules.ts), under keys of their own.
 */
export function overHour(ctx: Pick<Ctx, 'db'>, key: string, max: number): boolean {
  let map = counters.get(ctx.db);
  if (!map) counters.set(ctx.db, (map = new Map()));
  const hour = Math.floor(Date.now() / HOUR);
  const hit = map.get(key);
  if (hit && hit.hour === hour) return ++hit.n > max;
  if (map.size >= MOST_COUNTERS) {
    for (const [k, v] of map) if (v.hour !== hour) map.delete(k);
    // A flood of new keys is slowed down, never a reset for everyone.
    if (map.size >= MOST_COUNTERS) return true;
  }
  map.set(key, { hour, n: 1 });
  return false;
}
/** Whether an hourly limit is reached, so one more would pass it, without counting this look. */
export function hourSpent(ctx: Pick<Ctx, 'db'>, key: string, max: number): boolean {
  const hit = counters.get(ctx.db)?.get(key);
  return !!hit && hit.hour === Math.floor(Date.now() / HOUR) && hit.n >= max;
}
/** A person sends one more card or repeat (30 an hour). */
export function spendPerson(ctx: Pick<Ctx, 'db'>, user: string) {
  if (overHour(ctx, `person:${user}`, CARD_LIMITS.person))
    fail(429, `You sent ${CARD_LIMITS.person} cards in the last hour. MyPi tries again later.`);
}
/** A team sends one more card or repeat (100 an hour). */
export function spendTeam(ctx: Pick<Ctx, 'db'>, team: string) {
  if (overHour(ctx, `team:${team}`, CARD_LIMITS.team))
    fail(429, `Your team sent ${CARD_LIMITS.team} cards in the last hour. MyPi tries again later.`);
}
/**
 * A pull request gets one more card or repeat in a project (20 an hour). Each project counts its
 * own: one team's cards never use up another's, nor tell it how many there were.
 */
export function spendPull(ctx: Pick<Ctx, 'db'>, project: string, repoId: string, number: number) {
  if (overHour(ctx, `pull:${project} ${repoId}#${number}`, CARD_LIMITS.pull))
    fail(
      429,
      `Pull request ${number} got ${CARD_LIMITS.pull} cards in the last hour. MyPi tries again later.`,
    );
}

// ─── One at a time for a pull request ───────────────────────────────────────────────────────────

const lines = new WeakMap<Db, Map<string, Promise<unknown>>>();
/**
 * The line for one pull request: every project's writes on it take turns. Two teams' first cards
 * at once could otherwise both take the first one's new comment as their own.
 */
const pullLine = (repoId: string, number: number) => `pull ${repoId}#${number}`;
/** Run `work` after every earlier write for the same key has finished: no two cross. */
function inLine<T>(ctx: Pick<Ctx, 'db'>, key: string, work: () => Promise<T>): Promise<T> {
  let map = lines.get(ctx.db);
  if (!map) lines.set(ctx.db, (map = new Map()));
  const queue = map;
  const turn = (queue.get(key) ?? Promise.resolve()).then(work, work);
  const tail = turn.catch(() => undefined);
  queue.set(key, tail);
  void tail.then(() => queue.get(key) === tail && queue.delete(key));
  return turn;
}
const busy = new WeakMap<Db, Set<Promise<unknown>>>();
/** Resolves once nothing that follows a GitHub event is writing a card on this server. */
export async function cardsIdle(ctx: Pick<Ctx, 'db'>): Promise<void> {
  for (;;) {
    const running = [...(busy.get(ctx.db) ?? [])];
    const waiting = [...(lines.get(ctx.db)?.values() ?? [])];
    if (!running.length && !waiting.length) return;
    await Promise.allSettled([...running, ...waiting]);
  }
}

// ─── Where a card is written ────────────────────────────────────────────────────────────────────

export type ServedHere = Extract<Served, { reason: null }>;
/** A project, its team, and the one `installationFor` answer every call is made from. */
export interface Place {
  project: string;
  team: string;
  /** The project's key, without git's port. */
  key: string;
  served: ServedHere;
}
/** The sentences for a project MyPi does not post on. Owners read the reason; members do not. */
export const NOT_SERVED_WORDS: Record<NotServed, string> = {
  'no-app': 'This MyPi server has no GitHub App, so it posts no cards.',
  'not-github': 'This project is not a repository on the GitHub this server posts on.',
  'not-connected':
    'The team has not connected this repository’s GitHub account. A team owner connects it under Settings, GitHub.',
  suspended:
    'The MyPi App is suspended on this repository’s GitHub account. That account’s owner can turn it on again on GitHub.',
  'not-covered':
    'The MyPi App cannot post on this repository yet. A team owner who can write to this repository on GitHub presses Refresh under Settings, GitHub.',
};
/**
 * What a member who is no team owner reads, whatever the reason. The team's page says "on this
 * page" instead; this one is read in the command line.
 */
export const NOT_SERVED_MEMBER =
  'MyPi does not post on this repository yet. A team owner can see why in Settings.';
const isTeamOwner = (db: Db, team: string, user: string) =>
  (
    db.prepare('SELECT role FROM team_members WHERE team = ? AND user = ?').get(team, user) as
      | Row
      | undefined
  )?.role === 'owner';
/** Refuse, in the words this person may read, because MyPi does not post on the project. */
export function refuseNotServed(db: Db, team: string, user: string, reason: NotServed): never {
  const open = reason === 'no-app' || reason === 'not-github';
  return fail(
    409,
    open || isTeamOwner(db, team, user) ? NOT_SERVED_WORDS[reason] : NOT_SERVED_MEMBER,
  );
}
/**
 * The place to write a project's card: from one `installationFor` answer, or a refusal. The
 * caller has checked that the person is a member of the project.
 */
export function placeOf(ctx: Ctx, project: string, user: string): Place {
  const row = ctx.db.prepare('SELECT team, remote FROM projects WHERE id = ?').get(project) as Row;
  const team = String(row.team);
  const served = installationFor(ctx, project);
  if (served.reason !== null) return refuseNotServed(ctx.db, team, user, served.reason);
  return { project, team, key: plainKey(String(row.remote)), served };
}
/** The installation stopped serving the project since: it is not written. */
class NotServedNow extends Error {
  constructor(readonly reason: NotServed) {
    super('not served');
  }
}
/** The installation's calls for this hour are spent (`spendInstallation`): nothing more is asked. */
class OverBudget extends Error {
  constructor() {
    super('over budget');
  }
}
const OVER_BUDGET =
  'MyPi made as many calls to GitHub for this account as it makes in an hour. It tries again later.';
/**
 * One call from the fixed list as the project's installation, on its repository. Each counts in
 * the installation's hour, with the starting points' readings (github-start.ts).
 */
const call = <T = unknown>(
  ctx: Ctx,
  place: Place,
  name: GithubCall,
  params: Record<string, string | number> = {},
  more: { query?: Record<string, string | number>; body?: Record<string, unknown> } = {},
) => {
  if (!spendInstallation(ctx, place.served.installation)) throw new OverBudget();
  return githubFor<T>(ctx, place.served.installation, name, {
    params: { owner: place.served.owner, repo: place.served.repo, ...params },
    ...more,
  });
};
/** GitHub's refusal, in words a computer shows as they are. Never GitHub's own words. */
function githubRefusal(ctx: Ctx, place: Place, user: string | null, error: unknown): never {
  if (error instanceof OverBudget) return fail(429, OVER_BUDGET);
  if (error instanceof NotServedNow)
    return user
      ? refuseNotServed(ctx.db, place.team, user, error.reason)
      : fail(409, NOT_SERVED_MEMBER);
  if (!(error instanceof GithubError)) throw error;
  // The App was taken off the account while this was under way (`githubFor` marked it).
  if (error.call === 'installationToken' && error.status === 404)
    return user
      ? refuseNotServed(ctx.db, place.team, user, 'not-connected')
      : fail(409, NOT_SERVED_MEMBER);
  if (error.status === 403 || error.status === 429)
    return fail(429, 'GitHub asks MyPi to slow down. MyPi tries again later.');
  if (error.status === 404)
    return fail(
      409,
      'GitHub did not find the pull request, or the MyPi App is not installed on this repository.',
    );
  if (error.status === 422) return fail(409, 'GitHub could not take the card.');
  return fail(502, 'GitHub could not be reached, or did not answer. MyPi tries again later.');
}

// ─── What GitHub says now ───────────────────────────────────────────────────────────────────────

/** A pull request as the `pull` call gives it now. The title is held in memory only. */
export interface PullNow {
  number: number;
  head: string;
  branch: string;
  open: boolean;
  fork: boolean;
  /** GitHub's number for the repository it belongs to (`base.repo.id`). */
  baseId: string | null;
  private: boolean | null;
  title: string | null;
}
/** Read one pull request from GitHub (`pull`). */
async function pullNow(ctx: Ctx, place: Place, number: number): Promise<PullNow> {
  const { data } = await call(ctx, place, 'pull', { number });
  const seen = readPull(data);
  if (!seen || seen.number !== number)
    throw new GithubError('pull', 0, 'GitHub’s answer could not be read.');
  const raw = part(data);
  return {
    number,
    head: seen.head.toLowerCase(),
    branch: seen.branch,
    open: raw.state === 'open' && seen.closed === null,
    fork: seen.fork,
    baseId: baseRepoId(data),
    private: seen.private,
    title: typeof raw.title === 'string' ? raw.title : null,
  };
}
/** The commits of a pull request, oldest first: at most three pages of a hundred. */
async function commitsOf(ctx: Ctx, place: Place, number: number): Promise<string[]> {
  const out: string[] = [];
  for (let page = 1; page <= COMMIT_PAGES; page++) {
    const { data } = await call(
      ctx,
      place,
      'pullCommits',
      { number },
      {
        query: { per_page: PAGE, page },
      },
    );
    const list: unknown[] = Array.isArray(data) ? data : [];
    for (const one of list) {
      const sha = part(one).sha;
      if (typeof sha === 'string' && SHA.test(sha.toLowerCase())) out.push(sha.toLowerCase());
    }
    if (list.length < PAGE) break;
  }
  return out;
}
/**
 * The open pull request of a branch of this repository, asked of GitHub once (`pulls` with
 * `head=owner:branch`), or null. One from a fork never matches. A 404 here is for the repository
 * itself: it goes from the team's list (`repositoryGone`).
 */
async function openPullOf(ctx: Ctx, place: Place, user: string, branch: string) {
  let data: unknown;
  try {
    ({ data } = await call(
      ctx,
      place,
      'pulls',
      {},
      {
        query: { head: `${place.served.owner}:${branch}`, state: 'open', per_page: 10, page: 1 },
      },
    ));
  } catch (error) {
    if (error instanceof GithubError && error.call === 'pulls' && error.status === 404) {
      repositoryGone(ctx, place.served.installation, `${place.served.owner}/${place.served.repo}`);
      return refuseNotServed(ctx.db, place.team, user, 'not-covered');
    }
    return githubRefusal(ctx, place, user, error);
  }
  for (const entry of Array.isArray(data) ? (data as unknown[]) : []) {
    // The name now belongs to another repository: nothing is written there.
    if (baseRepoId(entry) !== place.served.repoId)
      return refuseNotServed(ctx.db, place.team, user, 'not-covered');
    const seen = readPull(entry);
    if (seen && seen.branch === branch && !seen.fork && seen.closed === null) return seen.number;
  }
  return null;
}
/**
 * How the card is judged: by the computer's own comparison when the pull request's newest commit
 * is the one it had checked out, else by the server, with how many commits came after the
 * covered one (null when that one is no longer in the pull request: a forced push).
 *
 * A record that covers a commit the pull request does not hold is judged by the server, never by
 * the computer: its files were checked on other code (the second security review, note N4).
 */
async function judge(
  e: Evidence,
  code: CodeNow,
  pull: PullNow,
  commits: () => Promise<string[]>,
): Promise<CardNow> {
  const covered = e.covers.commit?.toLowerCase() ?? null;
  if (sameCommit(code.head, pull.head)) {
    if (covered === null || covered === pull.head || (await commits()).includes(covered))
      return { by: 'computer', head: code.head, files: code.files, total: code.total };
    return { by: 'server', head: pull.head, after: null };
  }
  if (covered === null || covered === pull.head) return { by: 'server', head: pull.head, after: 0 };
  const list = await commits();
  const at = list.indexOf(covered);
  return { by: 'server', head: pull.head, after: at < 0 ? null : list.length - 1 - at };
}
/**
 * How the card shows the team's notes (E6): as lines only when GitHub said just now that the
 * repository is private, and the newest event kept for this pull request said so too. Public, or
 * not said: a count.
 */
function notesFor(ctx: Ctx, place: Place, pull: PullNow): 'lines' | 'count' {
  if (pull.private !== true) return 'count';
  const stored = pullByNumber(ctx, place.key, pull.number, { team: place.team });
  const same = stored?.repoId === place.served.repoId;
  return !same || stored!.private === true ? 'lines' : 'count';
}
/** A card that shows a check that passed (or a measured result): it reads more than "none". */
const showsPass = (e: Evidence) => cardStatus(e, { by: 'record' }).status !== 'none';
/** A record with a check that failed. */
const showsFailure = (e: Evidence) => e.checks.some((check) => check.result === 'failed');
/**
 * Why a new record may not take an existing card's place, or null. One that shows no pass does
 * not replace one that does, unless a check of it failed: a card never reads complete beside a
 * failed check (E2).
 */
function replaceProblem(old: Card, e: Evidence, number: number): string | null {
  if (showsPass(old.evidence) && !showsPass(e) && !showsFailure(e))
    return `The card on pull request ${number} shows a check that passed. A card without one does not replace it.`;
  if (e.made < old.evidence.made) return `A newer card is on pull request ${number} already.`;
  return null;
}
const withoutMade = (e: Evidence) => JSON.stringify({ ...e, made: 0 });
/**
 * A record sent again for the same covered commit keeps the repeats the card had (E7): they
 * measured that code, and the computer that sends it may not know of them. The newest five.
 */
function keepRepeats(old: Evidence, e: Evidence): Evidence {
  if (!e.covers.commit || !old.repeats.length || !sameCommit(old.covers.commit, e.covers.commit))
    return e;
  const key = (r: Evidence['repeats'][number]) => `${r.by}\n${r.at}`;
  const sent = new Set(e.repeats.map(key));
  const repeats = [...e.repeats, ...old.repeats.filter((r) => !sent.has(key(r)))]
    .sort((a, b) => b.at - a.at)
    .slice(0, Math.max(REPEATS_KEPT, e.repeats.length));
  const kept: Evidence = {
    ...e,
    repeats,
    gaps: e.gaps.filter((gap) => gap.kind !== 'not-repeated'),
  };
  return evidenceProblem(kept) ? e : kept;
}
/**
 * A member's name on this server, as a record may hold it, or null when it cannot be shown
 * there: too long, or it looks like a secret.
 */
function memberName(db: Db, user: string): string | null {
  const row = db.prepare('SELECT name FROM users WHERE id = ?').get(user) as Row | undefined;
  const named = String(row?.name ?? '').trim();
  return named &&
    named.length <= EVIDENCE_LIMITS.name &&
    evidenceProblem({ ...PROBE, who: { person: named, agent: null, model: null } }) === null
    ? named
    : null;
}
/**
 * The gaps with `not-repeated` among them: after `no-opinion`, before `no-test-change`, where the
 * computer puts it. Over the limit, a gap that names a command makes room, as the computer's own
 * cut does.
 */
function withNotRepeated(gaps: EvidenceGap[]): EvidenceGap[] {
  if (gaps.some((gap) => gap.kind === 'not-repeated')) return gaps;
  const out = [...gaps];
  const at = out.findIndex((gap) => gap.kind === 'no-test-change');
  out.splice(at < 0 ? out.length : at, 0, { kind: 'not-repeated' });
  while (out.length > EVIDENCE_LIMITS.gaps) {
    const named = out.findLastIndex((gap) => 'command' in gap);
    if (named < 0) break;
    out.splice(named, 1);
  }
  return out;
}
/**
 * A record as a post keeps it (the second security review, finding 5). The person is the
 * member's name on this server, whatever the record said. It holds no repeat: a repeat comes
 * only through the repeat route, and `keepRepeats` carries the card's own over. So the gap
 * "not repeated on a second computer" is said again.
 */
function asPosted(db: Db, user: string, e: Evidence): Evidence {
  const kept = (person: string | null): Evidence => ({
    ...e,
    who: { ...e.who, person },
    repeats: [],
    gaps: withNotRepeated(e.gaps),
  });
  const named = kept(memberName(db, user));
  if (!evidenceProblem(named)) return named;
  // The name made the record too long: it goes without one.
  const plain = kept(null);
  const problem = evidenceProblem(plain);
  return problem ? fail(400, problem) : plain;
}

// ─── The comment and the check run ──────────────────────────────────────────────────────────────

/**
 * Whether GitHub says this App wrote a comment: its author is a bot, that bot is this App's own
 * (`slug[bot]`), and where GitHub names the App it went through, that is this App too.
 */
export function writtenByApp(app: Pick<GithubApp, 'id' | 'slug'>, comment: unknown): boolean {
  const user = part(part(comment).user);
  const via = part(comment).performed_via_github_app;
  return (
    user.type === 'Bot' &&
    typeof user.login === 'string' &&
    user.login.toLowerCase() === `${app.slug}[bot]`.toLowerCase() &&
    (via == null || String(part(via).id) === app.id)
  );
}
/**
 * The comment to write the card into: the stored one, when it is in the pull request's comments
 * and this App wrote it. Else one this App wrote with the card's marker, which no other
 * project's card holds. Else none: a new one is made. A comment another account wrote is never
 * chosen, whatever its text.
 */
async function ourComment(
  ctx: Ctx,
  place: Place,
  number: number,
  stored: string | null,
): Promise<{ id: string; body: string } | null> {
  const app = ctx.githubApp!;
  const others = new Set(
    (
      ctx.db
        .prepare(
          `SELECT comment FROM github_cards WHERE repo_id = ? AND number = ? AND project != ?
           AND comment IS NOT NULL`,
        )
        .all(place.served.repoId, number, place.project) as Row[]
    ).map((row) => String(row.comment)),
  );
  let found: { id: string; body: string } | null = null;
  for (let page = 1; page <= COMMENT_PAGES; page++) {
    const { data } = await call(
      ctx,
      place,
      'comments',
      { number },
      {
        query: { per_page: PAGE, page },
      },
    );
    const list: unknown[] = Array.isArray(data) ? data : [];
    for (const one of list) {
      const id = githubNumber(part(one).id);
      if (!id || !writtenByApp(app, one)) continue;
      const text = part(one).body;
      const body = typeof text === 'string' ? text : '';
      if (id === stored) return { id, body };
      if (!found && !others.has(id) && body.startsWith(CARD_MARKER)) found = { id, body };
    }
    if (list.length < PAGE) break;
  }
  return found;
}
/** Write the card into a comment: edit the one found, or make one. Returns its id. */
async function putComment(
  ctx: Ctx,
  place: Place,
  number: number,
  id: string | null,
  body: string,
): Promise<string> {
  if (id) {
    try {
      await call(ctx, place, 'editComment', { comment_id: id }, { body: { body } });
      return id;
    } catch (error) {
      // Deleted between the list and the edit: made again below.
      if (!(error instanceof GithubError && error.call === 'editComment' && error.status === 404))
        throw error;
    }
  }
  const { data } = await call(ctx, place, 'comment', { number }, { body: { body } });
  const made = githubNumber(part(data).id);
  if (!made) throw new GithubError('comment', 0, 'GitHub’s answer could not be read.');
  // GitHub names the App's bot on what it made: a short name set wrong would never find it again.
  if (!writtenByApp(ctx.githubApp!, data))
    say(
      'GitHub names another author on a card the App just wrote. Check the App’s short name (MYPI_GITHUB_APP_SLUG).',
    );
  return made;
}
/**
 * Delete a card's comment before it is posted again, with a count, or without notes its team does
 * not have (0.34.2). GitHub keeps an edited comment's earlier versions for anyone who can read the
 * pull request: a card that showed such notes is never edited, only deleted and made anew. A 404 is
 * a comment gone already. Any other failure keeps the old card and stops this write: the table
 * still says what the card shows, so the next event tries again.
 */
async function dropComment(ctx: Ctx, place: Place, id: string, why: string): Promise<void> {
  try {
    await call(ctx, place, 'deleteComment', { comment_id: id });
  } catch (error) {
    if (error instanceof GithubError && error.call === 'deleteComment' && error.status === 404)
      return;
    if (error instanceof GithubError)
      say(
        `The App could not delete a card to post it again ${why}. The old card stays, and the next event tries again.`,
      );
    throw error;
  }
}
/**
 * The check run on the pull request's newest commit: `success` for complete, `neutral` for
 * partial or none, never `failure`. Edited when the same commit has one already. A failure is
 * logged, and the card stands without it: the next write tries again.
 */
async function putCheck(
  ctx: Ctx,
  place: Place,
  old: Card | null,
  head: string,
  unchanged: boolean,
  e: Evidence,
  view: CardView,
  verdict: CardVerdict,
  url: string,
): Promise<{ id: string | null; head: string | null }> {
  const kept = old?.checkRun && old.checkHead === head ? { id: old.checkRun, head } : null;
  if (kept && unchanged) return kept;
  const lines = cardSummary(e, view);
  const body = {
    name: CHECK_NAME,
    status: 'completed',
    conclusion: verdict.status === 'complete' ? 'success' : 'neutral',
    completed_at: new Date().toISOString(),
    details_url: url,
    output: {
      title: lines[0] ?? `MyPi evidence: ${verdict.status}`,
      summary: [...lines.slice(1), '', `[The card on the pull request](${url})`].join('\n'),
    },
  };
  try {
    if (kept)
      try {
        await call(ctx, place, 'editCheckRun', { check_run_id: kept.id }, { body });
        return kept;
      } catch (error) {
        if (!(error instanceof GithubError && error.status === 404)) throw error;
      }
    const { data } = await call(ctx, place, 'checkRun', {}, { body: { ...body, head_sha: head } });
    const id = githubNumber(part(data).id);
    return id ? { id, head } : (kept ?? { id: null, head: null });
  } catch {
    say('The App could not write its check on a pull request. The card itself was written.');
    return kept ?? { id: null, head: null };
  }
}

/** One write of a card to GitHub, and then to the table. */
interface Write {
  place: Place;
  pull: PullNow;
  /** The pull request's commits, when they were read already. */
  commits: string[] | null;
  evidence: Evidence;
  now: CodeNow;
  author: string;
  device: string | null;
  /** The author's computer sent it just now: the server's mark is cleared. */
  fresh: boolean;
  /** Who caused the write, for the audit row. */
  actor: string | null;
  /** Waiting rows this write takes the place of: id and when each last changed. */
  waiting?: { id: number; changed: number }[];
  /** An audit row of its own (a repeat). */
  action?: string;
  /** Nothing about the work changed (`cleanCard`): the card keeps its place among its author's. */
  quiet?: boolean;
}
/**
 * Render the card and write it on the pull request as the installation: the comment, then the
 * check run. Then keep it, write the audit row, and tell the project's computers. At this very
 * moment the installation must still serve the project, under the same repository number.
 */
async function writeCard(ctx: Ctx, w: Write): Promise<{ card: Card; url: string }> {
  const { place, pull } = w;
  const { served } = place;
  // GitHub was asked things since the place was found: check again now, before writing.
  const again = installationFor(ctx, place.project);
  if (again.reason !== null) throw new NotServedNow(again.reason);
  if (again.installation !== served.installation || again.repoId !== served.repoId)
    throw new NotServedNow('not-covered');
  // Rule 2 of the first review: the pull request belongs to the repository the team was shown.
  if (pull.baseId !== served.repoId) throw new NotServedNow('not-covered');
  // Only notes the team has now (0.34.2), whatever the record held when it came.
  const evidence = evidenceJudge(ctx.db)(place.project, w.evidence);
  let commits = w.commits;
  const view = await judge(
    evidence,
    w.now,
    pull,
    async () => (commits ??= await commitsOf(ctx, place, pull.number)),
  );
  const verdict = cardStatus(evidence, view);
  const notes = notesFor(ctx, place, pull);
  const shown: CardView = {
    now: view,
    // A session's card shows the pull request's title. It is used here and kept nowhere.
    title: evidence.source === 'session' ? pull.title : null,
    // The comment says how to repeat the check: `mypi evidence repeat N`.
    pr: pull.number,
    notes,
  };
  const markdown = renderCard(evidence, shown);
  const marked = view.by === 'computer' || w.fresh ? false : verdict.status === 'partial';
  const old = cardOfPull(ctx.db, place.project, served.repoId, pull.number);
  const there = await ourComment(ctx, place, pull.number, old?.comment ?? null);
  const found = there?.id ?? null;
  // The comment itself says it too: one this server lost sight of, as when a project left a
  // private workspace, has no row that does. And a row speaks only of its own comment: after a
  // restore the one there may be newer, and made anew already.
  const said = there && readCard(there.body);
  const others =
    (!!old && (found === old.comment || !said) && namesOthers(ctx.db, old)) ||
    (!!said && evidenceJudge(ctx.db)(place.project, said) !== said);
  // The same card as last written (the record's time aside): GitHub is not written again.
  const unchanged =
    !!old &&
    !others &&
    found !== null &&
    found === old.comment &&
    old.author === w.author &&
    old.head === pull.head &&
    old.status === verdict.status &&
    JSON.stringify(old.why) === JSON.stringify(verdict.why) &&
    old.notes === notes &&
    JSON.stringify(old.now) === JSON.stringify(w.now) &&
    withoutMade(old.evidence) === withoutMade(evidence);
  // Lines turn to a count, or name notes the team does not have: the comment is deleted and made
  // again, so no earlier version of it shows the notes, rules or names (`dropComment`). The check
  // run's summary never holds them.
  const counted = old?.notes === 'lines' && notes === 'count';
  const repost = !unchanged && found !== null && (counted || others);
  if (repost)
    await dropComment(ctx, place, found, counted ? 'with a count' : 'without some of its notes');
  const comment = unchanged
    ? found
    : await putComment(ctx, place, pull.number, repost ? null : found, markdown);
  const name = nameOf(place.key);
  const web = ctx.githubApp!.web.replace(/\/+$/, '');
  const url = `${web}/${name}/pull/${pull.number}#issuecomment-${comment}`;
  const check = await putCheck(
    ctx,
    place,
    old,
    pull.head,
    unchanged,
    evidence,
    // The check run's summary has no repeat line: the card on the pull request gives it.
    { ...shown, pr: null },
    verdict,
    url,
  );
  const at = w.quiet && old ? old.changed : now();
  const stored = transaction(ctx.db, () => {
    // The project went while GitHub answered: there is nothing to keep it for.
    if (!ctx.db.prepare('SELECT 1 FROM projects WHERE id = ?').get(place.project)) return null;
    const current = cardOfPull(ctx.db, place.project, served.repoId, pull.number);
    const values = [
      w.author,
      w.device,
      evidence.branch ?? pull.branch,
      JSON.stringify(evidence),
      JSON.stringify(w.now),
      pull.head,
      verdict.status,
      JSON.stringify(verdict.why),
      marked ? 1 : 0,
      notes,
      comment,
      check.id,
      check.head,
      at,
      unchanged ? 0 : 1,
    ] as const;
    let id: number;
    if (current) {
      ctx.db
        .prepare(
          `UPDATE github_cards SET author = ?, device = ?, branch = ?, evidence = ?, now = ?,
             head = ?, status = ?, why = ?, marked = ?, notes = ?, comment = ?, check_run = ?,
             check_head = ?, changed = ?, posts = posts + ? WHERE id = ?`,
        )
        .run(...values, current.id);
      id = current.id;
      const left = cardsToClean(ctx.db);
      if (left?.includes(id))
        keepToClean(
          ctx.db,
          left.filter((one) => one !== id),
        );
    } else
      id = Number(
        (
          ctx.db
            .prepare(
              `INSERT INTO github_cards(author, device, branch, evidence, now, head, status, why,
                 marked, notes, comment, check_run, check_head, changed, posts, project, repo,
                 repo_id, number, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               RETURNING id`,
            )
            .get(...values, place.project, place.key, served.repoId, pull.number, at) as Row
        ).id,
      );
    // The author's waiting card for this branch is posted now; so are the ones it won over.
    const branch = evidence.branch ?? pull.branch;
    if (w.fresh)
      ctx.db
        .prepare(
          'DELETE FROM github_cards WHERE project = ? AND branch = ? AND author = ? AND number IS NULL',
        )
        .run(place.project, branch, w.author);
    for (const one of w.waiting ?? [])
      ctx.db
        .prepare('DELETE FROM github_cards WHERE id = ? AND number IS NULL AND changed <= ?')
        .run(one.id, one.changed);
    const target = String(pull.number);
    if (w.action)
      audit(ctx.db, w.actor, w.action, {
        project: place.project,
        target,
        detail: { pr: pull.number },
      });
    else if (!current)
      audit(ctx.db, w.actor, 'evidence.post', {
        project: place.project,
        target,
        detail: { pr: pull.number },
      });
    else if (current.author !== w.author)
      audit(ctx.db, w.actor, 'evidence.replace', {
        project: place.project,
        target,
        detail: { pr: pull.number },
      });
    return toCard(ctx.db.prepare('SELECT * FROM github_cards WHERE id = ?').get(id) as Row);
  });
  if (!stored) throw new NotServedNow('not-github');
  // A computer hears of its person's newest card for a branch, as when it asks (`cardOfBranch`).
  const newest = () => cardOfBranch(ctx.db, stored.project, stored.author, stored.branch)?.id;
  if (!w.quiet || newest() === stored.id) tell(ctx, stored);
  return { card: stored, url };
}

// ─── Posting from a computer ────────────────────────────────────────────────────────────────────

/** The answer to a post: `EvidencePostAnswer`. */
export type Posted =
  | { state: 'posted'; status: CardStatus; pr: number; url: string }
  | { state: 'waiting' };
/** Words for a body whose `now` is not the code a card can be judged against. */
const SAY_CODE = 'Say which code the card was judged against.';
/** A record with nothing in it, to judge one commit or one file with `evidenceProblem`'s rules. */
const PROBE = NO_EVIDENCE;
/**
 * Why a body's `now` cannot be taken, or null. The commit and each file are held to the record's
 * own rules for its covered code (`evidenceProblem`): ids, paths, 200 files at most, no secret.
 */
export function codeProblem(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return SAY_CODE;
  const keys = Object.keys(value).sort().join();
  if (keys !== 'files,head,total') return SAY_CODE;
  const { head, files, total } = value as Record<string, unknown>;
  if (head !== null && typeof head !== 'string') return SAY_CODE;
  if (!Array.isArray(files) || typeof total !== 'number' || !Number.isInteger(total))
    return SAY_CODE;
  if (files.length > EVIDENCE_LIMITS.files || total < files.length)
    return `List at most ${EVIDENCE_LIMITS.files} changed files, and count them all in total.`;
  if (evidenceProblem({ ...PROBE, covers: { commit: head, files: [], total: 0 } }))
    return 'The commit on the computer is not a commit id.';
  for (const file of files as unknown[])
    if (evidenceProblem({ ...PROBE, covers: { commit: null, files: [file], total: 1 } }))
      return 'A changed file is not valid, or its path seems to contain a secret.';
  return null;
}
const isNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 2_000_000_000;
/** The project a member posts in: its team and key, or a refusal. */
export function memberProject(ctx: Ctx, project: string, user: string) {
  const row = ctx.db
    .prepare('SELECT team, remote, merged_into FROM projects WHERE id = ?')
    .get(project) as Row | undefined;
  if (!row || !role(ctx.db, project, user))
    return fail(404, 'You are not a member of this project.');
  if (row.merged_into != null) fail(409, 'This project was merged into another one.');
  return { team: String(row.team), remote: String(row.remote) };
}
const notOpen = (number: number, branch: string) =>
  `Pull request ${number} is not open for the branch ${branch}.`;
const FORK =
  'That pull request comes from a fork. MyPi posts cards only on branches of the repository itself.';
const notPushed = (number: number) =>
  `The commit on your computer is not in pull request ${number} yet. Push your branch, then run \`mypi evidence\` again.`;
/** How far ahead of this server's clock a record's time may be: a computer's clock can be fast. */
export const MADE_AHEAD_MS = 5 * 60_000;
const MADE_AHEAD =
  'The evidence was made later than this server’s time. Check the clock on this computer, then send it again.';

/**
 * `POST /v1/projects/:id/evidence`: a member's computer sends a record. Checked in this order:
 * membership (an outsider learns nothing of the project), the record and the code it was judged
 * on, the repository, `installationFor`, the person's hourly limit, the pull request, its limit,
 * that the computer's commit is in it, and whether the card may replace the one there.
 */
export async function postEvidence(
  ctx: Ctx,
  user: string,
  device: string | null,
  project: string,
  body: Record<string, unknown>,
): Promise<Posted> {
  const { remote } = memberProject(ctx, project, user);
  forgetOldWaiting(ctx.db);
  const problem = evidenceProblem(body.evidence);
  if (problem) fail(400, problem);
  // The newest record wins, by the time it says it was made: one far ahead would lock the card.
  if ((body.evidence as Evidence).made > now() + MADE_AHEAD_MS) fail(400, MADE_AHEAD);
  // Only notes the team has are named in it (0.34.2): the rest of what it says never gets here.
  const e = asPosted(ctx.db, user, evidenceJudge(ctx.db)(project, body.evidence as Evidence));
  if (!e.branch) fail(400, 'The evidence names no branch, so it has no pull request.');
  const branch = e.branch!;
  if (!e.repo || plainKey(e.repo) !== plainKey(remote))
    fail(400, 'The evidence is for another repository than this project.');
  const codeWrong = codeProblem(body.now);
  if (codeWrong) fail(400, codeWrong);
  const code = body.now as CodeNow;
  const pr =
    body.pr === undefined || body.pr === null
      ? null
      : isNumber(body.pr)
        ? body.pr
        : fail(400, 'Give the pull request as a whole number.');
  const place = placeOf(ctx, project, user);
  spendPerson(ctx, user);
  spendTeam(ctx, place.team);
  const ask = { team: place.team };
  let pull: PullNow | null = null;
  try {
    if (pr !== null) {
      try {
        pull = await pullNow(ctx, place, pr);
      } catch (error) {
        // A number the person gave: its 404 says nothing about the repository.
        if (error instanceof GithubError && error.call === 'pull' && error.status === 404)
          fail(409, notOpen(pr, branch));
        throw error;
      }
    } else {
      const stored = pullFor(ctx, place.key, branch, ask);
      if (stored && stored.closed === null && stored.repoId === place.served.repoId) {
        pull = await pullNow(ctx, place, stored.number).catch((error: unknown) => {
          if (error instanceof GithubError && error.call === 'pull' && error.status === 404)
            return null;
          throw error;
        });
        if (pull && pull.baseId === place.served.repoId && !(pull.open && pull.branch === branch))
          pull = null;
      }
      if (!pull) {
        const number = await openPullOf(ctx, place, user, branch);
        if (number !== null) pull = await pullNow(ctx, place, number);
      }
    }
  } catch (error) {
    githubRefusal(ctx, place, user, error);
  }
  if (!pull) {
    // No pull request yet: the card waits for one, for this person and branch, 30 days.
    storeWaiting(ctx, {
      project,
      repo: place.key,
      repoId: place.served.repoId,
      branch,
      author: user,
      device,
      evidence: e,
      now: code,
    });
    return { state: 'waiting' };
  }
  const found = pull;
  // Before anything is written: the pull request belongs to the repository the team was shown.
  if (found.baseId !== place.served.repoId)
    refuseNotServed(ctx.db, place.team, user, 'not-covered');
  if (found.fork) fail(409, FORK);
  if (!found.open || found.branch !== branch) fail(409, notOpen(found.number, branch));
  spendPull(ctx, project, place.served.repoId, found.number);
  return inLine(ctx, pullLine(place.served.repoId, found.number), async () => {
    try {
      let commits: string[] | null = null;
      // Proof that the sender can see the repository: its commit is in the pull request.
      const stored = pullByNumber(ctx, place.key, found.number, ask);
      const head = code.head?.toLowerCase() ?? null;
      if (head === null)
        fail(
          409,
          `This computer has no commit checked out, so it cannot match pull request ${found.number}.`,
        );
      const known =
        head !== null &&
        (head === found.head ||
          (stored?.repoId === place.served.repoId && sameCommit(stored.head, head)) ||
          (commits = await commitsOf(ctx, place, found.number)).includes(head));
      if (!known) fail(409, notPushed(found.number), 'not-pushed');
      const old = cardOfPull(ctx.db, project, place.served.repoId, found.number);
      const refused = old ? replaceProblem(old, e, found.number) : null;
      if (refused) fail(409, refused);
      const { card, url } = await writeCard(ctx, {
        place,
        pull: found,
        commits,
        evidence: old ? keepRepeats(old.evidence, e) : e,
        now: code,
        author: user,
        device,
        fresh: true,
        actor: user,
      });
      return { state: 'posted', status: card.status!, pr: found.number, url };
    } catch (error) {
      return githubRefusal(ctx, place, user, error);
    }
  });
}

// ─── A repeat on a second computer (E7) ─────────────────────────────────────────────────────────

const REPEAT_VERDICTS = [
  'confirmed',
  'not confirmed',
  'worse',
  'incomplete',
  'passed',
  'failed',
] as const;
/** How many repeats a card keeps: the newest. */
export const REPEATS_KEPT = 5;
const measured = (value: unknown) =>
  value === null || (typeof value === 'number' && Number.isFinite(value));
/** Why a repeat's body cannot be taken, or null. */
function repeatProblem(body: Record<string, unknown>): string | null {
  if (!isNumber(body.pr)) return 'Give the pull request as a whole number.';
  if (typeof body.head !== 'string' || !SHA.test(body.head.toLowerCase()))
    return 'Give the commit the repeat measured.';
  const repeat = body.repeat;
  if (!repeat || typeof repeat !== 'object' || Array.isArray(repeat))
    return 'Say what the repeat measured.';
  const keys = Object.keys(repeat).sort().join();
  if (keys !== 'at,base,head,noise,verdict') return 'Say what the repeat measured.';
  const r = repeat as Record<string, unknown>;
  if (!measured(r.base) || !measured(r.head) || !measured(r.noise))
    return 'A measured value of the repeat is not a number.';
  if (typeof r.noise === 'number' && r.noise < 0)
    return 'The noise of a repeat cannot be negative.';
  if (!REPEAT_VERDICTS.includes(r.verdict as (typeof REPEAT_VERDICTS)[number]))
    return 'The verdict of the repeat is not one MyPi knows.';
  if (typeof r.at !== 'number' || !Number.isFinite(r.at)) return 'Say when the repeat ran.';
  return null;
}
/**
 * `POST /v1/projects/:id/evidence/repeat`: a teammate's computer repeated a card's check. The
 * same checks as a post (membership, the place, the commit is in the pull request), a card for
 * that pull request, and another device than the one that sent the card's evidence. The name on
 * the repeat is the member's name as this server knows it, and its time is the server's.
 */
export async function repeatEvidence(
  ctx: Ctx,
  user: string,
  device: string | null,
  project: string,
  body: Record<string, unknown>,
): Promise<Posted> {
  memberProject(ctx, project, user);
  const problem = repeatProblem(body);
  if (problem) fail(400, problem);
  const number = body.pr as number;
  const head = String(body.head).toLowerCase();
  const r = body.repeat as Record<string, unknown>;
  const place = placeOf(ctx, project, user);
  const card = cardOfPull(ctx.db, project, place.served.repoId, number);
  if (!card) return fail(409, `Pull request ${number} has no MyPi card here yet.`);
  if (device !== null && card.device === device)
    fail(409, 'This computer sent the card’s evidence. Repeat it on another computer.');
  spendPerson(ctx, user);
  spendTeam(ctx, place.team);
  spendPull(ctx, project, place.served.repoId, number);
  return inLine(ctx, pullLine(place.served.repoId, number), async () => {
    try {
      const pull = await pullNow(ctx, place, number);
      if (pull.baseId !== place.served.repoId) throw new NotServedNow('not-covered');
      if (pull.fork) fail(409, FORK);
      let commits: string[] | null = null;
      if (head !== pull.head && !(commits = await commitsOf(ctx, place, number)).includes(head))
        fail(409, `That commit is not in pull request ${number}.`);
      const current = cardOfPull(ctx.db, project, place.served.repoId, number);
      if (!current) return fail(409, `Pull request ${number} has no MyPi card here yet.`);
      // Sent again meanwhile, perhaps from this computer.
      if (device !== null && current.device === device)
        fail(409, 'This computer sent the card’s evidence. Repeat it on another computer.');
      const by = memberName(ctx.db, user) ?? 'A teammate';
      const repeats = [
        ...current.evidence.repeats,
        {
          by,
          at: now(),
          base: r.base as number | null,
          head: r.head as number | null,
          noise: r.noise as number | null,
          verdict: r.verdict as (typeof REPEAT_VERDICTS)[number],
        },
      ]
        .sort((a, b) => b.at - a.at)
        .slice(0, REPEATS_KEPT);
      const evidence: Evidence = {
        ...current.evidence,
        repeats,
        // It was repeated: that gap is closed.
        gaps: current.evidence.gaps.filter((gap) => gap.kind !== 'not-repeated'),
      };
      const wrong = evidenceProblem(evidence);
      if (wrong) fail(400, wrong);
      const { card: written, url } = await writeCard(ctx, {
        place,
        pull,
        commits,
        evidence,
        now: current.now,
        author: current.author,
        device: current.device,
        fresh: false,
        actor: user,
        action: 'evidence.repeat',
      });
      return { state: 'posted', status: written.status!, pr: number, url };
    } catch (error) {
      return githubRefusal(ctx, place, user, error);
    }
  });
}

// ─── When GitHub says a pull request changed ────────────────────────────────────────────────────

let listening = false;
/**
 * Be told of pull request events, and of a repository made public, once for the process. The
 * handlers find the teams themselves: the ones whose list counts the repository through the
 * event's installation and that hold a card of their own for it. A failure is logged in plain
 * words, never with the payload.
 */
export function listenForPulls() {
  if (listening) return;
  listening = true;
  onPull((ctx, change) => tracked(ctx, () => afterPull(ctx, change)));
  onRepository((ctx, change) => tracked(ctx, () => afterPublic(ctx, change)));
}
/** Work that follows an event, counted until it ends: `cardsIdle` waits for it. */
function tracked(ctx: Ctx, run: () => Promise<void>): Promise<void> {
  let set = busy.get(ctx.db);
  if (!set) busy.set(ctx.db, (set = new Set()));
  const running = set;
  const work = run().finally(() => running.delete(work));
  running.add(work);
  return work;
}
async function afterPull(ctx: Ctx, change: PullChange) {
  if (!ctx.githubApp) return;
  forgetOldWaiting(ctx.db);
  await forEachPlace(ctx, change, async (place) => {
    if (OPENED.includes(change.action)) await postWaiting(ctx, place, change);
    else if (change.action === 'synchronize') await markAfterPush(ctx, place, change.number);
    await countOnPublic(ctx, place, change.number);
    const card = cardOfPull(ctx.db, place.project, place.served.repoId, change.number);
    if (card) await cleanCard(ctx, place, card);
  });
}
/**
 * A posted card that names notes its team does not have (`namesOthers`) is made anew without them:
 * at the next event of its pull request, and once for all of them after the update to 0.34.2
 * (card-clean.ts). GitHub is asked about the pull request first, as for every write.
 */
async function cleanCard(ctx: Ctx, place: Place, card: Card) {
  if (!namesOthers(ctx.db, card)) return;
  await inLine(ctx, pullLine(place.served.repoId, card.number!), async () => {
    const pull = await pullNow(ctx, place, card.number!);
    const current = cardOfPull(ctx.db, place.project, place.served.repoId, card.number!);
    if (!current || !namesOthers(ctx.db, current) || pull.baseId !== place.served.repoId) return;
    await writeCard(ctx, {
      place,
      pull,
      commits: null,
      evidence: current.evidence,
      now: current.now,
      author: current.author,
      device: current.device,
      fresh: false,
      actor: null,
      quiet: true,
    });
  });
}
/**
 * Clean one card of the list (card-clean.ts). `clean`: nothing is left to do for it. `unserved`: MyPi
 * does not post on its repository now, and nothing was asked. `failed`: GitHub refused, or did not
 * answer. `wait`: GitHub asks to slow down, or this hour's calls are spent.
 */
export async function cleanById(
  ctx: Ctx,
  id: number,
): Promise<'clean' | 'unserved' | 'failed' | 'wait'> {
  const row = ctx.db
    .prepare(
      `SELECT c.*, p.team, p.remote FROM github_cards c JOIN projects p ON p.id = c.project
       WHERE c.id = ?`,
    )
    .get(id) as Row | undefined;
  const card = row && toCard(row);
  if (!card || !namesOthers(ctx.db, card)) return 'clean';
  const served = installationFor(ctx, card.project);
  if (served.reason !== null || served.repoId !== card.repoId) return 'unserved';
  const place = {
    project: card.project,
    team: String(row.team),
    key: plainKey(String(row.remote)),
    served,
  };
  try {
    await tracked(ctx, () => cleanCard(ctx, place, card));
  } catch (error) {
    if (error instanceof NotServedNow) return 'unserved';
    if (error instanceof OverBudget) return 'wait';
    if (error instanceof GithubError)
      return error.status === 403 || error.status === 429 ? 'wait' : 'failed';
    throw error;
  }
  const after = ctx.db.prepare('SELECT * FROM github_cards WHERE id = ?').get(id) as
    | Row
    | undefined;
  return after && namesOthers(ctx.db, toCard(after)) ? 'failed' : 'clean';
}
/**
 * GitHub said a repository was made public (`repository`, `publicized`). That is a hint, and the
 * body may be an old one sent again: GitHub is asked about each card that shows notes as lines,
 * and the card gets a count unless GitHub says the repository is private (`linesToCount`).
 */
async function afterPublic(ctx: Ctx, change: RepositoryChange) {
  if (!ctx.githubApp) return;
  await forEachPlace(ctx, change, (place) => linesToCount(ctx, place));
}
/**
 * Run `work` for each place an event about a repository is for: each project in a team whose
 * list counts it through the event's installation, that holds a card of its own for it, and that
 * this installation serves under that very number now. A failure is logged in plain words.
 */
async function forEachPlace(
  ctx: Ctx,
  event: { repo: string; repoId: string; installation: string },
  work: (place: Place) => Promise<void>,
) {
  const teams = new Set(
    countedThrough(ctx.db, event.repo, event.installation)
      .filter((one) => one.live && one.repoId === event.repoId)
      .map((one) => one.team),
  );
  for (const team of teams)
    for (const project of sameKey(ctx.db, event.repo, { team })) {
      if (project.merged_into != null) continue;
      try {
        const place = placeAfterEvent(ctx, String(project.id), team, event);
        if (place) await work(place);
      } catch (error) {
        say(
          error instanceof OverBudget
            ? 'A card was not written after a GitHub event: this hour’s calls to GitHub for its account are spent.'
            : 'A card could not be written after a GitHub event. The event itself was kept.',
        );
      }
    }
}
/** A project's place after an event, or null when it holds no card there or is served otherwise. */
function placeAfterEvent(
  ctx: Ctx,
  project: string,
  team: string,
  event: { repoId: string; installation: string },
): Place | null {
  // Only a team that holds a card of its own for this repository.
  if (
    !ctx.db
      .prepare('SELECT 1 FROM github_cards WHERE project = ? AND repo_id = ? LIMIT 1')
      .get(project, event.repoId)
  )
    return null;
  const served = installationFor(ctx, project);
  if (
    served.reason !== null ||
    served.installation !== event.installation ||
    served.repoId !== event.repoId
  )
    return null;
  const row = ctx.db.prepare('SELECT remote FROM projects WHERE id = ?').get(project) as Row;
  return { project, team, key: plainKey(String(row.remote)), served };
}
/** Waiting cards of a branch whose authors are still members of the project, newest first. */
function waitingCards(db: Db, project: string, repoId: string, branch: string): Card[] {
  return (
    db
      .prepare(
        `SELECT c.* FROM github_cards c JOIN members m ON m.project = c.project AND m.user = c.author
         WHERE c.project = ? AND c.repo_id = ? AND c.branch = ? AND c.number IS NULL AND c.changed >= ?`,
      )
      .all(project, repoId, branch, now() - WAITING_DAYS * DAY) as Row[]
  )
    .map(toCard)
    .sort(
      (a, b) =>
        Number(showsPass(b.evidence)) - Number(showsPass(a.evidence)) ||
        b.evidence.made - a.evidence.made,
    );
}
/**
 * A pull request opened, reopened or turned ready: the card that waits for its branch is posted,
 * though its author's computer may be off. Its commit must be in the pull request, as for a post.
 * One card for a pull request: the waiting cards it won over go; one whose commit is not in the
 * pull request keeps waiting. Safe to repeat: a card that was posted waits no longer.
 */
async function postWaiting(ctx: Ctx, place: Place, change: PullChange) {
  const ask = { team: place.team };
  const stored = pullByNumber(ctx, place.key, change.number, ask);
  if (!stored || stored.repoId !== change.repoId || stored.fork || stored.closed !== null) return;
  if (!waitingCards(ctx.db, place.project, change.repoId, stored.branch).length) return;
  await inLine(ctx, pullLine(change.repoId, change.number), async () => {
    const pull = await pullNow(ctx, place, change.number);
    if (pull.baseId !== place.served.repoId || !pull.open || pull.fork) return;
    const waiting = waitingCards(ctx.db, place.project, change.repoId, pull.branch);
    const old = cardOfPull(ctx.db, place.project, place.served.repoId, pull.number);
    let commits: string[] | null = null;
    const lost: Card[] = [];
    for (const card of waiting) {
      if (old && replaceProblem(old, card.evidence, pull.number)) {
        lost.push(card);
        continue;
      }
      const head = card.now.head?.toLowerCase() ?? null;
      const known =
        head !== null &&
        (head === pull.head ||
          sameCommit(stored.head, head) ||
          (commits ??= await commitsOf(ctx, place, pull.number)).includes(head));
      if (!known) continue;
      await writeCard(ctx, {
        place,
        pull,
        commits,
        // Repeats come only from the card it replaces, as for a post.
        evidence: old ? keepRepeats(old.evidence, card.evidence) : card.evidence,
        now: card.now,
        author: card.author,
        device: card.device,
        fresh: false,
        actor: card.author,
        waiting: waiting.map((one) => ({ id: one.id, changed: one.changed })),
      });
      return;
    }
    // The card on the pull request stays: those it won over wait no longer.
    for (const card of lost)
      ctx.db
        .prepare('DELETE FROM github_cards WHERE id = ? AND number IS NULL AND changed <= ?')
        .run(card.id, card.changed);
  });
}
/**
 * A new commit on a pull request with a card that covers another: the server judges the card
 * against the new commit (how many commits came after the covered one), edits the comment, puts
 * a `neutral` check on the new commit, and marks the card. The author's computers are told.
 */
async function markAfterPush(ctx: Ctx, place: Place, number: number) {
  const card = cardOfPull(ctx.db, place.project, place.served.repoId, number);
  if (!card) return;
  await inLine(ctx, pullLine(place.served.repoId, number), async () => {
    const pull = await pullNow(ctx, place, number);
    const current = cardOfPull(ctx.db, place.project, place.served.repoId, number);
    if (!current || current.head === pull.head || pull.baseId !== place.served.repoId) return;
    await writeCard(ctx, {
      place,
      pull,
      commits: null,
      evidence: current.evidence,
      now: current.now,
      author: current.author,
      device: current.device,
      fresh: false,
      actor: null,
    });
  });
}
/**
 * GitHub's newest event for a pull request did not say its repository is private: the
 * repository's cards that show notes as lines are written again with a count.
 */
async function countOnPublic(ctx: Ctx, place: Place, number: number) {
  const event = pullByNumber(ctx, place.key, number, { team: place.team });
  if (!event || event.repoId !== place.served.repoId || event.private === true) return;
  await linesToCount(ctx, place);
}
/**
 * Each card of the project's repository that shows notes as lines, closed pull requests' too:
 * GitHub is asked about its pull request (`pull`), and the card is posted again with a count
 * unless GitHub says, and the newest event kept says, that the repository is private. Its old
 * comment is deleted first (`writeCard`, `dropComment`), and the new comment's id is kept.
 */
async function linesToCount(ctx: Ctx, place: Place) {
  const shown = (
    ctx.db
      .prepare(
        `SELECT * FROM github_cards WHERE project = ? AND repo_id = ? AND number IS NOT NULL
         AND notes = 'lines' ORDER BY id`,
      )
      .all(place.project, place.served.repoId) as Row[]
  ).map(toCard);
  for (const card of shown) {
    await inLine(ctx, pullLine(place.served.repoId, card.number!), async () => {
      const pull = await pullNow(ctx, place, card.number!);
      const current = cardOfPull(ctx.db, place.project, place.served.repoId, card.number!);
      if (!current || current.notes !== 'lines') return;
      if (pull.baseId !== place.served.repoId || notesFor(ctx, place, pull) === 'lines') return;
      await writeCard(ctx, {
        place,
        pull,
        commits: null,
        evidence: current.evidence,
        now: current.now,
        author: current.author,
        device: current.device,
        fresh: false,
        actor: null,
      });
    });
  }
}
