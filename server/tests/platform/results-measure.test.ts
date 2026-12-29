// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { describe, expect, it } from 'vitest';
import type { Goal } from '@mypi/protocol';
import {
  measureResults,
  piecesOf,
  plainBranch,
  waitingOf,
  WEEK,
  type CardFact,
  type Facts,
  type Piece,
  type PullFact,
  type RunFact,
} from '../../packages/platform/src/results-measure.js';

// The counting behind a team's Results page (0.37). A made-up clock: a Wednesday.
const MONDAY = Date.UTC(2026, 10, 2);
const DAY = 86_400_000;
const NOW = MONDAY + 2 * DAY;
const API = 'github.com/acme/api';
const sha = (n: number) => (n * 7919 + 1).toString(16).padStart(40, 'a');
const PROJECTS = [
  { id: 'p_api', name: 'api', repo: API, counted: 0 },
  { id: 'p_web', name: 'web', repo: 'github.com/acme/web', counted: 0 },
];
const goal = (over: Partial<Goal> = {}): Goal => ({
  id: 'g_1',
  project: 'p_api',
  n: 1,
  text: 'Retry failed uploads',
  why: null,
  check: { kind: 'command', command: 'pnpm test uploads' },
  from: 'person',
  author: 'u_ann',
  owner: 'u_ann',
  offered: null,
  taken: NOW - 5 * DAY,
  run: null,
  branch: 'fix/uploads',
  passed: { how: 'session', at: NOW - 3 * DAY, commit: sha(1) },
  failed: null,
  pull: { number: 7, state: 'merged', head: sha(1), headAt: NOW - 3 * DAY },
  done: { at: NOW - DAY, how: 'merged' },
  aside: null,
  created: NOW - 6 * DAY,
  updated: NOW - DAY,
  seq: 1,
  ...over,
});
const pull = (over: Partial<PullFact> = {}): PullFact => ({
  repoId: '11',
  repo: API,
  number: 7,
  branch: 'fix/uploads',
  fork: false,
  draft: false,
  opened: NOW - 4 * DAY,
  ready: NOW - 4 * DAY,
  approved: null,
  merged: NOW - DAY,
  closed: NOW - DAY,
  head: sha(1),
  early: false,
  ...over,
});
const card = (over: Partial<CardFact> = {}): CardFact => ({
  project: 'p_api',
  repoId: '11',
  number: 7,
  head: sha(1),
  status: 'complete',
  why: [],
  refuted: false,
  title: null,
  ...over,
});
const run = (over: Partial<RunFact> = {}): RunFact => ({
  uid: 'u_ann:r1',
  project: 'p_api',
  name: 'Order list',
  kind: 'optimize',
  state: 'done',
  verdict: 'confirmed',
  metric: 'latency (ms)',
  direction: 'minimize',
  baseline: 1240,
  best: 310,
  branch: 'mypi/research/orders',
  commit: sha(1),
  attempts: 14,
  kept: 3,
  at: NOW - 2 * DAY,
  ...over,
});
const facts = (over: Partial<Facts> = {}): Facts => ({
  projects: PROJECTS,
  pulls: [],
  cards: [],
  goals: [],
  runs: [],
  pasts: [],
  ...over,
});
const one = (over: Partial<Facts>): Piece => {
  const pieces = piecesOf(facts(over));
  expect(pieces).toHaveLength(1);
  return pieces[0]!;
};
const OPEN = { merged: null, closed: null } as const;

