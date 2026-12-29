// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// A team's board (0.36, STEP4, feature `goals`): one set of handlers for computers (`/v1`) and the dashboard (`/app/api`).
// Shapes, sizes, who may do what and the column of a card are the protocol's (vendored goals.ts).
//
// Three rules hold everything here:
// - Whoever reads a project reads its goals, and nobody else learns that there are any (`goalOf`).
// - Nobody moves a card. People do what `mayAct` allows, and the owner's own computer says whether the goal's check passed.
//   A page of the dashboard never can.
// - A number that was asked for is compared here, not taken on trust.
import {
  actProblem,
  GOAL_CODES,
  goalCard,
  goalProblem,
  goalPage as pageOf,
  lapsed,
  mayAct,
  runEnded,
  runNow,
  toldProblem,
  GOAL_LIMITS,
  type ActBody,
  type BoardView,
  type Goal,
  type GoalBody,
  type GoalDetail,
  type GoalsAnswer,
  type GoalPage,
  type ToldBody,
} from '@mypi/protocol';
import { fail, type Call, type Ctx, type Route } from './ctx.js';
import { now, role, transaction, type Db, type Row } from './db.js';
import { FILE_ROUTES, filesView, headsUpFor } from './goal-files.js';
import { pullOfBranch } from './goal-pulls.js';
import {
  deleteGoal,
  goalDetail,
  goalOf,
  goalProjects,
  goalsSince,
  insertGoal,
  looks,
  namesFor,
  newsFor,
  peopleIn,
  personIn,
  saveGoal,
  toGoal,
  unworked,
  wroteTooMany,
  type NewEvent,
} from './goal-store.js';
import { costOf, needRoom } from './room.js';

const me = (call: Call) => String(call.user.id);
const movedOn = (message = 'This goal is not as you saw it. Look at it again.'): never =>
  fail(409, message, GOAL_CODES.movedOn);
/** Tell the project's people that a goal changed. */
const tell = (ctx: Ctx, { project, id }: Pick<Goal, 'project' | 'id'>) =>
  ctx.live.send(project, 'goal', { id });
/** One change of a goal in one transaction. Then its people hear of it, and the caller reads it. */
function change(ctx: Ctx, call: Call, run: (goal: Goal) => Goal | null): GoalDetail {
  const { db } = ctx;
  const done = transaction(db, () => {
    const goal = goalOf(db, call.params.goal!, me(call));
    const next = run(goal);
    return { news: !!next, detail: goalDetail(db, next ?? goal, me(call)) };
  });
  if (done.news) tell(ctx, done.detail);
  return done.detail;
}

/** Put a goal on the board. The same one sent again changes nothing. */
function addGoal(ctx: Ctx, call: Call): GoalDetail {
  const { db } = ctx;
  const project = call.params.id!;
  // Before anything else is judged: whoever is not in it learns nothing.
  if (!role(db, project, me(call))) fail(404, 'No such project, or you are not a member.');
  const problem = goalProblem(call.body);
  if (problem) fail(400, problem);
  const body = call.body as unknown as GoalBody;
  const { goal, fresh } = transaction(db, () => {
    const there = db.prepare('SELECT * FROM goals WHERE id = ?').get(body.id) as Row | undefined;
    if (there) {
      const same = there.author === me(call) && there.project === project;
      return same
        ? { goal: toGoal(there), fresh: false }
        : fail(409, 'There is another goal with this id.');
    }
    if (db.prepare('SELECT 1 FROM goal_gone WHERE id = ?').get(body.id))
      fail(409, 'This goal was deleted.');
    if (!goalProjects(db, me(call)).includes(project))
      fail(409, 'Only a project of a team has a board. Share it with your team first.');
    if (body.offer) {
      if (body.offer === me(call)) fail(400, 'That is you. Take it instead.');
      if (!role(db, project, body.offer)) fail(400, 'That person is not in this project.');
    }
    if (body.check.kind === 'look' && body.check.who && !role(db, project, body.check.who))
      fail(400, 'Who looks at it has to be in this project.');
    if (wroteTooMany(db, me(call)))
      fail(429, 'You wrote many goals in a short time. Wait a while, then try again.');
    const { n } = db
      .prepare('SELECT COUNT(*) AS n FROM goals WHERE project = ?')
      .get(project) as Row;
    if (Number(n) >= GOAL_LIMITS.perProject)
      fail(
        409,
        `A project holds at most ${GOAL_LIMITS.perProject.toLocaleString('en-US')} goals. Delete old ones first.`,
      );
    needRoom(ctx, call.user, costOf(body.text, body.why ?? '', body.check));
    const goal = insertGoal(db, {
      id: body.id,
      project,
      text: body.text.trim(),
      why: body.why?.trim() ?? null,
      check: body.check,
      from: body.from ?? 'person',
      author: me(call),
      owner: body.take ? me(call) : null,
      offered: body.offer ?? null,
    });
    return { goal, fresh: true };
  });
  if (fresh) tell(ctx, goal);
  return goalDetail(db, goal, me(call));
}

