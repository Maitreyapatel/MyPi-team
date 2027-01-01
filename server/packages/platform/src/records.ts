// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import {
  CLOCK_AHEAD,
  isAhead,
  keptUid,
  LIMITS,
  looksPersonal,
  mergeOp,
  nameWords,
  OP_ID,
  type PullResponse,
  type PartTimes,
  type PushOp,
  type PushResult,
  type RecordKind,
  type TeamRecord,
} from '@mypi/protocol';
import {
  audit,
  CLOCK_WORDS,
  getMeta,
  memberProjects,
  now,
  role,
  setMeta,
  transaction,
  unnameProject,
  type Db,
  type Row,
} from './db.js';
import { forgetProjectCards, nameToForget, withoutName } from './github-cards.js';
import { forgetUncounted, plainKey } from './github-installations.js';
import { recordJudge } from './given-out.js';
import { isWhole } from './names.js';
import { neverHad } from './newcomers.js';
import { cameBack, floorOf, offInMe } from './switches.js';
import { isPersonal, QUOTA, teamOfProject } from './teams.js';

/** Thrown when a whole push is refused. */
export class Refused extends Error {}
export function toRecord(row: Row): TeamRecord {
  return {
    kind: String(row.kind) as RecordKind,
    uid: String(row.uid),
    project: String(row.project),
    author: String(row.author),
    updatedBy: String(row.updated_by),
    version: Number(row.version),
    deleted: !!row.deleted,
    data: JSON.parse(String(row.data)) as Record<string, unknown>,
    seq: Number(row.seq),
    created: Number(row.created),
    updated: Number(row.updated),
  };
}
const timesIn = (row: Row) => (row.times ? (JSON.parse(String(row.times)) as PartTimes) : null);
const getRecord = (db: Db, project: string, kind: string, uid: string) =>
  db
    .prepare('SELECT rowid AS row, * FROM records WHERE project = ? AND kind = ? AND uid = ?')
    .get(project, kind, uid) as Row | undefined;

