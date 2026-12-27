// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// What GitHub tells the server (0.33): POST /github/webhook.
//
// GitHub signs each delivery with the App's webhook secret. Nothing is parsed, stored or acted
// on before that signature matches the exact bytes that arrived. The answers say nothing about
// why a call was refused, and nothing from a payload is ever logged.
//
// The delivery id is not part of what GitHub signs, and a signature has no time in it. So a body
// someone captured can be sent again, under a new id, at any later time. What each kind of event
// may do is set by that:
//
// - `installation`, and the installation named in `installation_repositories`: a hint, nothing
//   more. Nothing about an installation is taken from the body. The server asks GitHub what the
//   installation is now (`installationAsked`), at most once a minute for one installation, and
//   keeps that answer. A body sent again asks again, and gets today's answer. When it works and
//   covers selected repositories, it is also asked which ones it reaches, and the rest leave its
//   lists (`trimToSelected`): narrowing from all to selected repositories names none as removed.
// - `installation_repositories`, the repositories removed: taken from the body, by GitHub's
//   number. A body sent again can only take off a list what was taken off once before and was
//   shown again since. Nothing of another team is given by it, and an owner reads the list again.
// - `pull_request` and `pull_request_review`: taken from the body, for a repository that counts.
//   A record never moves backwards: github-pulls.ts keeps GitHub's own time of the last change,
//   and an older picture changes nothing. One that says merged raises the sum of the request whose
//   work it was (0.35, thread-pull.ts), once for that request.
// - `pull_request_review`, its lines that start with `/mypi` (0.34, github-rules.ts): taken from
//   the body, from a review written in the last 7 days. A rule's id comes from GitHub's id for the
//   review, so a body sent again adds nothing: a rule made once is never made again.
// - `repository`, `publicized`: a hint, for a repository that counts. The cards that show team
//   notes as lines are not changed on its word: GitHub is asked about each card's pull request
//   (github-cards.ts), at most once a minute for one repository, as for an installation.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { callerOf, limited, limitedCaller, overLimit, type Ctx } from './ctx.js';
import { getMeta, now, setMeta, transaction, type Db, type Row } from './db.js';
import type { GithubApp } from './github-app.js';
import {
  countedAs,
  githubNumber,
  installationAsked,
  installationId,
  keptUnder,
  keyOf,
  repoKey,
  repositoryLeft,
  trimToSelected,
} from './github-installations.js';
import {
  pullChanged,
  readApproval,
  readPull,
  repositoryChanged,
  saveApproval,
  savePull,
  type Filed,
  type PullChange,
  type RepositoryChange,
} from './github-pulls.js';
import { afterRules, rulesFromReview, type RulesAfter } from './github-rules.js';
import { ensureStartingPoint, forgetOldReadings } from './github-start.js';
import { forgetOldDeliveries } from './github-sweep.js';
import { hmacHex, sameText, sendJson } from './lib.js';
import { pullMerged } from './thread-pull.js';

/**
 * The largest delivery that is kept to be read, in bytes. A pull request or review event stays
 * far below this even with the longest description GitHub allows. A larger one (an
 * `installation` event that lists many thousand repositories) is answered 413: its bytes are
 * let through unkept, so GitHub gets that answer and not a cut connection.
 */
export const WEBHOOK_MAX = 1024 * 1024;
/** GitHub's own limit for a delivery. Past it nothing more is taken off the connection. */
const GITHUB_MAX = 25 * 1024 * 1024;
/** Wrong signatures from one address in a minute before each further one is answered 429. */
export const WRONG_PER_MINUTE = 10;
/** The `meta` row that says when GitHub was last heard from. */
const SEEN = 'github_events';
const KNOWN = [
  'installation',
  'installation_repositories',
  'pull_request',
  'pull_request_review',
  'repository',
];
/** The `installation` actions that are hints. Any other action does nothing. */
const INSTALLATION_ACTIONS = [
  'created',
  'new_permissions_accepted',
  'suspend',
  'unsuspend',
  'deleted',
];
const PULL_ACTIONS = [
  'opened',
  'reopened',
  'ready_for_review',
  'converted_to_draft',
  'synchronize',
  'edited',
  'closed',
];
/** As many removed repositories as one event is read for. */
const MOST_REMOVED = 10_000;

