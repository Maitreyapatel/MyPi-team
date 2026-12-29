// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// What the dashboard reads: notes, research results and search, shaped for showing to people.
import { randomBytes } from 'node:crypto';
import { exportGoals } from './goal-store.js';
import {
  evidenceProblem,
  pathsProblem,
  type PushOp,
  type PushResult,
  type RecordKind,
} from '@mypi/protocol';
import { fail, type Ctx } from './ctx.js';
import { memberProjects, now, userById, type Db, type Row } from './db.js';
import { recordJudge, type GiveOut } from './given-out.js';
import { topicComputer } from './memory.js';
import { projectUse, useOf } from './note-use.js';
import { toRecord } from './records.js';
import { pushWithin } from './room.js';

export interface NoteView {
  uid: string;
  project: string;
  text: string;
  type: string;
  status: string;
  source: string;
  held: boolean;
  conflict: Record<string, unknown> | null;
  supersededBy: string | null;
  author: { id: string; name: string };
  mine: boolean;
  votes: number;
  myVote: number;
  comments: number;
  version: number;
  created: number;
  updated: number;
  /** The computer that added it (its sign-in's label; 'web' for the dashboard), on your own only. */
  device?: string;
  /** Its topic as the chosen computer of yours groups it (null: unsorted), when asked for. */
  topic?: string | null;
  /** The places in the repository it applies to (0.34), when it names any. */
  paths?: string[];
  /**
   * A team rule's three numbers (0.34, STEP2 R9): how many agents' sessions it reached and how
   * often an agent cited it, added up over every computer, and how often a reviewer said it
   * again. Only on a convention in a team's project or handbook, once there is any number.
   */
  use?: { reached: number; cited: number; again: number };
}
const NOTE_SQL = `SELECT r.*, u.name AS author_name,
  (SELECT coalesce(sum(json_extract(v.data, '$.value')), 0) FROM records v WHERE v.project = r.project
    AND v.kind = 'vote' AND v.deleted = 0 AND json_extract(v.data, '$.note') = r.uid) AS votes,
  (SELECT coalesce(json_extract(v.data, '$.value'), 0) FROM records v WHERE v.project = r.project
    AND v.kind = 'vote' AND v.deleted = 0 AND v.uid = r.uid || ':' || ?) AS my_vote,
  (SELECT COUNT(*) FROM records c WHERE c.project = r.project AND c.kind = 'comment' AND c.deleted = 0
    AND json_extract(c.data, '$.on') = 'note:' || r.uid) AS comments
  FROM records r LEFT JOIN users u ON u.id = r.author`;
function noteView(row: Row, me: string): NoteView {
  const data = JSON.parse(String(row.data)) as Record<string, unknown>;
  return {
    uid: String(row.uid),
    project: String(row.project),
    text: String(data.text ?? ''),
    type: String(data.type ?? 'fact'),
    status: String(data.status ?? 'active'),
    source: String(data.source ?? 'session'),
    held: data.held === true,
    conflict: (data.conflict as Record<string, unknown> | null) ?? null,
    supersededBy: (data.supersededBy as string | null) ?? null,
    author: { id: String(row.author), name: String(row.author_name ?? 'Former member') },
    mine: row.author === me,
    votes: Number(row.votes ?? 0),
    myVote: Number(row.my_vote ?? 0),
    comments: Number(row.comments ?? 0),
    version: Number(row.version),
    created: Number(data.learned ?? row.created),
    updated: Number(row.updated),
    // In your own `me:` project: '' for a note about you, else the project a kept note is from.
    ...(typeof data.scope === 'string'
      ? { scope: data.scope, scopeName: (data.scopeName as string | null) ?? null }
      : {}),
    // Which of your computers added it: yours only (a computer's name can be personal).
    ...(row.author === me && row.device ? { device: String(row.device) } : {}),
    ...('topic' in row ? { topic: (row.topic as string | null) ?? null } : {}),
    ...(Array.isArray(data.paths) && data.paths.every((one) => typeof one === 'string')
      ? { paths: data.paths as string[] }
      : {}),
  };
}
/**
 * The team rules among these notes with their sums of use (`useOf`, for these notes alone, however
 * many the project holds): never one computer's counts. A project of a private workspace has none.
 */
