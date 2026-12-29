// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// What a team finished, and whether it was checked (0.37): the counting behind the Results page (results.ts). Goals, runs,
// evidence cards and pull requests in; pieces of work and their sums out.
//
// Pure: no database, no clock and no locale. Every time is a UTC instant in milliseconds.
//
// - One piece of work is one line, whatever is known of it. A goal, its run, its pull request and the card on that are one.
// - "Checked" says one thing: a check passed on exactly the code that went in. Passed on an earlier commit is "partly", and so
//   is anything else when the goal's own check failed last: the newest word on that counts.
// - Said is only what is known. A repository that the server does not count may hold any number of merges (`counted`).
// - Work is counted, people are not (rule 1 of the team plan). A goal has an author and an owner; nothing here gives them out,
//   and `plainBranch` takes a person's name off the front of a branch.
import { changedSince, columnOf, type CardStatus, type Goal } from '@mypi/protocol';

const DAY = 86_400_000;
export const WEEK = 7 * DAY;
/** The weeks that the bars show, the one under way included. No fact older than that is needed, but one week more. */
export const RESULT_WEEKS = 12;
/** What can be asked for: the last week that is over, or so many weeks up to now. */
export const PERIODS = [1, 4, 12] as const;
export type Weeks = (typeof PERIODS)[number];
/** Something checked that nobody used is shown for this long. */
const WAITS = RESULT_WEEKS * WEEK;

// ─── Facts ──────────────────────────────────────────────────────────────────────────────────────

/** A project, with its repository as pull requests are filed (`plainKey`). */
export interface ProjectFact {
  id: string;
  name: string;
  repo: string;
  /** Since when the server hears of its pull requests; null: it does not. */
  counted: number | null;
}
export interface PullFact {
  repoId: string;
  repo: string;
  number: number;
  branch: string;
  fork: boolean;
  draft: boolean;
  opened: number;
  ready: number | null;
  approved: number | null;
  merged: number | null;
  closed: number | null;
  head: string;
  /** It was merged before the server began to count its repository, so nobody could have checked it here. */
  early: boolean;
}
/** An evidence card that stands on a pull request. */
export interface CardFact {
  project: string;
  repoId: string;
  number: number;
  /** The pull request's newest commit when the card was last written. */
  head: string | null;
  status: CardStatus | null;
  /** Why it is not complete, as codes (`CardWhy`). */
  why: readonly string[];
  /** It was repeated on another computer, and did not pass there. */
  refuted: boolean;
  /** The goal of the run it is about; null for a session's. */
  title: string | null;
}
export interface RunFact {
  uid: string;
  project: string;
  name: string | null;
  kind: string;
  state: string | null;
  verdict: string | null;
  metric: string | null;
  direction: string | null;
  baseline: number | null;
  best: number | null;
  branch: string | null;
  /** The commit that its last check covered. */
  commit: string | null;
  attempts: number;
  kept: number;
  /** When its result came here first. */
  at: number;
}
/** A pull request that a goal had before it was opened again: it is that goal's, and no work of its own. */
export interface PastFact {
  goal: string;
  pull: number;
}
export interface Facts {
  projects: readonly ProjectFact[];
  pulls: readonly PullFact[];
  cards: readonly CardFact[];
  goals: readonly Goal[];
  runs: readonly RunFact[];
  pasts: readonly PastFact[];
}

// ─── What comes out ─────────────────────────────────────────────────────────────────────────────

export interface Proof {
  /** `checked`: on exactly what went in. `partly`: on something before it, or not all of it. */
  state: 'checked' | 'partly' | 'none';
  /** Of one that is checked: in a fresh copy, in a session, a person looked, or its card says so. */
  by: 'fresh' | 'session' | 'look' | 'card' | null;
  /** The command that passed, when it is a goal's. */
  command?: string;
  /** Passed so many times, of so many. */
  of?: [number, number];
  why?: Why;
}
/**
 * Why it is not checked, or not in full. `before`: it changed after its check. `unknown`: its check passed, and on which commit
 * is not known. `part`: only a part was checked. `one`: one of its checks failed. `failed`: its own check failed last.
 * `refused`: who was to look said "not yet". `repeat`: it did not pass on another computer. `unconfirmed`: its run did not
 * confirm it. `again`: it was opened again, and no check is known since. None of them: no check is known at all.
 */
