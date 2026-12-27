// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// The measure of threads (0.35, STEP3 A10), on a team's page: the five weeks before this one. How many
// questions were asked, answered by a MyPi, passed to a person, answered by them and taken back; how
// much work was asked for, started, proposed and merged; and the usual time to a pull request.
//
// Work is counted, people are not (rule 1 of the team plan). A team's sum can still say what one
// person did. Everyone knows their own threads, and what a sum holds beyond those is the others'. If
// only Ben's MyPi is on, "answered by a MyPi" is Ben's number. In a team of three, what is not Ann's
// lies between Ben and Chen, and a sum that is all hers says that they did nothing. So an exact sum
// never leaves this file:
//
// - Only weeks that are over. While a week goes on, somebody could ask a few questions between two
//   looks and see where a sum turns, or watch it turn when two others write to each other.
// - What is shown of a week, and of the five together, is worked out once and kept (`thread_shown`).
//   It never changes: not by looking again, not by deleting threads, not when people come or go.
// - Enough people stand behind what is shown: at least three asked, at least three were asked, and
//   without any one person's own threads at least three of what it counts are left (`mayShow`).
//   So nobody finds a single other person in the rest.
// - A small number by chance is added, then it is rounded to the nearest five (`about`). Chance also
//   makes some sums wait for a few more. Without it, somebody could do the arithmetic even from one
//   look: "it says 10, and 12 are mine, so the others have none". With it, whatever is shown or left
//   out could be read as well with one more of anybody's. So no number has a known end, and none
//   can be worked out: not from one sum, from several, or from two weeks.
// - Left out is left out: nothing says whether it was small, had too few people, or was none.
// - It is one answer for the whole team. Its owner reads no more than a member.
//
// thread-weeks.test.ts takes the place of a teammate who knows all this and tries.
//
// The sums are `thread_weeks`, which names nobody and stays when threads go. Who stands behind one is
// read from the threads that are there when it is worked out (`thread_counts`): with threads deleted
// before that, a sum may be left out, never the other way round.
import { randomInt } from 'node:crypto';
import type { Route } from './ctx.js';
import { now, transaction, type Db, type Row } from './db.js';
import { weekOf } from './lib.js';
import { requireTeam } from './team-routes.js';
import type { Sum } from './thread-store.js';

const WEEK = 7 * 86_400_000;
const HOUR = 3_600_000;
/** How many weeks it covers. This one is not over, so it is none of them. */
export const THREAD_WEEKS = 5;
/** From how many people on a team has a measure, and how many must stand behind each sum. */
export const FEWEST_PEOPLE = 3;
/** How many of what a sum counts must be left without any one person's own threads. */
const LEFT = 3;
/** What a sum is rounded to. */
export const STEP = 5;
/** From how many questions on their share is said. */
export const FOR_SHARE = 10;

/** One of a team's sums: each week's, the last one last, and all of them together. */
export interface SumWeeks {
  /** About how many; null: too few questions, or too few people behind them, to say. */
  weeks: (number | null)[];
  all: number | null;
}
/** `GET /app/api/teams/:team/thread-weeks`, the same for everyone in the team. */
export interface ThreadWeeks {
  /** Each week's Monday at 00:00 UTC: the five before the week under way, the last one last. */
  weeks: number[];
  /** Null in a team of fewer than three people. `merged` is null until the team connects GitHub. */
  sums: (Record<Exclude<Sum, 'merged'>, SumWeeks> & { merged: SumWeeks | null }) | null;
  /** Of ten questions, about how many a MyPi answered and that stood; null: too few to say. */
  ofTen: number | null;
  /** Whole hours from a request to its pull request, on average; null: too few to say. */
  hours: number | null;
}

/** So many of what a sum counts, asked by one person of another. */
export interface Behind {
  asker: string;
  owner: string;
  n: number;
}
/** Whether a sum of these may be shown, with `left` of them left without any one person's own. */
export function mayShow(rows: readonly Behind[], left = LEFT): boolean {
  const askers = new Set(rows.map((row) => row.asker));
  const owners = new Set(rows.map((row) => row.owner));
  const without = (who: string) =>
    rows.reduce((n, row) => (row.asker === who || row.owner === who ? n : n + row.n), 0);
  return (
    askers.size >= FEWEST_PEOPLE &&
    owners.size >= FEWEST_PEOPLE &&
    [...askers, ...owners].every((who) => without(who) >= left)
  );
}
/** A number from 0 up to 1 that nobody can foresee. */
export type Chance = () => number;
const byChance: Chance = () => randomInt(2 ** 40) / 2 ** 40;
/** 0 half of the time, 1 a quarter of it, and so on: any number may come, a large one rarely. */
const steps = (chance: Chance) => Math.floor(Math.log2(1 / Math.max(chance(), 2 ** -40)));
/** How many must be left for a sum to be shown: three, and now and then a few more. */
const waitsFor = (chance: Chance) => LEFT + Math.floor(steps(chance) / 2);
/** A little more or less: mostly by none, one or two. */
const nudge = (chance: Chance) => steps(chance) * (chance() < 0.5 ? 1 : -1);
/** About so many: nudged, then the nearest five, and never none. */
export const about = (n: number, chance: Chance) =>
  Math.max(STEP, Math.round((n + nudge(chance)) / STEP) * STEP);
/** A part next to the whole it is of, as the page may have both: no more than that, or neither. */
const within = (whole: number | null, part: number | null) =>
  whole === null || part === null ? null : Math.min(whole, part);

