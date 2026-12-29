// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { expect, it } from 'vitest';
import type { Goal } from '@mypi/protocol';
import {
  measureResults,
  waitingOf,
  WEEK,
  type CardFact,
  type Facts,
  type PullFact,
  type RunFact,
} from '../../packages/platform/src/results-measure.js';

// Made-up lives of a team (0.37), counted twice. First a life is written down as it was: this work, these commits, this check
// on that commit, merged or not, taken back or not. What it comes to is read off that, in the plainest way. Then the same life
// is told in the rows a server would have of it, in any order, and the counting has to find the same.
const MONDAY = Date.UTC(2026, 10, 2);
const DAY = 86_400_000;
const NOW = MONDAY + 3 * DAY;
const PROJECTS = ['api', 'web', 'ops'].map((name, i) => ({
  id: `p_${name}`,
  name,
  repo: `github.com/acme/${name}`,
  repoId: String(100 + i),
  counted: 0,
}));

/** Chance that comes again: the same number begins the same life. */
function chances(seed: number) {
  let a = seed * 2_654_435_761;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  const upTo = (n: number) => Math.floor(next() * n);
  return { next, upTo, often: (share: number) => next() < share };
}

/** One piece of work as it was. Commits are counted from 0; a check says on which one it ran. */
interface Life {
  n: number;
  place: (typeof PROJECTS)[number];
  commits: number;
  goal: { passedOn: number | null; failed: boolean; aside: boolean } | null;
  run: { confirmedOn: number | null } | null;
  card: { on: number; status: 'complete' | 'partial' } | null;
  /** It has a pull request, with this number. */
  pull: number | null;
  end: 'merged' | 'said' | 'open' | 'closed';
  at: number;
  /** Taken back, and that taken back again, and so on: so many times. */
  turns: number;
}
const sha = (n: number, commit: number) =>
  ((n + 1) * 1000 + commit).toString(16).padStart(6, '0').repeat(7).slice(0, 40);

function lives(seed: number): Life[] {
  const { upTo, often } = chances(seed);
  const last = new Map<string, number>();
  return Array.from({ length: 25 }, (_, n): Life => {
    const place = PROJECTS[upTo(PROJECTS.length)]!;
    const commits = 1 + upTo(3);
    const goal = often(0.5)
      ? { passedOn: often(0.7) ? upTo(commits) : null, failed: often(0.5), aside: often(0.1) }
      : null;
    const pulled = !goal || often(0.8);
    const end = !pulled
      ? often(0.6)
        ? 'said'
        : 'open'
      : often(0.6)
        ? 'merged'
        : goal && often(0.3)
          ? 'said'
          : often(0.5)
            ? 'open'
            : 'closed';
    const turns = end === 'merged' && often(0.2) ? 1 + upTo(3) : 0;
    let pull: number | null = null;
    if (pulled) {
      pull = (last.get(place.id) ?? 0) + 1;
      last.set(place.id, pull + turns);
    }
    return {
      n,
      place,
      commits,
      goal,
      run: often(0.3) ? { confirmedOn: often(0.7) ? upTo(commits) : null } : null,
      card:
        pulled && often(0.5)
          ? { on: upTo(commits), status: often(0.8) ? 'complete' : 'partial' }
          : null,
      pull,
      end,
      at: NOW - upTo(80 * 24) * 3_600_000,
      turns,
    };
  });
}

/** What a life comes to: read off it, without any row. */
function finishedOf(life: Life): { state: string; out: boolean } | null {
  const own = life.goal && !life.goal.aside ? life.goal : null;
  if (life.end !== 'merged' && !(life.end === 'said' && own)) return null;
  const newest = life.commits - 1;
  const on = [
    // A pass on the commit that was merged counts, also of a goal that somebody set aside.
    ...(life.goal && life.goal.passedOn !== null && (own || life.goal.passedOn === life.commits - 1)
      ? [life.goal.passedOn]
      : []),
    ...(life.run && life.run.confirmedOn !== null ? [life.run.confirmedOn] : []),
    ...(life.card?.status === 'complete' ? [life.card.on] : []),
  ];
  const partly = on.length > 0 || life.card?.status === 'partial';
  // Without a pull request nothing says what came after a check, so any that passed counts.
  const passed = on.includes(newest) || (life.pull === null && on.length > 0);
  // The goal's own check failed last: then nothing makes it a checked one.
  const failed = own !== null && own.passedOn === null && own.failed;
  if (failed) return { state: passed ? 'partly' : 'none', out: life.turns % 2 === 1 };
  const checked = passed;
  return {
    state: checked ? 'checked' : partly ? 'partly' : 'none',
    out: life.turns % 2 === 1,
  };
}

