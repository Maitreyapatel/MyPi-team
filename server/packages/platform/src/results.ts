// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// The Results page of a team (0.37): what was finished and whether it was checked, what got better, what is checked and not
// used yet, how long reviews took, and what was learned. Everything is worked out from what the server keeps anyway, when
// somebody asks: nothing is stored for it, so what was deleted is gone from here too. The counting is in results-measure.ts.
//
// A person sees the projects they are in, and nothing of the others. The answer names nobody: no name, no login, no id beside a
// line. (A run's own id begins with its person's, as in every address of a run: its page needs it.) The sums of what people asked
// each other are not here. They have their own route and their own protection (thread-weeks.ts).
import { keyKind, type CardStatus } from '@mypi/protocol';
import { fail, type Ctx, type Route } from './ctx.js';
import { memberProjects, now, type Db, type Row } from './db.js';
import { measure, type MeasuredPull, type Median } from './evidence-measure.js';
import { countedThrough, plainKey } from './github-installations.js';
import { teamRepos } from './github-pulls.js';
import { teamStartingPoints } from './github-start.js';
import { toGoal } from './goal-store.js';
import { weekOf } from './lib.js';
import {
  measureResults,
  periodOf,
  PERIODS,
  plainBranch,
  RESULT_WEEKS,
  WEEK,
  type CardFact,
  type Facts,
  type Measured,
  type PastFact,
  type Piece,
  type ProjectFact,
  type PullFact,
  type RunFact,
  type Waiting,
  type Weeks,
} from './results-measure.js';
import { requireTeam } from './team-routes.js';

const DAY = 86_400_000;
/** The most lines of one list in an answer. The sums count everything. */
const LINES = 200;
const RULES = 5;

type Pull = { number: number; url: string | null } | null;
type Shown<T> = Omit<T, 'pull'> & { pull: Pull };
/** `GET /app/api/teams/:team/results`. */
export interface TeamResults extends Omit<Measured, 'better' | 'waiting' | 'finished' | 'earlier'> {
  /** The team's projects that this person is in: all that these numbers are about. */
  places: { id: string; name: string }[];
  /** The one that was asked for, or null for all of them. */
  project: string | null;
  /** Whether the team connected GitHub: without it no pull request is known. */
  github: boolean;
  /**
   * What is not known here: projects with a git address whose pull requests the server does not hear of, and those it began to
   * hear of within the weeks that the bars show.
   */
  unseen: string[];
  began: { project: string; at: number }[];
  /** How many lines each list has in all: an answer holds the first 200. */
  lines: Record<'better' | 'waiting' | 'without' | 'looked', number>;
  better: Shown<Piece>[];
  waiting: Shown<Waiting>[];
  finished: Shown<Piece>[];
  earlier: { project: string; pull: Pull; by: Pull; at: number }[];
  /** Pull requests opened in this time: how long to the first approval, and the same in the 30 days before MyPi. */
  review: {
    opened: number;
    approved: number;
    all: Median;
    withCard: Median;
    withoutCard: Median;
    before: Median | null;
    /** Repositories whose 30 days before MyPi could not be read. */
    unread: number;
  };
  /** Team rules made in this time, the newest few by their words, and how often a reviewer said one again. */
  rules: { made: number; again: number; newest: { project: string; uid: string; text: string }[] };
}

const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);
const figure = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;
const count = (value: unknown) => Math.max(0, Math.floor(figure(value) ?? 0));

