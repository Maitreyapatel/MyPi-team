// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// A deleted record tells a computer to remove its copy. Someone who never had the record has no copy, and
// would learn that a teammate deleted something, when, and whether they keep it to themselves. So it is
// not sent to them (0.34.2). Everyone else still gets it: a computer that was off for a year too.
//
// It is held back only when the activity log proves that the person never had it, in one of two ways:
//
// - It was gone before they came to its team, or before its project did.
// - It was gone when it came into the project, from a private workspace that was merged into it.
//
// Where the log does not say (an account from before the log named it, someone who left and came back, a
// team that moved here from another server, a server whose data came back from a copy), it is sent.
import type { TeamRecord } from '@mypi/protocol';
import type { Db, Row } from './db.js';

/** A restore raises the log's numbers by this much (`restoreFrom` in db.ts). */
const RESTORED = 1_000_000_000;
/** Which history a number of the log is of: each restore begins another one. */
const eraOf = (seq: number) => Math.floor(seq / RESTORED);

/** When, by the log's numbers, a person can first have read a project; 0 when nothing says. */
function firstRead(db: Db, project: string, user: string): number {
  const place = db
    .prepare('SELECT p.team, p.remote FROM projects p WHERE p.id = ?')
    .get(project) as Row | undefined;
  if (!place) return 0;
  const team = String(place.team);
  // What says that they came or went: to the team, or to the project. A handbook is also read by
  // whoever is in any project of its team.
  const book = String(place.remote).startsWith('handbook:');
  const rows = db
    .prepare(
      `SELECT seq, action, actor, target, detail FROM audit
       WHERE project IS NULL AND (target = ?1 OR action = 'server.import')
       UNION ALL
       SELECT seq, action, actor, target, detail FROM audit
       WHERE project IN (SELECT id FROM projects WHERE id = ?2 OR (?3 AND team = ?1))
         AND action IN ('project.create', 'project.move', 'member.join', 'member.leave', 'member.remove')
       ORDER BY seq`,
    )
    .all(team, project, book ? 1 : 0) as Row[];
  let came = 0;
  let moved = 0;
  for (const row of rows) {
    const seq = Number(row.seq);
    const mine = row.actor === user;
    switch (row.action) {
      case 'server.import':
        // What the log said of the team before that stayed behind.
        return 0;
      case 'team.join':
      case 'team.create':
      case 'member.join':
      case 'project.create':
        if (mine) came ||= seq;
        break;
      case 'project.move':
        // Until then it was in the private workspace of whoever moved it.
        if (!book && !mine) moved = seq;
        break;
      case 'member.leave':
      case 'member.remove':
        if (row.target === user) return 0;
        break;
      case 'team.leave':
      case 'team.remove':
        if (String(row.detail ?? '').includes(JSON.stringify(user))) return 0;
    }
  }
  return came && Math.max(came, moved);
}

/**
 * The deleted records of a page that this person certainly never had. The caller leaves them out after
 * it has worked out the page's cursors, so a computer goes on from the same place as before.
 */
export function neverHad(db: Db, user: string, page: TeamRecord[]): Set<TeamRecord> {
  const out = new Set<TeamRecord>();
  const gone = page.filter((r) => r.deleted && r.author !== user && r.updatedBy !== user);
  if (!gone.length) return out;
  const era = eraOf(Number((db.prepare('SELECT MAX(seq) AS seq FROM audit').get() as Row).seq));
  const change = db.prepare('SELECT action, actor FROM audit WHERE seq = ?');
  // Since when they are in the project; for a handbook, in its team or any project of it.
  const since = db.prepare(
    `SELECT MIN(at) AS at FROM (
       SELECT m.joined AS at FROM members m WHERE m.project = ?2 AND m.user = ?1
       UNION ALL SELECT m.joined FROM projects p JOIN projects q ON q.team = p.team
         JOIN members m ON m.project = q.id AND m.user = ?1
         WHERE p.id = ?2 AND p.remote LIKE 'handbook:%'
       UNION ALL SELECT t.joined FROM projects p JOIN team_members t ON t.team = p.team AND t.user = ?1
         WHERE p.id = ?2 AND p.remote LIKE 'handbook:%')`,
  );
  for (const project of new Set(gone.map((r) => r.project))) {
    const here = gone.filter((r) => r.project === project);
    const merged = here.filter((r) => {
      const last = change.get(r.seq) as Row | undefined;
      return last?.action === `${r.kind}.merge` && last.actor !== user;
    });
    // Cheap to rule out first: nearly always they were there when it went.
    const at = Number((since.get(user, project) as Row).at ?? 0);
    const early = here.filter((r) => at >= r.updated && !merged.includes(r));
    if (!merged.length && !early.length) continue;
    const first = early.length ? firstRead(db, project, user) : 0;
    const maybe = [...merged, ...early.filter((r) => r.seq < first)];
    if (!maybe.length) continue;
    // Where the log begins to know each of them, in this project.
    const known = new Map(
      (
        db
          .prepare(
            `SELECT target, substr(action, 1, instr(action, '.') - 1) AS kind, MIN(seq) AS seq FROM audit
             WHERE project = ? AND target IN (SELECT value FROM json_each(?)) GROUP BY 1, 2`,
          )
          .all(project, JSON.stringify(maybe.map((r) => r.uid))) as Row[]
      ).map((row) => [`${String(row.kind)} ${String(row.target)}`, Number(row.seq)]),
    );
    for (const r of maybe) {
      const begins = known.get(`${r.kind} ${r.uid}`);
      if (begins === undefined || eraOf(begins) !== era) continue;
      // Merged in: nothing of it was here before, so it was never here but gone.
      if (merged.includes(r) && begins !== r.seq) continue;
      out.add(r);
    }
  }
  return out;
}
