// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// The starting point (0.33): when a repository begins to count for a team, the 30 days before
// are read once from GitHub, so the team's page can compare with how it was before MyPi.
//
// It runs after the answer that started it, never inside a request. These are calls the server
// makes by itself, as an installation, so they are held back on every side:
//
// - A repository (by GitHub's number) is read at most once in 24 hours, also when its project is
//   deleted and made again. The time of its last start outlives its rows for that long.
// - Each installation reads one repository at a time, one call after another with a short gap,
//   and makes at most 1,000 such calls in an hour. When that is spent its readings wait for the
//   hour to pass. They do not fail.
// - When GitHub refuses or asks to slow down, the installation pauses, longer each time. Every
//   reading of that installation waits out the same pause.
// - Installations take turns for each call, so one with much to read never holds up another.
//
// A call made to write a card goes straight through `githubFor`, but it counts in the same hour
// (`spendInstallation`): readings wait once cards and readings together made 1,000 calls, and
// cards stop at 3,000. GitHub gives an installation at least 5,000 an hour.
// Only times, a commit and a branch name are taken from GitHub's answers (github-pulls.ts): they
// also hold titles, review text and people's names.
import type { Ctx } from './ctx.js';
import { now, transaction, type Db, type Row } from './db.js';
import { GithubError, type GithubCall, type GithubRequest } from './github-app.js';
import {
  countedAs,
  countedThrough,
  githubFor,
  keptUnder,
  nameOf,
  plainKey,
  repositoryGone,
  repositoryOf,
} from './github-installations.js';
import {
  baseRepoId,
  readApproval,
  readPull,
  saveApproval,
  savePull,
  teamRepos,
  type Filed,
  type PullAsk,
  type PullSeen,
} from './github-pulls.js';

type StartCtx = Pick<Ctx, 'db' | 'fetch' | 'githubApp' | 'githubSetup'>;
/** How the reading is held back. */
export interface StartLimits {
  /** How far back it reads, in days. */
  days: number;
  /** The most pull requests it keeps for one repository. */
  most: number;
  /**
   * How many calls are under way at once, over all installations. Each installation makes one
   * call at a time, and they take turns.
   */
  atOnce: number;
  /** The gap between two calls for one repository, in ms. */
  gapMs: number;
  /**
   * The first wait when GitHub refuses or asks to slow down (403 or 429), in ms. Each next wait
   * of the same installation is longer (`WAITS`), so together they outlast GitHub's hourly limit.
   */
  pauseMs: number;
  /** How many such waits in a row an installation gets before a reading gives up. */
  pauses: number;
  /** How many calls the readings of one installation make in an hour, cards' calls counted. */
  hourly: number;
  /**
   * How many calls one installation makes in an hour, readings and cards together, before a card
   * waits too. Readings stop at `hourly`, so cards always have room.
   */
  cards: number;
  /** That hour, in ms. */
  hourMs: number;
  /** A repository is read at most once in this long, in ms. */
  againMs: number;
}
const DAY = 86_400_000;
const LIMITS: StartLimits = {
  days: 30,
  most: 300,
  atOnce: 2,
  gapMs: 150,
  pauseMs: 60_000,
  pauses: 4,
  hourly: 1000,
  cards: 3000,
  hourMs: 3_600_000,
  againMs: DAY,
};
/** How much longer than `pauseMs` each wait is: 1, 5, 15 and 40 minutes. */
const WAITS = [1, 5, 15, 40];
const PAGE = 100;
/** A pull request's reviews are read up to this many pages to find its first approval. */
const REVIEW_PAGES = 3;

