// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// What the server keeps of threads between two people of a team (0.35, STEP3 A5): who may see one,
// how it is shown, how it changes, and how it goes. The routes and their rules are in threads.ts;
// what each column is for is said at step 14 in db.ts.
import {
  firstMessageId,
  THREAD_LIMITS,
  type Thread,
  type ThreadDetail,
  type ThreadMessage,
  type ThreadSource,
  type ThreadState,
} from '@mypi/protocol';
import { fail, type Ctx } from './ctx.js';
import { getMeta, lineWritten, now, role, type Db, type Row } from './db.js';
import { sameKey } from './github-installations.js';
import { weekOf } from './lib.js';

// ─── Who may see a thread ───────────────────────────────────────────────────────────────────────

/** The one answer for a thread that is not yours, whether or not there is one. */
export const NO_THREAD = 'No such thread, or it is not one of yours.';
/**
 * A person's threads (`?1`): on either side, while both people are in its team. Every read and
 * every change of a thread starts from this, so who may do it is said once. A team's owner, a
 * teammate, a guest of a project, a former member and an operator are none of the two.
 */
const YOURS = `threads t
  JOIN team_members a ON a.team = t.team AND a.user = t.asker
  JOIN team_members o ON o.team = t.team AND o.user = t.owner
  WHERE (t.asker = ?1 OR (t.owner = ?1 AND t.hidden = 0))`;
/** The thread, when the caller is one of its two people and in its team; else "not found". */
export function threadOf(db: Db, id: string, me: string): Row {
  const row = db.prepare(`SELECT t.* FROM ${YOURS} AND t.id = ?2`).get(me, id) as Row | undefined;
  return row ?? fail(404, NO_THREAD);
}

// ─── How a thread is shown ──────────────────────────────────────────────────────────────────────

/** The team's project with this key that a person is in, or null. */
export function projectIn(db: Db, team: string, key: string, user: string): string | null {
  const found = sameKey(db, key, { team }).find(
    (p) => p.merged_into == null && role(db, String(p.id), user),
  );
  return found ? String(found.id) : null;
}
/**
 * The project of a thread, for one of its people. The asker reads what they named. Its key may be
 * one they cannot see, so nothing tells them whether this server knows it. The owner, whose
 * computer looks there, reads it only when it is a project of this team that they are in.
 */
function projectFor(db: Db, thread: Row, me: string): string | null {
  if (thread.project == null) return null;
  const key = String(thread.project);
  return thread.asker === me || projectIn(db, String(thread.team), key, me) ? key : null;
}
const nameOf = (db: Db, user: string) =>
  String(
    (db.prepare('SELECT name FROM users WHERE id = ?').get(user) as Row | undefined)?.name ??
      'Former member',
  );
/** The columns of a thread that are one of its people's own: the other never reads them. */
const sideOf = (thread: Row, me: string) => (thread.asker === me ? 'asker' : 'owner');
export const seenOf = (thread: Row, me: string) => Number(thread[`${sideOf(thread, me)}_seen`]);
/** A thread without its messages, as one of its two people reads it. */
function headOf(db: Db, thread: Row, me: string): Thread {
  return {
    id: String(thread.id),
    team: String(thread.team),
    asker: String(thread.asker),
    owner: String(thread.owner),
    askerName: nameOf(db, String(thread.asker)),
    ownerName: nameOf(db, String(thread.owner)),
    kind: String(thread.kind) as Thread['kind'],
    project: projectFor(db, thread, me),
    title: String(thread.title),
    state: String(thread.state) as ThreadState,
    created: Number(thread.created),
    updated: Number(thread.updated),
    seq: Number(thread[`${sideOf(thread, me)}_seq`]),
    seen: seenOf(thread, me),
  };
}
/** A thread with its messages, as one of its two people reads it. */
export function threadDetail(db: Db, thread: Row, me: string): ThreadDetail {
  const messages = db
    .prepare('SELECT * FROM thread_messages WHERE thread = ? ORDER BY at')
    .all(Number(thread.key)) as Row[];
  return {
    ...headOf(db, thread, me),
    messages: messages.map((m) => ({
      id: String(m.id),
      author: String(m.author),
      via: String(m.via) as ThreadMessage['via'],
      text: String(m.body),
      sources: JSON.parse(String(m.sources)) as ThreadSource[],
      at: Number(m.at),
    })),
  };
}
/** The states in which there is news for the person who asked. */
const NEWS: readonly ThreadState[] = ['answered', 'proposed', 'declined', 'failed'];
/** What the dashboard's pages say of a thread, for the one of its two people who reads it. */
export interface ThreadHead extends Thread {
  /** The project it is about, when this person is in it. */
  place: { id: string; name: string } | null;
  /** It waits for this person: they were asked, and no computer of theirs is answering it now. */
  needsYou: boolean;
  /** This person asked, and there is news since they last looked. */
  unread: boolean;
}
/**
 * A thread for the dashboard. This server is never told of a draft, and nothing here may hint at
 * one. While a thread waits, its person reads whether one of their computers holds it. Once it was
 * passed to them the answer is the same whether or not one does: that computer may be writing.
 */