export type Why =
  | 'before'
  | 'unknown'
  | 'part'
  | 'one'
  | 'failed'
  | 'refused'
  | 'repeat'
  | 'unconfirmed'
  | 'again';
export interface Value {
  name: string;
  unit: string;
  from: number | null;
  to: number;
}
interface Work {
  project: string;
  /** Its goal's sentence, or its run's name. Null: only the pull request is known, and no title of one is kept. */
  title: string | null;
  goal: string | null;
  run: string | null;
  pull: { repo: string; number: number } | null;
  branch: string | null;
  value: Value | null;
  /** How often it was tried, when a run did it. */
  attempts: number | null;
}
export interface Piece extends Work {
  /** When it was finished: merged, or its owner said so. */
  at: number;
  proof: Proof;
  /** A reviewer approved its pull request. */
  approved: boolean;
  /** The pull request that took it back, or null. */
  back: number | null;
  /** It went in, and its goal was opened again after that. */
  reopened: boolean;
}
/** Checked, and not used yet. */
export interface Waiting extends Work {
  /** Since when. */
  at: number;
  /**
   * What comes next: a review, the merge of one that is approved, the end of a draft, or a pull request. `unseen`: the server
   * does not hear of this repository's pull requests, so nobody knows.
   */
  next: 'review' | 'merge' | 'draft' | 'pull' | 'unseen';
}
export interface Sums {
  finished: number;
  checked: number;
  partly: number;
  none: number;
  back: number;
}
/** A run that ended, by its name. */
export interface Learned {
  project: string;
  run: string;
  title: string;
  at: number;
}
export interface Measured {
  period: { weeks: Weeks; from: number; to: number };
  sums: Sums;
  /** The week before the last one, when only that is asked for and the server knew the team by then. */
  before: Pick<Sums, 'finished' | 'checked'> | null;
  /** Each week's Monday at 00:00 UTC, and what was finished in it, the one under way last. */
  weeks: { from: number; checked: number; other: number }[];
  /** Checked pieces with a number that is better now, the largest step first. */
  better: Piece[];
  waiting: Waiting[];
  /** The newest first. */
  finished: Piece[];
  /** Taken back in this time, and finished before it. */
  earlier: { project: string; repo: string; number: number; by: number; at: number }[];
  projects: { project: string; sums: Sums }[];
  /** Runs that ended without anything better, runs that looked into something, and all that was tried. */
  without: Learned[];
  looked: Learned[];
  tries: { measured: number; kept: number };
}

// ─── Words of a branch ──────────────────────────────────────────────────────────────────────────

/** What a branch's first part says when it is not somebody's name. */
const KINDS = new Set(
  'bug bugfix build chore ci dependabot deps doc docs exp experiment feat feature features fix fixes hotfix improve infra issue maint perf refactor release renovate revert spike style task test tests ui wip'.split(
    ' ',
  ),
);
/** Without accents: a branch is `zoe-fix` for Zoë. */
const plainText = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-');
/**
 * A branch's name without the people in it: `ann/fix-sums`, `ann-fix-sums` and `fix-sums-ann` are `fix-sums`. `names`: what
 * people here are called, and their logins. Any other first part before a `/` goes too, unless it says what kind of work it is.
 */
export function plainBranch(branch: string, names: ReadonlySet<string>): string {
  const parts = branch.split('/').filter(Boolean);
  if (parts.length > 1 && !KINDS.has(parts[0]!.toLowerCase())) parts.shift();
  const known = [...names]
    .map((name) => plainText(name).split('-').filter(Boolean))
    .filter((words) => words.length)
    .sort((a, b) => b.length - a.length);
  return parts
    .map((part) => {
      // Words and what stands between them, in turn.
      const words = part.split(/([-_.]+)/);
      for (let i = 0; i < words.length; i += 2) {
        const name = known.find((one) =>
          one.every((word, k) => plainText(words[i + 2 * k] ?? '') === word),
        );
        if (!name) continue;
        // With the sign after it, or the one before it at the end.
        const end = i + 2 * name.length;
        if (end < words.length) words.splice(i, end - i);
        else words.splice(Math.max(0, i - 1));
        i -= 2;
      }
      return words.join('');
    })
    .filter(Boolean)
    .join('/');
}