/** One installation's readings. They share its pause and its hour's budget. */
interface Lane {
  /** The repositories (by number) that wait. One is read at a time. */
  waiting: string[];
  running: string | null;
  /** No call before this time: GitHub refused, or asked to slow down. */
  pausedUntil: number;
  /** How many refusals in a row. A call that works ends the row. */
  refusals: number;
  /** When the hour being counted began, and the calls made in it. */
  hour: number;
  calls: number;
}
/** One server's readings: what waits, what runs, and who sleeps. In memory only. */
interface Runner {
  limits: StartLimits;
  /** By installation. */
  lanes: Map<string, Lane>;
  /** Every repository (by number) that waits or is being read, and the installation it is with. */
  queued: Map<string, string>;
  /** Calls under way, and the readings waiting for a turn: first come, first served. */
  calling: number;
  turns: (() => void)[];
  /** Wake-ups for the waits under way, so a stop ends them. */
  sleepers: Set<() => void>;
  /** Told when nothing waits and nothing runs. */
  idle: (() => void)[];
  stopped: boolean;
}
const runners = new WeakMap<Db, Runner>();
function runnerOf(ctx: Pick<Ctx, 'db'>): Runner {
  let runner = runners.get(ctx.db);
  if (!runner)
    runners.set(
      ctx.db,
      (runner = {
        limits: { ...LIMITS },
        lanes: new Map(),
        queued: new Map(),
        calling: 0,
        turns: [],
        sleepers: new Set(),
        idle: [],
        stopped: false,
      }),
    );
  return runner;
}
function laneOf(runner: Runner, installation: string): Lane {
  let lane = runner.lanes.get(installation);
  if (!lane)
    runner.lanes.set(
      installation,
      (lane = { waiting: [], running: null, pausedUntil: 0, refusals: 0, hour: 0, calls: 0 }),
    );
  return lane;
}
/** The limits of one server's readings. Tests shorten the waits; nothing else changes them. */
export const startLimits = (ctx: Pick<Ctx, 'db'>): StartLimits => runnerOf(ctx).limits;
/** Resolves once no reading waits or runs on this server. */
export function startingPointsIdle(ctx: Pick<Ctx, 'db'>): Promise<void> {
  const runner = runnerOf(ctx);
  if (!runner.queued.size) return Promise.resolve();
  return new Promise((resolve) => runner.idle.push(resolve));
}
/** The server is closing: no reading starts, and the ones under way stop at their next step. */
export function stopStartingPoints(ctx: Pick<Ctx, 'db'>) {
  const runner = runnerOf(ctx);
  runner.stopped = true;
  for (const lane of runner.lanes.values()) {
    for (const repoId of lane.waiting.splice(0)) runner.queued.delete(repoId);
  }
  for (const wake of [...runner.sleepers]) wake();
  // Whoever waits for a turn gets it now, and stops at its next step.
  for (const next of runner.turns.splice(0)) {
    runner.calling++;
    next();
  }
  settle(runner);
}
/** Tell whoever waits for it that nothing waits and nothing runs. */
function settle(runner: Runner) {
  if (!runner.queued.size) for (const told of runner.idle.splice(0)) told();
}
/** Wait, unless the server stops first. */
function sleep(runner: Runner, ms: number) {
  return new Promise<void>((resolve) => {
    const wake = () => {
      clearTimeout(timer);
      runner.sleepers.delete(wake);
      resolve();
    };
    const timer = setTimeout(wake, ms);
    timer.unref();
    runner.sleepers.add(wake);
  });
}
/** Wait for a turn to call GitHub. Whoever gets one gives it back with `turnOver`. */
function turn(runner: Runner) {
  return new Promise<void>((resolve) => {
    if (runner.calling < runner.limits.atOnce) {
      runner.calling++;
      resolve();
    } else runner.turns.push(resolve);
  });
}
function turnOver(runner: Runner) {
  const next = runner.turns.shift();
  // The turn passes straight to whoever waited longest.
  if (next) next();
  else runner.calling = Math.max(0, runner.calling - 1);
}
/** A new hour for an installation's calls begins once the last one is over. */
function hourOf(runner: Runner, lane: Lane, at: number) {
  if (at - lane.hour >= runner.limits.hourMs) {
    lane.hour = at;
    lane.calls = 0;
  }
}
/**
 * One call to write a card, as an installation (github-cards.ts): counted in the same hour as
 * the readings, so they wait once cards used up their share. False, and nothing is counted, once
 * the hour holds `cards` calls: the card is not written this hour.
 */
export function spendInstallation(ctx: Pick<Ctx, 'db'>, installation: string): boolean {
  const runner = runnerOf(ctx);
  const lane = laneOf(runner, installation);
  hourOf(runner, lane, Date.now());
  if (lane.calls >= runner.limits.cards) return false;
  lane.calls++;
  return true;
}
/** How many calls an installation made in its hour so far: readings and cards. */
export function callsThisHour(ctx: Pick<Ctx, 'db'>, installation: string): number {
  const runner = runnerOf(ctx);
  const lane = runner.lanes.get(installation);
  if (!lane) return 0;
  hourOf(runner, lane, Date.now());
  return lane.calls;
}
/**
 * Wait until an installation may call: its pause is over, and its hour has calls left. A stop
 * ends the wait; the caller looks again before it calls.
 */
