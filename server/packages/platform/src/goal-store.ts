// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// What the server keeps of a team's board (0.36, STEP4 A8): who sees a goal, how it changes, and how it goes. The routes
// are in goals.ts, names of files in goal-files.ts, pull requests in goal-pulls.ts. What each column is for is said at step
// 18 in db.ts. The column of a card is never kept: it follows from the facts (`columnOf` in the protocol).
import { createHash } from 'node:crypto';
import {
  GOAL_LIMITS,
  lookerOf,
  type Goal,
  type GoalDetail,
  type GoalEvent,
  type GoalPerson,
  type GoalsAnswer,
} from '@mypi/protocol';
import { fail } from './ctx.js';
import {
  getMeta,
  lineWritten,
  memberProjects,
  now,
  readersOf,
  role,
  setMeta,
  type Db,
  type Row,
} from './db.js';

/** The one answer for a goal somebody cannot read, whether or not there is one. */
export const NO_GOAL = 'No such goal, or it is in a project you are not in.';

// ─── Who sees one ───────────────────────────────────────────────────────────────────────────────

/** The projects of a person that can have goals: those of their teams. Never a private one, and no handbook. */
export function goalProjects(db: Db, user: string): string[] {
  const teams = db.prepare(
    `SELECT 1 FROM projects p JOIN teams t ON t.id = p.team AND t.personal = 0
     WHERE p.id = ? AND p.remote NOT LIKE 'handbook:%'`,
  );
  return memberProjects(db, user)
    .filter((project) => teams.get(project))
    .sort();
}
const parsed = <T>(value: unknown): T | null =>
  value == null ? null : (JSON.parse(String(value)) as T);
export const toGoal = (row: Row): Goal => ({
  id: String(row.id),
  project: String(row.project),
  n: Number(row.n),
  text: String(row.text),
  why: row.why == null ? null : String(row.why),
  check: JSON.parse(String(row.check_)) as Goal['check'],
  from: String(row.origin) as Goal['from'],
  author: String(row.author),
  owner: row.owner == null ? null : String(row.owner),
  offered: row.offered == null ? null : String(row.offered),
  taken: row.taken == null ? null : Number(row.taken),
  run: parsed(row.run),
  branch: row.branch == null ? null : String(row.branch),
  passed: parsed(row.passed),
  failed: parsed(row.failed),
  pull: parsed(row.pull),
  done: parsed(row.done),
  aside: parsed(row.aside),
  created: Number(row.created),
  updated: Number(row.updated),
  seq: Number(row.seq),
});
/** A goal, when this person reads its project now; else "not found". */
export function goalOf(db: Db, id: string, me: string): Goal {
  const row = db.prepare('SELECT * FROM goals WHERE id = ?').get(id) as Row | undefined;
  return row && role(db, String(row.project), me) ? toGoal(row) : fail(404, NO_GOAL);
}
/** Who asks, as the protocol's rules want to know it. */
export const personIn = (db: Db, project: string, id: string): GoalPerson => ({
  id,
  leads: role(db, project, id) === 'owner',
});
/** Whether the one who is to look at it still can (`mayAct`). */
export const looks = (db: Db, goal: Goal): boolean => {
  const who = lookerOf(goal);
  const there = db.prepare('SELECT 1 FROM users WHERE id = ? AND disabled = 0');
  return !who || (!!role(db, goal.project, who) && !!there.get(who));
};
/** The names of everybody a goal names. */
export function namesFor(db: Db, goals: readonly (Goal | GoalDetail)[]): Record<string, string> {
  const ids = new Set<string>();
  for (const goal of goals) {
    for (const id of [
      goal.author,
      goal.owner,
      goal.offered,
      goal.aside?.by,
      goal.done?.by,
      goal.passed?.by,
    ])
      if (id) ids.add(id);
    const looker = lookerOf(goal);
    if (looker) ids.add(looker);
    for (const event of 'events' in goal ? goal.events : [])
      for (const id of [event.who, event.to]) if (id) ids.add(id);
  }
  return Object.fromEntries(
    (
      db
        .prepare('SELECT id, name FROM users WHERE id IN (SELECT value FROM json_each(?))')
        .all(JSON.stringify([...ids])) as Row[]
    ).map((row) => [String(row.id), String(row.name)]),
  );
}
/** The people who read a project, by name: to whom a goal can be offered. */
export const peopleIn = (db: Db, project: string): { id: string; name: string }[] =>
  (
    db
      .prepare(
        `SELECT id, name FROM users WHERE disabled = 0 AND id IN (SELECT value FROM json_each(?))
         ORDER BY name COLLATE NOCASE, id`,
      )
      .all(JSON.stringify([...readersOf(db, project)])) as Row[]
  ).map((row) => ({ id: String(row.id), name: String(row.name) }));