/** What an act makes of a goal, with what happened. Whether this person may was asked before. */
function acted(db: Db, goal: Goal, who: string, body: ActBody): [Goal, NewEvent[]] {
  const did = (next: Partial<Goal>, more: Partial<NewEvent> = {}): [Goal, NewEvent[]] => [
    { ...goal, ...next },
    [{ what: body.act, who, ...more }],
  ];
  const at = now();
  switch (body.act) {
    case 'take':
      return did({ owner: who, offered: null, taken: at, run: null });
    case 'offer': {
      const to = body.to!;
      if (to === goal.owner) fail(400, 'It is theirs already.');
      if (!role(db, goal.project, to)) fail(400, 'That person is not in this project.');
      return did({ offered: to }, { to });
    }
    case 'refuse':
      return did({ offered: null });
    case 'free':
      return did(unworked(goal));
    case 'aside':
      return did({ aside: { at, by: who }, offered: null });
    case 'back':
      return did({ aside: null });
    case 'done':
      return did({ done: { at, how: 'said', by: who }, offered: null, run: runEnded(goal) });
    case 'again': {
      // Nobody's when its owner left the project since. The work on it begins now: nothing from before counts for it.
      const owner = goal.owner && role(db, goal.project, goal.owner) ? goal.owner : null;
      const taken = owner ? at : null;
      const anew = { done: null, passed: null, failed: null, branch: null, pull: null };
      return did({ ...anew, owner, taken });
    }
    case 'good':
      if (goal.pull?.state === 'open' && body.saw !== goal.pull.head)
        movedOn('A new commit came since you looked. Look at it again.');
      return did({
        passed: { how: 'look', at, by: who, ...(goal.pull ? { commit: goal.pull.head } : {}) },
        failed: null,
      });
    case 'not-good':
      return did({ passed: null, failed: { at } });
    case 'edit': {
      const check = body.check ?? goal.check;
      if (check.kind === 'look' && check.who && !role(db, goal.project, check.who))
        fail(400, 'Who looks at it has to be in this project.');
      const why = body.why === undefined ? goal.why : (body.why?.trim() ?? null);
      return did({ text: body.text?.trim() ?? goal.text, why, check });
    }
  }
}
function act(ctx: Ctx, call: Call): GoalDetail {
  goalOf(ctx.db, call.params.goal!, me(call));
  const problem = actProblem(call.body);
  if (problem) fail(400, problem);
  const body = call.body as unknown as ActBody;
  return change(ctx, call, (goal) => {
    const { db } = ctx;
    if (!mayAct(body.act, goal, personIn(db, goal.project, me(call)), looks(db, goal))) movedOn();
    if (body.act === 'edit')
      needRoom(ctx, call.user, costOf(body.text ?? '', body.why ?? '', body.check ?? ''));
    return saveGoal(db, ...acted(db, goal, me(call), body));
  });
}