/** Store the outcome of an op: an audit row (its seq also orders records), then the record. */
function write(
  db: Db,
  user: string,
  op: Pick<PushOp, 'kind' | 'uid' | 'project'>,
  next: {
    author: string;
    created: number;
    version: number;
    deleted: boolean;
    data: Record<string, unknown>;
  },
  action: string,
  /** The computer that sent it (its sign-in's label), kept only when the record is created. */
  device: string | null = null,
  times: PartTimes | null = null,
): TeamRecord {
  const seq = audit(db, user, `${op.kind}.${action}`, {
    project: op.project,
    target: op.uid,
    detail: op.kind === 'note' && next.data.status ? { status: next.data.status } : undefined,
  });
  db.prepare(
    `INSERT INTO records(kind, uid, project, author, updated_by, version, deleted, data, seq, created, updated, device,
       times)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(project, kind, uid) DO UPDATE SET updated_by = excluded.updated_by, version = excluded.version,
       deleted = excluded.deleted, data = excluded.data, seq = excluded.seq, updated = excluded.updated,
       times = excluded.times`,
  ).run(
    op.kind,
    op.uid,
    op.project,
    next.author,
    user,
    next.version,
    next.deleted ? 1 : 0,
    JSON.stringify(next.data),
    seq,
    next.created,
    now(),
    device,
    times && !next.deleted ? JSON.stringify(times) : null,
  );
  const stored = getRecord(db, op.project, op.kind, op.uid)!;
  // Search finds live notes by their text.
  if (op.kind === 'note') {
    // It stands there again: what it said when it stayed behind is an older state of it.
    db.prepare('DELETE FROM left_behind WHERE project = ? AND uid = ?').run(op.project, op.uid);
    db.prepare('DELETE FROM notes_fts WHERE rowid = ?').run(Number(stored.row));
    if (!next.deleted && typeof next.data.text === 'string')
      db.prepare('INSERT INTO notes_fts(rowid, text) VALUES (?, ?)').run(
        Number(stored.row),
        next.data.text,
      );
    // A deleted note's counts of use go with it (0.34, note-use.ts).
    if (next.deleted)
      db.prepare('DELETE FROM note_use WHERE project = ? AND uid = ?').run(op.project, op.uid);
  }
  return toRecord(stored);
}
/** Apply one op for a user: the shared merge rules decide, this stores the result. */
function applyOp(db: Db, user: string, op: PushOp, device: string | null): PushResult {
  const opId = String(op.opId);
  const project = String(op.project);
  const row = getRecord(db, project, String(op.kind), String(op.uid));
  const old = row ? toRecord(row) : null;
  const where = db
    .prepare('SELECT remote, team, merged_into FROM projects WHERE id = ?')
    .get(project) as Row | undefined;
  // Merged into another project (0.25): the client looks again and sends it there.
  if (where?.merged_into)
    return { opId, ok: false, error: 'This project was merged into another one.', code: 'moved' };
  // The page or a rule of someone's MyPi (0.35): the newest one wins, so it is not from the future.
  if (op.kind === 'agent' && isAhead(op.patch?.at, now()))
    return { opId, ok: false, error: CLOCK_WORDS, code: CLOCK_AHEAD };
  if (
    op.kind === 'agent' &&
    !Object.values(op.patch ?? {})
      .map(String)
      .every(isWhole)
  )
    return { opId, ok: false, error: 'The text holds half of a character. Write it again.' };
  // Forgotten on their own computer: what it said when it stayed behind goes too, though the note itself is gone here.
  if (op.kind === 'note' && op.deleted)
    db.prepare('DELETE FROM left_behind WHERE project = ? AND uid = ? AND user = ?').run(
      project,
      String(op.uid),
      user,
    );
  const merged = mergeOp(old, op, {
    user,
    role: role(db, project, user),
    now: now(),
    personal: isPersonal(db, project),
    ...(where ? { key: String(where.remote), workspace: String(where.team) } : {}),
    off: (scope) => offInMe(db, user, scope),
    cameBack: (key) => cameBack(db, user, key),
    times: row ? timesIn(row) : null,
  });
  if (!merged.ok)
    return {
      opId,
      ok: false,
      error: merged.error,
      ...(merged.code ? { code: merged.code } : {}),
      // It was there already, by an older MyPi: this computer may have read it before, and gets it no more.
      ...(op.ages && old && merged.code === 'exists' ? { record: old } : {}),
    };
  if (merged.action === 'create') {
    const size = db.prepare('SELECT COUNT(*) AS n FROM records WHERE project = ?').get(project);
    const most = where?.remote === 'me:' ? QUOTA.recordsInMe : QUOTA.recordsPerProject;
    if (Number((size as Row).n) >= most)
      return { opId, ok: false, error: 'This project is full. Retire or delete old notes first.' };
    // Each question to someone's MyPi reads all of its rules, and every claim compares them (0.35).
    if (op.kind === 'agent') {
      const { n } = db
        .prepare("SELECT COUNT(*) AS n FROM records WHERE project = ? AND kind = 'agent'")
        .get(project) as { n: number };
      if (n >= LIMITS.agentRecords)
        return {
          opId,
          ok: false,
          error: `Your MyPi has ${LIMITS.agentRecords} rules, which is the most. Change one of them.`,
        };
    }
  }
  // A computer that says how long ago it changed what hears when the parts there were changed (0.35.8).
  const dated = (record: TeamRecord): TeamRecord =>
    op.ages && merged.times ? { ...record, times: merged.times } : record;
  if (merged.action === 'none') {
    if (row && merged.times)
      db.prepare('UPDATE records SET times = ? WHERE rowid = ?').run(
        JSON.stringify(merged.times),
        Number(row.row),
      );
    return { opId, ok: true, ...(old ? { record: dated(old) } : {}) };
  }
  // Its project was off for a while (0.35.8): the versions go on from there.
  if (merged.action === 'create' && where?.remote === 'me:')
    merged.next.version += floorOf(db, user, merged.next.data.scope);
  // A suggestion's reason is not kept at all (0.34.2). A run's evidence is, as it was sent: released
  // computers count on that, and on the same answer. Every way out judges it (given-out.ts).
  const next =
    op.kind === 'comment'
      ? {
          ...merged.next,
          data: recordJudge(db)({ kind: 'comment', project, data: merged.next.data }),
        }
      : merged.next;
  const record = write(db, user, op, next, merged.action, device, merged.times);
  return { opId, ok: true, record: dated(record) };
}
/**
 * What is kept of an answer for 30 days, so that a call sent twice is done once (0.35.1): which record it
 * was about, and nothing the record said. So a note's words are gone when the note is, and a name
 * when its account is. Before, the record itself was kept.
 */