// ─── Joining ────────────────────────────────────────────────────────────────────────────────────

/** Commits are compared as far as the shorter one goes: a computer may name one by its first letters. */
const same = (a: string | null | undefined, b: string) =>
  !!a && a.length >= 7 && (a.length < b.length ? b.startsWith(a) : a.startsWith(b));
const id = (repoId: string, number: number) => `${repoId}#${number}`;
/** The number of the pull request that this one takes back, as GitHub's own button names the branch; or null. */
const revertOf = (branch: string) => {
  const found = /^revert-(\d{1,10})-./.exec(branch);
  return found ? Number(found[1]) : null;
};
/** Which merged pull request took back which other one: `id` of the one to the number of the other. */
function reverts(pulls: readonly PullFact[]) {
  const known = new Map(pulls.map((pull) => [id(pull.repoId, pull.number), pull]));
  /** By the one that was taken back. A branch that only looks like it, of something not merged before, is work like any other. */
  const by = new Map<string, PullFact[]>();
  const all = new Set<string>();
  for (const pull of pulls) {
    const n = pull.fork || pull.merged === null ? null : revertOf(pull.branch);
    if (n === null || n >= pull.number) continue;
    const was = known.get(id(pull.repoId, n));
    // One from before the server counted is not known here, but its number says that it was there.
    if (was && (was.merged === null || was.merged > pull.merged!)) continue;
    const key = id(pull.repoId, n);
    by.set(key, [...(by.get(key) ?? []), pull]);
    all.add(id(pull.repoId, pull.number));
  }
  /** What took it back and was not taken back itself. Numbers only grow, so this ends. */
  const back = (key: string): PullFact | null =>
    (by.get(key) ?? []).find((pull) => back(id(pull.repoId, pull.number)) === null) ?? null;
  return { all, by, back, known };
}

const improved = (value: Value, lower: boolean) =>
  value.from !== null && (lower ? value.to < value.from : value.to > value.from);
/** How large a step it was, on either side of 1 alike: half and double are the same step. */
const step = ({ from, to }: Value) =>
  from === null
    ? 0
    : from > 0 && to > 0
      ? Math.abs(Math.log(to / from))
      : Math.abs(to - from) / Math.max(Math.abs(from), Math.abs(to));

const BEST: Record<Proof['state'], number> = { checked: 2, partly: 1, none: 0 };
/** What became of a card's words: it changed after it, or the changes it covers were in no commit. */
const MOVED = ['commits-after', 'files-changed', 'files-uncounted', 'edited-after'];
function cardProof(card: CardFact, head: string): Proof | null {
  const not = (state: 'partly' | 'none', why: Why): Proof => ({ state, by: null, why });
  if (card.status === 'complete')
    return !same(card.head, head)
      ? not('partly', 'before')
      : card.refuted
        ? not('partly', 'repeat')
        : { state: 'checked', by: 'card' };
  const has = (...codes: string[]) => codes.some((code) => card.why.includes(code));
  if (card.status !== 'partial') return has('failed') ? not('none', 'failed') : null;
  if (has('unconfirmed')) return not('none', 'unconfirmed');
  if (has('failed')) return not('partly', 'one');
  return not('partly', has(...MOVED) ? 'before' : has('uncommitted') ? 'unknown' : 'part');
}
const passOf = ({ check, passed }: Goal): Proof => ({
  state: 'checked',
  by: passed!.how,
  ...(check.kind === 'command' ? { command: check.command } : {}),
  ...(passed!.of ? { of: passed!.of } : {}),
});
/**
 * Whether it was checked, and the number that was reached on exactly this code. `head`: the newest commit of its pull request;
 * null when none is known. The best of what its goal, its card and its run say, but a goal's own check has the last word when
 * it failed. `why`: what is said when no check is known. `others`: goals whose check passed on this very commit.
 */