/** The team's projects that this person is in, and since when the server hears of each one's pull requests. */
function projectsOf(ctx: Ctx, team: string, user: string) {
  const starts = teamStartingPoints(ctx, team, { user });
  const counted = new Map<string, number>();
  for (const { repo } of teamRepos(ctx.db, team, user)) {
    // Only through a connection that works now: a paused one tells nothing new.
    if (!countedThrough(ctx.db, repo).some((one) => one.team === team && one.live)) continue;
    const began = starts.filter((start) => start.repo === repo).map((start) => start.started);
    counted.set(repo, Math.max(0, ...began));
  }
  const rows = ctx.db
    .prepare(
      `SELECT p.id, p.name, p.remote FROM projects p JOIN json_each(?) mine ON mine.value = p.id
       WHERE p.team = ? AND p.merged_into IS NULL AND p.remote NOT LIKE 'handbook:%' AND p.remote != 'me:'
       ORDER BY p.name COLLATE NOCASE, p.id`,
    )
    .all(JSON.stringify(memberProjects(ctx.db, user)), team) as Row[];
  const places = rows.map((row): ProjectFact & { address: boolean } => {
    const repo = plainKey(String(row.remote));
    return {
      id: String(row.id),
      name: String(row.name),
      repo,
      counted: counted.get(repo) ?? null,
      address: keyKind(String(row.remote)) === 'address',
    };
  });
  return { places, starts };
}
/** The pull requests of these weeks, and those that are open still. */
function pullsOf(
  ctx: Ctx,
  team: string,
  user: string,
  since: number,
  starts: ReturnType<typeof teamStartingPoints>,
): PullFact[] {
  const start = new Map(starts.map((one) => [one.repoId, one.started]));
  // What takes back an older one may come in this time, and what it took back is then looked up by its number.
  const rows = teamRepos(ctx.db, team, user).flatMap(
    ({ repoId, repo }) =>
      ctx.db
        .prepare(
          `SELECT * FROM github_pulls WHERE repo_id = ? AND repo = ?
             AND (opened >= ? OR merged >= ? OR closed IS NULL) ORDER BY number`,
        )
        .all(repoId, repo, since, since) as Row[],
  );
  return rows.map((row): PullFact => {
    const time = (name: string) => (row[name] == null ? null : Number(row[name]));
    const merged = time('merged');
    const from = start.get(String(row.repo_id));
    return {
      repoId: String(row.repo_id),
      repo: String(row.repo),
      number: Number(row.number),
      branch: String(row.branch),
      fork: !!row.fork,
      draft: !!row.draft,
      opened: Number(row.opened),
      ready: time('ready'),
      approved: time('approved'),
      merged,
      closed: time('closed'),
      head: String(row.head),
      early: merged !== null && (from === undefined ? !!row.before : merged < from),
    };
  });
}
/** The evidence cards that stand on pull requests of these projects, and when the first of each was posted. */
function cardsOf(db: Db, projects: string) {
  const rows = db
    .prepare(
      `SELECT c.project, c.repo_id, c.number, c.head, c.status, c.why, c.created,
         json_extract(c.evidence, '$.source') AS source, json_extract(c.evidence, '$.goal') AS goal,
         json_extract(c.evidence, '$.repeats') AS repeats
       FROM github_cards c JOIN json_each(?) mine ON mine.value = c.project
       WHERE c.number IS NOT NULL AND c.comment IS NOT NULL ORDER BY c.changed, c.id`,
    )
    .all(projects) as Row[];
  const posted = new Map<string, number>();
  const cards = rows.map((row): CardFact => {
    const key = `${String(row.repo_id)}#${Number(row.number)}`;
    posted.set(key, Math.min(posted.get(key) ?? Infinity, Number(row.created)));
    const list = (value: unknown): unknown[] => {
      const some: unknown = value == null ? [] : JSON.parse(String(value));
      return Array.isArray(some) ? some : [];
    };
    return {
      project: String(row.project),
      repoId: String(row.repo_id),
      number: Number(row.number),
      head: text(row.head),
      status: text(row.status) as CardStatus | null,
      why: list(row.why).map(String),
      refuted: list(row.repeats).some((one) =>
        ['failed', 'worse', 'not confirmed'].includes(String((one as Row | null)?.verdict)),
      ),
      title: row.source === 'run' ? text(row.goal) : null,
    };
  });
  return { cards, posted };
}
function runsOf(db: Db, projects: string, since: number): RunFact[] {
  const get = (path: string) => `json_extract(r.data, '$.${path}')`;
  return (
    db
      .prepare(
        `SELECT r.uid, r.project, r.created, ${get('name')} AS name, ${get('kind')} AS kind, ${get('state')} AS state,
           ${get('verdict')} AS verdict, ${get('metric')} AS metric, ${get('direction')} AS direction,
           ${get('baseline')} AS baseline, ${get('best')} AS best, ${get('branch')} AS branch,
           ${get('evidence.covers.commit')} AS "commit", ${get('evidence.attempts')} AS attempts,
           ${get('evidence.kept')} AS kept, ${get('experiments')} AS experiments,
           CASE json_type(r.data, '$.kept') WHEN 'array' THEN json_array_length(r.data, '$.kept')
             ELSE ${get('kept')} END AS listed
         FROM records r JOIN json_each(?) mine ON mine.value = r.project
         WHERE r.kind = 'run' AND r.deleted = 0 AND r.updated >= ?`,
      )
      .all(projects, since) as Row[]
  ).map((row) => ({
    uid: String(row.uid),
    project: String(row.project),
    name: text(row.name),
    kind: text(row.kind) ?? 'optimize',
    state: text(row.state),
    verdict: text(row.verdict),
    metric: text(row.metric),
    direction: text(row.direction),
    baseline: figure(row.baseline),
    best: figure(row.best),
    branch: text(row.branch),
    commit: text(row.commit),
    // From before a run sent its evidence there is only how many experiments it made.
    attempts: count(row.attempts ?? row.experiments),
    kept: count(row.kept ?? row.listed),
    at: Number(row.created),
  }));
}
/** Pull requests that goals had before they were opened again: "again" takes them off the goal, and its history has them. */
const pastsOf = (db: Db, projects: string): PastFact[] =>
  (
    db
      .prepare(
        `SELECT DISTINCT e.goal, json_extract(e.detail, '$.pull') AS pull
         FROM goal_events e JOIN goals g ON g.id = e.goal JOIN json_each(?) mine ON mine.value = g.project
         WHERE e.what IN ('opened', 'merged') AND e.detail IS NOT NULL
           AND EXISTS (SELECT 1 FROM goal_events a WHERE a.goal = e.goal AND a.what = 'again' AND a.id > e.id)`,
      )
      .all(projects) as Row[]
  ).flatMap((row) =>
    row.pull == null ? [] : [{ goal: String(row.goal), pull: Number(row.pull) }],
  );
