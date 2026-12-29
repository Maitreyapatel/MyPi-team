// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// The heads-up (0.36, STEP4 A5, feature `files`): names of files that people's agents are about to change, so that a
// teammate's agent hears of it before it changes the same one. A name is all that ever comes here, and only from somebody
// who said yes for that project. Only people who said yes there too get it. It goes after three days.
//
// On MyPi Cloud nothing of this is taken before the day the privacy page named (`FILE_NAMES` in legal.ts).
import {
  FILE_LIMITS,
  filesProblem,
  type BoardView,
  type FilesAnswer,
  type FilesBody,
  type HeadsUp,
} from '@mypi/protocol';
import { fail, type Call, type Ctx, type Route } from './ctx.js';
import { now, role, transaction, type Db, type Row } from './db.js';
import { forgetFiles, goalProjects } from './goal-store.js';
import { FILE_NAMES } from './legal.js';
import { needDisk } from './room.js';

const me = (call: Call) => String(call.user.id);
/** From when on this server takes names of files. */
export const filesFrom = (mode: Ctx['mode']): number =>
  mode === 'cloud' ? Date.parse(`${FILE_NAMES.from} UTC`) : 0;
export const filesOpen = (ctx: Pick<Ctx, 'filesFrom'>): boolean => now() >= ctx.filesFrom;
export const filesView = (ctx: Pick<Ctx, 'filesFrom'>): BoardView['files'] =>
  filesOpen(ctx) ? { open: true, from: null } : { open: false, from: FILE_NAMES.from };
const needOpen = (ctx: Ctx) => {
  if (!filesOpen(ctx))
    fail(409, `Names of files can go here from ${FILE_NAMES.from} on. The privacy page says why.`);
};
/** The caller's project, when it can have a board. */
function placeOf(ctx: Ctx, call: Call): string {
  const project = call.params.id!;
  if (!role(ctx.db, project, me(call))) fail(404, 'No such project, or you are not a member.');
  if (!goalProjects(ctx.db, me(call)).includes(project))
    fail(409, 'Only a project of a team has this.');
  return project;
}
/**
 * Say yes, or take it back: then the names that this person's computers sent are gone at once. The dashboard only takes
 * it back. Whether names of files leave a computer is said at that computer, not by whoever has a browser signed in.
 */
const sayYes = (auth: 'device' | 'web') => (ctx: Ctx, call: Call) => {
  const project = placeOf(ctx, call);
  const { on } = call.body;
  if (typeof on !== 'boolean') fail(400, 'Send { on: true } or { on: false }.');
  if (on && auth === 'web')
    fail(409, "Say yes at your computer: `mypi board heads-up on` in the project's folder.");
  if (on) needOpen(ctx);
  transaction(ctx.db, () => {
    if (!on) return forgetFiles(ctx.db, project, me(call));
    ctx.db
      .prepare('INSERT OR IGNORE INTO file_yes(project, user, at) VALUES (?, ?, ?)')
      .run(project, me(call), now());
  });
  ctx.live.send(project, 'files');
  return { ok: true };
};
function takeNames(ctx: Ctx, call: Call) {
  const project = placeOf(ctx, call);
  needOpen(ctx);
  const problem = filesProblem(call.body);
  if (problem) fail(400, problem);
  const { files, goal } = call.body as unknown as FilesBody;
  const { db } = ctx;
  if (!saidYes(db, project, me(call))) fail(409, 'You have not said yes to this for the project.');
  if (goal && !db.prepare('SELECT 1 FROM goals WHERE id = ? AND project = ?').get(goal, project))
    fail(400, 'There is no such goal in this project.');
  needDisk(ctx);
  transaction(db, () => {
    const put = db.prepare(
      `INSERT INTO file_touches(project, user, path, at, goal) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(project, user, path) DO UPDATE SET at = max(at, excluded.at), goal = excluded.goal`,
    );
    for (const { path, ago } of files)
      if (ago < FILE_LIMITS.keepMs)
        put.run(project, me(call), path, now() - Math.floor(ago), goal ?? null);
    // The oldest go when there are too many.
    db.prepare(
      `DELETE FROM file_touches WHERE project = ?1 AND user = ?2 AND path NOT IN
         (SELECT path FROM file_touches WHERE project = ?1 AND user = ?2 ORDER BY at DESC LIMIT ?3)`,
    ).run(project, me(call), FILE_LIMITS.perPerson);
  });
  ctx.live.send(project, 'files');
  return { ok: true };
}
const saidYes = (db: Db, project: string, user: string) =>
  !!db.prepare('SELECT 1 FROM file_yes WHERE project = ? AND user = ?').get(project, user);