function judged(
  goal: Goal | null,
  head: string | null,
  cards: readonly CardFact[],
  runs: readonly RunFact[],
  { why, others = [] }: { why?: Why | undefined; others?: readonly Goal[] } = {},
): { proof: Proof; value: Value | null } {
  /** A pass that says nothing of this code: it was on an earlier commit, or on one that nobody named. */
  const missed = (commit: string | null | undefined): Proof => ({
    state: 'partly',
    by: null,
    why: commit ? 'before' : 'unknown',
  });
  const found: Proof[] = [];
  const own = goal?.passed ?? null;
  // Without any commit nothing says that it changed. While its pull request is open, the board's own rule says whether it did.
  const held =
    !!own &&
    (goal!.pull?.state === 'open' ? !changedSince(goal!) : head === null || same(own.commit, head));
  if (own) found.push(held ? passOf(goal!) : missed(own.commit));
  if (head !== null) found.push(...cards.flatMap((card) => cardProof(card, head) ?? []));
  const confirmed = runs.filter((run) => run.verdict === 'confirmed');
  const ran = confirmed.find((run) => head === null || same(run.commit, head)) ?? null;
  if (ran) found.push({ state: 'checked', by: 'fresh' });
  else if (confirmed[0]) found.push(missed(confirmed[0].commit));
  for (const other of others) if (other !== goal) found.push(passOf(other));
  const top = found.sort((a, b) => BEST[b.state] - BEST[a.state])[0];
  if (goal?.failed && !own)
    return {
      proof: {
        state: top?.state === 'checked' ? 'partly' : 'none',
        by: null,
        why: goal.check.kind === 'look' ? 'refused' : 'failed',
      },
      value: null,
    };
  // A teammate's computer tried this very commit, and it did not pass there: no other pass outweighs that.
  if (
    top?.state === 'checked' &&
    head !== null &&
    cards.some((c) => c.refuted && same(c.head, head))
  )
    return { proof: { state: 'partly', by: null, why: 'repeat' }, value: null };
  return {
    proof: top ?? { state: 'none', by: null, ...(why ? { why } : {}) },
    value: valueOf(goal, ran, held),
  };
}
/** The number a goal or its run reached on this very code, when it is better than at the start. */
function valueOf(goal: Goal | null, ran: RunFact | null, held: boolean): Value | null {
  if (goal?.check.kind === 'number' && goal.passed?.value !== undefined) {
    if (!held) return null;
    const { name, unit, now: from, direction } = goal.check;
    const value = { name, unit, from, to: goal.passed.value };
    return improved(value, direction === 'lower') ? value : null;
  }
  if (!ran || ran.baseline === null || ran.best === null) return null;
  const value = { name: ran.metric ?? '', unit: '', from: ran.baseline, to: ran.best };
  return improved(value, ran.direction === 'minimize') ? value : null;
}

/** A pull request opened this long after its goal was said to be done can still be the goal's. */
const LATE = 2 * DAY;
const isOpen = (pull: PullFact) => pull.closed === null && pull.merged === null;
/** Of several, one that was merged, else one that is open. */
const best = (pulls: readonly PullFact[]): PullFact | null =>
  pulls.find((pull) => pull.merged !== null) ?? pulls.find(isOpen) ?? null;
/**
 * Facts, joined: which goal, runs, cards and pull request are one.
 *
 * A merged pull request is always a line of what was finished. Only a goal that is done shares that line with it, and only
 * on strong grounds: the server says it is the goal's, it holds the very commit that passed, or it was opened from the goal's
 * branch right after somebody said that the goal is done.
 */