/**
 * Words that name somebody: who is in this team, a guest of these projects, and who left and did anything here. No branch
 * shows them.
 */
function namesOf(db: Db, team: string, projects: string): Set<string> {
  const rows = db
    .prepare(
      `SELECT u.name, u.email, i.login FROM users u LEFT JOIN identities i ON i.user = u.id
       WHERE u.id IN (SELECT user FROM team_members WHERE team = ?1
         UNION SELECT m.user FROM members m JOIN json_each(?2) mine ON mine.value = m.project
         UNION SELECT r.author FROM records r JOIN json_each(?2) mine ON mine.value = r.project
         UNION SELECT g.author FROM goals g JOIN json_each(?2) mine ON mine.value = g.project
         UNION SELECT c.author FROM github_cards c JOIN json_each(?2) mine ON mine.value = c.project
         UNION SELECT a.actor FROM audit a JOIN json_each(?2) mine ON mine.value = a.project)`,
    )
    .all(team, projects) as Row[];
  return new Set(
    rows
      .flatMap(({ name, email, login }) => [
        login,
        name,
        String(email ?? '').split('@')[0],
        ...String(name ?? '').split(/\s+/),
      ])
      .flatMap((word) => (word ? [String(word).toLowerCase()] : []))
      .filter((word) => word.length > 1),
  );
}
function rulesOf(db: Db, projects: string, from: number, to: number): TeamResults['rules'] {
  const made = db
    .prepare(
      `SELECT r.uid, r.project, json_extract(r.data, '$.text') AS text, json_extract(r.data, '$.status') AS status
       FROM records r JOIN json_each(?) mine ON mine.value = r.project
       WHERE r.kind = 'note' AND r.deleted = 0 AND json_extract(r.data, '$.type') = 'convention'
         AND coalesce(json_extract(r.data, '$.held'), 0) = 0
         AND r.created >= ? AND r.created < ? ORDER BY r.created DESC`,
    )
    .all(projects, from, to) as Row[];
  const again = db
    .prepare(
      `SELECT COUNT(*) AS n FROM github_said_again s JOIN json_each(?) mine ON mine.value = s.project
       WHERE s.at >= ? AND s.at < ?`,
    )
    .get(projects, from, to) as Row;
  return {
    made: made.length,
    again: Number(again.n),
    newest: made
      .filter((row) => row.status !== 'retired' && row.status !== 'superseded' && text(row.text))
      .slice(0, RULES)
      .map((row) => ({
        project: String(row.project),
        uid: String(row.uid),
        text: String(row.text).split('\n')[0]!,
      })),
  };
}