async function mayCall(runner: Runner, lane: Lane) {
  const { limits } = runner;
  while (!runner.stopped) {
    const at = Date.now();
    if (lane.pausedUntil > at) {
      await sleep(runner, lane.pausedUntil - at);
      continue;
    }
    hourOf(runner, lane, at);
    if (lane.calls < limits.hourly) return;
    // The hour's calls are spent: the reading waits for the hour to pass. It does not fail.
    await sleep(runner, lane.hour + limits.hourMs - at);
  }
}

/** A repository's starting point, as kept. */
export interface StartingPoint {
  /** GitHub's own number for the repository: what the reading is filed under. */
  repoId: string;
  /** The repository's key: `github.com/acme/api`. */
  repo: string;
  /** `reading`: under way, or waiting its turn. `done`: read. `failed`: gave up, `failed` says why. */
  state: 'reading' | 'done' | 'failed';
  /** When the last reading began, and when it finished. */
  started: number;
  finished: number | null;
  /** Why the last reading did not finish, in plain words. */
  failed: string | null;
  /** How many pull requests the last finished reading kept. */
  pulls: number;
}
const toStart = (row: Row): StartingPoint => ({
  repoId: String(row.repo_id),
  repo: String(row.repo),
  state: row.failed != null ? 'failed' : row.finished != null ? 'done' : 'reading',
  started: Number(row.started),
  finished: row.finished == null ? null : Number(row.finished),
  failed: row.failed == null ? null : String(row.failed),
  pulls: Number(row.pulls),
});
/** The starting point filed under one of GitHub's numbers, or null when none was begun. */
function startOf(db: Db, repoId: string): StartingPoint | null {
  const row = db.prepare('SELECT * FROM github_starts WHERE repo_id = ?').get(repoId) as
    | Row
    | undefined;
  return row ? toStart(row) : null;
}
/** The connections a key counts through for one team (or for any), that work now. */
const liveThrough = (db: Db, key: string, team?: string) =>
  countedThrough(db, key).filter(
    (through) => through.live && (team === undefined || through.team === team),
  );
/**
 * The starting point of one repository (by a project's key) for a team, or null when none was
 * begun. A team reads only the repository its own list holds under that name.
 */
export function startingPointOf(
  ctx: Pick<Ctx, 'db'>,
  repo: string,
  ask: PullAsk,
): StartingPoint | null {
  const key = plainKey(repo);
  return (
    teamRepos(ctx.db, ask.team)
      .filter((one) => one.repo === key)
      .map((one) => startOf(ctx.db, one.repoId))
      .find((start) => start?.repo === key) ?? null
  );
}
/**
 * The starting points of the repositories a team counts, for its page. `user`: only for the
 * projects that person is a member of.
 */
export function teamStartingPoints(
  ctx: Pick<Ctx, 'db'>,
  team: string,
  options: { user?: string } = {},
): StartingPoint[] {
  return teamRepos(ctx.db, team, options.user)
    .map((one) => ({ one, start: startOf(ctx.db, one.repoId) }))
    .filter(({ one, start }) => start?.repo === one.repo)
    .map(({ start }) => start!);
}
/** How many starting points are read, under way and failed, and the newest failure's reason. */
export function startingPointCounts(ctx: Pick<Ctx, 'db'>) {
  const row = ctx.db
    .prepare(
      `SELECT COALESCE(SUM(failed IS NULL AND finished IS NOT NULL), 0) AS done,
         COALESCE(SUM(failed IS NULL AND finished IS NULL), 0) AS reading,
         COALESCE(SUM(failed IS NOT NULL), 0) AS failed FROM github_starts`,
    )
    .get() as Row;
  const last = ctx.db
    .prepare('SELECT failed FROM github_starts WHERE failed IS NOT NULL ORDER BY started DESC')
    .get() as Row | undefined;
  return {
    done: Number(row.done),
    reading: Number(row.reading),
    failed: Number(row.failed),
    reason: last ? String(last.failed) : null,
  };
}

/**
 * Begin (or begin again) one repository's reading, after the request that asked for it. False
 * when this server has no App, is closing, no working connection counts the repository, it is
 * already waiting or being read (it never runs twice at once), or its last reading began less
 * than 24 hours ago. A reading the server was stopped in is that same reading: it goes on.
 */