function joined(facts: Facts) {
  const projects = new Map(facts.projects.map((p) => [p.id, p]));
  /** The first project of each repository. */
  const firstOf = new Map([...facts.projects].reverse().map((p) => [p.repo, p.id]));
  const repoOf = (project: string) => projects.get(project)?.repo ?? '';
  const group = <T>(some: readonly T[], keyOf: (one: T) => string | null) => {
    const map = new Map<string, T[]>();
    for (const one of some) {
      const key = keyOf(one);
      if (key === null) continue;
      const others = map.get(key);
      if (others) others.push(one);
      else map.set(key, [one]);
    }
    return map;
  };
  const key = (pull: PullFact) => id(pull.repoId, pull.number);
  /** By a commit's first letters, which is all that some name of it. */
  const commitKey = (repo: string, commit: string) => `${repo} ${commit.slice(0, 7)}`;
  const cards = group(facts.cards, (card) => id(card.repoId, card.number));
  const numbered = group(facts.pulls, (pull) => id(pull.repo, pull.number));
  const heads = group(facts.pulls, (pull) => commitKey(pull.repo, pull.head));
  // A fork's branch is another repository's: anybody can name one like that.
  const branches = group(facts.pulls, (pull) => (pull.fork ? null : `${pull.repo} ${pull.branch}`));
  const holding = (project: string, commit: string | null | undefined): PullFact[] =>
    commit
      ? (heads.get(commitKey(repoOf(project), commit)) ?? []).filter((p) => same(commit, p.head))
      : [];
  const byUid = new Map(facts.runs.map((run) => [`${run.project} ${run.uid}`, run]));
  const own = (goal: Goal): RunFact | null =>
    goal.run ? (byUid.get(`${goal.project} ${goal.run.uid}`) ?? null) : null;
  /** The pull request that the server gave a goal. Two repositories can have had one name: then the one with its commit. */
  const named = (goal: Goal): PullFact | null => {
    if (!goal.pull) return null;
    const found = numbered.get(id(repoOf(goal.project), goal.pull.number)) ?? [];
    return found.find((pull) => pull.head === goal.pull!.head) ?? found[0] ?? null;
  };
  const pasts = group(facts.pasts, (past) => past.goal);
  const pastsOf = (goal: Goal): PullFact[] =>
    (pasts.get(goal.id) ?? [])
      .flatMap((past) => numbered.get(id(repoOf(goal.project), past.pull)) ?? [])
      .sort((a, b) => b.number - a.number);

  /** Pull requests that stand on the line of a goal that is done, and each such goal's own. */
  const shared = new Set<string>();
  const pulls = new Map<Goal, PullFact | null>();
  const done = facts.goals.filter((goal) => goal.done && !goal.aside);
  const take = (goal: Goal, pull: PullFact | null) => {
    pulls.set(goal, pull);
    if (pull) shared.add(key(pull));
  };
  for (const goal of done) {
    const pull = named(goal);
    // One that was closed is no answer yet: another may have brought the same work.
    if (pull && (pull.merged !== null || isOpen(pull))) take(goal, pull);
  }
  for (const goal of done)
    if (!pulls.has(goal)) {
      const same = best(holding(goal.project, goal.passed?.commit));
      if (same) take(goal, same);
    }
  for (const goal of done) {
    if (pulls.has(goal)) continue;
    const branch = goal.branch ?? own(goal)?.branch;
    const after = (branches.get(`${repoOf(goal.project)} ${branch}`) ?? []).filter(
      (pull) =>
        !shared.has(key(pull)) &&
        pull.opened >= goal.done!.at &&
        pull.opened <= goal.done!.at + LATE,
    );
    // Opened again and done again, with nothing new: what it had before.
    const before = pastsOf(goal).filter((pull) => !shared.has(key(pull)) && pull.merged !== null);
    take(goal, (branch ? best(after) : null) ?? before[0] ?? named(goal));
  }
  /** Goals that were opened again after this pull request, for its name: it went in, and somebody was not content. */
  const reopened = new Map<string, Goal>();
  for (const goal of facts.goals)
    if (!goal.aside) for (const pull of pastsOf(goal)) reopened.set(key(pull), goal);

  // A run goes with each pull request that holds its commit; else with the first of its branch that was not over by then.
  const runsOn = new Map<string, RunFact[]>();
  const owned = new Set(done.flatMap((goal) => own(goal) ?? []));
  for (const run of facts.runs) {
    const exact = holding(run.project, run.commit).filter((p) => p.merged !== null || isOpen(p));
    const near = (branches.get(`${repoOf(run.project)} ${run.branch}`) ?? [])
      .filter((pull) => (pull.merged ?? pull.closed ?? Infinity) >= run.at)
      .sort((a, b) => a.number - b.number)
      .slice(0, 1);
    for (const pull of exact.length ? exact : run.branch && !owned.has(run) ? near : [])
      runsOn.set(key(pull), [...(runsOn.get(key(pull)) ?? []), run]);
  }
  /** Cards by the commit they were written for: another pull request may bring the same one. */
  const written = group(facts.cards, (card) =>
    card.head ? `${card.repoId} ${card.head.slice(0, 7)}` : null,
  );
  /** Goals whose check passed on a commit that is known: it holds for whoever merged that commit. */
  const passes = group(facts.goals, (goal) =>
    goal.passed?.commit ? commitKey(repoOf(goal.project), goal.passed.commit) : null,
  );
  return {
    /** A goal that is done has this one on its line. */
    isShared: (pull: PullFact) => shared.has(key(pull)),
    reopenedOn: (pull: PullFact): Goal | null => reopened.get(key(pull)) ?? null,
    passesOn: (pull: PullFact): Goal[] =>
      (passes.get(commitKey(pull.repo, pull.head)) ?? []).filter((goal) =>
        same(goal.passed!.commit, pull.head),
      ),
    named,
    holding,
    /** Whether the server hears of this project's pull requests. */
    sees: (project: string) => projects.get(project)?.counted != null,
    again: (goal: Goal) => pasts.has(goal.id),
    /** Its own cards first, then those on other pull requests that were written for its commit. */
    cardsOn: (pull: PullFact | null): CardFact[] => {
      if (!pull) return [];
      const its = cards.get(key(pull)) ?? [];
      const others = written.get(`${pull.repoId} ${pull.head.slice(0, 7)}`) ?? [];
      return [...its, ...others.filter((c) => same(c.head, pull.head) && !its.includes(c))];
    },
    /** The pull request of a goal that is done. */
    pullOf: (goal: Goal) => pulls.get(goal) ?? null,
    /** The runs that are part of it: the goal's own first. */
    runsOf: (goal: Goal | null, pull: PullFact | null): RunFact[] => {
      const first = goal && own(goal);
      const others = (pull ? (runsOn.get(key(pull)) ?? []) : []).filter((run) => run !== first);
      return [...(first ? [first] : []), ...others.sort((a, b) => b.at - a.at)];
    },
    /** The project a pull request is counted in: its card's, its run's, or the first of its repository's. */
    projectOf: (pull: PullFact, runs: readonly RunFact[]): string =>
      cards.get(key(pull))?.[0]?.project ?? runs[0]?.project ?? firstOf.get(pull.repo) ?? '',
    /** The pull request that a goal knows of, also when GitHub no longer tells of it. */
    known: (goal: Goal, pull: PullFact | null) =>
      pull
        ? { repo: pull.repo, number: pull.number }
        : goal.pull && { repo: repoOf(goal.project), number: goal.pull.number },
  };
}
type Joined = ReturnType<typeof joined>;
const workOf = (
  project: string,
  goal: Goal | null,
  runs: readonly RunFact[],
  pull: PullFact | null,
  cards: readonly CardFact[],
): Omit<Work, 'value'> => ({
  project,
  title:
    goal?.text ??
    runs.find((run) => run.name)?.name ??
    cards.find((card) => card.title)?.title ??
    null,
  goal: goal?.id ?? null,
  run: runs[0]?.uid ?? null,
  pull: pull && { repo: pull.repo, number: pull.number },
  branch: pull?.branch ?? null,
  attempts: runs.reduce((n, run) => n + run.attempts, 0) || null,
});