/** When GitHub was last heard from, and when an event last could not be handled. */
export interface GithubEventsSeen {
  /** The last delivery with a good signature. */
  last: number | null;
  /** The last one a handler failed on, and which kind of event it was. */
  failed: number | null;
  failedEvent: string | null;
}
export function githubEventsSeen(ctx: Pick<Ctx, 'db'>): GithubEventsSeen {
  const seen = getMeta<Partial<GithubEventsSeen>>(ctx.db, SEEN) ?? {};
  return {
    last: seen.last ?? null,
    failed: seen.failed ?? null,
    failedEvent: seen.failedEvent ?? null,
  };
}
const say = (text: string) => void process.stderr.write(`mypi server: ${text}\n`);
/** A log line about refused calls, at most a few a minute: a flood must not fill the log. */
const sayRefused = (ctx: Ctx, text: string) => {
  if (!limited(ctx, 'github-webhook:log', 6)) say(text);
};
const part = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {};

/** What to do once an event's changes are stored. */
interface After {
  changes: PullChange[];
  /** A repository that counts and has no starting point yet. */
  start: Filed | null;
  /** An installation the event hints at: GitHub is asked what it is now. */
  ask: string | null;
  /** A repository the event says was made public: GitHub is asked about its cards' pull requests. */
  publicized: RepositoryChange | null;
  /** A review's rule lines (0.34): computers hear of new rules, and the App replies. */
  rules: RulesAfter | null;
}
const NOTHING: After = { changes: [], start: null, ask: null, publicized: null, rules: null };

// ─── Asking GitHub after a hint ─────────────────────────────────────────────────────────────────

/** How GitHub is asked after a hint (an installation, a repository). A test may shorten the wait. */
export interface HintLimits {
  /** The fewest milliseconds between two questions about one installation or repository. */
  gapMs: number;
}
interface Hint {
  /** When GitHub was last asked about it. */
  asked: number;
  /** A hint arrived while GitHub was being asked: one more question follows, after the wait. */
  again: boolean;
  timer: NodeJS.Timeout | null;
  asking: Promise<void> | null;
}
interface Hints {
  limits: HintLimits;
  all: Map<string, Hint>;
  stopped: boolean;
}
const hints = new WeakMap<Db, Hints>();
function hintsOf(ctx: Pick<Ctx, 'db'>): Hints {
  let state = hints.get(ctx.db);
  if (!state)
    hints.set(ctx.db, (state = { limits: { gapMs: 60_000 }, all: new Map(), stopped: false }));
  return state;
}
export const hintLimits = (ctx: Pick<Ctx, 'db'>): HintLimits => hintsOf(ctx).limits;
/** Resolves once no question after a hint is under way or waiting its turn. */
export async function installationHintsIdle(ctx: Pick<Ctx, 'db'>): Promise<void> {
  const state = hintsOf(ctx);
  for (;;) {
    const busy = [...state.all.values()].filter((one) => one.asking || one.timer);
    if (!busy.length || state.stopped) return;
    await Promise.all(
      busy.map((one) => one.asking ?? new Promise((done) => setTimeout(done, 5).unref())),
    );
  }
}
/** The server is closing: no further question is asked. */
export function stopInstallationHints(ctx: Pick<Ctx, 'db'>) {
  const state = hintsOf(ctx);
  state.stopped = true;
  for (const one of state.all.values()) if (one.timer) clearTimeout(one.timer);
  state.all.clear();
}
/**
 * An event hints that an installation changed. GitHub is asked what it is now, and that answer is
 * what is kept: 404 is removed, `suspended_at` is suspended, anything else works. One question a
 * minute for one installation at most, and the last hint is always followed by a question. So a
 * body sent again many times makes one call a minute, and learns only what is true today.
 */