function begin(ctx: StartCtx, { repoId, repo }: Filed): boolean {
  const runner = runnerOf(ctx);
  const { db } = ctx;
  if (!ctx.githubApp || runner.stopped || runner.queued.has(repoId)) return false;
  const through = liveThrough(db, repo).find((one) => one.repoId === repoId);
  if (!through) return false;
  const at = now();
  // The time of a repository's last start is kept by its number alone, for 24 hours: longer
  // than its rows when its project is deleted, so making the project again reads nothing anew.
  forgetOldReadings(ctx);
  const interrupted = startOf(db, repoId)?.state === 'reading';
  if (!interrupted && db.prepare('SELECT 1 FROM github_readings WHERE repo_id = ?').get(repoId))
    return false;
  transaction(db, () => {
    db.prepare(
      `INSERT INTO github_starts(repo_id, repo, started) VALUES (?, ?, ?)
       ON CONFLICT(repo_id) DO UPDATE
       SET repo = excluded.repo, started = excluded.started, finished = NULL, failed = NULL`,
    ).run(repoId, repo, at);
    db.prepare(
      `INSERT INTO github_readings(repo_id, started) VALUES (?, ?)
       ON CONFLICT(repo_id) DO UPDATE SET started = excluded.started`,
    ).run(repoId, at);
  });
  enqueue(ctx, runner, through.installation, repoId);
  return true;
}
/**
 * The times of last starts that are 24 hours old go: a number of GitHub's and a time, kept that
 * long so a repository is not read again and again. Looked for at each start of a reading, with
 * each delivery from GitHub, and once an hour (github-sweep.ts).
 */
export function forgetOldReadings(ctx: Pick<Ctx, 'db'>) {
  ctx.db
    .prepare('DELETE FROM github_readings WHERE started <= ?')
    .run(now() - runnerOf(ctx).limits.againMs);
}
/** Put a reading in its installation's line, and see to it that the line moves. */
function enqueue(ctx: StartCtx, runner: Runner, installation: string, repoId: string) {
  runner.queued.set(repoId, installation);
  laneOf(runner, installation).waiting.push(repoId);
  setImmediate(() => pump(ctx, runner, installation));
}
/** One installation reads one repository at a time. */
function pump(ctx: StartCtx, runner: Runner, installation: string) {
  const lane = laneOf(runner, installation);
  if (runner.stopped || lane.running !== null) return settle(runner);
  const repoId = lane.waiting.shift();
  if (repoId === undefined) return settle(runner);
  lane.running = repoId;
  void read(ctx, runner, installation, repoId)
    // A reading keeps its own failures; whatever is left here has nowhere to go.
    .catch(() => false)
    .then((moved) => {
      lane.running = null;
      // A reading that moved to another installation's line is still under way there.
      if (moved !== true) runner.queued.delete(repoId);
      pump(ctx, runner, installation);
    });
}
/**
 * Begin the reading for a repository that counts and has no starting point yet: the door for an
 * event that arrives for one. False when there is nothing to begin.
 */
export function ensureStartingPoint(ctx: StartCtx, filed: Filed): boolean {
  if (!ctx.githubApp || !repositoryOf(ctx.githubApp, filed.repo) || startOf(ctx.db, filed.repoId))
    return false;
  return (
    liveThrough(ctx.db, filed.repo).some((through) => through.repoId === filed.repoId) &&
    begin(ctx, filed)
  );
}
/**
 * Begin the reading for each repository of a team that counts and has no starting point yet.
 * Called where a repository can begin to count: a team connects GitHub or reads a list again, and
 * a project gets its team or its key (`project`: only that one). A reading the server was stopped
 * in begins again. With `again`, so does one that failed. Returns the keys it began.
 */