export function threadHead(db: Db, thread: Row, me: string): ThreadHead {
  const head = headOf(db, thread, me);
  const { asker, owner, state, team } = head;
  const place = head.project && projectIn(db, team, head.project, me);
  const name = db.prepare('SELECT name FROM projects WHERE id = ?');
  return {
    ...head,
    place: place ? { id: place, name: String((name.get(place) as Row).name) } : null,
    needsYou: owner === me && (state === 'passed' || (state === 'waiting' && !claimOf(db, thread))),
    unread: asker === me && NEWS.includes(state) && head.seq > head.seen,
  };
}
/** The most threads a page of the dashboard lists. */
const LISTED = 500;
const heads = (db: Db, me: string, where: string, ...args: string[]): ThreadHead[] =>
  (
    db
      .prepare(`SELECT t.* FROM ${YOURS} AND ${where} ORDER BY t.updated DESC LIMIT ${LISTED}`)
      .all(me, ...args) as Row[]
  ).map((thread) => threadHead(db, thread, me));
/** A person's threads that go on, or have an answer they have not seen, the newest change first. */
export const openThreads = (db: Db, me: string) =>
  heads(
    db,
    me,
    `(t.state NOT IN ('answered', 'closed')
      OR (t.state = 'answered' AND t.asker = ?1 AND t.asker_seq > t.asker_seen))`,
  );
/** A person's threads with one teammate, in any team, the newest change first. */
export const threadsWith = (db: Db, me: string, person: string) =>
  heads(db, me, '?2 IN (t.asker, t.owner)', person);
/** The last words of the person asked, or of their MyPi, in one of the caller's threads. */
export const lastAnswer = (
  db: Db,
  { id, asker }: Pick<Thread, 'id' | 'asker'>,
): { text: string; byMyPi: boolean } | null => {
  const row = db
    .prepare(
      `SELECT m.body, m.via FROM threads t JOIN thread_messages m ON m.thread = t.key
         AND m.author = t.owner WHERE t.id = ? AND t.asker = ? ORDER BY m.at DESC LIMIT 1`,
    )
    .get(id, asker) as Row | undefined;
  return row ? { text: String(row.body), byMyPi: row.via === 'mypi' } : null;
};
/** The most threads in one answer to `GET threads`, and about how many bytes of them. */
export const THREAD_PAGE = { threads: 50, bytes: 1_000_000 };
/**
 * A person's threads that changed after a cursor, oldest change first, and those deleted since.
 * Every change has a number of its own among theirs, so a page may end after any of them.
 */
export function threadsSince(db: Db, me: string, since: number) {
  const rows = db
    .prepare(
      `SELECT t.key, t.id, iif(t.asker = ?1, t.asker_seq, t.owner_seq) AS seq FROM ${YOURS}
         AND ((t.asker = ?1 AND t.asker_seq > ?2) OR (t.owner = ?1 AND t.owner_seq > ?2))
       UNION ALL SELECT NULL, g.id, g.seq FROM thread_gone g WHERE g.user = ?1 AND g.seq > ?2
       ORDER BY 3 LIMIT ?3`,
    )
    .all(me, since, THREAD_PAGE.threads + 1) as Row[];
  const byKey = db.prepare('SELECT * FROM threads WHERE key = ?');
  const threads: ThreadDetail[] = [];
  const gone: string[] = [];
  let cursor = since;
  let bytes = 0;
  let read = 0;
  for (const row of rows) {
    if (read === THREAD_PAGE.threads || bytes >= THREAD_PAGE.bytes) break;
    if (row.key === null) gone.push(String(row.id));
    else {
      // Deleted a moment ago by another program: the next page says so.
      const thread = byKey.get(Number(row.key)) as Row | undefined;
      const detail = thread && threadDetail(db, thread, me);
      bytes += detail ? JSON.stringify(detail).length : 0;
      if (detail) threads.push(detail);
    }
    cursor = Number(row.seq);
    read++;
  }
  return { threads, gone, cursor, more: read < rows.length };
}
/** All of a person's threads, for their own export. No team's export has them. */
export const exportThreads = (db: Db, me: string): ThreadDetail[] =>
  (db.prepare(`SELECT t.* FROM ${YOURS} ORDER BY t.created`).all(me) as Row[]).map((thread) =>
    threadDetail(db, thread, me),
  );