/** Two times that a computer said of one moment differ by how long each call took. */
const SAME_MS = 10_000;
/** A result is older than another by more than that before it is left out: how long a call took is in both times. */
const SLACK_MS = 5_000;
/** Whether a number is what was asked for. Without a target, any better than at the start is. */
function reached({ check }: Goal, value: number): boolean {
  if (check.kind !== 'number') return true;
  const { target, now: start, direction } = check;
  if (target !== null) return direction === 'lower' ? value <= target : value >= target;
  return start === null || (direction === 'lower' ? value < start : value > start);
}
/** What the owner's computer says of the goal's check. The dashboard has no such route. */
function told(ctx: Ctx, call: Call): GoalDetail {
  goalOf(ctx.db, call.params.goal!, me(call));
  const problem = toldProblem(call.body);
  if (problem) fail(400, problem);
  const body = call.body as unknown as ToldBody;
  return change(ctx, call, (goal) => {
    // It has another owner since, or is over: the computer stops telling. One that is set aside may come back.
    if (goal.owner !== me(call) || goal.done) movedOn();
    if (goal.check.kind === 'look' && (body.passed || body.failed))
      fail(400, 'Someone looks at this goal. No computer can say that it is done.');
    const { passed, failed, run, branch } = body;
    if (goal.check.kind === 'number' && passed && passed.value === undefined)
      fail(400, 'Say which number was reached.');
    if (passed?.value !== undefined && !reached(goal, passed.value))
      fail(400, 'That number is not what the goal asks for.');
    // A last word of a run whose place another one took, maybe on another computer of theirs.
    if (run?.ended && goal.run && goal.run.uid !== run.uid) return null;
    // While its pull request is open, a check on another branch is about other work. Only a run that was started for the
    // goal takes it to a branch of its own.
    if (!run && branch != null && branch !== goal.branch && goal.pull?.state === 'open')
      return null;
    let next = { ...goal };
    const events: NewEvent[] = [];
    if (run !== undefined) {
      const at = runNow(goal);
      if (run && !run.ended && run.uid !== goal.run?.uid) events.push({ what: 'run', who: null });
      if (at && (!run || run.ended)) events.push({ what: 'run-ended', who: null });
      next.run = run;
    }
    // The newest result counts, whenever it arrives: a computer that was off, or a second one, may tell of an older one. And
    // one from before the goal was taken says nothing of the work on it.
    const newest = Math.max(goal.taken ?? 0, goal.passed?.at ?? 0, goal.failed?.at ?? 0);
    const time = (ago: number) => now() - ago;
    const older = (ago: number) => time(ago) < newest - SLACK_MS;
    const since = (ago: number) => Math.max(goal.taken ?? 0, time(ago));
    const last = goal.passed;
    // The same pass, said again with the commit that holds it. On another commit it is another one, however soon.
    const again =
      !!passed &&
      last?.how === passed.how &&
      last.value === passed.value &&
      (!last.commit || !passed.commit || last.commit === passed.commit) &&
      Math.abs(last.at - time(passed.ago)) < SAME_MS;
    const late = (!!failed && older(failed.ago)) || (!!passed && !again && older(passed.ago));
    if (failed && !late) {
      const { ago, value } = failed;
      if (value !== undefined && value !== goal.failed?.value)
        events.push({ what: 'number', who: null, value });
      else if (value === undefined && !goal.failed) events.push({ what: 'failed', who: null });
      next.failed = { at: since(ago), ...(value === undefined ? {} : { value }) };
      next.passed = null;
    } else if (failed === null) next.failed = null;
    if (passed && !late) {
      const { ago, how, commit, of, value } = passed;
      if (!again)
        events.push({ what: 'passed', who: null, ...(value === undefined ? {} : { value }) });
      next.passed = {
        how,
        at: again ? last.at : since(ago),
        ...(commit ? { commit } : again && last.commit ? { commit: last.commit } : {}),
        ...(of ? { of } : {}),
        ...(value === undefined ? {} : { value }),
      };
      next.failed = null;
    } else if (passed === null) next.passed = null;
    if (branch !== undefined && branch !== goal.branch && !late) {
      next.branch = branch;
      if (branch) {
        const [with_, more] = pullOfBranch(ctx, next, branch);
        next = with_;
        events.push(...more);
      } else next.pull = null;
    }
    return saveGoal(ctx.db, next, events);
  });
}
function follow(ctx: Ctx, call: Call) {
  const goal = goalOf(ctx.db, call.params.goal!, me(call));
  const { on } = call.body;
  if (typeof on !== 'boolean') fail(400, 'Send { on: true } or { on: false }.');
  ctx.db
    .prepare(
      on
        ? 'INSERT OR IGNORE INTO goal_follows(goal, user) VALUES (?, ?)'
        : 'DELETE FROM goal_follows WHERE goal = ? AND user = ?',
    )
    .run(goal.id, me(call));
  // Only their own computers: who follows what is nobody else's.
  ctx.live.tell(me(call), 'goal', { project: goal.project, id: goal.id });
  return { ok: true };
}
function removeGoal(ctx: Ctx, call: Call) {
  const { db } = ctx;
  const goal = transaction(db, () => {
    const goal = goalOf(db, call.params.goal!, me(call));
    if (!mayAct('delete', goal, personIn(db, goal.project, me(call))))
      fail(403, 'Only an owner of the project deletes a goal that somebody has.');
    deleteGoal(db, goal);
    return goal;
  });
  tell(ctx, goal);
  return { ok: true };
}
/** The caller's goals that changed since a cursor, and those deleted since. */
function listGoals(ctx: Ctx, call: Call): GoalsAnswer {
  const since = Math.floor(Number(call.query.get('since')));
  const known = call.query.get('reads') ?? '';
  return goalsSince(ctx.db, me(call), Number.isSafeInteger(since) && since > 0 ? since : 0, known);
}
const readGoal = (ctx: Ctx, call: Call): GoalDetail =>
  goalDetail(ctx.db, goalOf(ctx.db, call.params.goal!, me(call)), me(call));