/** The rows a server has of these lives, in an order of their own. */
function told(all: Life[], seed: number): Facts {
  const { next } = chances(seed + 999);
  const mixed = <T>(some: T[]): T[] =>
    some
      .map((one) => [next(), one] as const)
      .sort((a, b) => a[0] - b[0])
      .map(([, one]) => one);
  const pulls: PullFact[] = [];
  const cards: CardFact[] = [];
  const goals: Goal[] = [];
  const runs: RunFact[] = [];
  for (const { n, place, commits, goal, run, card, pull, end, at, turns } of all) {
    const head = sha(n, commits - 1);
    const branch = `work-${n}`;
    const { repo, repoId, id: project } = place;
    const row = {
      repoId,
      repo,
      fork: false,
      draft: false,
      opened: at - DAY,
      ready: at - DAY,
      approved: null,
      early: false,
    };
    const over = end === 'merged' || end === 'closed' ? at : null;
    if (pull !== null) {
      pulls.push({
        ...row,
        number: pull,
        branch,
        head,
        merged: end === 'merged' ? at : null,
        closed: over,
      });
      let name = branch;
      for (let i = 1; i <= turns; i++) {
        name = `revert-${pull + i - 1}-${name}`;
        const then = at + i * 1000;
        pulls.push({
          ...row,
          number: pull + i,
          branch: name,
          head: sha(n, 50 + i),
          merged: then,
          closed: then,
        });
      }
      if (card)
        cards.push({
          project,
          repoId,
          number: pull,
          head: sha(n, card.on),
          status: card.status,
          why: card.status === 'partial' ? ['files-uncounted'] : [],
          refuted: false,
          title: null,
        });
    }
    const uid = `u:${n}`;
    if (run)
      runs.push({
        uid,
        project,
        name: `Run ${n}`,
        kind: 'build',
        state: 'done',
        verdict: run.confirmedOn === null ? 'not confirmed' : 'confirmed',
        metric: null,
        direction: null,
        baseline: null,
        best: null,
        branch,
        commit: run.confirmedOn === null ? null : sha(n, run.confirmedOn),
        attempts: 2,
        kept: 1,
        at: at - DAY,
      });
    if (goal) {
      const state = end === 'merged' ? 'merged' : end === 'closed' ? 'closed' : 'open';
      const passed = goal.passedOn;
      goals.push({
        id: `g_${n}`,
        project,
        n,
        text: `Goal ${n}`,
        why: null,
        check: { kind: 'command', command: 'pnpm test' },
        from: 'person',
        author: 'u_ann',
        owner: 'u_ann',
        offered: null,
        taken: at - 3 * DAY,
        run: run ? { uid, ended: true } : null,
        branch,
        passed:
          passed === null ? null : { how: 'session', at: at - 2 * DAY, commit: sha(n, passed) },
        failed: passed === null && goal.failed ? { at: at - 2 * DAY } : null,
        pull:
          pull === null
            ? null
            : {
                number: pull,
                state,
                head,
                headAt: at - DAY,
                was: Array.from({ length: commits - 1 }, (_, i) => sha(n, i)),
              },
        done:
          end === 'merged'
            ? { at, how: 'merged' }
            : end === 'said'
              ? { at, how: 'said', by: 'u_ann' }
              : null,
        aside: goal.aside ? { at, by: 'u_ann' } : null,
        created: at - 4 * DAY,
        updated: at,
        seq: n,
      });
    }
  }
  return {
    projects: PROJECTS.map(({ id, name, repo, counted }) => ({ id, name, repo, counted })),
    pasts: [],
    pulls: mixed(pulls),
    cards: mixed(cards),
    goals: mixed(goals),
    runs: mixed(runs),
  };
}

it('400 made-up lives of a team come to the same, read off the life and counted from its rows', () => {
  const met = new Set<string>();
  for (let seed = 1; seed <= 400; seed++) {
    const all = lives(seed);
    const facts = told(all, seed);
    const seen = measureResults(facts, { weeks: 12, week: MONDAY, now: NOW });
    const line = (project: string, name: string, state: string, out: boolean) =>
      `${project} ${name} ${state}${out ? ' out' : ''}`;
    const wanted = all.flatMap((life) => {
      const came = finishedOf(life);
      if (!came) return [];
      const own = life.goal && !life.goal.aside;
      const name = own ? `Goal ${life.n}` : life.run ? `Run ${life.n}` : `work-${life.n}`;
      met.add(`${life.end} ${came.state}${came.out ? ' out' : ''}`);
      return [line(life.place.id, name, came.state, came.out)];
    });
    const got = seen.finished.map((p) =>
      line(p.project, p.title ?? p.branch!, p.proof.state, p.back !== null),
    );
    expect(got.sort(), `life ${seed}`).toEqual(wanted.sort());

    // Every sum says what its list shows.
    const { sums } = seen;
    const n = (state: string) => seen.finished.filter((p) => p.proof.state === state).length;
    expect(sums).toEqual({
      finished: wanted.length,
      checked: n('checked'),
      partly: n('partly'),
      none: n('none'),
      back: seen.finished.filter((p) => p.back !== null).length,
    });
    const of = (field: 'finished' | 'checked') =>
      seen.projects.reduce((all, p) => all + p.sums[field], 0);
    expect([of('finished'), of('checked')]).toEqual([sums.finished, sums.checked]);
    expect(seen.weeks.reduce((all, w) => all + w.checked + w.other, 0)).toBe(sums.finished);
    expect(seen.weeks.reduce((all, w) => all + w.checked, 0)).toBe(sums.checked);

    // Nothing waits that is finished, and nothing waits twice.
    const waiting = waitingOf(facts, NOW).map((w) => `${w.project} ${w.title ?? w.branch}`);
    expect(new Set(waiting).size, `life ${seed}`).toBe(waiting.length);
    const done = new Set(seen.finished.map((p) => `${p.project} ${p.title ?? p.branch}`));
    expect(
      waiting.filter((one) => done.has(one)),
      `life ${seed}`,
    ).toEqual([]);

    // The last week and the one before are the same lines of the longer list.
    const last = measureResults(facts, { weeks: 1, week: MONDAY, now: NOW });
    expect(last.finished).toEqual(
      seen.finished.filter((p) => p.at >= MONDAY - WEEK && p.at < MONDAY),
    );
    expect(last.sums.finished).toBe(seen.weeks.at(-2)!.checked + seen.weeks.at(-2)!.other);
  }
  // Each way for work to end came up.
  expect([...met].sort()).toEqual([
    'merged checked',
    'merged checked out',
    'merged none',
    'merged none out',
    'merged partly',
    'merged partly out',
    'said checked',
    'said none',
    'said partly',
  ]);
});
