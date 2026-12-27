// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// How often shared notes reach and help agents (0.34, feature `note-use`, STEP2 R9).
//
// Each signed-in computer sends its own totals for notes in a team's project or handbook: how
// many of its agents' sessions a note reached, and how often an agent cited it. A total replaces
// the one before from the same sign-in, so a computer that sends everything again (after a new
// sign-in, or a restore) is counted once. The server adds them up over every sign-in and gives
// back only the sums, with how often a reviewer said the note again (github-rules.ts). No answer,
// page or export gives one computer's or one person's counts by themselves. A sum can still tell
// them: in a team of two, or by what it loses at a sign-out. The privacy page says so.
import {
  noteUseProblem,
  type NoteUseAnswer,
  type NoteUseBody,
  type NoteUseSum,
} from '@mypi/protocol';
import { fail, limited, type Route } from './ctx.js';
import { memberProjects, role, transaction, type Db, type Row } from './db.js';

/** The projects of a team (handbooks included) whose notes this person reads. */
function teamProjects(db: Db, me: string): string[] {
  return (
    db
      .prepare(
        `SELECT p.id FROM projects p JOIN teams t ON t.id = p.team
         JOIN json_each(?) mine ON mine.value = p.id WHERE t.personal = 0`,
      )
      .all(JSON.stringify(memberProjects(db, me))) as Row[]
  ).map((r) => String(r.id));
}
/** Whether a project belongs to a team, not to someone's private workspace. */
const ofTeam = (db: Db, project: string) =>
  !!db
    .prepare(
      'SELECT 1 FROM projects p JOIN teams t ON t.id = p.team WHERE p.id = ? AND t.personal = 0',
    )
    .get(project);

type Sums = Map<string, NoteUseSum>;
/**
 * The sums for the live notes of a project that have any: reached and cited added up over every
 * sign-in, and how often a reviewer said each again. Never one sign-in's own counts. `uids`: only
 * those notes, whatever else the project holds. Rows are added up from the index alone, and then
 * one record is looked up for each note with a sum (CROSS JOIN: in that order, never the other).
 */
function readSums(db: Db, project: string, uids?: string[]): Sums {
  const only = uids ? 'AND x.uid IN (SELECT value FROM json_each(?2))' : '';
  const args = uids ? [project, JSON.stringify(uids)] : [project];
  const live =
    "CROSS JOIN records r ON r.project = ?1 AND r.kind = 'note' AND r.uid = s.uid AND r.deleted = 0";
  const sums: Sums = new Map();
  const sum = (uid: string) => {
    const known = sums.get(uid) ?? { uid, reached: 0, cited: 0, again: 0 };
    sums.set(uid, known);
    return known;
  };
  for (const row of db
    .prepare(
      `SELECT s.uid, s.reached, s.cited FROM (SELECT x.uid, SUM(x.reached) AS reached,
         SUM(x.cited) AS cited FROM note_use x WHERE x.project = ?1 ${only} GROUP BY x.uid) s ${live}`,
    )
    .all(...args) as Row[])
    Object.assign(sum(String(row.uid)), {
      reached: Number(row.reached),
      cited: Number(row.cited),
    });
  for (const row of db
    .prepare(
      `SELECT s.uid, s.again FROM (SELECT x.uid, COUNT(*) AS again FROM github_said_again x
         WHERE x.project = ?1 ${only} GROUP BY x.uid) s ${live}`,
    )
    .all(...args) as Row[])
    sum(String(row.uid)).again = Number(row.again);
  return sums;
}
/** Some notes' sums, as they are now: what a page of notes asks for, or one note. */
export const useOf = (db: Db, project: string, uids: string[]): Sums =>
  uids.length && ofTeam(db, project) ? readSums(db, project, uids) : new Map();

/**
 * Adding up a whole project reads a row for each sign-in and note, so its sums are kept in
 * memory for a minute, however many people ask. `projects` and `sums`: the most kept at once;
 * the oldest go first. `signIns`: how many sign-ins of one person count for one project, the
 * newest ones. `reads`: how often a minute one sign-in may read one project's sums.
 */
export const USE_LIMITS = { keepMs: 60_000, projects: 50, sums: 200_000, signIns: 20, reads: 2 };
interface Kept {
  at: number;
  sums: Sums;
}
const kept = new WeakMap<Db, Map<string, Kept>>();
/** Forget the sums kept in memory: the next read adds them up again. */
export const forgetKeptSums = (db: Db) => void kept.delete(db);
/**
 * A project's sums, kept for a minute. `changed`: notes whose counts just changed, which are read
 * again here, so a computer finds its own new counts in the answer.
 */