function withUse<T extends NoteView>(db: Db, notes: T[]): T[] {
  const rules = notes.filter((note) => note.type === 'convention');
  const sums = new Map(
    [...new Set(rules.map((note) => note.project))].map((project) => [
      project,
      useOf(
        db,
        project,
        rules.filter((note) => note.project === project).map((note) => note.uid),
      ),
    ]),
  );
  return notes.map((note) => {
    const sum = note.type === 'convention' ? sums.get(note.project)?.get(note.uid) : undefined;
    return sum
      ? { ...note, use: { reached: sum.reached, cited: sum.cited, again: sum.again } }
      : note;
  });
}
/**
 * Notes of one project, newest first. `status`: active (default), retired, all, or held. With
 * topics (0.22): each note carries its topic as one of your computers groups it (`computer`, else
 * the latest that sent any), and `topic` keeps one topic ('' for the unsorted). In your `me:`
 * project, `scope=about` keeps the notes about you and `scope=kept` the notes kept from projects.
 */
export function listNotes(db: Db, project: string, me: string, query: URLSearchParams) {
  const status = query.get('status') ?? 'active';
  const limit = Math.min(200, Math.max(1, Number(query.get('limit') ?? 100)));
  const before = Number(query.get('before') ?? 0) || Number.MAX_SAFE_INTEGER;
  const computer = topicComputer(db, me, project, query.get('computer'));
  const topic = query.get('topic');
  const scope = query.get('scope');
  const topicSql = computer
    ? `LEFT JOIN note_topics nt ON nt.token = ? AND nt.project = r.project AND nt.uid = r.uid`
    : '';
  const topicWhere =
    computer && topic !== null ? (topic === '' ? 'AND nt.name IS NULL' : 'AND nt.name = ?') : '';
  const scopeWhere =
    scope === 'about'
      ? "AND coalesce(json_extract(r.data, '$.scope'), '') = ''"
      : scope === 'kept'
        ? "AND coalesce(json_extract(r.data, '$.scope'), '') != ''"
        : '';
  const where =
    status === 'held'
      ? "AND json_extract(r.data, '$.held') = 1"
      : status === 'retired'
        ? "AND json_extract(r.data, '$.status') IN ('retired', 'superseded')"
        : status === 'all'
          ? ''
          : "AND json_extract(r.data, '$.status') IN ('active', 'pinned')";
  const rows = db
    .prepare(
      `${computer ? NOTE_SQL.replace('SELECT r.*,', 'SELECT r.*, nt.name AS topic,') : NOTE_SQL}
       ${topicSql} WHERE r.project = ? AND r.kind = 'note' AND r.deleted = 0 ${where} ${scopeWhere}
       ${topicWhere} AND r.updated < ? ORDER BY r.updated DESC LIMIT ?`,
    )
    .all(
      me,
      ...(computer ? [computer] : []),
      project,
      ...(computer && topic ? [topic] : []),
      before,
      limit,
    ) as Row[];
  return withUse(
    db,
    rows.map((row) => noteView(row, me)),
  );
}
/** A project's newest live notes (by when they reached the server), with the project's name. */
export function newestNotes(db: Db, project: string, me: string, limit: number) {
  const name = String(
    (db.prepare('SELECT name FROM projects WHERE id = ?').get(project) as Row | undefined)?.name ??
      '',
  );
  return (
    db
      .prepare(
        `${NOTE_SQL} WHERE r.project = ? AND r.kind = 'note' AND r.deleted = 0
         AND json_extract(r.data, '$.status') IN ('active', 'pinned') ORDER BY r.seq DESC LIMIT ?`,
      )
      .all(me, project, limit) as Row[]
  ).map((row) => ({ ...noteView(row, me), projectName: name }));
}
export function getNote(db: Db, project: string, uid: string, me: string) {
  const row = db
    .prepare(`${NOTE_SQL} WHERE r.project = ? AND r.kind = 'note' AND r.uid = ? AND r.deleted = 0`)
    .get(me, project, uid) as Row | undefined;
  return row ? withUse(db, [noteView(row, me)])[0]! : null;
}
/** Words as a search query: each word is quoted, so nothing a person types is read as syntax. */
const ftsQuery = (text: string) =>
  (text.toLowerCase().match(/[\p{L}\p{N}_]{2,}/gu) ?? [])
    .slice(0, 12)
    .map((word) => `"${word}"*`)
    .join(' ');