export function startingPoints(
  ctx: StartCtx,
  team: string,
  options: { project?: string; again?: boolean } = {},
): string[] {
  const app = ctx.githubApp;
  if (!app) return [];
  const projects = ctx.db
    .prepare(
      `SELECT remote FROM projects WHERE team = ?1 AND merged_into IS NULL
       AND (?2 IS NULL OR id = ?2)`,
    )
    .all(team, options.project ?? null) as Row[];
  const began: string[] = [];
  for (const repo of new Set(projects.map((project) => plainKey(String(project.remote))))) {
    if (!repositoryOf(app, repo)) continue;
    for (const repoId of new Set(liveThrough(ctx.db, repo, team).map((one) => one.repoId))) {
      const have = startOf(ctx.db, repoId);
      if (have?.state === 'done' || (have?.state === 'failed' && !options.again)) continue;
      if (begin(ctx, { repoId, repo })) began.push(repo);
    }
  }
  return began;
}
/**
 * Read one repository's starting point again, for a team that counts it: what the team's page
 * offers its owner after a failure. The caller has checked who asks. False when it does not
 * count for that team now, or is being read already.
 */
export function startingPointAgain(ctx: StartCtx, team: string, repo: string): boolean {
  const key = plainKey(repo);
  if (!ctx.githubApp || !repositoryOf(ctx.githubApp, key)) return false;
  let began = false;
  for (const repoId of new Set(liveThrough(ctx.db, key, team).map((one) => one.repoId)))
    began = begin(ctx, { repoId, repo: key }) || began;
  return began;
}
/** At start: a reading the last run of the server was stopped in begins again. */
export function resumeStartingPoints(ctx: StartCtx) {
  if (!ctx.githubApp) return;
  const runner = runnerOf(ctx);
  forgetOldReadings(ctx);
  for (const row of ctx.db
    .prepare('SELECT repo_id, repo FROM github_starts WHERE finished IS NULL AND failed IS NULL')
    .all() as Row[]) {
    const filed = { repoId: String(row.repo_id), repo: String(row.repo) };
    if (begin(ctx, filed) || runner.queued.has(filed.repoId)) continue;
    // Nothing can read it now: the row says so, and a later reading can take its place.
    ctx.db
      .prepare('UPDATE github_starts SET failed = ? WHERE repo_id = ?')
      .run(UNCOVERED, filed.repoId);
    say(`Reading a repository’s starting point from GitHub did not finish. ${UNCOVERED}`);
  }
}

/** The reading was stopped: the server is closing, or its row went or was begun again. */
class Stopped extends Error {}
/** The reading gave up, with the reason to keep. */
class GaveUp extends Error {}
const say = (text: string) => void process.stderr.write(`mypi server: ${text}\n`);
const SLOW = 'GitHub kept refusing, or asking to slow down. Try again later.';
const UNCOVERED = 'No working GitHub connection covers this repository now.';

/** GitHub shows another repository under the name that was asked: its number. */
class Moved extends Error {
  constructor(readonly now: string) {
    super('moved');
  }
}
const MOVED =
  'That name now belongs to another repository on GitHub. A team owner can read the list again in Settings.';

/**
 * Read one repository's last 30 days, as one installation. Never throws for a reason of GitHub's:
 * it keeps the reason. True when the reading moved to another installation's line.
 */