/** Every piece of work that was finished, once, the newest first. */
export function piecesOf(
  facts: Facts,
  at: Joined = joined(facts),
  { all: takes, back } = reverts(facts.pulls),
): Piece[] {
  const taken = (pull: PullFact | null) =>
    pull ? (back(id(pull.repoId, pull.number))?.number ?? null) : null;
  const pieces: Piece[] = [];
  for (const goal of facts.goals) {
    if (!goal.done || goal.aside) continue;
    const pull = at.pullOf(goal);
    const runs = at.runsOf(goal, pull);
    const cards = at.cardsOn(pull);
    pieces.push({
      ...workOf(goal.project, goal, runs, pull, cards),
      pull: at.known(goal, pull),
      at: goal.done.at,
      ...judged(goal, pull?.head ?? goal.pull?.head ?? null, cards, runs, {
        why: at.again(goal) ? 'again' : undefined,
        others: pull ? at.passesOn(pull) : [],
      }),
      approved: pull?.approved != null,
      back: taken(pull),
      reopened: false,
    });
  }
  for (const pull of facts.pulls) {
    if (pull.merged === null || pull.early || takes.has(id(pull.repoId, pull.number))) continue;
    if (at.isShared(pull)) continue;
    const runs = at.runsOf(null, pull);
    const cards = at.cardsOn(pull);
    // Its goal was opened again: it has that goal's name, and leads there.
    const goal = at.reopenedOn(pull);
    pieces.push({
      ...workOf(goal?.project ?? at.projectOf(pull, runs), goal, runs, pull, cards),
      at: pull.merged,
      ...judged(null, pull.head, cards, runs, { others: at.passesOn(pull) }),
      approved: pull.approved !== null,
      back: taken(pull),
      reopened: !!goal,
    });
  }
  return pieces.sort((a, b) => b.at - a.at || (a.pull?.number ?? 0) - (b.pull?.number ?? 0));
}
/** What passed its check, and of which no merge is known: the longest waiting first. */
export function waitingOf(facts: Facts, now: number, at: Joined = joined(facts)): Waiting[] {
  const out: Waiting[] = [];
  const next = (pull: PullFact): Waiting['next'] =>
    pull.draft ? 'draft' : pull.approved !== null ? 'merge' : 'review';
  /** It waits for that since then: not before it was checked, and not before anybody could do it. */
  const since = (checked: number, pull: PullFact) =>
    Math.max(checked, (next(pull) === 'merge' ? pull.approved : (pull.ready ?? pull.opened)) ?? 0);
  /** Open pull requests that a goal speaks for: its own line, or none because somebody put it away. */
  const spoken = new Set<PullFact>();
  /** Goals at work, by their open pull request. */
  const working = new Map<PullFact, Goal>();
  for (const goal of facts.goals) {
    const named = at.named(goal);
    const holding = at.holding(goal.project, goal.passed?.commit);
    const pull = named && isOpen(named) ? named : (holding.find(isOpen) ?? named);
    if (goal.aside || goal.done) {
      if (pull) spoken.add(pull);
      continue;
    }
    if (columnOf(goal) !== 'checked') {
      if (pull) working.set(pull, goal);
      continue;
    }
    if (pull) spoken.add(pull);
    // What passed went in, by whatever pull request; or somebody closed it, which is an answer too.
    if (holding.some((one) => one.merged !== null)) continue;
    if (pull ? !isOpen(pull) : goal.pull && goal.pull.state !== 'open') continue;
    const runs = at.runsOf(goal, pull);
    const cards = at.cardsOn(pull);
    out.push({
      ...workOf(goal.project, goal, runs, pull, cards),
      pull: at.known(goal, pull),
      value: judged(goal, pull?.head ?? null, cards, runs).value,
      at: pull ? since(goal.passed!.at, pull) : goal.passed!.at,
      next: pull ? next(pull) : goal.pull || !at.sees(goal.project) ? 'unseen' : 'pull',
    });
  }
  for (const pull of facts.pulls) {
    if (!isOpen(pull) || pull.draft || spoken.has(pull)) continue;
    const goal = working.get(pull) ?? null;
    const runs = at.runsOf(goal, pull);
    const cards = at.cardsOn(pull);
    const { proof, value } = judged(goal, pull.head, cards, runs);
    if (proof.state !== 'checked') continue;
    out.push({
      ...workOf(goal?.project ?? at.projectOf(pull, runs), goal, runs, pull, cards),
      value,
      at: since(0, pull),
      next: next(pull),
    });
  }
  return out.filter((one) => now - one.at <= WAITS).sort((a, b) => a.at - b.at);
}