/** Search live notes in the projects the caller can see (optionally one project). */
export function searchNotes(db: Db, me: string, text: string, only?: string) {
  const query = ftsQuery(text);
  const projects = only ? [only] : memberProjects(db, me);
  if (!query || !projects.length) return [];
  const rows = db
    .prepare(
      `${NOTE_SQL} JOIN notes_fts ON notes_fts.rowid = r.rowid
       JOIN json_each(?) mine ON mine.value = r.project
       WHERE notes_fts MATCH ? AND r.kind = 'note' AND r.deleted = 0 ORDER BY notes_fts.rank LIMIT 60`,
    )
    .all(me, JSON.stringify(projects), query) as Row[];
  const names = new Map(
    (db.prepare('SELECT id, name FROM projects').all() as Row[]).map((p) => [
      String(p.id),
      String(p.name),
    ]),
  );
  return withUse(
    db,
    rows.map((row) => ({
      ...noteView(row, me),
      projectName: names.get(String(row.project)) ?? '',
    })),
  );
}
export interface RunView {
  uid: string;
  project: string;
  author: { id: string; name: string };
  mine: boolean;
  updated: number;
  comments: number;
  data: Record<string, unknown>;
}
/** `full`: for a result's own page, with what gives out its evidence (given-out.ts). */
function runView(row: Row, me: string, full: GiveOut | null): RunView {
  let data = JSON.parse(String(row.data)) as Record<string, unknown>;
  // A list shows the numbers: the report, the playbook, the findings, what was tried (0.30) and
  // the evidence record (0.33) are on the result's page.
  if (!full)
    for (const field of ['report', 'playbook', 'findings', 'tried', 'evidence']) delete data[field];
  else {
    if (Array.isArray(data.tried))
      data.tried = data.tried.flatMap((one) => triedOf(one, Number(row.updated)) ?? []);
    // The evidence is checked again as it is read: a record the rules refuse now is no evidence,
    // and none of its fields reach the page.
    if ('evidence' in data && evidenceProblem(data.evidence) !== null) delete data.evidence;
    data = full({ kind: 'run', project: String(row.project), data });
  }
  return {
    uid: String(row.uid),
    project: String(row.project),
    author: { id: String(row.author), name: String(row.author_name ?? 'Former member') },
    mine: row.author === me,
    updated: Number(row.updated),
    comments: Number(row.comments ?? 0),
    data,
  };
}
const RUN_SQL = `SELECT r.*, u.name AS author_name,
  (SELECT COUNT(*) FROM records c WHERE c.project = r.project AND c.kind = 'comment' AND c.deleted = 0
    AND json_extract(c.data, '$.on') = 'run:' || r.uid) AS comments
  FROM records r LEFT JOIN users u ON u.id = r.author`;
/**
 * Results in one project or several, newest first, at most 100. `since` leaves out those last
 * changed before it (Work, 0.29: the last 30 days across your projects).
 */
export function listRuns(db: Db, projects: string | string[], me: string, since = 0) {
  const ids = typeof projects === 'string' ? [projects] : projects;
  if (!ids.length) return [];
  return (
    db
      .prepare(
        `${RUN_SQL} WHERE r.project IN (${ids.map(() => '?').join(', ')}) AND r.kind = 'run'
           AND r.deleted = 0 AND r.updated >= ? ORDER BY r.updated DESC LIMIT 100`,
      )
      .all(...ids, since) as Row[]
  ).map((row) => runView(row, me, null));
}
export function getRun(db: Db, project: string, uid: string, me: string) {
  const row = db
    .prepare(`${RUN_SQL} WHERE r.project = ? AND r.kind = 'run' AND r.uid = ? AND r.deleted = 0`)
    .get(project, uid) as Row | undefined;
  return row ? runView(row, me, recordJudge(db)) : null;
}
/**
 * One measured attempt, as a run record carries it in `tried` (0.30, feature `run-tried`). The
 * protocol only checks that each row is flat, so the pages get it in this shape, or not at all.
 */