/** A person's switch in each of their teams, as their computer last sent it, for their export. */
export const yourSwitches = (db: Db, me: string) =>
  (
    db
      .prepare(
        `SELECT t.name AS team, a."on", a.answers, a.code, a.work, a.at FROM team_agents a
         JOIN teams t ON t.id = a.team WHERE a.user = ? ORDER BY t.name COLLATE NOCASE`,
      )
      .all(me) as Row[]
  ).map((row) => ({
    team: String(row.team),
    on: !!row.on,
    answers: !!row.answers,
    code: !!row.code,
    work: !!row.work,
    at: Number(row.at),
  }));

// ─── Changes ────────────────────────────────────────────────────────────────────────────────────

/** The sums of a team's week that a thread raises (step 14 in db.ts says what each counts). */
export type Sum =
  | 'asked'
  | 'by_mypi'
  | 'passed'
  | 'by_person'
  | 'taken_back'
  | 'requested'
  | 'started'
  | 'proposed'
  | 'merged';
/** Whether the question now open, or the request, has raised a sum. */
const raised = (db: Db, thread: Row, sum: Sum) =>
  !!db
    .prepare('SELECT 1 FROM thread_counts WHERE thread = ? AND question = ? AND sum = ?')
    .get(Number(thread.key), Number(thread.question), sum);
/**
 * Raise a sum of the team's by one, once for the question now open (or the request). It counts in this
 * week, whenever it happened (`at`): a week that is over is final.
 */
export function count(db: Db, thread: Row, sum: Sum, at: number) {
  const week = weekOf(now());
  const { changes } = db
    .prepare(
      `INSERT INTO thread_counts(thread, question, sum, week) VALUES (?, ?, ?, ?)
       ON CONFLICT DO NOTHING`,
    )
    .run(Number(thread.key), Number(thread.question), sum, week);
  if (!changes) return;
  const add = (column: string, by: number) =>
    db
      .prepare(
        `INSERT INTO thread_weeks(team, week, ${column}) VALUES (?1, ?2, ?3)
         ON CONFLICT(team, week) DO UPDATE SET ${column} = ${column} + excluded.${column}`,
      )
      .run(String(thread.team), week, by);
  add(sum, 1);
  if (sum === 'proposed' || sum === 'merged')
    add(`${sum}_ms`, Math.max(0, at - Number(thread.created)));
}
const nowAbout = (db: Db, thread: Row, question: number) => {
  thread.question = question;
  db.prepare('UPDATE threads SET question = ? WHERE key = ?').run(question, Number(thread.key));
};
const lastQuestion = (db: Db, thread: Row, where = '') =>
  Number(
    (
      db
        .prepare(`SELECT max(question) AS n FROM thread_counts WHERE thread = ? ${where}`)
        .get(Number(thread.key)) as Row
    ).n ?? 0,
  );
/** A question is open from now on (a follow-up is one too), or a request, which counts once. */
function countAsked(db: Db, thread: Row, at: number) {
  if (thread.kind === 'work') return count(db, thread, 'requested', at);
  nowAbout(db, thread, lastQuestion(db, thread) + 1);
  count(db, thread, 'asked', at);
}
function countMove(db: Db, thread: Row, to: ThreadState, byMyPi: boolean, at: number) {
  if (to === 'waiting') return countAsked(db, thread, at);
  if (thread.kind === 'work') {
    if (to === 'working') count(db, thread, 'started', at);
    if (to === 'proposed') count(db, thread, 'proposed', at);
    return;
  }
  if (to === 'answered') count(db, thread, byMyPi ? 'by_mypi' : 'by_person', at);
  if (to !== 'passed') return;
  // From `answered`, an answer was taken back. The person was asked all the same, but only a
  // MyPi's answer that did not stand is worth a sum of its own.
  if (thread.state === 'waiting') count(db, thread, 'passed', at);
  else if (raised(db, thread, 'by_mypi')) count(db, thread, 'taken_back', at);
}
/**
 * The asker took their last words back, and an answer stands last again. Nobody answered anything, so
 * no sum is raised: the thread is about the question that answer was for. The one taken back was
 * asked all the same, and stays counted as such.
 */