/** What is known of some weeks that are over. None of it leaves the server. */
export interface Counted {
  /** The exact sums, a row for each week (`thread_weeks`). */
  sums: readonly Row[];
  /** Who stands behind each; and behind the MyPis' answers that were not taken back. */
  behind: readonly (Behind & { sum: Sum })[];
  stood: readonly Behind[];
}
/** What the page says of them. */
export interface Shown {
  sums: Record<Sum, number | null>;
  ofTen: number | null;
  hours: number | null;
}
/** Work out what may be shown, once: called again, it says something else. */
export function measured({ sums, behind, stood }: Counted, chance = byChance): Shown {
  const exact = (column: string) => sums.reduce((n, row) => n + Number(row[column]), 0);
  const sumOf = (sum: Sum) => {
    const rows = behind.filter((row) => row.sum === sum);
    return mayShow(rows, waitsFor(chance)) ? about(exact(sum), chance) : null;
  };
  const asked = sumOf('asked');
  const byMyPi = within(asked, sumOf('by_mypi'));
  const requested = sumOf('requested');
  const started = within(requested, sumOf('started'));
  const proposed = within(started, sumOf('proposed'));
  const questions = exact('asked');
  const tenths =
    asked !== null && questions >= FOR_SHARE && mayShow(stood, waitsFor(chance))
      ? (10 / questions) * (exact('by_mypi') - exact('taken_back') + nudge(chance))
      : null;
  return {
    sums: {
      asked,
      by_mypi: byMyPi,
      passed: within(asked, sumOf('passed')),
      by_person: within(asked, sumOf('by_person')),
      taken_back: within(byMyPi, sumOf('taken_back')),
      requested,
      started,
      proposed,
      merged: within(proposed, sumOf('merged')),
    },
    ofTen: tenths === null ? null : Math.min(10, Math.max(0, Math.round(tenths))),
    hours:
      proposed === null
        ? null
        : Math.max(1, Math.round(exact('proposed_ms') / exact('proposed') / HOUR)),
  };
}

/** What the page says of some weeks in a row that are over: as it was worked out at the first look. */
function shownOf(db: Db, team: string, weeks: readonly number[]): Shown | null {
  const [first, last] = [weeks[0]!, weeks.at(-1)!];
  const there = db
    .prepare('SELECT shown FROM thread_shown WHERE team = ? AND week = ? AND weeks = ?')
    .get(team, last, weeks.length) as Row | undefined;
  if (there) return JSON.parse(String(there.shown)) as Shown;
  const sums = db
    .prepare('SELECT * FROM thread_weeks WHERE team = ? AND week BETWEEN ? AND ?')
    .all(team, first, last) as Row[];
  // Nothing happened in them, and nothing will.
  if (!sums.length) return null;
  // A thread its owner never saw has only its asker behind it.
  const behind = (only = '') =>
    db
      .prepare(
        `SELECT c.sum, t.asker, t.owner, COUNT(*) AS n
         FROM threads t JOIN thread_counts c ON c.thread = t.key
         WHERE t.team = ? AND t.hidden = 0 AND c.week BETWEEN ? AND ? ${only}
         GROUP BY c.sum, t.asker, t.owner`,
      )
      .all(team, first, last) as unknown as Counted['behind'];
  const shown = measured({
    sums,
    behind: behind(),
    // Answers that stood have people of their own behind them: fewer than those that were given.
    stood: behind(
      `AND c.sum = 'by_mypi' AND NOT EXISTS (SELECT 1 FROM thread_counts b
         WHERE b.thread = c.thread AND b.question = c.question AND b.sum = 'taken_back')`,
    ),
  });
  db.prepare('INSERT INTO thread_shown(team, week, weeks, shown) VALUES (?, ?, ?, ?)').run(
    team,
    last,
    weeks.length,
    JSON.stringify(shown),
  );
  return shown;
}
/** A team's measure as anyone in it reads it. */
export function threadWeeks(db: Db, team: string, at = now()): ThreadWeeks {
  const last = weekOf(at) - WEEK;
  const weeks = Array.from(
    { length: THREAD_WEEKS },
    (_, i) => last - (THREAD_WEEKS - 1 - i) * WEEK,
  );
  const { n: people } = db
    .prepare('SELECT COUNT(*) AS n FROM team_members WHERE team = ?')
    .get(team) as { n: number };
  if (people < FEWEST_PEOPLE) return { weeks, sums: null, ofTen: null, hours: null };
  const { each, all } = transaction(db, () => ({
    each: weeks.map((week) => shownOf(db, team, [week])),
    all: shownOf(db, team, weeks),
  }));
  const sumOf = (sum: Sum): SumWeeks => {
    const said = each.map((week) => week?.sums[sum] ?? null);
    const together = all?.sums[sum] ?? null;
    // Each was moved by a chance of its own. All five are never fewer than one of them.
    return { weeks: said, all: together && Math.max(together, ...said.map((n) => n ?? 0)) };
  };
  // Only GitHub's events say what was merged.
  const connected = db.prepare('SELECT 1 FROM team_github WHERE team = ?').get(team);
  return {
    weeks,
    sums: {
      asked: sumOf('asked'),
      by_mypi: sumOf('by_mypi'),
      passed: sumOf('passed'),
      by_person: sumOf('by_person'),
      taken_back: sumOf('taken_back'),
      requested: sumOf('requested'),
      started: sumOf('started'),
      proposed: sumOf('proposed'),
      merged: connected ? sumOf('merged') : null,
    },
    ofTen: all?.ofTen ?? null,
    hours: all?.hours ?? null,
  };
}

export const THREAD_WEEK_ROUTES: Route[] = [
  {
    // For everyone in the team alike: its owner reads no more than a member.
    method: 'GET',
    path: 'teams/:team/thread-weeks',
    auth: 'web',
    scope: 'team',
    run(ctx, call) {
      const { team } = requireTeam(ctx, call.params.team!, String(call.user.id));
      return threadWeeks(ctx.db, String(team.id));
    },
  },
];