export interface TriedView {
  n: number;
  cause: string | null;
  change: string;
  expected: number | null;
  measured: number | null;
  base: number | null;
  result: 'kept' | 'discarded' | 'rejected';
  gain: number | null;
  agent: string | null;
  model: string | null;
  /** The title of the idea the attempt was assigned, when it had one. */
  idea: string | null;
  at: number;
}
/** An attempt in a project's What was tried, with the run it came from and who ran it. */
export interface ProjectTriedView extends TriedView {
  run: {
    uid: string;
    name: string | null;
    metric: string | null;
    direction: 'minimize' | 'maximize' | null;
  };
  by: { id: string; name: string; mine: boolean };
}
const RESULTS = new Set(['kept', 'discarded', 'rejected']);
const finite = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
/** Text of at most `max` characters on one line, or null. */
const short = (v: unknown, max: number) =>
  typeof v === 'string' && v.trim() ? v.replace(/\s+/g, ' ').trim().slice(0, max) : null;
/**
 * A row of a run record's `tried` in the pages' shape, or null when it has no change, number or
 * result (the client's rule when it takes another computer's rows). `at` falls back to `updated`.
 */
export function triedOf(value: unknown, updated: number): TriedView | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const change = short(row.change, 160);
  if (!change || !Number.isInteger(row.n) || !RESULTS.has(String(row.result))) return null;
  return {
    n: Number(row.n),
    cause: short(row.cause, 120),
    change,
    expected: finite(row.expected),
    measured: finite(row.measured),
    base: finite(row.base),
    result: row.result as TriedView['result'],
    gain: finite(row.gain),
    agent: short(row.agent, 40),
    model: short(row.model, 120),
    idea: short(row.idea, 120),
    at: finite(row.at) ?? updated,
  };
}
/** What was tried in a project: this many days back, at most this many attempts. */
export const TRIED_DAYS = 90;
export const TRIED_MAX = 400;
/**
 * The measured attempts the project's run records carry (0.30), newest first: from the last 90
 * days, at most 400, each with its run's name and uid and who ran it.
 */
export function listTried(db: Db, project: string, me: string): ProjectTriedView[] {
  const since = now() - TRIED_DAYS * 86_400_000;
  const rows = db
    .prepare(
      // Rows `triedOf` would leave out do not count towards the 400. A row's time is its own `at`
      // when that is a number, else its record's (as in `triedOf`).
      `SELECT * FROM (
         SELECT r.uid, r.author, r.updated, u.name AS author_name,
           json_extract(r.data, '$.name') AS name, json_extract(r.data, '$.metric') AS metric,
           json_extract(r.data, '$.direction') AS direction, t.value AS row, t.key AS position,
           CASE WHEN json_type(t.value, '$.at') IN ('integer', 'real')
             THEN json_extract(t.value, '$.at') ELSE r.updated END AS at
         FROM records r JOIN json_each(r.data, '$.tried') t LEFT JOIN users u ON u.id = r.author
         WHERE r.project = ? AND r.kind = 'run' AND r.deleted = 0 AND r.updated >= ?
           AND json_type(r.data, '$.tried') = 'array' AND t.type = 'object'
           AND json_type(t.value, '$.n') = 'integer'
           AND json_extract(t.value, '$.result') IN ('kept', 'discarded', 'rejected')
           AND json_type(t.value, '$.change') = 'text'
           AND trim(json_extract(t.value, '$.change')) != ''
       ) WHERE at >= ? ORDER BY at DESC, uid, position LIMIT ?`,
    )
    .all(project, since, since, TRIED_MAX) as Row[];
  return rows.flatMap((r) => {
    const row = triedOf(JSON.parse(String(r.row)), Number(r.updated));
    if (!row) return [];
    const direction = r.direction === 'minimize' || r.direction === 'maximize' ? r.direction : null;
    return [
      {
        ...row,
        run: {
          uid: String(r.uid),
          name: short(r.name, 200),
          metric: short(r.metric, 200),
          direction,
        },
        by: {
          id: String(r.author),
          name: String(r.author_name ?? 'Former member'),
          mine: r.author === me,
        },
      },
    ];
  });
}
/** Comments on a note or a run (`note:UID` or `run:UID`), oldest first. */
export function listComments(db: Db, project: string, on: string, me: string) {
  const judge = recordJudge(db);
  return (
    db
      .prepare(
        `SELECT r.uid, r.author, r.created, r.data, u.name FROM records r LEFT JOIN users u ON u.id = r.author
         WHERE r.project = ? AND r.kind = 'comment' AND r.deleted = 0 AND json_extract(r.data, '$.on') = ?
         ORDER BY r.created LIMIT 200`,
      )
      .all(project, on) as Row[]
  ).map((row) => ({
    uid: String(row.uid),
    author: { id: String(row.author), name: String(row.name ?? 'Former member') },
    mine: row.author === me,
    at: Number(row.created),
    text: String(
      judge({ kind: 'comment', project, data: JSON.parse(String(row.data)) as Row }).text ?? '',
    ),
  }));
}