function backToAnswer(db: Db, thread: Row) {
  if (thread.kind === 'work') return;
  const answered = lastQuestion(db, thread, "AND sum IN ('by_mypi', 'by_person')");
  if (answered) nowAbout(db, thread, answered);
}
/** The next number of someone's own changes of threads (step 14 in db.ts says why it is only theirs). */
const nextNumber = (db: Db, user: string) =>
  Number(
    (
      db
        .prepare(
          `INSERT INTO thread_numbers(user, seq) VALUES (?, ? + 1)
           ON CONFLICT(user) DO UPDATE SET seq = seq + 1 RETURNING seq`,
        )
        .get(user, getMeta<number>(db, 'thread_base') ?? 0) as Row
    ).seq,
  );
/**
 * Note who did what in which team: never the other person, a project, a title or a word of the
 * thread. No page and no answer has it.
 */
const log = (db: Db, by: string | null, action: string, team: string) => {
  db.prepare('INSERT INTO thread_log(at, actor, action, team) VALUES (?, ?, ?, ?)').run(
    now(),
    by,
    action,
    team,
  );
  lineWritten(db, by);
};
/** While a thread is in one of these, the computer that holds it may go on: it answers or drafts. */
export const HELD_IN: readonly ThreadState[] = ['waiting', 'passed'];
/**
 * Every change of a thread ends here, inside the change's transaction: its line in the log, its number
 * for each of the two, the state it moves to, and the team's sums.
 */
export function changed(
  db: Db,
  thread: Row,
  by: string,
  action: 'message' | 'state' | 'takeback',
  to: ThreadState = String(thread.state) as ThreadState,
  byMyPi = false,
) {
  const at = now();
  log(db, by, action, String(thread.team));
  // Someone who never sees the thread gets no number: a gap would tell them of it.
  const [asker, owner] = [
    nextNumber(db, String(thread.asker)),
    thread.hidden ? 0 : nextNumber(db, String(thread.owner)),
  ];
  if (action === 'takeback' && to !== 'passed') {
    if (to !== thread.state) backToAnswer(db, thread);
  } else if (to !== thread.state) countMove(db, thread, to, byMyPi, at);
  if (by === thread.owner && NEWS.includes(to)) thread.told = asker;
  db.prepare(
    `UPDATE threads SET state = ?, updated = ?, asker_seq = ?, owner_seq = ?, told = ?
     WHERE key = ?`,
  ).run(to, at, asker, owner, Number(thread.told), Number(thread.key));
  if (!HELD_IN.includes(to)) dropClaim(db, thread);
}
/**
 * One of the two looked at a thread as it was at `seq`. It never goes back, and a number past the
 * thread's own counts as that one. It is no change of the thread: no number, no `updated`, no line
 * in the log, so nothing the other person can read or hear says that it happened.
 */
export function markSeen(db: Db, thread: Row, me: string, seq: number): number {
  const side = sideOf(thread, me);
  const row = db
    .prepare(
      `UPDATE threads SET ${side}_seen = max(${side}_seen, min(?, ${side}_seq)) WHERE key = ?
       RETURNING *`,
    )
    .get(seq, Number(thread.key)) as Row;
  return seenOf(row, me);
}
/** The computer that holds a thread now, or null. */
export const claimOf = (db: Db, thread: Row) =>
  (db
    .prepare('SELECT * FROM thread_claims WHERE thread = ? AND until > ?')
    .get(Number(thread.key), now()) as Row | undefined) ?? null;
export const dropClaim = (db: Db, thread: Row) =>
  db.prepare('DELETE FROM thread_claims WHERE thread = ?').run(Number(thread.key));
