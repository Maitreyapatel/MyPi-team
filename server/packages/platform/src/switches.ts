// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// `mypi cloud off`, for all of a person's computers (0.35.8). The contract is the protocol's (`Switches`): the last
// word about each project that its person switched off, or on again, by a fingerprint of it. While it is off, that
// project is not in their private workspace, and nobody makes it there: not another computer of theirs, and no older
// MyPi. Their own project (`me:`) takes nothing of it (`mergeOp`). What a team has is not looked at.
import {
  LIMITS,
  LONG_AGO,
  newerWord,
  NOT_READ,
  projectMark,
  SWITCHED_OFF,
  type Said,
  type Switches,
  type SwitchesBody,
  type SwitchWord,
} from '@mypi/protocol';
import { fail, type Ctx } from './ctx.js';
import { audit, getMeta, now, transaction, type Db, type Row } from './db.js';
import { forgetProject } from './records.js';

const toWord = (row: Row): SwitchWord => ({
  mark: String(row.mark),
  off: row.off === 1,
  at: Number(row.at),
});
/** What a person has switched, for their computers, and when the server says so. */
export function switchesOf(db: Db, user: string): Switches {
  const rows = db
    .prepare('SELECT mark, off, at FROM switches WHERE user = ? ORDER BY at, mark')
    .all(user) as Row[];
  return { words: rows.map(toWord), now: now(), epoch: getMeta<string>(db, 'epoch') ?? '' };
}
const wordOf = (db: Db, user: string, mark: string) =>
  db
    .prepare('SELECT mark, off, at, floor FROM switches WHERE user = ? AND mark = ?')
    .get(user, mark) as Row | undefined;
export const isOff = (db: Db, user: string, key: string) =>
  wordOf(db, user, projectMark(user, key))?.off === 1;
/**
 * The same for a note they keep, or a summary, in their own project (`me:`). When a team of theirs has that project, it
 * is the team's, and what they keep of it reaches their computers as ever: the switch is about their private one.
 */
export const offInMe = (db: Db, user: string, key: string) =>
  isOff(db, user, key) && !aTeamHas(db, user).has(projectMark(user, key));
/**
 * How far the versions of what `me:` had of a project went, before it was switched off. A record that comes back goes on
 * from there: a computer that missed both "off" and "on" tells a newer one from an older one by its version.
 */
export const floorOf = (db: Db, user: string, key: unknown): number =>
  typeof key === 'string' && key ? Number(wordOf(db, user, projectMark(user, key))?.floor ?? 0) : 0;
/** It was off once, and is on again. An older MyPi on another computer may bring the words that it had before. */
export const cameBack = (db: Db, user: string, key: string) =>
  wordOf(db, user, projectMark(user, key))?.off === 0;
const aTeamHas = (db: Db, user: string): ReadonlySet<string> =>
  new Set(
    (
      db
        .prepare(
          `SELECT p.remote FROM projects p JOIN members m ON m.project = p.id AND m.user = ?
           JOIN teams t ON t.id = p.team AND t.personal = 0 WHERE p.merged_into IS NULL`,
        )
        .all(user) as Row[]
    ).map((p) => projectMark(user, String(p.remote))),
  );
/** Refuse a project that its person switched off, where it would come into their private workspace. */
export function refuseOff(db: Db, user: string, key: string) {
  // The sentence is for a MyPi from before 0.35.8: it shows it when its person says `mypi cloud on`.
  if (isOff(db, user, key))
    fail(
      409,
      'You switched this project off. To sync it again: `mypi upgrade`, then `mypi cloud on`.',
      SWITCHED_OFF,
    );
}
/** The projects in a person's private workspace, with their fingerprints. */
const privateOnes = (db: Db, user: string): { id: string; mark: string }[] =>
  (
    db
      .prepare(
        `SELECT p.id, p.remote FROM projects p JOIN teams t ON t.id = p.team
         WHERE t.created_by = ? AND t.personal = 1 AND p.remote != 'me:' AND p.merged_into IS NULL`,
      )
      .all(user) as Row[]
  ).map((p) => ({ id: String(p.id), mark: projectMark(user, String(p.remote)) }));
