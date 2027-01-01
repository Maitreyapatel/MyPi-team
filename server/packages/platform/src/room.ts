// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// What one person may keep on MyPi Cloud (0.35.1), and what happens when the disk gets short. Anyone may
// make an account there, so no account may fill the disk that all the others are on. A server an
// organisation runs for itself has none of these limits, and an operator is not held to the first.
//
// A computer keeps every change it could not send, as long as the whole call was refused. It drops one
// that was refused by itself. So a push that does not fit is refused as a whole: nothing is lost, and
// it goes by itself once there is room. What takes away always goes through, or nobody could make room.
import { statSync } from 'node:fs';
import type { PushOp } from '@mypi/protocol';
import { ApiError, type Ctx } from './ctx.js';
import { now, type Db, type Row } from './db.js';
import { notYet } from './experts.js';
import { freeBytes } from './lib.js';
import { push, Refused } from './records.js';

export const ROOM = {
  /** What one person stores in all, in bytes: what they wrote, in whichever team it is. */
  account: 100_000_000,
  /** What a row costs beside its words: its ids, its place in the indexes. */
  row: 200,
  /** What is kept of old pushes for 30 days, so a repeated one is not done twice: this much a person. */
  answers: 20_000_000,
  /** With less than this free, nobody new comes in (`neededForNew`). */
  freeForNew: 3_000_000_000,
  /** With less than this free, nothing is added any more. Reading, deleting and signing in go on. */
  freeForAll: 1_000_000_000,
};
/** 100 MB, as people read it. */
export const megabytes = (bytes: number) => `${Math.round(bytes / 1_000_000)} MB`;

/**
 * What one person stores: the records they wrote, what they said in threads, their computers' topics,
 * their evidence cards, their goals and names of files, and what stayed behind when a project went to a team. The sizes of records come from an index (step 15 in db.ts): 0.2 ms for a
 * usual account, 20 ms for one of 300,000 records.
 */
export function storedBy(db: Db, user: string): number {
  const { bytes } = db
    .prepare(
      `SELECT (SELECT coalesce(sum(length(CAST(data AS BLOB))), 0) + count(*) * ?2
           FROM records WHERE author = ?1)
         + (SELECT coalesce(sum(length(CAST(m.body AS BLOB)) + length(CAST(m.sources AS BLOB))), 0)
             + count(*) * ?2 FROM threads t JOIN thread_messages m ON m.thread = t.key AND m.author = ?1
             WHERE t.asker = ?1 OR t.owner = ?1)
         + (SELECT count(*) * ?2 FROM note_topics
             WHERE token IN (SELECT id FROM tokens WHERE user = ?1))
         + (SELECT coalesce(sum(length(CAST(evidence AS BLOB)) + length(CAST(now AS BLOB))), 0)
             + count(*) * ?2 FROM github_cards WHERE author = ?1)
         + (SELECT coalesce(sum(length(CAST(data AS BLOB))), 0) + count(*) * ?2
             FROM left_behind WHERE user = ?1)
         + (SELECT coalesce(sum(length(CAST(text AS BLOB)) + coalesce(length(CAST(why AS BLOB)), 0)
             + length(CAST(check_ AS BLOB))), 0) + count(*) * ?2 FROM goals WHERE author = ?1)
         + (SELECT count(*) * ?2 FROM file_touches WHERE user = ?1) AS bytes`,
    )
    .get(user, ROOM.row) as Row;
  return Number(bytes);
}
/** The bytes of the database with its journal. */
export function dataBytes(db: Db): number {
  const file = db.location();
  if (!file) return 0;
  return ['', '-wal'].reduce((sum, end) => {
    try {
      return sum + statSync(file + end).size;
    } catch {
      return sum;
    }
  }, 0);
}
/**
 * The bytes that must be free before somebody new comes in: 3 GB, or three times the data when that is
 * more, since a daily copy needs room for two of it (`snapshot` in lib.ts).
 */
export const neededForNew = (ctx: Ctx) => Math.max(ROOM.freeForNew, 3 * dataBytes(ctx.db));
/** Free bytes where the data is, looked up at most every ten seconds. */
export function freeOn(dir: string | null): () => number {
  let seen = { at: 0, bytes: Infinity };
  return () => {
    if (dir && now() - seen.at > 10_000) {
      try {
        seen = { at: now(), bytes: freeBytes(dir) };
      } catch {
        /* a disk that cannot be asked: as it was */
      }
    }
    return seen.bytes;
  };
}