/** A change made in the browser: the same push as a client's, so the same rules decide. */
export function webPush(ctx: Ctx, me: string, ops: Omit<PushOp, 'opId'>[]): PushResult[] {
  const result = pushWithin(
    ctx,
    userById(ctx.db, me)!,
    ops.map((op) => ({ ...op, opId: `web-${randomBytes(12).toString('base64url')}` })),
    'web',
  );
  const refused = result.results.find((r) => !r.ok);
  if (refused) fail(400, refused.error ?? 'That change was refused.');
  return result.results;
}
const uid = (prefix: string) => `${prefix}_${randomBytes(9).toString('base64url')}`;
/**
 * Where a note applies, as a body gives it (0.34, feature `note-paths`): undefined when the body
 * leaves it out, null for everywhere (no pattern), else 1 to 8 patterns `pathsProblem` takes.
 */
function pathsOf(body: Row): string[] | null | undefined {
  if (!('paths' in body)) return undefined;
  if (body.paths === null) return null;
  if (!Array.isArray(body.paths) || !body.paths.every((one) => typeof one === 'string'))
    return fail(400, 'Give where the note applies as a list of patterns.');
  const list = (body.paths as string[]).map((one) => one.trim()).filter(Boolean);
  if (!list.length) return null;
  const problem = pathsProblem(list);
  return problem ? fail(400, problem) : list;
}
/**
 * One action on a note. Your own note changes in place. A teammate's text is never edited: a
 * correction is a new note of yours that replaces theirs, as the client does. Where a note
 * applies (0.34) is the same: only its author changes it, through the same push (`mergeOp`
 * refuses anyone else), and a correction may say it for the note that replaces it.
 */