describe('one piece of work is one line', () => {
  it('a goal, its run, its pull request and the card on that are one', () => {
    expect(
      one({
        goals: [goal({ run: { uid: 'u_ann:r1', ended: true } })],
        runs: [run()],
        pulls: [pull()],
        cards: [card()],
      }),
    ).toEqual({
      at: NOW - DAY,
      project: 'p_api',
      title: 'Retry failed uploads',
      goal: 'g_1',
      run: 'u_ann:r1',
      pull: { repo: API, number: 7 },
      branch: 'fix/uploads',
      value: { name: 'latency (ms)', unit: '', from: 1240, to: 310 },
      attempts: 14,
      proof: { state: 'checked', by: 'session', command: 'pnpm test uploads' },
      approved: false,
      back: null,
      reopened: false,
    });
  });
  it('without a goal it has the name of its run, by the branch; without both, its branch', () => {
    const branch = 'mypi/research/orders';
    expect(one({ pulls: [pull({ branch })], runs: [run()] })).toMatchObject({
      title: 'Order list',
      run: 'u_ann:r1',
    });
    expect(one({ pulls: [pull()], cards: [card({ title: 'Faster orders' })] }).title).toBe(
      'Faster orders',
    );
    expect(one({ pulls: [pull()], runs: [run({ commit: sha(5) })] })).toMatchObject({
      title: null,
      run: null,
      branch: 'fix/uploads',
    });
    // The same name in a fork is another branch.
    expect(
      one({ pulls: [pull({ branch, fork: true })], runs: [run({ commit: sha(5) })] }).run,
    ).toBeNull();
  });
  it('a pull request that is open, closed or from before the server counted is none; nor is a goal set aside', () => {
    const aside = goal({ aside: { at: NOW, by: 'u_ann' } });
    expect(piecesOf(facts({ pulls: [pull(OPEN)] }))).toEqual([]);
    expect(piecesOf(facts({ pulls: [pull({ merged: null })] }))).toEqual([]);
    expect(piecesOf(facts({ pulls: [pull({ early: true })] }))).toEqual([]);
    expect(
      piecesOf(facts({ goals: [aside, goal({ id: 'g_2', done: null, pull: null })] })),
    ).toEqual([]);
  });
  it('its owner said so: done then, and not once more when its pull request is merged later', () => {
    const said = goal({
      done: { at: NOW - 2 * DAY, how: 'said', by: 'u_ann' },
      pull: { number: 7, state: 'merged', head: sha(1), headAt: NOW - 3 * DAY },
    });
    expect(one({ goals: [said], pulls: [pull()] }).at).toBe(NOW - 2 * DAY);
  });
  it('two goals in one pull request are two; a pull request that GitHub no longer tells of still has its number', () => {
    const goals = [goal(), goal({ id: 'g_2', text: 'Say why it failed' })];
    expect(piecesOf(facts({ goals, pulls: [pull()] }))).toHaveLength(2);
    expect(one({ goals: [goal()] })).toMatchObject({
      pull: { repo: API, number: 7 },
      proof: { state: 'checked' },
    });
  });
});