const toEvent = (row: Row): GoalEvent => ({
  at: Number(row.at),
  what: String(row.what) as GoalEvent['what'],
  who: row.who == null ? null : String(row.who),
  ...(parsed<Pick<GoalEvent, 'to' | 'value' | 'pull'>>(row.detail) ?? {}),
});
export function goalDetail(db: Db, goal: Goal, me: string): GoalDetail {
  const events = db
    .prepare('SELECT * FROM goal_events WHERE goal = ? ORDER BY id')
    .all(goal.id) as Row[];
  const follows = db
    .prepare('SELECT 1 FROM goal_follows WHERE goal = ? AND user = ?')
    .get(goal.id, me);
  return { ...goal, events: events.map(toEvent), follows: !!follows };
}

// ─── Hearing of changes ─────────────────────────────────────────────────────────────────────────

/** The most goals in one answer to `GET goals`. */
export const GOAL_PAGE = 200;
/** The projects the caller reads that can have goals, and who is in them. */
const placesFor = (db: Db, me: string, projects: readonly string[]) => {
  const name = db.prepare('SELECT name FROM projects WHERE id = ?');
  return projects.map((id) => ({
    id,
    name: String((name.get(id) as Row).name),
    leads: role(db, id, me) === 'owner',
    people: peopleIn(db, id),
  }));
};
const print = (places: unknown) =>
  createHash('sha256').update(JSON.stringify(places)).digest('hex').slice(0, 16);
/** Goals the caller follows that are done: Today says so until they press "Got it". */
export const newsFor = (db: Db, me: string, projects = goalProjects(db, me)): string[] =>
  (
    db
      .prepare(
        `SELECT g.id FROM goal_follows f JOIN goals g ON g.id = f.goal
         WHERE f.user = ? AND g.done IS NOT NULL AND g.aside IS NULL
           AND g.project IN (SELECT value FROM json_each(?)) ORDER BY g.updated DESC`,
      )
      .all(me, JSON.stringify(projects)) as Row[]
  ).map((row) => String(row.id));
/**
 * The goals a person reads that changed after a cursor, and those that were deleted since. `known`: the last `reads` that
 * the caller had. When it is another one now, they get the projects and people anew.
 */
export function goalsSince(db: Db, me: string, since: number, known = ''): GoalsAnswer {
  const projects = goalProjects(db, me);
  const places = placesFor(db, me, projects);
  const reads = print(places);
  const more = reads === known ? [] : places;
  const mine = JSON.stringify(projects);
  const rows = db
    .prepare(
      `SELECT id, seq, 0 AS gone FROM goals WHERE seq > ?1 AND project IN (SELECT value FROM json_each(?2))
       UNION ALL SELECT id, seq, 1 FROM goal_gone WHERE seq > ?1
         AND project IN (SELECT value FROM json_each(?2))
       ORDER BY seq LIMIT ?3`,
    )
    .all(since, mine, GOAL_PAGE + 1) as Row[];
  const page = rows.slice(0, GOAL_PAGE);
  const read = db.prepare('SELECT * FROM goals WHERE id = ?');
  const goals = page
    .filter((row) => !row.gone)
    .flatMap((row) => {
      const goal = read.get(String(row.id)) as Row | undefined;
      return goal ? [toGoal(goal)] : [];
    });
  return {
    goals,
    gone: page.filter((row) => row.gone).map((row) => String(row.id)),
    people: {
      ...namesFor(db, goals),
      ...Object.fromEntries(more.flatMap(({ people }) => people.map(({ id, name }) => [id, name]))),
    },
    news: newsFor(db, me, projects),
    cursor: Number(page.at(-1)?.seq ?? since),
    more: rows.length > GOAL_PAGE,
    reads,
    ...(reads === known
      ? {}
      : {
          places: places.map((place) => ({ ...place, people: place.people.map(({ id }) => id) })),
        }),
    epoch: getMeta<string>(db, 'epoch') ?? '',
  };
}
/** The names of files a person's computers sent, for their own download. */
export const yourFiles = (db: Db, me: string) =>
  (
    db
      .prepare(
        `SELECT p.name AS project, f.path, f.at FROM file_touches f JOIN projects p ON p.id = f.project
         WHERE f.user = ? ORDER BY f.at`,
      )
      .all(me) as Row[]
  ).map((row) => ({ project: String(row.project), path: String(row.path), at: Number(row.at) }));