function installationHint(ctx: Ctx, id: string) {
  // Only an installation a team connected is asked about. Any other leaves no trace here.
  if (!ctx.db.prepare('SELECT 1 FROM github_installations WHERE id = ?').get(id)) return;
  hint(
    ctx,
    id,
    async () => {
      // One that works and covers selected repositories is also asked which ones it reaches:
      // GitHub names none as removed when an owner narrows the App from all of them.
      if ((await installationAsked(ctx, id)) === 'working') await trimToSelected(ctx, id);
    },
    'GitHub could not be asked about an installation after an event. Nothing changed for it. The next event for it asks again.',
  );
}
/**
 * After a connection or a refresh: which repositories a selected installation reaches, asked as
 * an event's question is, once a minute for one installation at most, and never awaited by the
 * page. So pressing Refresh again and again spends no more of the installation's calls (the
 * fourth review).
 */
export function trimHint(ctx: Ctx, id: string) {
  hint(
    ctx,
    `trim ${id}`,
    async () => void (await trimToSelected(ctx, id)),
    'GitHub could not be asked which repositories an installation reaches. No list changed.',
  );
}
/**
 * An event hints that a repository was made public. GitHub is asked about each pull request
 * whose card shows team notes as lines, once a minute for one repository at most, and the last
 * hint is always followed by a question.
 */
function publicHint(ctx: Ctx, change: RepositoryChange) {
  hint(
    ctx,
    `repository ${change.repoId}`,
    () => repositoryChanged(ctx, change),
    'GitHub could not be asked about a repository made public. Its cards change at its next pull request event.',
  );
}
/**
 * Ask GitHub after a hint, at most once in `gapMs` for one key. A hint that arrives meanwhile is
 * followed by one more question after the wait. A failure is logged in `failed`'s words only.
 */
function hint(ctx: Ctx, id: string, ask: () => Promise<void>, failed: string) {
  const state = hintsOf(ctx);
  if (state.stopped) return;
  const at = Date.now();
  // What is long over is not kept: the map holds only installations asked about lately.
  for (const [key, one] of state.all)
    if (!one.asking && !one.timer && one.asked + state.limits.gapMs <= at) state.all.delete(key);
  let held = state.all.get(id);
  if (!held) state.all.set(id, (held = { asked: 0, again: false, timer: null, asking: null }));
  const one = held;
  if (one.asking) return void (one.again = true);
  if (one.timer) return;
  const go = () => {
    one.timer = null;
    one.asked = Date.now();
    one.again = false;
    one.asking = ask()
      .then(
        () => {},
        () => {
          // Nothing of the failure's own words. What is held stays as it was.
          if (!state.stopped) say(failed);
        },
      )
      .finally(() => {
        one.asking = null;
        if (one.again && !state.stopped) hint(ctx, id, ask, failed);
      });
  };
  const wait = one.asked + state.limits.gapMs - at;
  if (wait <= 0) go();
  else {
    one.timer = setTimeout(go, wait);
    one.timer.unref();
  }
}

/**
 * `installation`: GitHub says the App was installed, changed, suspended or removed somewhere.
 * That is a hint and no more: the body may be an old one. For an installation a team connected,
 * GitHub is asked what it is now. No event adds an installation.
 */
function installationEvent(payload: Record<string, unknown>): After {
  const id = installationId(part(payload.installation).id);
  if (!id || !INSTALLATION_ACTIONS.includes(String(payload.action))) return NOTHING;
  return { ...NOTHING, ask: id };
}
/**
 * `installation_repositories`: the account's owner changed which repositories the App is on. One
 * that was removed (by GitHub's number for it) goes from every team's list. One that was added
 * changes nothing: a list holds only what a person proved they can reach. What the installation
 * itself is now (its repository choice) is asked of GitHub, and with it which repositories it
 * reaches when that choice is `selected`: going from all to selected lists none as removed.
 */
function repositoriesEvent(ctx: Ctx, payload: Record<string, unknown>): After {
  const id = installationId(part(payload.installation).id);
  if (!id) return NOTHING;
  const removed: unknown[] = Array.isArray(payload.repositories_removed)
    ? payload.repositories_removed
    : [];
  for (const entry of removed.slice(0, MOST_REMOVED)) {
    const number = githubNumber(part(entry).id);
    if (number) repositoryLeft(ctx, id, number);
  }
  return { ...NOTHING, ask: id };
}
/**
 * `repository`: only `publicized` is acted on, as a hint (`publicHint`), and only under the same
 * rules as a pull request event: a known installation that works, the account's own repository,
 * and one that counts for a team. Nothing of the body is kept.
 */