describe('checked: on exactly what went in', () => {
  const proof = (over: Partial<Facts>) => one(over).proof;
  it('a check on an earlier commit is not enough, whoever ran it', () => {
    const head = sha(2);
    const before = { state: 'partly', by: null, why: 'before' };
    expect(proof({ goals: [goal()], pulls: [pull({ head })] })).toEqual(before);
    expect(proof({ pulls: [pull({ head })], cards: [card()] })).toEqual(before);
    const branch = 'mypi/research/orders';
    expect(proof({ pulls: [pull({ head, branch })], runs: [run()] })).toEqual(before);
    // Its command passed in a session, and no commit was ever named for it.
    const unnamed = goal({ passed: { how: 'session', at: NOW - 3 * DAY } });
    expect(proof({ goals: [unnamed], pulls: [pull()] })).toEqual({ ...before, why: 'unknown' });
  });
  it('the best of what is known counts', () => {
    const head = sha(2);
    const late = { goals: [goal()], pulls: [pull({ head })] };
    expect(proof({ ...late, cards: [card({ head })] })).toEqual({ state: 'checked', by: 'card' });
    expect(proof({ pulls: [pull()], cards: [card({ status: 'partial' })] })).toEqual({
      state: 'partly',
      by: null,
      why: 'part',
    });
  });
  it('a commit may be named by its first letters', () => {
    const short = goal({
      passed: { how: 'fresh', at: NOW, commit: sha(1).slice(0, 9), of: [3, 3] },
    });
    expect(proof({ goals: [short], pulls: [pull()] })).toEqual({
      state: 'checked',
      by: 'fresh',
      command: 'pnpm test uploads',
      of: [3, 3],
    });
  });
  it('a person looked: checked, and never who', () => {
    const looked = goal({
      check: { kind: 'look', who: 'u_ben' },
      passed: { how: 'look', at: NOW - 2 * DAY, by: 'u_ben', commit: sha(1) },
    });
    const piece = one({ goals: [looked], pulls: [pull()] });
    expect(piece.proof).toEqual({ state: 'checked', by: 'look' });
    expect(JSON.stringify(piece)).not.toContain('u_ben');
  });
  it('merged with a failing check, or with none at all', () => {
    const failed = goal({ passed: null, failed: { at: NOW - 2 * DAY } });
    expect(proof({ goals: [failed], pulls: [pull()] })).toEqual({
      state: 'none',
      by: null,
      why: 'failed',
    });
    expect(
      proof({ pulls: [pull()], cards: [card({ status: 'none', why: ['no-pass', 'failed'] })] }).why,
    ).toBe('failed');
    expect(proof({ goals: [goal({ passed: null })], pulls: [pull()] })).toEqual({
      state: 'none',
      by: null,
    });
    expect(proof({ pulls: [pull()], cards: [card({ status: null })] })).toEqual({
      state: 'none',
      by: null,
    });
  });
  it('a card that is not complete says why in its own words', () => {
    const why = (...codes: string[]) => {
      const { state, why } = proof({
        pulls: [pull()],
        cards: [card({ status: 'partial', why: codes })],
      });
      return [state, why];
    };
    // A push after the check, or an edit: the same thing for a reader.
    for (const code of ['commits-after', 'files-changed', 'files-uncounted', 'edited-after'])
      expect(why(code), code).toEqual(['partly', 'before']);
    expect(why('uncommitted')).toEqual(['partly', 'unknown']);
    expect(why('failed', 'files-changed')).toEqual(['partly', 'one']);
    // A run that measured again and found it worse: nothing passed.
    expect(why('failed', 'unconfirmed')).toEqual(['none', 'unconfirmed']);
    expect(why()).toEqual(['partly', 'part']);
  });
  it('what a teammate’s computer could not repeat is not checked, whatever else passed', () => {
    const repeat = { state: 'partly', by: null, why: 'repeat' };
    const cards = [card({ refuted: true })];
    expect(proof({ pulls: [pull()], cards })).toEqual(repeat);
    const branch = 'mypi/research/orders';
    expect(proof({ pulls: [pull({ branch })], cards, runs: [run()] })).toEqual(repeat);
    expect(proof({ goals: [goal()], pulls: [pull()], cards })).toEqual(repeat);
  });
  it('a goal’s own check has the last word when it failed', () => {
    const failing = goal({ passed: null, failed: { at: NOW } });
    expect(proof({ goals: [failing], pulls: [pull()], cards: [card()] })).toEqual({
      state: 'partly',
      by: null,
      why: 'failed',
    });
    expect(proof({ goals: [failing], pulls: [pull()] })).toMatchObject({
      state: 'none',
      why: 'failed',
    });
    const looked = { ...failing, check: { kind: 'look' } as const };
    expect(proof({ goals: [looked], pulls: [pull()] })).toMatchObject({
      state: 'none',
      why: 'refused',
    });
  });
  it('a pass on the merged commit counts for whoever merged it', () => {
    const other = goal({ id: 'g_2', branch: 'other', pull: null, done: null });
    expect(
      proof({ goals: [other], pulls: [pull({ branch: 'mine', merged: NOW - 9 * DAY })] }),
    ).toEqual({
      state: 'checked',
      by: 'session',
      command: 'pnpm test uploads',
    });
  });
  it('its owner said that it is done: its check counts, unless its pull request changed since', () => {
    const said = { how: 'said', at: NOW - DAY, by: 'u_ann' } as const;
    expect(proof({ goals: [goal({ done: said, pull: null })] }).state).toBe('checked');
    expect(proof({ goals: [goal({ done: said, pull: null, passed: null })] }).state).toBe('none');
    const open = { number: 7, state: 'open', head: sha(2), headAt: NOW - 2 * DAY } as const;
    expect(proof({ goals: [goal({ done: said, pull: open })] }).state).toBe('partly');
  });
});