/** Where the caller said yes, and what teammates who did so too have changed there lately. */
function readFiles(ctx: Ctx, call: Call): FilesAnswer {
  const { db } = ctx;
  const projects = filesOpen(ctx)
    ? goalProjects(db, me(call)).filter((project) => saidYes(db, project, me(call)))
    : [];
  const others = db.prepare('SELECT COUNT(*) AS n FROM file_yes WHERE project = ? AND user != ?');
  const files = touched(db, projects, me(call));
  return {
    yes: projects.map((project) => ({
      project,
      others: Number((others.get(project, me(call)) as Row).n),
    })),
    files: files.map(({ name: _name, sentence: _sentence, ...file }) => file),
    people: Object.fromEntries(files.map(({ user, name }) => [user, name])),
    // So that a computer can say from when on.
    ...(filesOpen(ctx) ? {} : { from: FILE_NAMES.from }),
  };
}
/** Files that others changed in these projects, the newest first. */
const touched = (db: Db, projects: string[], user: string) =>
  (
    db
      .prepare(
        `SELECT f.*, u.name, g.text FROM file_touches f JOIN users u ON u.id = f.user
         LEFT JOIN goals g ON g.id = f.goal
         WHERE f.project IN (SELECT value FROM json_each(?)) AND f.user != ? AND f.at > ? ORDER BY f.at DESC`,
      )
      .all(JSON.stringify(projects), user, now() - FILE_LIMITS.keepMs) as Row[]
  ).map((row) => ({
    project: String(row.project),
    path: String(row.path),
    user: String(row.user),
    ago: Math.max(0, now() - Number(row.at)),
    goal: row.goal == null ? null : String(row.goal),
    name: String(row.name),
    sentence: row.text == null ? null : String(row.text),
  }));
/** The files that somebody and a teammate are both changing: the board's line. */
export function headsUpFor(ctx: Ctx, user: string): HeadsUp[] {
  if (!filesOpen(ctx)) return [];
  const { db } = ctx;
  const mine = new Set(
    (
      db
        .prepare('SELECT project, path FROM file_touches WHERE user = ? AND at > ?')
        .all(user, now() - FILE_LIMITS.keepMs) as Row[]
    ).map((row) => `${String(row.project)} ${String(row.path)}`),
  );
  const projects = goalProjects(db, user).filter((project) => saidYes(db, project, user));
  return touched(db, projects, user)
    .filter(({ project, path }) => mine.has(`${project} ${path}`))
    .slice(0, 20)
    .map(({ sentence, goal: _goal, ...file }) => ({ ...file, goal: sentence }));
}
/** Names that nobody touched for three days go, once an hour. */
export const forgetOldFiles = (db: Db, at = now()) =>
  db.prepare('DELETE FROM file_touches WHERE at <= ?').run(at - FILE_LIMITS.keepMs);

export const FILE_ROUTES = (
  auth: 'device' | 'web',
  each: Pick<Route, 'auth' | 'limit' | 'limitKey' | 'maxBody'>,
): Route[] => [
  { ...each, scope: 'self', method: 'GET', path: 'files', run: readFiles },
  { ...each, scope: 'project', method: 'PUT', path: 'projects/:id/files/yes', run: sayYes(auth) },
  ...(auth === 'device'
    ? [
        {
          ...each,
          scope: 'project',
          method: 'POST',
          path: 'projects/:id/files',
          maxBody: 64_000,
          run: takeNames,
        } as Route,
      ]
    : []),
];