/** Add a message at the end. Each is later than the one before, also when the clock went back. */
export function addMessage(
  db: Db,
  thread: Row,
  message: { id: string; author: string; via: string; text: string; sources: ThreadSource[] },
) {
  const last = db
    .prepare('SELECT max(at) AS at FROM thread_messages WHERE thread = ?')
    .get(Number(thread.key)) as Row;
  db.prepare(
    `INSERT INTO thread_messages(thread, id, author, via, body, sources, at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    Number(thread.key),
    message.id,
    message.author,
    message.via,
    message.text,
    JSON.stringify(message.sources),
    Math.max(now(), Number(last.at ?? 0) + 1),
  );
}
export const messageIn = (db: Db, thread: Row, id: string) =>
  db
    .prepare('SELECT * FROM thread_messages WHERE thread = ? AND id = ?')
    .get(Number(thread.key), id) as Row | undefined;
/** Take a message out of its thread. Its id is remembered: sent again late, it does not come back. */
export function dropMessage(db: Db, thread: Row, message: Row) {
  const at = [Number(thread.key), String(message.id)] as const;
  db.prepare('DELETE FROM thread_messages WHERE thread = ? AND id = ?').run(...at);
  db.prepare('INSERT INTO thread_taken(thread, id, author) VALUES (?, ?, ?)').run(
    ...at,
    String(message.author),
  );
}
/** Whose message with this id was taken back in this thread, or null. */
export const takenBackBy = (db: Db, thread: Row, id: string): string | null => {
  const row = db
    .prepare('SELECT author FROM thread_taken WHERE thread = ? AND id = ?')
    .get(Number(thread.key), id) as Row | undefined;
  return row ? String(row.author) : null;
};
/** Keep the address of the pull request that the work ended in, or that there is none now. */
export const keepPull = (db: Db, thread: Row, pull: string | null) =>
  db.prepare('UPDATE threads SET pull = ? WHERE key = ?').run(pull, Number(thread.key));
/** Put a new thread with its first message in, in state `waiting`. */
export function insertThread(
  db: Db,
  fields: Pick<Thread, 'id' | 'team' | 'asker' | 'owner' | 'kind' | 'project' | 'title'>,
  text: string,
): Row {
  const { id, team, asker, owner, kind, project, title } = fields;
  const at = now();
  const hidden = knows(db, id, owner);
  log(db, asker, 'create', team);
  const thread = db
    .prepare(
      `INSERT INTO threads(id, team, asker, owner, kind, project, title, state, created, updated,
         asker_seq, owner_seq, hidden)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?, ?, ?, ?) RETURNING *`,
    )
    .get(
      id,
      team,
      asker,
      owner,
      kind,
      project,
      title,
      at,
      at,
      nextNumber(db, asker),
      hidden ? 0 : nextNumber(db, owner),
      hidden ? 1 : 0,
    ) as Row;
  addMessage(db, thread, {
    id: firstMessageId(id),
    author: asker,
    via: 'person',
    text,
    sources: [],
  });
  countAsked(db, thread, at);
  return thread;
}
/** Whether a person has, or had, a thread by this id that they may see. */
export const knows = (db: Db, id: string, user: string) =>
  !!db
    .prepare(
      `SELECT 1 FROM threads WHERE id = ?1 AND (asker = ?2 OR (owner = ?2 AND hidden = 0))
       UNION ALL SELECT 1 FROM thread_gone WHERE user = ?2 AND id = ?1`,
    )
    .get(id, user);
/** Whether a person has started as many threads as an hour or a day allows, deleted ones too. */
export function startedTooMany(db: Db, me: string): boolean {
  const since = (ms: number) =>
    Number(
      (
        db
          .prepare(
            `SELECT (SELECT COUNT(*) FROM threads WHERE asker = ?1 AND created > ?2)
               + (SELECT COUNT(*) FROM thread_gone WHERE user = ?1 AND started > ?2) AS n`,
          )
          .get(me, now() - ms) as Row
      ).n,
    );
  return since(3_600_000) >= THREAD_LIMITS.perHour || since(86_400_000) >= THREAD_LIMITS.perDay;
}
/** The states that follow from who spoke last. In the others work goes on, or it is over. */
const SPOKEN: readonly ThreadState[] = ['waiting', 'passed', 'answered'];
/**
 * The state a thread is in once either person took a message back: what the last of those that are
 * left makes of it. An answer that stands last answers it again, also when the asker wrote more
 * meanwhile and took that back, so nobody is asked for what was answered. The message with a pull
 * request, the one thing a MyPi writes about work, proposes it. With the asker's words last, a
 * thread that was answered is its person's again.
 */
export function afterTakeBack(db: Db, thread: Row): ThreadState {
  const state = String(thread.state) as ThreadState;
  if (!SPOKEN.includes(state)) return state;
  const last = db
    .prepare('SELECT author, via FROM thread_messages WHERE thread = ? ORDER BY at DESC LIMIT 1')
    .get(Number(thread.key)) as Row;
  if (last.author === thread.asker) return state === 'answered' ? 'passed' : state;
  return thread.kind === 'work' && last.via === 'mypi' ? 'proposed' : 'answered';
}

// ─── Going ──────────────────────────────────────────────────────────────────────────────────────

/** Whose computers to tell of which thread. */
export type Told = [user: string, thread: string][];
/** The people who may see a thread. Its owner is not one when it is hidden from them. */
export const peopleOf = (thread: Row): string[] => [
  String(thread.asker),
  ...(thread.hidden ? [] : [String(thread.owner)]),
];
/** Tell each person's own computers, and nobody else's, that a thread of theirs changed. */
export function tellThreads(ctx: Pick<Ctx, 'live'>, told: Told) {
  for (const [user, id] of told) ctx.live.tell(user, 'thread', { id });
}
/**
 * Delete threads for both people, words and all. What stays is each person's own row with the
 * thread's id, so a computer that was off removes its copy. Each has a number of its own among
 * theirs: a page of `GET threads` may end between two. Run it in a transaction; tell the people after it.
 */
export function forgetThreads(db: Db, threads: Row[], by: string | null): Told {
  const gone = db.prepare(
    `INSERT INTO thread_gone(user, id, seq, started) VALUES (?, ?, ?, ?)
     ON CONFLICT(user, id) DO UPDATE SET seq = excluded.seq`,
  );
  const drop = db.prepare('DELETE FROM threads WHERE key = ?');
  return threads.flatMap((thread) => {
    const id = String(thread.id);
    log(db, by, 'delete', String(thread.team));
    const people = peopleOf(thread);
    for (const user of people)
      gone.run(
        user,
        id,
        nextNumber(db, user),
        user === thread.asker ? Number(thread.created) : null,
      );
    drop.run(Number(thread.key));
    return people.map((user): Told[number] => [user, id]);
  });
}
/** Someone leaves a team: their threads in it go for both people, and their MyPi's switch. */
export function leaveThreads(db: Db, team: string, user: string, by: string | null): Told {
  db.prepare('DELETE FROM team_agents WHERE team = ? AND user = ?').run(team, user);
  const threads = db
    .prepare('SELECT * FROM threads WHERE team = ?1 AND (asker = ?2 OR owner = ?2) ORDER BY key')
    .all(team, user) as Row[];
  return forgetThreads(db, threads, by);
}
/** A team is deleted: every thread in it goes. */
export const forgetTeamThreads = (db: Db, team: string, by: string | null): Told =>
  forgetThreads(
    db,
    db.prepare('SELECT * FROM threads WHERE team = ? ORDER BY key').all(team) as Row[],
    by,
  );
/**
 * An account is deleted: its threads in every team go for both people, with its switches and the
 * ids kept for its computers. By hand, since its row in `users` stays.
 */
export function forgetAccountThreads(db: Db, user: string): Told {
  const threads = db
    .prepare('SELECT * FROM threads WHERE asker = ?1 OR owner = ?1 ORDER BY key')
    .all(user) as Row[];
  const told = forgetThreads(db, threads, null);
  for (const table of ['team_agents', 'thread_gone', 'thread_numbers'])
    db.prepare(`DELETE FROM ${table} WHERE user = ?`).run(user);
  return told.filter(([who]) => who !== user);
}
/**
 * Threads and switches of people who are no longer in the team, at the server's start: a release
 * from before 0.35, run on this data for a while, knew nothing of them when someone left.
 */
export function forgetLeft(db: Db) {
  const left = (table: string, who: string) =>
    `NOT EXISTS (SELECT 1 FROM team_members m WHERE m.team = ${table}.team AND m.user = ${table}.${who})`;
  forgetThreads(
    db,
    db
      .prepare(
        `SELECT * FROM threads WHERE ${left('threads', 'asker')} OR ${left('threads', 'owner')}`,
      )
      .all() as Row[],
    null,
  );
  db.exec(`DELETE FROM team_agents WHERE ${left('team_agents', 'user')}`);
}