describe('taken back', () => {
  const revert = (number: number, of: number, name: string, days: number) =>
    pull({
      number,
      branch: `revert-${of}-${name}`,
      merged: NOW - days * DAY,
      closed: NOW - days * DAY,
    });
  const first = pull({ merged: NOW - 3 * DAY });
  it('says by which pull request, and that one is no work of its own', () => {
    expect(one({ pulls: [first, revert(9, 7, 'fix/uploads', 2)] })).toMatchObject({
      pull: { number: 7 },
      back: 9,
    });
  });
  it('taken back, and that taken back: it is in again', () => {
    const pulls = [first, revert(9, 7, 'fix/uploads', 2), revert(10, 9, 'revert-7-fix/uploads', 1)];
    expect(one({ pulls }).back).toBeNull();
    // Out again, by the one that says so: its own undoing was undone.
    expect(one({ pulls: [...pulls, revert(12, 10, 'revert-9', 0)] }).back).toBe(9);
  });
  it('only merged ones, of this repository, and of something that was there before', () => {
    const open = pull({ number: 9, branch: 'revert-7-fix/uploads', ...OPEN });
    expect(one({ pulls: [first, open] }).back).toBeNull();
    // Anybody can name a branch of their fork like that: it is work, and takes nothing back.
    const others = [
      { ...open, merged: NOW, fork: true },
      { ...open, merged: NOW, repoId: '12', repo: PROJECTS[1]!.repo },
      { ...open, merged: NOW - 4 * DAY },
    ];
    for (const other of others) {
      const pieces = piecesOf(facts({ pulls: [first, other] }));
      expect(pieces.find((piece) => piece.pull!.number === 7)!.back).toBeNull();
    }
    expect(piecesOf(facts({ pulls: [first, others[0]!] }))).toHaveLength(2);
  });
  it('a branch that only looks like one is work', () => {
    expect(one({ pulls: [pull({ number: 3, branch: 'revert-12-columns' })] }).back).toBeNull();
    expect(one({ pulls: [pull({ branch: 'revert-uploads' })] }).back).toBeNull();
  });
  it('of something finished before this time, it is said apart', () => {
    const old = pull({ merged: MONDAY - 9 * WEEK, closed: MONDAY - 9 * WEEK });
    const ask = { weeks: 4, week: MONDAY, now: NOW } as const;
    const seen = measureResults(facts({ pulls: [old, revert(9, 7, 'fix/uploads', 1)] }), ask);
    expect(seen.finished).toEqual([]);
    expect(seen.earlier).toEqual([
      { project: 'p_api', repo: API, number: 7, by: 9, at: NOW - DAY },
    ]);
    // Also when the server does not know that one any more.
    expect(
      measureResults(facts({ pulls: [revert(9, 7, 'fix/uploads', 1)] }), ask).earlier,
    ).toHaveLength(1);
    // Both in this time: the line says it.
    expect(measureResults(facts({ pulls: [first, revert(9, 7, 'x', 1)] }), ask).earlier).toEqual(
      [],
    );
  });
});