interface Kept extends Omit<PushResult, 'record'> {
  of?: [project: string, kind: string, uid: string];
}
const toKeep = ({ record, ...answer }: PushResult): Kept =>
  record ? { ...answer, of: [record.project, record.kind, record.uid] } : answer;
/**
 * The answer to a repeated op, for the person who sent it: the record as it is now. A computer repeats an
 * op when the answer got lost, so mostly nothing has changed since. Someone who is not in the
 * project any more gets no record, and somebody else's goes out as every way out gives it.
 */
function answerAgain(db: Db, user: string, { of, ...answer }: Kept): PushResult {
  const row = of && role(db, of[0], user) ? getRecord(db, ...of) : undefined;
  if (!row) return answer;
  const record = toRecord(row);
  return {
    ...answer,
    record: record.author === user ? record : { ...record, data: recordJudge(db)(record) },
  };
}
/** Answers that a server from before 0.35.1 kept, with the record in them, lose it. Run at each start. */
export const forgetAnswered = (db: Db) =>
  db.exec(`UPDATE applied SET result = json_set(json_remove(result, '$.record'), '$.of',
      json_array(json_extract(result, '$.record.project'), json_extract(result, '$.record.kind'),
        json_extract(result, '$.record.uid')))
    WHERE instr(result, '"record":{') > 0`);
/**
 * Apply a batch; each op is idempotent by its opId. Returns the projects that changed, how many bytes
 * the answers take (`bytes`), and how many of them are kept (`kept`). `device` names the computer that
 * sent it ('web' for the dashboard): new records remember it. `early` says why an op is refused before
 * anything else (an expert before the day, experts.ts): that answer is not kept, so the op may come again.
 */
export function push(
  db: Db,
  user: string,
  ops: PushOp[],
  device: string | null = null,
  early: (op: PushOp) => string | null = () => null,
) {
  if (!Array.isArray(ops) || ops.length > LIMITS.pushOps)
    throw new Refused(`Send at most ${LIMITS.pushOps} changes at once.`);
  const changed = new Set<string>();
  let kept = 0;
  const results: PushResult[] = ops.map((op) =>
    transaction(db, () => {
      const opId = String(op?.opId ?? '');
      if (!OP_ID.test(opId)) return { opId, ok: false, error: 'Missing op id.' };
      const refused = early(op);
      if (refused) return { opId, ok: false, error: refused };
      const seen = db
        .prepare('SELECT result FROM applied WHERE op = ? AND user = ?')
        .get(opId, user) as Row | undefined;
      if (seen) return answerAgain(db, user, JSON.parse(String(seen.result)) as Kept);
      const result = applyOp(db, user, op, device);
      if (result.record) changed.add(result.record.project);
      const answer = JSON.stringify(toKeep(result));
      kept += Buffer.byteLength(answer);
      db.prepare('INSERT OR REPLACE INTO applied(op, user, result, at) VALUES (?, ?, ?, ?)').run(
        opId,
        user,
        answer,
        now(),
      );
      return result;
    }),
  );
  db.prepare('DELETE FROM applied WHERE at < ?').run(now() - 30 * 86_400_000);
  dropOldStates(db);
  const bytes = results.reduce((sum, one) => sum + Buffer.byteLength(JSON.stringify(one)), 0);
  return { results, changed: [...changed], bytes, kept };
}
/** How long the last state of a note that stayed behind is there for its person's other computers. */
const LEFT_FOR = 30 * 86_400_000;
/**
 * A note of this person did not go along when its project went to a team (`leaveBehind`), and this computer hears now
 * that it is gone from there. First it gets what the note said last (0.35.7), as it would have, had it looked a moment
 * earlier. Any MyPi reads the two in this order: marked wrong or corrected, and then for this computer alone.
 */