/** What each person stored when it was last added up, with what they added since. In memory only. */
const known = new WeakMap<Db, Map<string, { at: number; bytes: number }>>();
/** Add it up again at the next look. */
export const forgetStored = (db: Db) => void known.delete(db);
/** What a person stores, as last known: added up again after ten minutes. */
function storedNow(db: Db, user: string, fresh = false) {
  const all = known.get(db) ?? new Map<string, { at: number; bytes: number }>();
  known.set(db, all);
  let seen = all.get(user);
  if (fresh || !seen || now() - seen.at > 600_000)
    all.set(user, (seen = { at: now(), bytes: storedBy(db, user) }));
  return seen;
}
/**
 * What the dashboard shows a person: how much they store, of how much. Null: no limit here. `fresh`: added
 * up now, else as last known.
 */
export const roomOf = (ctx: Ctx, user: Row, fresh = true): { used: number; most: number } | null =>
  ctx.mode === 'cloud' && !user.operator
    ? { used: storedNow(ctx.db, String(user.id), fresh).bytes, most: ROOM.account }
    : null;
/** Why nothing can be added here now, or null: the disk is short. */
const noDisk = (ctx: Ctx) =>
  ctx.mode === 'cloud' && ctx.free() < ROOM.freeForAll
    ? new ApiError(503, 'MyPi Cloud is short of room. Nothing is lost: this goes later.')
    : null;
/** Why these bytes cannot be added for this person now, or null. */
function noRoom(ctx: Ctx, user: Row, adding: number): ApiError | null {
  const short = noDisk(ctx);
  if (short || ctx.mode !== 'cloud' || user.operator) return short;
  const id = String(user.id);
  let seen = storedNow(ctx.db, id);
  // Near the end it counts what is there now: what was deleted meanwhile made room.
  if (seen.bytes + adding > ROOM.account) seen = storedNow(ctx.db, id, true);
  if (seen.bytes + adding > ROOM.account)
    return new ApiError(
      409,
      `Your account is full (${megabytes(ROOM.account)}). Delete notes or results you no longer need, or reach out to us: ${ctx.url}/contact`,
    );
  seen.bytes += adding;
  return null;
}
/** Refuse a call that would store `adding` bytes more than this person may, or the disk has. */
export function needRoom(ctx: Ctx, user: Row, adding: number) {
  const refusal = noRoom(ctx, user, adding);
  if (refusal) throw refusal;
}
/** Refuse a call that adds something which counts for nobody's account, when the disk is short. */
export function needDisk(ctx: Ctx) {
  const short = noDisk(ctx);
  if (short) throw short;
}
/** A text's bytes, with what its row costs. */
export const costOf = (...texts: unknown[]) =>
  ROOM.row +
  texts.reduce<number>(
    (sum, text) =>
      sum + Buffer.byteLength(typeof text === 'string' ? text : JSON.stringify(text ?? null)),
    0,
  );

/** Bytes kept of a person's pushes since theirs were last cut to size. In memory only. */
const answers = new WeakMap<Db, Map<string, number>>();
/**
 * Keep what says that a person's newest pushes were done, up to 20 MB, and drop the rest. A computer repeats
 * a push within minutes, when the answer to it got lost. Without this, sending one record again and
 * again would fill the disk, however little the person stores.
 */
function trimAnswers(db: Db, user: string, written: number) {
  const since = answers.get(db) ?? new Map<string, number>();
  answers.set(db, since);
  const bytes = (since.get(user) ?? 0) + written;
  since.set(user, bytes);
  if (bytes < ROOM.answers / 4) return;
  since.set(user, 0);
  let total = 0;
  const old = (
    db
      .prepare(
        `SELECT rowid AS row, length(CAST(result AS BLOB)) AS bytes FROM applied WHERE user = ?
         ORDER BY at DESC, rowid DESC`,
      )
      .all(user) as Row[]
  ).filter((row) => (total += Number(row.bytes) + ROOM.row) > ROOM.answers);
  if (old.length)
    db.prepare('DELETE FROM applied WHERE rowid IN (SELECT value FROM json_each(?))').run(
      JSON.stringify(old.map((row) => Number(row.row))),
    );
}
/**
 * A person's push, within what they may store. `device` names the computer that sent it ('web' for the
 * dashboard). When it does not fit, only what it deletes is done, and the call is refused: the
 * computer sends all of it again later, and hears of those what it would have heard now.
 */
export function pushWithin(ctx: Ctx, user: Row, ops: PushOp[], device: string | null) {
  const me = String(user.id);
  if (!Array.isArray(ops)) throw new Refused('Send a list of changes.');
  const takes = (op: PushOp) => op?.deleted === true;
  const adding = ops.reduce((sum, op) => sum + (takes(op) ? 0 : costOf(op?.patch)), 0);
  const refusal = adding ? noRoom(ctx, user, adding) : null;
  const done = push(ctx.db, me, refusal ? ops.filter(takes) : ops, device, notYet(ctx));
  for (const project of done.changed) ctx.live.send(project, 'nudge');
  trimAnswers(ctx.db, me, done.kept + ops.length * ROOM.row);
  ctx.days.add(`sent:${me}`, done.bytes);
  if (refusal) throw refusal;
  return done;
}