/**
 * What a person's own project holds of these: the summaries of sessions there, the notes they keep and their experts (0.39),
 * by the project that a record names, or by its own id (`records`).
 */
function inMe(
  db: Db,
  user: string,
  marks: ReadonlySet<string>,
  records: ReadonlySet<string>,
): Row[] {
  const teams = aTeamHas(db, user);
  const off = new Set(
    (db.prepare('SELECT mark FROM switches WHERE user = ? AND off = 1').all(user) as Row[]).map(
      (row) => String(row.mark),
    ),
  );
  const going = (scope: unknown, uid: string) => {
    const mark = scope ? projectMark(user, String(scope)) : null;
    if (mark && teams.has(mark)) return false;
    // By its own id, also where it names no project. Not when it names one that nobody switched off: a computer may know
    // the note by a project that was merged into that one since.
    return (!!mark && marks.has(mark)) || (records.has(uid) && (!mark || off.has(mark)));
  };
  return (
    db
      .prepare(
        `SELECT r.rowid AS row, r.project, r.kind, r.uid, r.version, r.seq, json_extract(r.data, '$.scope') AS scope
         FROM projects p JOIN teams t ON t.id = p.team AND t.created_by = ? AND t.personal = 1
         JOIN records r ON r.project = p.id AND r.kind IN ('note', 'summary', 'expert') AND r.deleted = 0
         WHERE p.remote = 'me:'`,
      )
      .all(user) as Row[]
  ).filter((r) => going(r.scope, String(r.uid)));
}
/**
 * Take from the server what these fingerprints name. Returns the projects that went. It goes for good: a deleted record
 * would say "forgotten" to the person's computers, and those keep what they have. `seen`: up to where the computer that
 * asks has read each project. When something of it is newer, nothing goes (`NOT_READ`).
 */
function clear(
  db: Db,
  user: string,
  marks: ReadonlySet<string>,
  by: string | null,
  { records, seen }: { records?: ReadonlySet<string>; seen?: Record<string, number> } = {},
): string[] {
  const gone = privateOnes(db, user).filter(({ mark }) => marks.has(mark));
  const kept = inMe(db, user, marks, records ?? new Set());
  if (seen) {
    const newest = db.prepare('SELECT coalesce(max(seq), 0) AS seq FROM records WHERE project = ?');
    const all = [
      ...gone.map(({ id }) => ({ project: id, seq: (newest.get(id) as Row).seq })),
      ...kept,
    ];
    if (all.some(({ project, seq }) => !(Number(seq) <= (seen[String(project)] ?? 0))))
      fail(409, 'Something new came in. Read it first.', NOT_READ);
  }
  for (const { id } of gone) {
    audit(db, by, 'project.delete', { project: id });
    forgetProject(db, id);
  }
  for (const r of kept) {
    db.prepare('DELETE FROM notes_fts WHERE rowid = ?').run(Number(r.row));
    if (r.kind === 'note')
      db.prepare('DELETE FROM note_topics WHERE project = ? AND uid = ?').run(
        String(r.project),
        String(r.uid),
      );
    db.prepare('DELETE FROM records WHERE rowid = ?').run(Number(r.row));
  }
  const most = kept.reduce((top, r) => Math.max(top, Number(r.version)), 0);
  if (most)
    for (const mark of marks)
      db.prepare('UPDATE switches SET floor = max(floor, ?) WHERE user = ? AND mark = ?').run(
        most,
        user,
        mark,
      );
  return gone.map(({ id }) => id);
}
/**
 * A person says that projects are off, or on again. The newest word about each counts, whichever computer brings it.
 * Off, it goes from the server now. Returns the projects of their private workspace that went. `seen` is missing where they
 * say so on the dashboard: there they read what the server has.
 */