function lastState(db: Db, user: string, record: TeamRecord): TeamRecord[] {
  if (record.kind !== 'note' || !record.deleted || record.author !== user) return [];
  const row = db
    .prepare(
      `SELECT version, data FROM left_behind WHERE project = ? AND uid = ? AND user = ? AND version = ? AND at > ?`,
    )
    .get(record.project, record.uid, user, record.version - 1, now() - LEFT_FOR) as Row | undefined;
  if (!row) return [];
  const data = JSON.parse(String(row.data)) as Record<string, unknown>;
  return [{ ...record, version: Number(row.version), deleted: false, data }];
}
/** Someone is not in a project any more: no computer of theirs asks for that, and nobody else gets it. */
export const forgetLeftBehind = (db: Db, project: string, user: string) =>
  db.prepare('DELETE FROM left_behind WHERE project = ? AND user = ?').run(project, user);
const dropOldStates = (db: Db) =>
  db.prepare('DELETE FROM left_behind WHERE at < ?').run(now() - LEFT_FOR);
/** What the server still has of these notes of a person, for their own download. */
export const leftBehindBy = (db: Db, user: string) =>
  (
    db
      .prepare('SELECT project, uid, data, at FROM left_behind WHERE user = ? ORDER BY at, uid')
      .all(user) as Row[]
  ).map((row) => ({ ...row, data: JSON.parse(String(row.data)) as Record<string, unknown> }));
/** Records newer than the cursors, across the user's projects, in seq order. */
export function pull(
  db: Db,
  user: string,
  since: Record<string, number>,
  limit = LIMITS.pullPage,
  api = 3,
  /** Also when each part of a note was changed, where that is known (0.35.8). */
  times = false,
  /**
   * Also your experts (0.39, `experts=1`). Without it a page has none: an app before 0.39 gets what it got. Its cursors
   * still go past them, as past everything read.
   */
  experts = false,
): Omit<PullResponse, 'projects'> {
  const projects = memberProjects(db, user, api, true);
  const removed = Object.keys(since).filter((p) => !projects.includes(p));
  const cursors: Record<string, number> = {};
  for (const p of projects) cursors[p] = Math.max(0, Number(since[p]) || 0);
  if (!projects.length) return { records: [], cursors, more: false, removed, users: {} };
  const size = Math.min(Number(limit) || LIMITS.pullPage, LIMITS.pullPage);
  const kinds =
    api < 3
      ? "AND r.kind IN ('note','vote','run','comment')"
      : experts
        ? ''
        : "AND r.kind != 'expert'";
  // One query for every project: a table of (project, cursor) pairs, however many there are.
  const rows = db
    .prepare(
      `SELECT r.* FROM records r JOIN json_each(?) c ON c.key = r.project
       WHERE r.seq > c.value ${kinds}
       ORDER BY r.seq LIMIT ?`,
    )
    .all(JSON.stringify(cursors), size + 1) as Row[];
  const more = rows.length > size;
  const page = rows.slice(0, size).map((row): TeamRecord => {
    const since = times && row.author === user ? timesIn(row) : null;
    return { ...toRecord(row), ...(since ? { times: since } : {}) };
  });
  const top = more
    ? page.at(-1)!.seq
    : Number((db.prepare('SELECT MAX(seq) AS seq FROM audit').get() as Row).seq ?? 0);
  for (const p of projects) cursors[p] = Math.max(cursors[p]!, top);
  // The cursors above are of everything read, so what is left out below is not asked for again.
  const never = neverHad(db, user, page);
  // What a record says of notes is judged as it goes out (given-out.ts).
  const judge = recordJudge(db);
  const records = page
    .filter((record) => !never.has(record))
    .flatMap((record) => [...lastState(db, user, record), { ...record, data: judge(record) }]);
  const ids = [...new Set(records.flatMap((r) => [r.author, r.updatedBy]))];
  const users = Object.fromEntries(
    ids.map((id) => {
      const row = db.prepare('SELECT name FROM users WHERE id = ?').get(id) as Row | undefined;
      return [id, String(row?.name ?? 'Former member')];
    }),
  );
  return { records, cursors, more, removed, users };
}
/**
 * Before a private project moves into a team (0.20): the mover's notes that read as about them
 * leave it, kept to their own computers in their `me:` project. Run in the move's transaction, so
 * no teammate ever sees them, whichever client (or the dashboard) asked for the move.
 */