/** All goals of a project, for its download. */
export const exportGoals = (db: Db, project: string): Omit<GoalDetail, 'follows'>[] =>
  (db.prepare('SELECT * FROM goals WHERE project = ? ORDER BY n').all(project) as Row[]).map(
    (row) => {
      const { follows: _follows, ...goal } = goalDetail(db, toGoal(row), '');
      return goal;
    },
  );

// ─── Changes ────────────────────────────────────────────────────────────────────────────────────

/** The next number of a change of any goal here. A computer asks for what came after the one it saw. */
const nextSeq = (db: Db): number => {
  const seq = (getMeta<number>(db, 'goal_seq') ?? 0) + 1;
  setMeta(db, 'goal_seq', seq);
  return seq;
};
const text = (value: unknown) => (value == null ? null : JSON.stringify(value));
export type NewEvent = Omit<GoalEvent, 'at'> & { at?: number };
/** Write a goal down as it is now, with what happened. Run it in a transaction. Returns it with its new number. */
export function saveGoal(
  db: Db,
  goal: Goal,
  events: readonly NewEvent[],
  { quiet = false } = {},
): Goal {
  const at = now();
  const next = { ...goal, updated: quiet ? goal.updated : at, seq: nextSeq(db) };
  const row = {
    text: next.text,
    why: next.why,
    check_: JSON.stringify(next.check),
    owner: next.owner,
    offered: next.offered,
    taken: next.taken,
    run: text(next.run),
    branch: next.branch,
    passed: text(next.passed),
    failed: text(next.failed),
    pull: text(next.pull),
    done: text(next.done),
    aside: text(next.aside),
    updated: next.updated,
    seq: next.seq,
  };
  const columns = Object.keys(row).map((name) => `${name} = ?`);
  db.prepare(`UPDATE goals SET ${columns.join(', ')} WHERE id = ?`).run(
    ...Object.values(row),
    next.id,
  );
  addEvents(db, goal.id, events, at);
  return next;
}
function addEvents(db: Db, goal: string, events: readonly NewEvent[], at: number) {
  const add = db.prepare(
    'INSERT INTO goal_events(goal, at, what, who, detail) VALUES (?, ?, ?, ?, ?)',
  );
  for (const { what, who, at: when = at, ...detail } of events) {
    add.run(goal, when, what, who, Object.keys(detail).length ? JSON.stringify(detail) : null);
    lineWritten(db, who);
  }
  if (events.length)
    db.prepare(
      `DELETE FROM goal_events WHERE goal = ?1 AND id NOT IN
         (SELECT id FROM goal_events WHERE goal = ?1 ORDER BY id DESC LIMIT ?2)`,
    ).run(goal, GOAL_LIMITS.events);
}
/** The next number in a project, which people call a goal by. A number is never given twice. */
const nextNumber = (db: Db, project: string): number =>
  Number(
    (
      db
        .prepare(
          `INSERT INTO goal_numbers(project, n) VALUES (?, 1)
           ON CONFLICT(project) DO UPDATE SET n = n + 1 RETURNING n`,
        )
        .get(project) as Row
    ).n,
  );
type NewGoal = Pick<
  Goal,
  'id' | 'project' | 'text' | 'why' | 'check' | 'from' | 'author' | 'owner' | 'offered'