export function setSwitches(
  ctx: Ctx,
  user: string,
  { words, records = [], seen }: SwitchesBody,
): string[] {
  const { db } = ctx;
  const there = privateOnes(db, user);
  const live = new Set(there.map(({ mark }) => mark));
  const t = now();
  const going = new Set<string>();
  /** Whether it counts, now or already. */
  const say = ({ mark, off, ago, hold }: Said): boolean => {
    // It was said of another name: a project that is there was never switched off.
    if (off && hold && live.has(mark)) return false;
    const row = wordOf(db, user, mark);
    // One from the future was said while this clock was ahead: anything that is said now is newer.
    const had = row && Number(row.at) <= t ? toWord(row) : null;
    // Said this moment, it is the newest, wherever the clock stood before.
    const at =
      ago === null
        ? LONG_AGO
        : ago < 1
          ? Math.max(t, (had?.at ?? 0) + 1)
          : Math.max(LONG_AGO, t - Math.round(ago));
    const word = { mark, off, at };
    if (newerWord(had, word) !== word) return had!.off === off;
    db.prepare(
      `INSERT INTO switches(user, mark, off, at) VALUES (?, ?, ?, ?)
       ON CONFLICT(user, mark) DO UPDATE SET off = excluded.off, at = excluded.at`,
    ).run(user, mark, Number(off), at);
    if (off) going.add(mark);
    return true;
  };
  return transaction(db, () => {
    for (const word of words) {
      if (!say(word) || !word.off) continue;
      // The same project may have another key by now than the one that this computer knew.
      const is = there.find(({ id }) => id === word.project);
      if (is) say({ mark: is.mark, off: true, ago: word.ago });
    }
    // Room for more: the oldest that are on say nothing any more that a computer could not find out.
    const count = () =>
      Number((db.prepare('SELECT COUNT(*) AS n FROM switches WHERE user = ?').get(user) as Row).n);
    if (count() > LIMITS.switches) {
      db.prepare(
        `DELETE FROM switches WHERE rowid IN (
           SELECT rowid FROM switches WHERE user = ? AND off = 0 ORDER BY at LIMIT ?)`,
      ).run(user, count() - LIMITS.switches);
      if (count() > LIMITS.switches)
        fail(409, `You can switch off up to ${LIMITS.switches} projects.`);
    }
    if (!going.size && !records.length) return [];
    const gone = clear(db, user, going, user, {
      records: new Set(records),
      ...(seen ? { seen } : {}),
    });
    // Their other computers hear of it at once.
    for (const project of gone) ctx.live.tell(user, 'member', { project });
    return gone;
  });
}
/**
 * After a restore (restore-keep.ts): what was switched off since the copy was made is off, and what the copy brought
 * back of it goes again. `aside` is the data that the copy replaced.
 */
export function keepSwitches(db: Db) {
  db.exec(`INSERT INTO main.switches(user, mark, off, at, floor)
      SELECT s.user, s.mark, s.off, s.at, s.floor FROM aside.switches s JOIN main.users u ON u.id = s.user
      WHERE true
      ON CONFLICT(user, mark) DO UPDATE SET off = excluded.off, at = excluded.at,
          floor = max(switches.floor, excluded.floor)
        WHERE excluded.at >= switches.at`);
  clearOff(db);
}
/**
 * Everything that is off goes from the server. Run at each start too: a release from before 0.35.8, which ran on
 * this data in between, knows no switches, and may have let an older MyPi bring a project back. Nor does it take the
 * switches of an account with it.
 */
export function clearOff(db: Db) {
  db.exec(
    "DELETE FROM switches WHERE user IN (SELECT id FROM users WHERE email = 'deleted-' || id)",
  );
  const users = db.prepare('SELECT DISTINCT user FROM switches WHERE off = 1').all() as Row[];
  for (const { user } of users) {
    const off = switchesOf(db, String(user)).words.filter((word) => word.off);
    clear(db, String(user), new Set(off.map(({ mark }) => mark)), null);
  }
}