export function keepPersonal(db: Db, project: string, by: string): number {
  const where = db.prepare('SELECT remote, name FROM projects WHERE id = ?').get(project) as
    | Row
    | undefined;
  const own = db
    .prepare(
      `SELECT p.id FROM projects p JOIN members m ON m.project = p.id AND m.user = ?
       JOIN teams t ON t.id = p.team AND t.personal = 1 WHERE p.remote = 'me:'`,
    )
    .get(by) as Row | undefined;
  // Someone who never used 0.20 has no `me:` project: their MyPi kept such notes at home.
  if (!where || !own) return 0;
  const person = db.prepare('SELECT name FROM users WHERE id = ?').get(by) as Row | undefined;
  const names = nameWords(String(person?.name ?? ''));
  const rows = db
    .prepare(
      "SELECT * FROM records WHERE project = ? AND kind = 'note' AND deleted = 0 AND author = ?",
    )
    .all(project, by) as Row[];
  let kept = 0;
  for (const row of rows) {
    const record = toRecord(row);
    if (!looksPersonal(record.data, names)) continue;
    write(
      db,
      by,
      { kind: 'note', uid: record.uid, project },
      { ...record, version: record.version + 1, deleted: true, data: { kept: true } },
      'delete',
    );
    const uid = keptUid(record.uid);
    const there = getRecord(db, String(own.id), 'note', uid);
    const old = there ? toRecord(there) : null;
    write(
      db,
      by,
      { kind: 'note', uid, project: String(own.id) },
      {
        author: by,
        created: record.created,
        version: (old?.version ?? 0) + 1,
        deleted: false,
        data: { ...record.data, scope: String(where.remote), scopeName: String(where.name) },
      },
      old ? 'restore' : 'create',
      (row.device as string | null) ?? null,
    );
    kept++;
  }
  return kept;
}
/** Notes that say nothing any more: replaced by new words, or marked wrong. */
const OUT_OF_USE = `json_extract(r.data, '$.status') NOT IN ('active', 'pinned')`;
/**
 * What is out of use stays out as well (0.35.7), whichever MyPi asks: the list that its person reads and says yes to has
 * neither the words they corrected nor what they marked wrong. Their votes and comments on such a note go with it. A
 * deleted record without the word `kept` leaves the note on their computers, for nobody else. Returns which notes.
 */