function repositoryEvent(ctx: Ctx, app: GithubApp, payload: Record<string, unknown>): After {
  if (payload.action !== 'publicized') return NOTHING;
  const found = counting(ctx, app, payload);
  if (!found) return NOTHING;
  if ('ask' in found) return { ...NOTHING, ask: found.ask };
  return {
    ...NOTHING,
    publicized: {
      repoId: found.repoId,
      repo: found.key,
      installation: found.id,
      action: 'publicized',
    },
  };
}
/**
 * The installation and repository an event names, when the installation is known and works, the
 * repository is its account's own, and it counts for a team through that installation. `ask`:
 * the installation is held as removed or suspended, which such an event hints may be old.
 * `teams`: those it counts for.
 */
function counting(
  ctx: Ctx,
  app: GithubApp,
  payload: Record<string, unknown>,
):
  | { id: string; name: string; key: string; repoId: string; teams: string[] }
  | { ask: string }
  | null {
  const id = installationId(part(payload.installation).id);
  const repository = part(payload.repository);
  const name = repoKey(repository.full_name);
  const repoId = githubNumber(repository.id);
  if (!id || !name || !repoId) return null;
  const known = ctx.db
    .prepare('SELECT account, removed, suspended FROM github_installations WHERE id = ?')
    .get(id) as Row | undefined;
  if (!known) return null;
  if (known.removed != null || known.suspended) return { ask: id };
  if (name.split('/')[0] !== String(known.account).toLowerCase()) return null;
  const key = keyOf(app, name);
  if (!key) return null;
  const { through, stale } = countedAs(ctx.db, app, id, name, repoId);
  if (stale)
    say(
      'A repository’s name on a team’s GitHub list now belongs to another repository. That entry left the list.',
    );
  const teams = [...new Set(through.map((one) => one.team))];
  return teams.length ? { id, name, key, repoId, teams } : null;
}
/**
 * `pull_request` and `pull_request_review`. Used only when the installation is one the server
 * knows and that works, the repository's owner is that installation's account, and the
 * repository counts: its name and GitHub's number for it are on a team's list for this
 * installation, and a project of that team has it as its key. Of anything else nothing is stored.
 *
 * A list row that holds the event's name for another number is stale: the name passed to another
 * repository since a person showed it. That row goes, and nothing of the event is kept for it.
 *
 * GitHub sends no such event for an installation that is suspended or gone. One that arrives for
 * an installation held as either is not kept, and is a hint that what is held may be old.
 */
function pullEvent(
  ctx: Ctx,
  app: GithubApp,
  payload: Record<string, unknown>,
  review: boolean,
): After {
  const found = counting(ctx, app, payload);
  if (!found) return NOTHING;
  if ('ask' in found) return { ...NOTHING, ask: found.ask };
  const { id, name, key, repoId, teams } = found;
  // The event's own `repository` says whether it is private: the one thing kept about it.
  const seen = readPull(payload.pull_request, payload.repository);
  if (!seen) return NOTHING;
  const filed: Filed = { repoId, repo: key };
  // GitHub just named the repository: what is kept of it follows it through a rename.
  keptUnder(ctx.db, repoId, key);
  // What is told is the row as stored now: an event may carry an older picture than the row.
  const change = (action: string): PullChange => {
    const stored = (ctx.db
      .prepare('SELECT head, branch FROM github_pulls WHERE repo_id = ? AND number = ?')
      .get(repoId, seen.number) ?? seen) as { head: unknown; branch: unknown };
    return {
      repoId,
      repo: key,
      number: seen.number,
      head: String(stored.head),
      branch: String(stored.branch),
      action,
      installation: id,
    };
  };
  const changes: PullChange[] = [];
  if (!review) {
    const action = String(payload.action);
    if (!PULL_ACTIONS.includes(action)) return NOTHING;
    const saved = savePull(ctx.db, filed, seen, { readyNow: action === 'ready_for_review' });
    if (saved === 'new' || saved === 'changed') changes.push(change(action));
    // The work of a request may have ended in it (0.35): counted once, however often this is sent.
    if (seen.merged !== null) pullMerged(ctx.db, teams, key, seen.number, seen.merged);
  } else {
    // A dismissed or edited review changes nothing.
    if (payload.action !== 'submitted') return NOTHING;
    // Of any submitted review, its lines that start with `/mypi` (github-rules.ts).
    const place = {
      installation: id,
      key,
      name,
      repoId,
      number: seen.number,
      // Only what GitHub calls private: an answer there may show a rule of the card in words.
      private: seen.private === true,
    };
    const rules = rulesFromReview(ctx, app, payload.review, place);
    // Of an approval, its time.
    const at = readApproval(payload.review);
    if (at === null) return { ...NOTHING, rules };
    savePull(ctx.db, filed, seen);
    if (saveApproval(ctx.db, repoId, seen.number, at)) changes.push(change('approved'));
    const started = ctx.db.prepare('SELECT 1 FROM github_starts WHERE repo_id = ?').get(repoId);
    return { ...NOTHING, changes, start: started ? null : filed, rules };
  }
  const started = ctx.db.prepare('SELECT 1 FROM github_starts WHERE repo_id = ?').get(repoId);
  return { ...NOTHING, changes, start: started ? null : filed };
}