describe('checked, and not used yet', () => {
  const waits = (over: Partial<Facts>) => waitingOf(facts(over), NOW);
  const open = goal({
    done: null,
    pull: { number: 7, state: 'open', head: sha(1), headAt: NOW - 3 * DAY },
  });
  it('a goal in the column Checked says what comes next', () => {
    expect(waits({ goals: [open], pulls: [pull(OPEN)] })).toMatchObject([
      { title: 'Retry failed uploads', at: NOW - 3 * DAY, next: 'review' },
    ]);
    expect(waits({ goals: [open], pulls: [pull({ ...OPEN, approved: NOW })] })[0]!.next).toBe(
      'merge',
    );
    expect(waits({ goals: [{ ...open, pull: null }] })[0]!.next).toBe('pull');
  });
  it('it waits since it was checked, and not before anybody could do the next step', () => {
    const at = (over: Partial<PullFact>) =>
      waits({ goals: [open], pulls: [pull({ ...OPEN, ...over })] })[0]!.at;
    expect(at({ ready: NOW - 5 * DAY })).toBe(NOW - 3 * DAY);
    expect(at({ ready: NOW - DAY })).toBe(NOW - DAY);
    expect(at({ approved: NOW - 2 * DAY })).toBe(NOW - 2 * DAY);
    expect(at({ approved: NOW - 9 * DAY })).toBe(NOW - 3 * DAY);
  });
  it('not one that changed since, was set aside, or is done', () => {
    const changed = { ...open, pull: { ...open.pull!, head: sha(2), headAt: NOW } };
    expect(waits({ goals: [changed], pulls: [pull({ ...OPEN, head: sha(2) })] })).toEqual([]);
    expect(
      waits({
        goals: [{ ...open, aside: { at: NOW, by: 'u' } }],
        pulls: [pull(OPEN)],
        cards: [card()],
      }),
    ).toEqual([]);
    expect(waits({ goals: [goal()], pulls: [pull()], cards: [card()] })).toEqual([]);
  });
  it('an open pull request with a card for its newest commit, once', () => {
    expect(waits({ pulls: [pull(OPEN)], cards: [card()] })).toMatchObject([
      { title: null, branch: 'fix/uploads', at: NOW - 4 * DAY, next: 'review' },
    ]);
    expect(waits({ goals: [open], pulls: [pull(OPEN)], cards: [card()] })).toHaveLength(1);
    expect(waits({ pulls: [pull({ ...OPEN, head: sha(2) })], cards: [card()] })).toEqual([]);
    expect(waits({ pulls: [pull({ ...OPEN, draft: true })], cards: [card()] })).toEqual([]);
    // Its goal knows of no check, and the card does.
    const work = { ...open, passed: null };
    expect(waits({ goals: [work], pulls: [pull(OPEN)], cards: [card()] })).toMatchObject([
      { title: 'Retry failed uploads' },
    ]);
  });
  it('not a run that has no goal, nor work that somebody ended with a closed pull request', () => {
    expect(waits({ runs: [run()] })).toEqual([]);
    const closed = { ...open, pull: { ...open.pull!, state: 'closed' as const } };
    expect(waits({ goals: [closed], pulls: [pull({ merged: null })] })).toEqual([]);
    // GitHub does not tell of it any more, and the goal remembers.
    expect(waits({ goals: [closed] })).toEqual([]);
  });
  it('where no pull request can be seen, it says that nobody knows', () => {
    const projects = PROJECTS.map((one) => ({ ...one, counted: null }));
    expect(waits({ projects, goals: [{ ...open, pull: null }] })).toMatchObject([
      { next: 'unseen', at: NOW - 3 * DAY },
    ]);
    expect(waits({ projects, goals: [open] })).toMatchObject([
      { next: 'unseen', pull: { number: 7 } },
    ]);
    // One of its branch was merged before anything counted here: then it is known to be in.
    const early = pull({ early: true, merged: NOW - 2 * DAY });
    expect(waits({ goals: [{ ...open, pull: null }], pulls: [early] })).toEqual([]);
  });
  it('the longest waiting first, and none for more than twelve weeks', () => {
    const at = (id: string, days: number) => ({
      ...open,
      id,
      pull: null,
      passed: { how: 'session' as const, at: NOW - days * DAY },
    });
    expect(
      waits({ goals: [at('g_a', 2), at('g_b', 9), at('g_c', 85)] }).map((w) => w.goal),
    ).toEqual(['g_b', 'g_a']);
  });
});