// ─── Sums ───────────────────────────────────────────────────────────────────────────────────────

export function sumsOf(pieces: readonly Piece[]): Sums {
  const sums: Sums = { finished: pieces.length, checked: 0, partly: 0, none: 0, back: 0 };
  for (const piece of pieces) {
    sums[piece.proof.state]++;
    if (piece.back !== null) sums.back++;
  }
  return sums;
}
/**
 * From when to when. `week`: the Monday of the week under way. One that is not over counts to its end: GitHub's clock may be
 * a little ahead of this one, and what it just told is not left out.
 */
export const periodOf = (weeks: Weeks, week: number): { from: number; to: number } =>
  weeks === 1
    ? { from: week - WEEK, to: week }
    : { from: week - (weeks - 1) * WEEK, to: week + WEEK };
/** The answer to the page's questions. `project`: only that one. */
export function measureResults(
  facts: Facts,
  ask: { weeks: Weeks; week: number; now: number; project?: string },
): Measured {
  const { weeks, week, now, project } = ask;
  const here = (one: { project: string }) => project === undefined || one.project === project;
  const { from, to } = periodOf(weeks, week);
  const inside = ({ at }: { at: number }) => at >= from && at < to;
  const at = joined(facts);
  const taking = reverts(facts.pulls);
  const all = piecesOf(facts, at, taking).filter(here);
  const finished = all.filter(inside);
  const runs = facts.runs.filter((run) => here(run) && inside(run));
  const learned = (some: RunFact[]): Learned[] =>
    some
      .sort((a, b) => b.at - a.at)
      .map(({ project, uid, name, at }) => ({ project, run: uid, title: name ?? '', at }));
  const start = week - (RESULT_WEEKS - 1) * WEEK;
  const bars = Array.from({ length: RESULT_WEEKS }, (_, i) => ({
    from: start + i * WEEK,
    checked: 0,
    other: 0,
  }));
  for (const piece of all) {
    const bar = bars[Math.floor((piece.at - start) / WEEK)];
    if (bar) bar[piece.proof.state === 'checked' ? 'checked' : 'other']++;
  }
  const first = Math.min(
    ...facts.goals.filter(here).map((goal) => goal.created),
    ...facts.runs.filter(here).map((run) => run.at),
    ...all.map((piece) => piece.at),
  );
  const last = sumsOf(all.filter(({ at }) => at >= from - WEEK && at < from));
  const shipped = new Set(all.flatMap(({ project, run }) => (run ? [`${project} ${run}`] : [])));
  const { all: takes, by, back, known } = taking;
  /** Since when each repository counts: one that began later says nothing of the time before. */
  const starts = facts.projects.filter((p) => here({ project: p.id })).map((p) => p.counted ?? 0);
  const lines = new Set(finished.flatMap((p) => (p.pull ? [id(p.pull.repo, p.pull.number)] : [])));
  return {
    period: { weeks, from, to: Math.min(to, now) },
    sums: sumsOf(finished),
    before:
      weeks === 1 && first < from - WEEK && starts.every((at) => at <= from - WEEK)
        ? { finished: last.finished, checked: last.checked }
        : null,
    weeks: bars,
    better: finished
      .filter((piece) => piece.value && piece.proof.state === 'checked' && piece.back === null)
      .sort((a, b) => step(b.value!) - step(a.value!)),
    waiting: waitingOf(facts, now, at).filter(here),
    finished,
    earlier: [...by.keys()]
      .flatMap((key) => {
        const pull = back(key);
        // One that only took something back itself was no work, and what it took back is in again.
        if (!pull || takes.has(key) || !inside({ at: pull.merged! })) return [];
        const number = revertOf(pull.branch)!;
        // One that is a line of its own says it there.
        if (lines.has(id(pull.repo, number))) return [];
        const was = known.get(key) ?? pull;
        // Merged in this time and not counted here: from before the server heard of this repository.
        if (was !== pull && was.merged! >= from) return [];
        return [
          {
            project: at.projectOf(was, at.runsOf(null, was)),
            repo: pull.repo,
            number,
            by: pull.number,
            at: pull.merged!,
          },
        ];
      })
      .filter(here)
      .sort((a, b) => b.at - a.at),
    projects: facts.projects
      .filter(({ id }) => here({ project: id }))
      .map(({ id }) => ({ project: id, sums: sumsOf(finished.filter((p) => p.project === id)) }))
      .filter(({ sums }) => sums.finished > 0),
    without: learned(
      runs.filter(
        (run) =>
          run.state === 'done' &&
          run.kind !== 'explore' &&
          run.attempts > 0 &&
          !shipped.has(`${run.project} ${run.uid}`) &&
          (run.verdict === 'worse' ||
            run.verdict === 'not confirmed' ||
            (run.verdict !== 'confirmed' && run.kept === 0)),
      ),
    ),
    looked: learned(runs.filter((run) => run.state === 'done' && run.kind === 'explore')),
    tries: {
      measured: runs.reduce((n, run) => n + run.attempts, 0),
      kept: runs.reduce((n, run) => n + run.kept, 0),
    },
  };
}