export function leaveBehind(db: Db, project: string, by: string): Set<string> {
  const rows = db
    .prepare(
      `SELECT r.* FROM records r WHERE r.project = ? AND r.kind = 'note' AND r.deleted = 0 AND ${OUT_OF_USE}`,
    )
    .all(project) as Row[];
  takeAway(db, project, rows.map(toRecord), by);
  return new Set(rows.map((row) => String(row.uid)));
}
/** Take these notes of one project out of it, with what their authors said about them. */
function takeAway(db: Db, project: string, notes: TeamRecord[], by: string) {
  if (!notes.length) return;
  const about = new Map<string, TeamRecord[]>();
  for (const row of db
    .prepare(
      "SELECT * FROM records WHERE project = ? AND kind IN ('vote', 'comment') AND deleted = 0",
    )
    .all(project) as Row[]) {
    const one = toRecord(row);
    const uid = String(one.data.note ?? one.data.on ?? '').replace(/^note:/, '');
    about.set(uid, [...(about.get(uid) ?? []), one]);
  }
  const last = db.prepare(
    'INSERT OR REPLACE INTO left_behind(project, uid, user, version, data, at) VALUES (?, ?, ?, ?, ?, ?)',
  );
  for (const note of notes) {
    const said = (about.get(note.uid) ?? []).filter((one) => one.author === note.author);
    for (const record of [note, ...said])
      write(
        db,
        by,
        { kind: record.kind, uid: record.uid, project },
        { ...record, version: record.version + 1, deleted: true, data: {} },
        'delete',
      );
    last.run(project, note.uid, note.author, note.version, JSON.stringify(note.data), now());
  }
}
/** In `meta`: up to which number of the log it was looked at. */
const TOOK_BACK = 'took_back';
/**
 * Before 0.35.7 such notes went along into the team, and nobody had read them on a list. The log says when their
 * project came there (`project.move`), or when they did (`note.merge`), and by its numbers that none was changed since:
 * so they were out of use already. They are taken back. Asked from the few lines that say so, and from those since the
 * last start: a project's log is long, and a server that starts answers nobody. Returns how many there were.
 */
export function takeBackAlong(db: Db): number {
  dropOldStates(db);
  const since = getMeta<number>(db, TOOK_BACK) ?? 0;
  const WITH_A_TEAM = `JOIN projects p ON p.id = r.project JOIN teams t ON t.id = p.team AND t.personal = 0
    WHERE r.kind = 'note' AND r.deleted = 0 AND ${OUT_OF_USE}`;
  const moves = db
    .prepare(
      `SELECT project, actor, max(seq) AS seq FROM audit WHERE action = 'project.move' AND project IS NOT NULL
         AND seq > ? GROUP BY project, actor`,
    )
    .all(since) as Row[];
  const before = db.prepare(
    `SELECT r.* FROM records r ${WITH_A_TEAM} AND r.project = ? AND r.author = ? AND r.seq < ?`,
  );
  const merged = db.prepare(
    `SELECT r.* FROM audit a CROSS JOIN records r ON r.project = a.project AND r.seq = a.seq
     ${WITH_A_TEAM} AND a.seq > ? AND a.action = 'note.merge' AND a.target = r.uid AND a.actor = r.author`,
  );
  const rows = [
    ...moves.flatMap(
      (move) => before.all(String(move.project), String(move.actor), Number(move.seq)) as Row[],
    ),
    ...(merged.all(since) as Row[]),
  ].map(toRecord);
  const found = [...new Map(rows.map((note) => [`${note.project} ${note.uid}`, note])).values()];
  for (const [project, author] of new Map(
    found.map((n) => [`${n.project} ${n.author}`, [n.project, n.author]]),
  ).values() as Iterable<[string, string]>)
    takeAway(
      db,
      project,
      found.filter((note) => note.project === project && note.author === author),
      author,
    );
  const { seq } = db.prepare('SELECT coalesce(max(seq), 0) AS seq FROM audit').get() as Row;
  setMeta(db, TOOK_BACK, Number(seq));
  return found.length;
}
/**
 * Merge a project of someone's private workspace into another of their projects (0.25): every
 * record moves, keeping its author, versions, votes and comments, with a new seq so computers pull
 * it again. The project stays as a pointer (`merged_into`) for that person's other computers. When
 * the target is a team's project, notes that look personal go to `me:` first (`keepPersonal`), those out of
 * use stay out (`leaveBehind`), and research and web notes wait for a teammate's OK, as when a project moves
 * into a team.
 * Returns how many records moved.
 */