/** A team's results for one person, over the last week that is over, or the last 4 or 12. */
export function teamResults(
  ctx: Ctx,
  team: string,
  user: string,
  ask: { weeks: Weeks; project?: string },
  at = now(),
): TeamResults {
  const { db } = ctx;
  const { places, starts } = projectsOf(ctx, team, user);
  if (ask.project !== undefined && !places.some(({ id }) => id === ask.project))
    fail(404, 'No such project in this team, or you are not a member.');
  const all = JSON.stringify(places.map(({ id }) => id));
  const week = weekOf(at);
  const since = week - RESULT_WEEKS * WEEK;
  const pulls = pullsOf(ctx, team, user, since, starts);
  const { cards, posted } = cardsOf(db, all);
  const goals = (
    db
      .prepare(
        `SELECT g.* FROM goals g JOIN json_each(?) mine ON mine.value = g.project WHERE g.updated >= ?`,
      )
      .all(all, since) as Row[]
  ).map(toGoal);
  const facts: Facts = {
    projects: places,
    pulls,
    cards,
    goals,
    runs: runsOf(db, all, since),
    pasts: pastsOf(db, all),
  };
  const measured = measureResults(facts, { ...ask, week, now: at });
  const { from } = measured.period;
  // Up to the end of the week under way, as the counting has it (`periodOf`).
  const { to } = periodOf(ask.weeks, week);

  // Looked up only when a branch has to stand for a title.
  let known: Set<string> | null = null;
  const names = () => (known ??= namesOf(db, team, all));
  const pull = (one: { repo: string; number: number } | null): Pull =>
    one && {
      number: one.number,
      url: /^github\.com\/[^/]+\/[^/]+$/.test(one.repo)
        ? `https://${one.repo}/pull/${one.number}`
        : null,
    };
  const shown = <T extends Piece | Waiting>(one: T) =>
    ({
      ...one,
      pull: pull(one.pull),
      branch: one.title === null && one.branch ? plainBranch(one.branch, names()) || null : null,
    }) as Shown<T>;

  // Reviews are counted by repository, and a project can be asked for alone: then only its repository counts.
  const repos = new Set(
    places.filter(({ id }) => ask.project === undefined || id === ask.project).map((p) => p.repo),
  );
  const status = new Map(cards.map((card) => [`${card.repoId}#${card.number}`, card.status]));
  const measuredPull = (one: PullFact): MeasuredPull => {
    const key = `${one.repoId}#${one.number}`;
    const card = status.has(key) ? (status.get(key) ?? 'none') : null;
    return { ...one, card, cardAt: posted.get(key) ?? null };
  };
  const begun = new Map(starts.map((start) => [start.repoId, start.started]));
  const review = measure(
    pulls
      .filter((one) => repos.has(one.repo) && one.opened >= (begun.get(one.repoId) ?? 0))
      .map(measuredPull),
    { from, to },
  );
  const old = starts.filter((start) => start.state === 'done' && repos.has(start.repo));
  const earlier = old.flatMap(
    (start) =>
      db
        .prepare(
          `SELECT opened, ready, approved, closed, draft FROM github_pulls
           WHERE repo_id = ? AND repo = ? AND opened >= ? AND opened < ?`,
        )
        .all(start.repoId, start.repo, start.started - 30 * DAY, start.started) as Row[],
  );
  const asked = places.filter(({ id }) => ask.project === undefined || id === ask.project);
  return {
    places: places.map(({ id, name }) => ({ id, name })),
    project: ask.project ?? null,
    github: !!db.prepare('SELECT 1 FROM team_github WHERE team = ?').get(team),
    unseen: asked.filter((one) => one.address && one.counted === null).map(({ id }) => id),
    began: asked
      .filter((one) => (one.counted ?? 0) > measured.weeks[0]!.from)
      .map(({ id, counted }) => ({ project: id, at: counted! })),
    lines: {
      better: measured.better.length,
      waiting: measured.waiting.length,
      without: measured.without.length,
      looked: measured.looked.length,
    },
    ...measured,
    better: measured.better.slice(0, LINES).map(shown),
    waiting: measured.waiting.slice(0, LINES).map(shown),
    finished: measured.finished.slice(0, LINES).map(shown),
    earlier: measured.earlier.slice(0, LINES).map(({ project, repo, number, by, at }) => ({
      project,
      pull: pull({ repo, number }),
      by: pull({ repo, number: by }),
      at,
    })),
    without: measured.without.slice(0, LINES),
    looked: measured.looked.slice(0, LINES),
    review: {
      unread: starts.filter((one) => one.state === 'failed' && repos.has(one.repo)).length,
      opened: review.opened,
      approved: review.approved,
      all: review.all,
      withCard: review.withCard,
      withoutCard: review.withoutCard,
      before: old.length
        ? measure(
            earlier.map((row) => ({
              opened: Number(row.opened),
              ready: row.ready == null ? null : Number(row.ready),
              approved: row.approved == null ? null : Number(row.approved),
              closed: row.closed == null ? null : Number(row.closed),
              draft: !!row.draft,
              card: null,
              cardAt: null,
            })),
            { from: 0, to: null },
          ).all
        : null,
    },
    rules: rulesOf(
      db,
      ask.project === undefined
        ? JSON.stringify(memberProjects(db, user).filter(inTeam(db, team)))
        : JSON.stringify([ask.project]),
      from,
      to,
    ),
  };
}
/** Projects of this team, its handbook among them: a rule can stand there. */
const inTeam = (db: Db, team: string) => {
  const of = db.prepare('SELECT 1 FROM projects WHERE id = ? AND team = ?');
  return (project: string) => !!of.get(project, team);
};

export const RESULT_ROUTES: Route[] = [
  {
    // `weeks`: 1 (the last one that is over), 4 or 12. `project`: only that one.
    method: 'GET',
    path: 'teams/:team/results',
    auth: 'web',
    scope: 'team',
    run(ctx, call) {
      const me = String(call.user.id);
      const { team } = requireTeam(ctx, call.params.team!, me);
      if (team.personal) return fail(404, 'Results are for a team. This is a private workspace.');
      const asked = Number(call.query.get('weeks') ?? 4) as Weeks;
      if (!PERIODS.includes(asked)) return fail(400, 'Ask for 1, 4 or 12 weeks.');
      const project = call.query.get('project') || undefined;
      return teamResults(ctx, String(team.id), me, {
        weeks: asked,
        ...(project ? { project } : {}),
      });
    },
  },
];