// ─── For the dashboard's pages ──────────────────────────────────────────────────────────────────

/** The board. Done goals go from it after two weeks; `?all=1` has every goal, those set aside too. */
export const readBoard = (ctx: Ctx, call: Call): BoardView =>
  boardOf(ctx, me(call), call.query.get('all') === '1');
/** One person's board, for its page and for Today. */
export function boardOf(ctx: Ctx, reader: string, all = false): BoardView {
  const { db } = ctx;
  const projects = goalProjects(db, reader);
  const name = db.prepare('SELECT name FROM projects WHERE id = ?');
  const goals = (
    db
      .prepare(
        `SELECT * FROM goals WHERE project IN (SELECT value FROM json_each(?1))
         ${all ? '' : "AND aside IS NULL AND (done IS NULL OR json_extract(done, '$.at') > ?2)"}
         ORDER BY updated DESC LIMIT ${GOAL_LIMITS.perProject}`,
      )
      .all(JSON.stringify(projects), ...(all ? [] : [now() - GOAL_LIMITS.doneMs])) as Row[]
  )
    .map(toGoal)
    .filter((goal) => all || !lapsed(goal));
  const names = namesFor(db, goals);
  const people = new Map(projects.map((id) => [id, personIn(db, id, reader)]));
  return {
    cards: goals.map((goal) => goalCard(goal, names, people.get(goal.project)!, looks(db, goal))),
    places: projects.map((id) => ({
      id,
      name: String((name.get(id) as Row).name),
      people: peopleIn(db, id),
    })),
    me: reader,
    news: newsFor(db, reader, projects),
    headsUp: headsUpFor(ctx, reader),
    files: filesView(ctx),
  };
}
/** One goal as its page shows it. */
export function goalPage(ctx: Ctx, goal: Goal, reader: string): GoalPage {
  const { db } = ctx;
  const detail = goalDetail(db, goal, reader);
  const place = db.prepare('SELECT id, name FROM projects WHERE id = ?').get(goal.project) as Row;
  return pageOf(
    detail,
    namesFor(db, [detail]),
    personIn(db, goal.project, reader),
    { id: String(place.id), name: String(place.name) },
    peopleIn(db, goal.project),
    looks(db, goal),
  );
}
/** The dashboard's answers are the page's: whatever was done, it shows the goal as it is now. */
const paged = (run: (ctx: Ctx, call: Call) => GoalDetail) => (ctx: Ctx, call: Call) =>
  goalPage(ctx, run(ctx, call), me(call));

/** The routes, for computers or for the dashboard. They count apart from a sign-in's other calls, as threads do. */
const routes = (auth: 'device' | 'web'): Route[] => {
  const each = {
    auth,
    limit: auth === 'device' ? 120 : 300,
    limitKey: ({ token }: { token: Row }) => `goals:${String(token.id)}`,
    maxBody: 16_000,
  };
  const project = { ...each, scope: 'project' as const };
  const web = auth === 'web';
  const page = (run: (ctx: Ctx, call: Call) => GoalDetail) => (web ? paged(run) : run);
  return [
    {
      ...each,
      scope: 'self',
      method: 'GET',
      path: web ? 'board' : 'goals',
      run: web ? readBoard : listGoals,
    },
    { ...project, method: 'POST', path: 'projects/:id/goals', run: page(addGoal) },
    { ...project, method: 'GET', path: 'goals/:goal', run: page(readGoal) },
    { ...project, method: 'POST', path: 'goals/:goal/act', run: page(act) },
    { ...project, method: 'PUT', path: 'goals/:goal/follow', run: follow },
    { ...project, method: 'DELETE', path: 'goals/:goal', run: removeGoal },
    ...(web ? [] : [{ ...project, method: 'PUT', path: 'goals/:goal/told', run: told } as Route]),
    ...FILE_ROUTES(auth, each),
  ];
};
/** `/v1`: for computers. */
export const GOAL_ROUTES = routes('device');
/** `/app/api`: for the dashboard. */
export const APP_GOAL_ROUTES = routes('web');