export function mergeProject(db: Db, from: string, into: string, by: string): number {
  const target = teamOfProject(db, into);
  if (!target) throw new Refused('No such project.');
  const total = (
    db.prepare('SELECT COUNT(*) AS n FROM records WHERE project IN (?, ?)').get(from, into) as Row
  ).n;
  if (Number(total) > QUOTA.recordsPerProject)
    throw new Refused('Together these projects hold too many records.');
  let moved = 0;
  transaction(db, () => {
    let stayed = new Set<string>();
    if (!target.personal) {
      keepPersonal(db, from, by);
      stayed = leaveBehind(db, from, by);
    }
    const rows = db
      .prepare('SELECT rowid AS row, kind, uid, version FROM records WHERE project = ?')
      .all(from) as Row[];
    const drop = (row: number) => {
      db.prepare('DELETE FROM notes_fts WHERE rowid = ?').run(row);
      db.prepare('DELETE FROM records WHERE rowid = ?').run(row);
    };
    for (const r of rows) {
      const there = getRecord(db, into, String(r.kind), String(r.uid));
      // The same record in both (rare): the newer version stays. One that stayed behind takes nothing away there.
      if (there) {
        const behind = r.kind === 'note' && stayed.has(String(r.uid)) && !there.deleted;
        if (behind || Number(there.version) >= Number(r.version)) {
          drop(Number(r.row));
          continue;
        }
        drop(Number(there.row));
      }
      const seq = audit(db, by, `${String(r.kind)}.merge`, {
        project: into,
        target: String(r.uid),
      });
      // The row keeps its rowid, so the search index stays right.
      db.prepare('UPDATE records SET project = ?, seq = ?, updated = ? WHERE rowid = ?').run(
        into,
        seq,
        now(),
        Number(r.row),
      );
      moved++;
      if (!target.personal && r.kind === 'note') {
        const record = getRecord(db, into, 'note', String(r.uid))!;
        const data = JSON.parse(String(record.data)) as Record<string, unknown>;
        if (
          !record.deleted &&
          ['research', 'web'].includes(String(data.source)) &&
          data.held !== true
        )
          db.prepare('UPDATE records SET data = ?, version = version + 1 WHERE rowid = ?').run(
            JSON.stringify({ ...data, held: true }),
            Number(record.row),
          );
      }
    }
    db.prepare(
      `UPDATE OR REPLACE left_behind SET project = ?1 WHERE project = ?2 AND EXISTS (SELECT 1 FROM records r
         WHERE r.project = ?1 AND r.kind = 'note' AND r.uid = left_behind.uid AND r.deleted = 1)`,
    ).run(into, from);
    db.prepare('DELETE FROM left_behind WHERE project = ?').run(from);
    db.prepare('UPDATE OR IGNORE note_topics SET project = ? WHERE project = ?').run(into, from);
    db.prepare('DELETE FROM note_topics WHERE project = ?').run(from);
    db.prepare('UPDATE projects SET merged_into = ? WHERE id = ?').run(into, from);
    // A merged project's key only points at the other one. Its repository no longer counts.
    forgetUncounted(db, keysOf(db, [from]));
    // Its evidence cards were written through its own workspace's connection (0.33): they go.
    forgetProjectCards(db, from);
    audit(db, by, 'project.merge', { project: from, detail: { into, moved } });
  });
  return moved;
}
/** Delete everything one person wrote in a project (when an owner removes them with their notes). */
export function deleteAuthored(db: Db, by: string, project: string, author: string) {
  forgetLeftBehind(db, project, author);
  const rows = db
    .prepare('SELECT kind, uid FROM records WHERE project = ? AND author = ? AND deleted = 0')
    .all(project, author) as Row[];
  for (const r of rows) {
    const old = toRecord(getRecord(db, project, String(r.kind), String(r.uid))!);
    write(
      db,
      by,
      { kind: old.kind, uid: old.uid, project },
      { ...old, version: old.version + 1, deleted: true, data: {} },
      'delete',
    );
  }
  return rows.length;
}
/**
 * An account is about to be deleted: its name leaves the evidence in research results, as it
 * leaves the cards (`forgetNameInCards`): in its teams' projects, and in its own results anywhere.
 *
 * Teammates' computers hold a copy of these records, so each one that changes is a new version
 * with a new number: a computer gets it with its next sync, of any MyPi version. It is written as
 * changed by the deleted account, so the same answer tells that computer the account's new name.
 * When the result was last changed stays, so no list moves, and the activity log names nobody for
 * it. Returns the projects to tell.
 */