export function noteAction(ctx: Ctx, project: string, noteUid: string, me: string, body: Row) {
  const note = getNote(ctx.db, project, noteUid, me);
  if (!note) return fail(404, 'No such note.');
  const paths = pathsOf(body);
  const base = { kind: 'note' as RecordKind, uid: noteUid, project };
  const set = (patch: Record<string, unknown>, before?: Record<string, unknown>) =>
    webPush(ctx, me, [{ ...base, patch, ...(before ? { before } : {}) }]);
  switch (String(body.action)) {
    case 'ok':
      set({ held: false });
      break;
    case 'wrong':
    case 'retire':
      set({ status: 'retired' }, { status: note.status });
      break;
    case 'restore':
      // A restored note is no longer replaced by another one.
      set(
        { status: 'active', supersededBy: null },
        { status: note.status, supersededBy: note.supersededBy },
      );
      break;
    case 'pin':
      set({ status: 'pinned' }, { status: note.status });
      break;
    case 'unpin':
      set({ status: 'active' }, { status: note.status });
      break;
    case 'keep':
      set({ conflict: null });
      break;
    case 'delete':
      webPush(ctx, me, [{ ...base, deleted: true }]);
      return { deleted: true };
    case 'paths':
      // Where it applies, alone. Null: everywhere.
      if (paths === undefined) fail(400, 'Say where the note applies.');
      set({ paths: paths ?? null }, { paths: note.paths ?? null });
      break;
    case 'edit': {
      const text = String(body.text ?? '').trim();
      if (!text) fail(400, 'Write the note first.');
      // Where it applies changes with the text only when the body says it.
      const where = paths === undefined ? {} : { paths };
      if (note.mine)
        set(
          { text, ...where },
          {
            text: String(body.before ?? note.text),
            ...(paths === undefined ? {} : { paths: note.paths ?? null }),
          },
        );
      else {
        const replacement = uid('n');
        // The note that replaces a rule applies where it did, unless the correction says.
        const applies = paths === undefined ? (note.paths ?? null) : paths;
        webPush(ctx, me, [
          {
            kind: 'note',
            uid: replacement,
            project,
            patch: {
              text,
              type: note.type,
              status: 'active',
              source: 'manual',
              learned: Date.now(),
              ...(applies ? { paths: applies } : {}),
            },
          },
          {
            ...base,
            patch: { status: 'superseded', supersededBy: replacement },
            before: { status: note.status, supersededBy: note.supersededBy },
          },
        ]);
        return { note: getNote(ctx.db, project, replacement, me), replaced: noteUid };
      }
      break;
    }
    default:
      fail(400, 'Unknown action.');
  }
  return { note: getNote(ctx.db, project, noteUid, me) };
}
export function addNote(ctx: Ctx, project: string, me: string, body: Row) {
  const text = String(body.text ?? '').trim();
  if (!text) fail(400, 'Write the note first.');
  // Where it applies (0.34): left out, or no pattern, is everywhere.
  const paths = pathsOf(body);
  const id = uid('n');
  webPush(ctx, me, [
    {
      kind: 'note',
      uid: id,
      project,
      patch: {
        text,
        type: typeof body.type === 'string' ? body.type : 'fact',
        status: 'active',
        source: 'manual',
        learned: Date.now(),
        ...(paths ? { paths } : {}),
      },
    },
  ]);
  return { note: getNote(ctx.db, project, id, me) };
}
export function vote(ctx: Ctx, project: string, noteUid: string, me: string, value: unknown) {
  const cast = value === 1 || value === -1 ? value : 0;
  webPush(ctx, me, [
    { kind: 'vote', uid: `${noteUid}:${me}`, project, patch: { note: noteUid, value: cast } },
  ]);
  return { note: getNote(ctx.db, project, noteUid, me) };
}
export function addComment(ctx: Ctx, project: string, me: string, body: Row) {
  const on = String(body.on ?? '');
  const text = String(body.text ?? '').trim();
  if (!text) fail(400, 'Write the comment first.');
  // A suggestion for a running research run, which its owner may let reach the agents (0.26).
  const direction = on.startsWith('run:') && body.direction === true ? { direction: true } : {};
  webPush(ctx, me, [
    { kind: 'comment', uid: uid('c'), project, patch: { on, text, ...direction } },
  ]);
  return { comments: listComments(ctx.db, project, on, me) };
}
/**
 * Everything in a set of projects, as plain data a person can keep. With a team's project, the
 * sums of use of its notes (0.34): never one computer's own counts.
 */
export function exportProjects(db: Db, projects: string[]) {
  const judge = recordJudge(db);
  return projects.map((id) => {
    const project = db
      .prepare('SELECT id, name, remote, created FROM projects WHERE id = ?')
      .get(id);
    const records = (
      db
        .prepare('SELECT * FROM records WHERE project = ? AND deleted = 0 ORDER BY seq')
        .all(id) as Row[]
    )
      .map(toRecord)
      .map((record) => ({ ...record, data: judge(record) }));
    const people = Object.fromEntries(
      (
        db
          .prepare(
            `SELECT DISTINCT u.id, u.name FROM users u JOIN records r ON r.author = u.id WHERE r.project = ?`,
          )
          .all(id) as Row[]
      ).map((u) => [String(u.id), String(u.name)]),
    );
    return { project, people, records, use: projectUse(db, id), goals: exportGoals(db, id) };
  });
}