async function read(
  ctx: StartCtx,
  runner: Runner,
  installation: string,
  repoId: string,
): Promise<boolean> {
  const { db } = ctx;
  const { limits } = runner;
  const lane = laneOf(runner, installation);
  const row = () =>
    db.prepare('SELECT repo, started FROM github_starts WHERE repo_id = ?').get(repoId) as
      | Row
      | undefined;
  const first = row();
  const mine = first?.started;
  const key = first ? String(first.repo) : '';
  /** Still this reading's turn: the server is open, and the row is the one it began with. */
  const alive = () => !runner.stopped && mine !== undefined && row()?.started === mine;
  const giveUp = (reason: string) => {
    if (!alive()) return;
    db.prepare('UPDATE github_starts SET failed = ? WHERE repo_id = ?').run(reason, repoId);
    // The reason is one of this server's own sentences. The repository is not named in the log.
    say(`Reading a repository’s starting point from GitHub did not finish. ${reason}`);
  };
  // Read through a connection that works, and whose list holds this very repository.
  const counted = liveThrough(db, key).filter((one) => one.repoId === repoId);
  const name = nameOf(key);
  if (!alive()) return false;
  if (!counted.length || !name) {
    giveUp(UNCOVERED);
    return false;
  }
  // The connection it waited for went while it waited: another one that counts it reads it.
  if (!counted.some((one) => one.installation === installation)) {
    enqueue(ctx, runner, counted[0]!.installation, repoId);
    return true;
  }
  const [owner = '', repo = ''] = name.split('/');
  let calls = 0;
  /**
   * One call as the installation. It waits for the installation's pause and its hour's budget,
   * then for its turn among the installations. When GitHub refuses or asks to slow down, the
   * installation pauses, and the call is made again after that.
   */
  const call = async (what: GithubCall, request: Omit<GithubRequest, 'installation'>) => {
    if (calls++ && limits.gapMs) await sleep(runner, limits.gapMs);
    for (;;) {
      await mayCall(runner, lane);
      if (!alive()) throw new Stopped();
      await turn(runner);
      try {
        if (!alive()) throw new Stopped();
        lane.calls++;
        const { data } = await githubFor(ctx, installation, what, request);
        lane.refusals = 0;
        return data;
      } catch (error) {
        if (runner.stopped) throw new Stopped();
        const slow = error instanceof GithubError && [403, 429].includes(error.status);
        if (!slow) throw error;
        // The pause belongs to the installation: its next reading waits it out too.
        lane.refusals++;
        const longer = WAITS[Math.min(lane.refusals, WAITS.length) - 1]!;
        lane.pausedUntil = Date.now() + limits.pauseMs * longer;
        if (lane.refusals > limits.pauses) throw new GaveUp(SLOW);
      } finally {
        turnOver(runner);
      }
    }
  };
  try {
    // Newest first, until one is older than the days read, or the most kept is reached.
    const cutoff = Number(mine) - limits.days * DAY;
    const found: PullSeen[] = [];
    pages: for (let page = 1; page <= Math.ceil(limits.most / PAGE); page++) {
      const list = await call('pulls', {
        params: { owner, repo },
        query: { state: 'all', sort: 'created', direction: 'desc', per_page: PAGE, page },
      });
      const entries: unknown[] = Array.isArray(list) ? list : [];
      for (const entry of entries) {
        // Each entry says which repository it belongs to. Another number than the list's: the
        // name passed to another repository, which nobody showed this team. Nothing is kept.
        const base = baseRepoId(entry);
        if (base !== repoId) {
          if (base) throw new Moved(base);
          continue;
        }
        const pull = readPull(entry);
        if (!pull) continue;
        if (pull.opened < cutoff || found.length >= limits.most) break pages;
        found.push(pull);
      }
      if (entries.length < PAGE) break;
    }
    let kept = 0;
    for (const pull of found) {
      // Reviews come oldest first: the first approval is on the first page that holds one.
      let approved: number | null = null;
      for (let page = 1; page <= REVIEW_PAGES && approved === null; page++) {
        const list = await call('pullReviews', {
          params: { owner, repo, number: pull.number },
          query: { per_page: PAGE, page },
        });
        const entries: unknown[] = Array.isArray(list) ? list : [];
        for (const entry of entries) {
          const at = readApproval(entry);
          if (at !== null && (approved === null || at < approved)) approved = at;
        }
        if (entries.length < PAGE) break;
      }
      if (!alive()) return false;
      transaction(db, () => {
        keptUnder(db, repoId, key);
        savePull(db, { repoId, repo: key }, pull, { before: true });
        if (approved !== null) saveApproval(db, repoId, pull.number, approved);
      });
      kept++;
    }
    if (alive())
      db.prepare('UPDATE github_starts SET finished = ?, pulls = ? WHERE repo_id = ?').run(
        now(),
        kept,
        repoId,
      );
  } catch (error) {
    if (error instanceof Stopped || runner.stopped) return false;
    if (error instanceof Moved) {
      // The reason is kept and logged first: the stale row's going may take this row with it.
      giveUp(MOVED);
      if (ctx.githubApp) countedAs(db, ctx.githubApp, installation, name, error.now);
      return false;
    }
    // GitHub does not know the repository under this installation any more: it left, so it
    // goes from the lists, and what was kept of it goes when no team counts it.
    if (error instanceof GithubError && error.call === 'pulls' && error.status === 404) {
      if (alive()) repositoryGone(ctx, installation, name);
      // Still kept, because another connection counts it: that one can read it later.
      giveUp('GitHub no longer shows this repository to the App through that connection.');
      return false;
    }
    // Only words this server wrote: an unknown failure's own words are not kept or logged.
    giveUp(
      error instanceof GaveUp || error instanceof GithubError
        ? error.message
        : 'Something went wrong while reading from GitHub. Try again.',
    );
  }
  return false;
}