function keptSums(db: Db, project: string, changed: string[] = []): NoteUseSum[] {
  let all = kept.get(db);
  if (!all) kept.set(db, (all = new Map()));
  const at = Date.now();
  let held = all.get(project);
  if (!held || at - held.at >= USE_LIMITS.keepMs || at < held.at) {
    all.delete(project);
    all.set(project, (held = { at, sums: readSums(db, project) }));
    let total = 0;
    for (const one of all.values()) total += one.sums.size;
    for (const [key, one] of all) {
      if (key === project || (all.size <= USE_LIMITS.projects && total <= USE_LIMITS.sums)) break;
      all.delete(key);
      total -= one.sums.size;
    }
  } else if (changed.length) {
    const now = readSums(db, project, changed);
    for (const uid of changed) {
      const sum = now.get(uid);
      if (sum) held.sums.set(uid, sum);
      else held.sums.delete(uid);
    }
  }
  return [...held.sums.values()].sort((a, b) => (a.uid < b.uid ? -1 : a.uid > b.uid ? 1 : 0));
}
/** A project's sums, for a member: none for a project in a private workspace. */
export const projectUse = (db: Db, project: string): NoteUseSum[] =>
  ofTeam(db, project) ? keptSums(db, project) : [];
/**
 * Of one person's sign-ins with counts for a project, the newest 20 count: the counts of any
 * older one go. So nobody can make a project's sums slow by signing in again and again.
 */
function keepNewest(db: Db, user: string, projects: Iterable<string>) {
  const signIns = (
    db
      .prepare(
        "SELECT id FROM tokens WHERE user = ? AND kind = 'device' ORDER BY created DESC, rowid DESC",
      )
      .all(user) as Row[]
  ).map((row) => String(row.id));
  if (signIns.length <= USE_LIMITS.signIns) return;
  const older = db.prepare(
    `SELECT mine.value AS id FROM json_each(?1) mine
     WHERE EXISTS (SELECT 1 FROM note_use x WHERE x.token = mine.value AND x.project = ?2)
     ORDER BY mine.key LIMIT -1 OFFSET ?3`,
  );
  const drop = db.prepare('DELETE FROM note_use WHERE token = ? AND project = ?');
  for (const project of projects)
    for (const row of older.all(JSON.stringify(signIns), project, USE_LIMITS.signIns) as Row[])
      drop.run(String(row.id), project);
}

/** Most bytes a call may send: 500 counts with uids of 200 characters, and room to spare. */
const MOST_BODY = 256_000;

export const NOTE_USE_ROUTES: Route[] = [
  {
    // A computer's own totals for shared notes. It sends at most once an hour, so one call a
    // minute is plenty; they count apart from its other calls.
    method: 'POST',
    path: 'notes/use',
    auth: 'device',
    scope: 'project',
    limit: 1,
    limitKey: ({ token }) => `note-use:${String(token.id)}`,
    maxBody: MOST_BODY,
    run(ctx, { user, token, body }): NoteUseAnswer {
      const problem = noteUseProblem(body);
      if (problem) fail(400, problem);
      const counts = (body as unknown as NoteUseBody).counts;
      const sign = String(token.id);
      // Only a live note in a team's project or handbook this person reads. Any other uid (a
      // private note, another team's, none at all) is passed over without a word.
      const found = ctx.db
        .prepare(
          `SELECT r.project, r.uid FROM records r
           WHERE r.project IN (SELECT value FROM json_each(?)) AND r.kind = 'note'
             AND r.uid IN (SELECT value FROM json_each(?)) AND r.deleted = 0`,
        )
        .all(
          JSON.stringify(teamProjects(ctx.db, String(user.id))),
          JSON.stringify(counts.map((c) => c.uid)),
        ) as Row[];
      const where = new Map<string, string[]>();
      for (const row of found)
        where.set(String(row.uid), [...(where.get(String(row.uid)) ?? []), String(row.project)]);
      const projects = new Map<string, string[]>();
      transaction(ctx.db, () => {
        const put = ctx.db.prepare(
          `INSERT INTO note_use(token, project, uid, reached, cited) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(token, project, uid) DO UPDATE SET reached = excluded.reached,
             cited = excluded.cited`,
        );
        for (const c of counts)
          for (const project of where.get(c.uid) ?? []) {
            put.run(sign, project, c.uid, c.reached, c.cited);
            projects.set(project, [...(projects.get(project) ?? []), c.uid]);
          }
        keepNewest(ctx.db, String(user.id), projects.keys());
      });
      return {
        sums: [...projects].flatMap(([project, uids]) => keptSums(ctx.db, project, uids)),
      };
    },
  },
  {
    // A project's sums, for a member: a computer that sends no counts still reads the team's. It
    // asks once an hour for each of its projects, so each has a low limit of its own, counted
    // only once the caller is known to read that project.
    method: 'GET',
    path: 'projects/:id/notes/use',
    auth: 'device',
    scope: 'project',
    run(ctx, { user, token, params }): NoteUseAnswer {
      const project = params.id!;
      if (!role(ctx.db, project, String(user.id)))
        fail(404, 'No such project, or you are not a member.');
      if (limited(ctx, `note-use-sums:${String(token.id)}:${project}`, USE_LIMITS.reads, true))
        fail(429, 'Too many requests. Wait a minute.');
      return { sums: projectUse(ctx.db, project) };
    },
  },
];