/**
 * A request's body as the bytes that arrived. `raw` is null once it passed `keep` bytes: the rest
 * is let through unkept, so the caller still gets an answer. Past `most` bytes reading stops.
 */
function rawBody(req: IncomingMessage, keep: number, most: number) {
  return new Promise<{ raw: Buffer | null; gone: boolean }>((resolve) => {
    let parts: Buffer[] | null = [];
    let size = 0;
    const done = (gone: boolean) => {
      req.off('data', onData).off('end', onEnd).off('error', onGone).off('close', onGone);
      resolve({ raw: parts && !gone ? Buffer.concat(parts) : null, gone });
    };
    const onData = (bytes: Buffer) => {
      size += bytes.length;
      if (size > keep) parts = null;
      parts?.push(bytes);
      if (size > most) {
        req.pause();
        done(false);
      }
    };
    const onEnd = () => done(false);
    const onGone = () => done(true);
    req.on('data', onData).on('end', onEnd).on('error', onGone).on('close', onGone);
  });
}
/** Answer POST /github/webhook. Every refusal has a fixed, short body. */
export async function githubWebhook(ctx: Ctx, req: IncomingMessage, res: ServerResponse) {
  const answer = (status: number, message?: string) =>
    sendJson(
      res,
      status,
      message ? { error: { message } } : { ok: true },
      // A body that was not read to its end leaves the connection unusable: close it.
      req.complete ? {} : { connection: 'close' },
    );
  const app = ctx.githubApp;
  if (!app) return answer(404, 'Not found.');
  // Wrong signatures are counted for the address they come from. Past the limit that address
  // gets 429 for each further one, and no more than the limit is read of what it sends. A good
  // signature is never counted and always taken, so real deliveries are not slowed or shut out.
  const from = callerOf(ctx, req);
  const counter = `github-webhook:${from.near}`;
  const slowed = overLimit(ctx, counter, WRONG_PER_MINUTE);
  const wrong = (status: number, message: string, line: string) => {
    const tooMany = limitedCaller(ctx, 'github-webhook', from, WRONG_PER_MINUTE);
    sayRefused(ctx, line);
    return tooMany ? answer(429, 'Too many tries.') : answer(status, message);
  };
  // The body as the bytes that arrived. Once it is over the limit nothing of it is kept.
  const declared = Number(req.headers['content-length'] ?? 0) > WEBHOOK_MAX;
  const body = await rawBody(req, declared ? 0 : WEBHOOK_MAX, slowed ? WEBHOOK_MAX : GITHUB_MAX);
  // The caller went away while sending: there is nobody to answer.
  if (body.gone) return void res.destroy();
  if (!body.raw)
    return wrong(
      413,
      'Too large.',
      'A call to /github/webhook was refused: it was too large to read.',
    );
  const raw = body.raw;
  // The signature covers the bytes as they arrived, so it is checked on them, before anything
  // is parsed. The comparison takes the same time whatever was sent, or when nothing was.
  const given = String(req.headers['x-hub-signature-256'] ?? '');
  const expected = `sha256=${hmacHex(app.webhookSecret.reveal(), raw)}`;
  if (!sameText(given, expected))
    return wrong(
      401,
      'Not accepted.',
      'A call to /github/webhook was refused: its signature did not match the webhook secret.',
    );

  const delivery = String(req.headers['x-github-delivery'] ?? '');
  const event = String(req.headers['x-github-event'] ?? '');
  let payload: Record<string, unknown> | null = null;
  try {
    const parsed = JSON.parse(raw.toString('utf8')) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
      payload = parsed as Record<string, unknown>;
  } catch {
    /* not JSON: refused below, and the parser's words (they quote the body) go nowhere */
  }
  if (!/^[\w-]{1,100}$/.test(delivery) || !/^[a-z_]{1,60}$/.test(event) || !payload) {
    sayRefused(
      ctx,
      'A signed call to /github/webhook was not a GitHub event in JSON. Set the App’s webhook content type to application/json.',
    );
    return answer(400, 'Not accepted.');
  }

  const at = now();
  const kind = KNOWN.includes(event) ? event : 'other';
  let after: After | 'again';
  try {
    // One transaction: a delivery is taken, and what it changes is stored, together or not at
    // all. After a failure the same delivery can be sent again from the App's settings on GitHub.
    after = transaction(ctx.db, () => {
      const taken = ctx.db
        .prepare('INSERT INTO github_deliveries(id, at) VALUES (?, ?) ON CONFLICT(id) DO NOTHING')
        .run(delivery, at).changes;
      if (!Number(taken)) return 'again';
      forgetOldDeliveries(ctx.db, at);
      forgetOldReadings(ctx);
      let result = NOTHING;
      if (kind === 'installation') result = installationEvent(payload);
      else if (kind === 'installation_repositories') result = repositoriesEvent(ctx, payload);
      else if (kind === 'pull_request') result = pullEvent(ctx, app, payload, false);
      else if (kind === 'pull_request_review') result = pullEvent(ctx, app, payload, true);
      else if (kind === 'repository') result = repositoryEvent(ctx, app, payload);
      setMeta(ctx.db, SEEN, { ...githubEventsSeen(ctx), last: at });
      return result;
    });
  } catch (error) {
    // GitHub does not send again by itself, and an error answer would help nobody: say 200,
    // and leave a line for the operator. The line holds the kind of event and the kind of
    // error, never the error's own words, which can quote what was sent.
    const { code, name } = (error ?? {}) as { code?: unknown; name?: unknown };
    const what =
      typeof code === 'string' && /^[A-Z0-9_]{1,40}$/.test(code)
        ? code
        : typeof name === 'string' && /^[A-Za-z]{1,40}$/.test(name)
          ? name
          : 'an error';
    say(
      `A GitHub event (${kind}) could not be handled (${what}). Nothing of it was kept. It can be sent again from the App’s settings on GitHub.`,
    );
    try {
      setMeta(ctx.db, SEEN, { ...githubEventsSeen(ctx), last: at, failed: at, failedEvent: kind });
    } catch {
      /* the database is what failed */
    }
    return answer(200);
  }
  // GitHub has its answer before anything that follows the event runs. A second arrival of a
  // delivery answers as the first did, and does nothing.
  answer(200);
  if (after === 'again') return;
  // A hint: GitHub is asked, after this answer, and never more than once a minute for one.
  if (after.ask) installationHint(ctx, after.ask);
  if (after.publicized) publicHint(ctx, after.publicized);
  for (const change of after.changes) pullChanged(ctx, change);
  try {
    // New rules reach their projects' computers, and the App answers the review once.
    if (after.rules) afterRules(ctx, after.rules);
  } catch {
    say('A reply to rules in a review could not be begun. The rules themselves were kept.');
  }
  try {
    // The first event for a repository that has no starting point yet begins its reading.
    if (after.start) ensureStartingPoint(ctx, after.start);
  } catch {
    say('A starting point could not be begun after a GitHub event. The event itself was kept.');
  }
}