describe('sums', () => {
  const ask = { week: MONDAY, now: NOW } as const;
  const merged = (number: number, at: number, over: Partial<PullFact> = {}) =>
    pull({ number, branch: `b${number}`, merged: at, closed: at, ...over });
  it('the last week is Monday to Sunday, and has the week before beside it when that was known', () => {
    const pulls = [
      merged(1, MONDAY - 1),
      merged(2, MONDAY - WEEK),
      merged(3, MONDAY - WEEK - 1),
      merged(4, MONDAY),
    ];
    const last = measureResults(facts({ pulls }), { ...ask, weeks: 1 });
    expect(last.finished.map((p) => p.pull!.number)).toEqual([1, 2]);
    expect(last.period).toEqual({ weeks: 1, from: MONDAY - WEEK, to: MONDAY });
    expect(last.before).toBeNull();
    const older = [...pulls, merged(5, MONDAY - 3 * WEEK)];
    expect(measureResults(facts({ pulls: older }), { ...ask, weeks: 1 }).before).toEqual({
      finished: 1,
      checked: 0,
    });
    // Connected in the middle of that week: nobody knows what was merged before.
    const projects = PROJECTS.map((one) => ({ ...one, counted: MONDAY - WEEK - 3 * DAY }));
    expect(
      measureResults(facts({ projects, pulls: older }), { ...ask, weeks: 1 }).before,
    ).toBeNull();
  });
  it('4 and 12 weeks hold the one under way, and the bars add up to the 12', () => {
    const pulls = [
      merged(1, NOW),
      merged(2, MONDAY - 3 * WEEK),
      merged(3, MONDAY - 3 * WEEK - 1),
      merged(4, MONDAY - 11 * WEEK),
      merged(5, MONDAY - 11 * WEEK - 1),
    ];
    const four = measureResults(facts({ pulls }), { ...ask, weeks: 4 });
    expect(four.sums.finished).toBe(2);
    expect(four.before).toBeNull();
    const twelve = measureResults(facts({ pulls }), { ...ask, weeks: 12 });
    expect(twelve.sums.finished).toBe(4);
    expect(twelve.weeks).toHaveLength(12);
    expect(twelve.weeks.reduce((n, w) => n + w.checked + w.other, 0)).toBe(4);
    expect(twelve.weeks.at(-1)).toEqual({ from: MONDAY, checked: 0, other: 1 });
  });
  it('what GitHub just told counts, also when its clock is a little ahead', () => {
    const seen = measureResults(facts({ pulls: [merged(1, NOW + 40)] }), { ...ask, weeks: 4 });
    expect(seen.sums.finished).toBe(1);
    expect(seen.weeks.at(-1)!.other).toBe(1);
    expect(seen.period.to).toBe(NOW);
  });
  it('better: only what was checked, is better in its own direction and is still in', () => {
    const branch = 'mypi/research/orders';
    const better = (over: Partial<RunFact>, more: PullFact[] = []) =>
      measureResults(facts({ pulls: [pull({ branch }), ...more], runs: [run(over)] }), {
        ...ask,
        weeks: 4,
      }).better.length;
    expect(better({})).toBe(1);
    expect(better({ commit: sha(5) })).toBe(0);
    expect(better({ direction: 'maximize' })).toBe(0);
    expect(better({ direction: 'maximize', best: 2000 })).toBe(1);
    expect(better({ verdict: 'not confirmed' })).toBe(0);
    expect(
      better({}, [pull({ number: 9, branch: `revert-7-${branch}`, merged: NOW, closed: NOW })]),
    ).toBe(0);
  });
  it('better: a number that was measured before the last commit is not of the merged code', () => {
    const number = goal({
      check: {
        kind: 'number',
        name: 'Orders',
        unit: 'ms',
        direction: 'lower',
        target: 500,
        now: 1240,
        noise: null,
      },
      passed: { how: 'fresh', at: NOW - 3 * DAY, commit: sha(1), value: 310 },
    });
    const seen = (head: string) =>
      measureResults(facts({ goals: [number], pulls: [pull({ head })], cards: [card({ head })] }), {
        ...ask,
        weeks: 4,
      });
    expect(seen(sha(1)).better).toHaveLength(1);
    // The tests passed on the merged commit, so it is checked. The number is another matter.
    expect(seen(sha(2)).sums.checked).toBe(1);
    expect(seen(sha(2)).better).toEqual([]);
  });
  it('better: the largest step first, halving and doubling alike', () => {
    const number = (id: string, now: number, value: number, direction: 'lower' | 'higher') =>
      goal({
        id,
        pull: null,
        done: { at: NOW - DAY, how: 'said', by: 'u_ann' },
        check: { kind: 'number', name: id, unit: 's', direction, target: null, now, noise: null },
        passed: { how: 'fresh', at: NOW - 2 * DAY, value },
      });
    const goals = [
      number('g_a', 40, 28, 'lower'),
      number('g_b', 10, 30, 'higher'),
      number('g_c', 100, 50, 'lower'),
    ];
    expect(
      measureResults(facts({ goals }), { ...ask, weeks: 4 }).better.map((p) => p.goal),
    ).toEqual(['g_b', 'g_c', 'g_a']);
  });
  it('learned: what did not help and what was looked into, and never what went in or was stopped', () => {
    const runs = [
      run({ uid: 'worse', verdict: 'worse' }),
      run({ uid: 'no gain', verdict: null, kept: 0, best: 1240 }),
      run({ uid: 'kept, never confirmed', verdict: null }),
      run({ uid: 'stopped', verdict: null, kept: 0, state: 'stopped' }),
      run({ uid: 'nothing was tried', verdict: null, kept: 0, attempts: 0 }),
      run({ uid: 'looked', kind: 'explore', verdict: null, kept: 0, attempts: 0 }),
      run({ uid: 'long ago', verdict: 'worse', at: NOW - 60 * DAY }),
    ];
    const seen = measureResults(facts({ runs }), { ...ask, weeks: 4 });
    expect(seen.without.map((l) => l.run).sort()).toEqual(['no gain', 'worse']);
    expect(seen.looked.map((l) => l.run)).toEqual(['looked']);
    expect(seen.tries).toEqual({ measured: 14 * 4, kept: 6 });
  });
  it('one project alone, and each project’s own sums', () => {
    const pulls = [pull(), pull({ number: 8, repoId: '12', repo: PROJECTS[1]!.repo })];
    const both = measureResults(facts({ pulls }), { ...ask, weeks: 4 });
    expect(both.projects.map((p) => [p.project, p.sums.finished])).toEqual([
      ['p_api', 1],
      ['p_web', 1],
    ]);
    const web = measureResults(facts({ pulls }), { ...ask, weeks: 4, project: 'p_web' });
    expect(web.finished.map((p) => p.pull!.number)).toEqual([8]);
    expect(web.projects).toHaveLength(1);
    expect(web.weeks.at(-1)!.other).toBe(1);
  });
  it('a team with nothing has zeros and empty lists', () => {
    const none = measureResults(facts(), { ...ask, weeks: 1 });
    expect(none.sums).toEqual({ finished: 0, checked: 0, partly: 0, none: 0, back: 0 });
    expect([none.better, none.waiting, none.finished, none.without, none.projects]).toEqual([
      [],
      [],
      [],
      [],
      [],
    ]);
    expect(none.before).toBeNull();
  });
});

it('a branch is shown without a person’s name in front', () => {
  const names = new Set(['ann', 'ann-b', 'ben']);
  const plain = (branch: string) => plainBranch(branch, names);
  expect(plain('fix/invoice-sum')).toBe('fix/invoice-sum');
  expect(plain('ann/fix-sum')).toBe('fix-sum');
  expect(plain('Ann-fix-sum')).toBe('fix-sum');
  expect(plain('fix/ben-sum')).toBe('fix/sum');
  // Somebody the server does not know: a first part that is no kind of work goes.
  expect(plain('zoe/fix-sum')).toBe('fix-sum');
  expect(plain('feature/ann/orders')).toBe('feature/orders');
  expect(plain('main')).toBe('main');
  expect(plain('ann')).toBe('');
  expect(plain('annual-report')).toBe('annual-report');
});
