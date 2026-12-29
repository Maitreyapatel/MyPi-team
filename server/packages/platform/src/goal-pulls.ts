// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Pull requests move cards (0.36, STEP4 A2). A goal finds its pull request by the repository and the branch its owner's
// computer named. Merged: the goal is done. A new commit after the check: it is at work again (`changedSince` in the
// protocol). Only a pull request of a repository that the goal's own team counts, and never one from a fork: anybody can
// open one there under any branch's name.
import { PULL_WAS, runEnded, type Goal, type GoalPull } from '@mypi/protocol';
import type { Ctx } from './ctx.js';
import { transaction, type Db, type Row } from './db.js';
import { plainKey } from './github-installations.js';
import { onPull, pullByNumber, pullFor, type Pull, type PullChange } from './github-pulls.js';
import { saveGoal, toGoal, type NewEvent } from './goal-store.js';

/** A pull request as a goal shows it. `last`: how the goal had it, with the commits it held before. */
function shown(pull: Pull, last: GoalPull | null = null): GoalPull {
  const same = last?.head === pull.head;
  const was = [...(last?.was ?? []), ...(last && !same ? [last.head] : [])]
    .filter((head) => head !== pull.head)
    .slice(-PULL_WAS);
  return {
    number: pull.number,
    state: pull.merged ? 'merged' : pull.closed ? 'closed' : 'open',
    head: pull.head,
    headAt: last && same ? last.headAt : pull.updated,
    ...(was.length ? { was } : {}),
  };
}
/** The project's repository and team, when it has a repository. */
function placeOf(db: Db, project: string): { repo: string; team: string } | null {
  const row = db.prepare('SELECT remote, team FROM projects WHERE id = ?').get(project) as
    | Row
    | undefined;
  return row ? { repo: plainKey(String(row.remote)), team: String(row.team) } : null;
}
/** One that was over before the goal was taken is another's, whatever is said of it now. */
const others = (goal: Goal, pull: Pull) =>
  (pull.closed ?? pull.merged ?? Infinity) < (goal.taken ?? 0);
/** The newest pull request of a branch that says something of this goal, or null. */
function ofBranch(ctx: Ctx, goal: Goal, branch: string): Pull | null {
  const place = placeOf(ctx.db, goal.project);
  const pull = place && pullFor(ctx, place.repo, branch, { team: place.team });
  return pull && !others(goal, pull) ? pull : null;
}
/** What a pull request makes of its goal, and what is said of that. Merged: the goal is done. */
function withPull(goal: Goal, pull: Pull): [Goal, NewEvent[]] {
  const last = goal.pull?.number === pull.number ? goal.pull : null;
  const next = shown(pull, last);
  const events: NewEvent[] = [];
  const say = (what: NewEvent['what']) => events.push({ what, who: null, pull: next.number });
  if (!last || (last.state !== 'open' && next.state === 'open')) say('opened');
  if (next.state !== 'open' && last?.state !== next.state) say(next.state);
  const unseen = goal.passed && last && last.head !== next.head && goal.passed.commit !== next.head;
  if (unseen && next.state === 'open') say('commit');
  return [
    {
      ...goal,
      pull: next,
      ...(next.state === 'merged' && !goal.done
        ? {
            done: { at: pull.merged!, how: 'merged' as const },
            run: runEnded(goal),
            offered: null,
          }
        : {}),
    },
    events,
  ];
}
/** The goal's computer just named its branch: the pull request that is there already, also when it is merged by now. */
export function pullOfBranch(ctx: Ctx, goal: Goal, branch: string): [Goal, NewEvent[]] {
  const pull = ofBranch(ctx, goal, branch);
  return pull ? withPull({ ...goal, pull: null }, pull) : [{ ...goal, pull: null }, []];
}
/** GitHub said that something happened to a pull request: the goals of its branch follow. */
export function followPull(ctx: Ctx, change: PullChange) {
  const { db } = ctx;
  const goals = (
    db
      .prepare('SELECT * FROM goals WHERE branch = ? AND owner IS NOT NULL')
      .all(change.branch) as Row[]
  ).map(toGoal);
  for (const goal of goals) {
    // Of one whose owner said that it is done, only its own pull request still shows how it ended.
    if (goal.done && goal.pull?.number !== change.number) continue;
    // The one it has stays until it is over: two of one branch do not take turns.
    if (goal.pull && goal.pull.number !== change.number && goal.pull.state === 'open') continue;
    const place = placeOf(db, goal.project);
    if (place?.repo !== change.repo) continue;
    let pull = pullByNumber(ctx, place.repo, change.number, { team: place.team });
    if (!pull || pull.fork || pull.repoId !== change.repoId || others(goal, pull)) continue;
    // It was closed, and another one of the branch is open, or was merged meanwhile.
    if (pull.closed && !pull.merged && !goal.done) {
      const other = ofBranch(ctx, goal, change.branch);
      if (other && (other.merged || !other.closed)) pull = other;
    }
    const last = goal.pull?.number === pull.number ? goal.pull : null;
    const [next, events] = withPull(goal, pull);
    if (last && last.state === next.pull!.state && last.head === next.pull!.head) continue;
    transaction(db, () => saveGoal(db, next, events));
    ctx.live.send(goal.project, 'goal', { id: goal.id });
  }
}
let listening = false;
/** Be told of pull requests, once for the process, as the cards are (`listenForPulls`). */
export function goalsFollowPulls() {
  if (!listening) onPull(followPull);
  listening = true;
}