>;
export function insertGoal(db: Db, goal: NewGoal): Goal {
  const at = now();
  db.prepare(
    `INSERT INTO goals(id, project, n, text, why, check_, origin, author, owner, offered, taken, created, updated, seq)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    goal.id,
    goal.project,
    nextNumber(db, goal.project),
    goal.text,
    goal.why,
    JSON.stringify(goal.check),
    goal.from,
    goal.author,
    goal.owner,
    goal.offered,
    goal.owner && at,
    at,
    at,
    nextSeq(db),
  );
  addEvents(
    db,
    goal.id,
    [
      { what: 'made', who: goal.author },
      ...(goal.owner ? [{ what: 'take', who: goal.owner } as const] : []),
      ...(goal.offered ? [{ what: 'offer', who: goal.author, to: goal.offered } as const] : []),
    ],
    at,
  );
  return toGoal(db.prepare('SELECT * FROM goals WHERE id = ?').get(goal.id) as Row);
}
/** What was known of the work on a goal that somebody gives back: the next one begins anew. */
export const unworked = (goal: Goal): Goal => ({
  ...goal,
  owner: null,
  offered: null,
  taken: null,
  run: null,
  branch: null,
  passed: null,
  failed: null,
  pull: null,
});
/** How many goals a person wrote in a while, deleted ones too. */
export function wroteTooMany(db: Db, me: string): boolean {
  const since = (ms: number) =>
    Number(
      (
        db
          .prepare(
            `SELECT (SELECT COUNT(*) FROM goals WHERE author = ?1 AND created > ?2)
               + (SELECT COUNT(*) FROM goal_gone WHERE author = ?1 AND created > ?2) AS n`,
          )
          .get(me, now() - ms) as Row
      ).n,
    );
  return since(3_600_000) >= GOAL_LIMITS.perHour || since(86_400_000) >= GOAL_LIMITS.perDay;
}

// ─── Going ──────────────────────────────────────────────────────────────────────────────────────

/** Delete a goal, words and all. Its id stays, so that a computer that was off removes its copy. */
export function deleteGoal(db: Db, goal: Goal) {
  db.prepare(
    'INSERT OR REPLACE INTO goal_gone(id, project, author, created, seq) VALUES (?, ?, ?, ?, ?)',
  ).run(goal.id, goal.project, goal.author, goal.created, nextSeq(db));
  db.prepare('DELETE FROM goals WHERE id = ?').run(goal.id);
}
/**
 * Someone cannot read a project any more: what they had there is free again, what they were offered is not theirs to
 * take, and the names of files their computers sent go. What they wrote stays, as their notes do.
 */
export function leaveGoals(db: Db, project: string, user: string) {
  const rows = db
    .prepare('SELECT * FROM goals WHERE project = ?1 AND (owner = ?2 OR offered = ?2)')
    .all(project, user) as Row[];
  for (const goal of rows.map(toGoal)) {
    if (goal.owner !== user) saveGoal(db, { ...goal, offered: null }, [], { quiet: true });
    // What is over stays as it was.
    else if (goal.done) saveGoal(db, { ...goal, owner: null }, [], { quiet: true });
    else saveGoal(db, unworked(goal), [{ what: 'left', who: user }]);
  }
  db.prepare(
    'DELETE FROM goal_follows WHERE user = ? AND goal IN (SELECT id FROM goals WHERE project = ?)',
  ).run(user, project);
  forgetFiles(db, project, user);
}
/** The names of files somebody's computers sent of a project, and their yes to it. */
export function forgetFiles(db: Db, project: string, user: string) {
  for (const table of ['file_touches', 'file_yes'])
    db.prepare(`DELETE FROM ${table} WHERE project = ? AND user = ?`).run(project, user);
}
/** The goals somebody wrote in a project and nobody has, when an owner removes them with their notes. */
export function deleteGoalsOf(db: Db, project: string, author: string) {
  const rows = db
    .prepare(
      'SELECT * FROM goals WHERE project = ? AND author = ? AND (owner IS NULL OR owner = author)',
    )
    .all(project, author) as Row[];
  for (const row of rows) deleteGoal(db, toGoal(row));
}
/** An account is deleted. By hand, since its row in `users` stays. */
export function forgetAccountGoals(db: Db, user: string) {
  const rows = db
    .prepare(
      `SELECT DISTINCT project FROM goals WHERE owner = ?1 OR offered = ?1
       UNION SELECT project FROM file_yes WHERE user = ?1 UNION SELECT project FROM file_touches WHERE user = ?1`,
    )
    .all(user) as Row[];
  for (const { project } of rows) leaveGoals(db, String(project), user);
  db.prepare('DELETE FROM goal_follows WHERE user = ?').run(user);
}
/**
 * At the server's start: goals of people who left while a release from before 0.36 ran on this data (a rollback), which
 * knew nothing of them.
 */
export function forgetLeftGoals(db: Db) {
  const rows = db
    .prepare(
      `SELECT DISTINCT project, user FROM (
         SELECT project, owner AS user FROM goals WHERE owner IS NOT NULL AND done IS NULL
         UNION SELECT project, offered FROM goals WHERE offered IS NOT NULL
         UNION SELECT project, user FROM file_yes UNION SELECT project, user FROM file_touches)`,
    )
    .all() as Row[];
  for (const { project, user } of rows)
    if (!role(db, String(project), String(user))) leaveGoals(db, String(project), String(user));
}