export function forgetNameInRuns(db: Db, user: string): string[] {
  const { name, projects } = nameToForget(db, user);
  const mine = JSON.stringify(projects);
  const quoted = JSON.stringify(name);
  const runs = db
    .prepare(
      `SELECT r.rowid AS row, r.project, r.uid, r.author, r.data
       FROM projects p CROSS JOIN records r ON r.project = p.id AND r.kind = 'run'
       WHERE r.deleted = 0 AND instr(r.data, '"evidence"') > 0
         AND (r.author = ? OR (p.id IN (SELECT value FROM json_each(?)) AND instr(r.data, ?) > 0))`,
    )
    .all(user, mine, quoted) as Row[];
  const write = db.prepare(
    'UPDATE records SET data = ?, version = version + 1, seq = ?, updated_by = ? WHERE rowid = ?',
  );
  const changed = new Set<string>();
  for (const run of runs) {
    const data = JSON.parse(String(run.data)) as Record<string, unknown>;
    const evidence = withoutName(data.evidence, name, String(run.author) === user);
    if (!evidence) continue;
    const project = String(run.project);
    const seq = audit(db, null, 'run.update', { project, target: String(run.uid) });
    write.run(JSON.stringify({ ...data, evidence }), seq, user, Number(run.row));
    changed.add(project);
  }
  return [...changed];
}
/**
 * Someone has another name now, or none (0.35.1). A teammate's computer shows the name beside what they wrote,
 * and hears a new one only with a record of theirs. So one record of theirs in each shared project goes
 * out again, as it is. Returns the projects to tell. The log's line names no project: nothing changed
 * in one.
 */
export function tellName(db: Db, user: string): string[] {
  const rows = db
    .prepare(
      `SELECT r.project, MAX(r.rowid) AS row FROM records r JOIN projects p ON p.id = r.project
       JOIN teams t ON t.id = p.team AND t.personal = 0 WHERE r.author = ? GROUP BY r.project`,
    )
    .all(user) as Row[];
  for (const { row } of rows)
    db.prepare('UPDATE records SET seq = ? WHERE rowid = ?').run(
      audit(db, null, 'user.told', { target: user }),
      Number(row),
    );
  return rows.map(({ project }) => String(project));
}
/** The keys of some projects, as what is kept about a repository is filed (0.33). */
const keysOf = (db: Db, projects: string[]) =>
  projects.flatMap((id) => {
    const row = db.prepare('SELECT remote FROM projects WHERE id = ?').get(id) as Row | undefined;
    return row ? [plainKey(String(row.remote))] : [];
  });
/** Delete a project with everything in it. */
export function forgetProject(db: Db, project: string) {
  const keys = keysOf(db, [project]);
  db.prepare(
    'DELETE FROM notes_fts WHERE rowid IN (SELECT rowid FROM records WHERE project = ?)',
  ).run(project);
  unnameProject(db, project);
  // Projects merged into it (0.25) only pointed here; they go with it.
  db.prepare('DELETE FROM projects WHERE merged_into = ?').run(project);
  db.prepare('DELETE FROM projects WHERE id = ?').run(project);
  // What GitHub told the server about its repository goes when no team counts it any more.
  forgetUncounted(db, keys);
}
