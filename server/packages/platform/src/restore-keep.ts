// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// What a restore must not give back (0.35). A copy is from before: whoever lost a way in since would
// have it again, and what two people deleted would be there again. So what was taken away since the
// copy is read from the data that the copy replaces, and stays taken away. Nothing else does: a
// person, a sign-in or a change that is new since the copy is not in the copy, as ever.
//
// It is plain SQL on the two databases, before any server runs on the copy, so it also holds for an
// older release that is started next (a rollback). What a deleted account leaves in its teams' data
// goes at the next start (`forgetRestored` in accounts.ts).
import type { Db, Row } from './db.js';
import { SIGNUP, transaction, WHO_RUNS } from './lib.js';
import { keepSwitches } from './switches.js';

/**
 * Where the copy (`main`) and the data it replaces (`aside`) part: the last line their activity logs have
 * in common. `since` is its number, `at` until when both had one history. Null when they never had
 * one, as with a copy of another server.
 *
 * Nearly always the copy is an earlier state of that data, so all of it is from before. They part
 * earlier when a wrong copy was put back and a newer one follows: what is in that one and not in
 * the data now was never taken away, unless it is from before they parted.
 */
interface Parting {
  since: number;
  at: number;
}
function partingOf(db: Db): Parting | null {
  const last = db
    .prepare(
      `SELECT m.seq, m.at, m.seq = (SELECT MAX(seq) FROM main.audit) AS newest FROM main.audit m
       JOIN aside.audit a ON a.seq = m.seq AND a.at = m.at AND a.action = m.action
         AND a.actor IS m.actor
       ORDER BY m.seq DESC LIMIT 1`,
    )
    .get() as Row | undefined;
  if (!last) return null;
  return { since: Number(last.seq), at: last.newest ? Number.MAX_SAFE_INTEGER : Number(last.at) };
}
/** The lines of the activity log that say that somebody lost a way in, or a part of it. */
const TAKEN = [
  ...['user.disable', 'user.password', 'user.unoperator', 'user.github.unlink'],
  ...['team.leave', 'team.remove', 'team.role', 'member.leave', 'member.remove', 'member.role'],
];
/** What the email of a deleted account is, as accounts.ts leaves it. */
const DELETED = "'deleted-' || ";
/**
 * The ways in: accounts, passwords, sign-ins, invites, and who is in which team and project. What is
 * merely not there in the data now may be what the restore is for (a bad upgrade that lost rows). So
 * somebody is out only when the log says so as well. A sign-in has no line there: when it is gone
 * it stays gone, and its person signs in again.
 */
function keepWaysIn(db: Db, { since, at }: Parting) {
  /** Whether the log says since they parted that this was done. */
  const said = (actions: string, where: string) =>
    `EXISTS (SELECT 1 FROM temp.taken_away x WHERE x.action IN (${actions}) AND ${where})`;
  db.exec(`
    CREATE TEMP TABLE taken_away AS SELECT at, actor, project, action, target, detail,
        json_extract(detail, '$.user') AS user
      FROM aside.audit WHERE seq > ${since} AND action IN ('${TAKEN.join("', '")}') ORDER BY seq;
    -- The lines stay in the log, so a later restore knows of them too.
    INSERT INTO main.audit(at, actor, project, action, target, detail)
      SELECT at, actor, project, action, target, detail FROM temp.taken_away;
    -- Which teams and projects have an owner, before anybody goes.
    CREATE TEMP TABLE owned AS
      SELECT DISTINCT 'team' AS kind, team AS id FROM main.team_members WHERE role = 'owner'
      UNION SELECT 'project', project FROM main.members WHERE role = 'owner';

    -- A deleted account keeps its name here: by it, the next start takes it out of what teams keep.
    UPDATE main.users AS u SET disabled = 1, password = NULL, email = ${DELETED} u.id
      WHERE u.id IN (SELECT id FROM aside.users WHERE email = ${DELETED} id);
    UPDATE main.users AS u SET disabled = 1 FROM aside.users a
      WHERE a.id = u.id AND a.disabled = 1 AND ${said("'user.disable'", 'x.target = u.id')};
    -- A changed password stays changed: whoever knew the old one is still out.
    UPDATE main.users AS u SET password = a.password FROM aside.users a
      WHERE a.id = u.id AND ${said("'user.password'", 'x.actor = u.id')};
    UPDATE main.users AS u SET operator = 0 FROM aside.users a
      WHERE a.id = u.id AND a.operator = 0 AND ${said("'user.unoperator'", 'x.target = u.id')};
    UPDATE main.users AS u SET admin = 0 FROM aside.users a
      WHERE a.id = u.id AND a.admin = 0 AND ${said("'team.role'", 'x.user = u.id')};
    UPDATE main.team_members AS m SET role = a.role FROM aside.team_members a
      WHERE a.team = m.team AND a.user = m.user
        AND (a.role = 'member' OR (a.role = 'admin' AND m.role = 'owner'))
        AND ${said("'team.role'", 'x.target = m.team AND x.user = m.user')};
    UPDATE main.members AS m SET role = a.role FROM aside.members a
      WHERE a.project = m.project AND a.user = m.user AND a.role = 'member'
        AND ${said("'member.role'", 'x.project = m.project AND x.target = m.user')};

    -- Sign-ins, and the GitHub accounts that sign someone in.
    DELETE FROM main.tokens WHERE created <= ${at} AND id NOT IN (SELECT id FROM aside.tokens);
    DELETE FROM main.tokens WHERE user IN (SELECT id FROM main.users WHERE disabled = 1);
    DELETE FROM main.identities AS i WHERE NOT EXISTS (
        SELECT 1 FROM aside.identities a
        WHERE a.provider = i.provider AND a.subject = i.subject AND a.user = i.user)
      AND ${said("'user.github.unlink'", 'x.actor = i.user AND x.at >= i.created')};
    -- An invite, a reset link or a code that was used or cancelled is not good again.
    UPDATE main.invites AS i SET used = coalesce(i.used, a.used),
        used_by = coalesce(i.used_by, a.used_by), revoked = max(i.revoked, a.revoked)
      FROM aside.invites a WHERE a.id = i.id;
    UPDATE main.codes AS c SET uses = max(c.uses, a.uses) FROM aside.codes a WHERE a.hash = c.hash;

    -- Whoever left a team or a project, or was removed, is out of it, also when it was deleted since
    -- and comes back with the copy. Deleted accounts leave theirs at the next start, with what they
    -- take along.
    CREATE TEMP TABLE out_of_team AS SELECT m.team, m.user FROM main.team_members m
      WHERE NOT EXISTS (
          SELECT 1 FROM aside.team_members a WHERE a.team = m.team AND a.user = m.user)
        AND ${said("'team.leave', 'team.remove'", 'x.target = m.team AND x.user = m.user AND x.at >= m.joined')};
    CREATE TEMP TABLE out_of_project AS SELECT m.project, m.user FROM main.members m
      JOIN main.projects p ON p.id = m.project
      WHERE NOT EXISTS (
          SELECT 1 FROM aside.members a WHERE a.project = m.project AND a.user = m.user)
        AND (${said("'team.leave', 'team.remove'", 'x.target = p.team AND x.user = m.user AND x.at >= m.joined')}
          OR ${said("'member.leave', 'member.remove'", 'x.project = m.project AND x.target = m.user AND x.at >= m.joined')});
    DELETE FROM temp.out_of_team WHERE user IN (SELECT id FROM main.users WHERE email = ${DELETED} id);
    DELETE FROM temp.out_of_project WHERE user IN (
      SELECT id FROM main.users WHERE email = ${DELETED} id);
    DELETE FROM main.team_members WHERE (team, user) IN (SELECT team, user FROM temp.out_of_team);
    DELETE FROM main.members WHERE (project, user) IN (SELECT project, user FROM temp.out_of_project);
    -- With them goes what they showed the team of GitHub, and evidence of theirs that waits.
    DELETE FROM main.team_github_repos WHERE (team, "by") IN (SELECT team, user FROM temp.out_of_team);
    DELETE FROM main.github_cards WHERE number IS NULL
      AND (project, author) IN (SELECT project, user FROM temp.out_of_project);
    -- A project goes with the last person who leaves it.
    CREATE TEMP TABLE left_empty AS SELECT DISTINCT project AS id FROM temp.out_of_project
      WHERE project NOT IN (SELECT project FROM main.members)
        AND project NOT IN (SELECT id FROM aside.projects);
    DELETE FROM main.notes_fts WHERE rowid IN (
      SELECT rowid FROM main.records WHERE project IN (SELECT id FROM temp.left_empty));
    DELETE FROM main.projects WHERE id IN (SELECT id FROM temp.left_empty);`);
  // A team or a project whose owners are all gone gets the one it had by then, when they are in the
  // copy too; else who has been in it longest: an admin of the team first, a project's guest last.
  for (const [table, of, last] of [
    ['team_members', 'team', "n.role != 'admin'"],
    [
      'members',
      'project',
      `NOT EXISTS (SELECT 1 FROM main.team_members t JOIN main.projects p ON p.team = t.team
         WHERE p.id = n.project AND t.user = n.user)`,
    ],
  ] as const)
    db.exec(`UPDATE main.${table} AS m SET role = 'owner'
      WHERE m.${of} IN (SELECT id FROM temp.owned WHERE kind = '${of}')
        AND NOT EXISTS (SELECT 1 FROM main.${table} o JOIN main.users u ON u.id = o.user
          WHERE o.${of} = m.${of} AND o.role = 'owner' AND u.email != ${DELETED} u.id)
        AND m.user = (SELECT n.user FROM main.${table} n JOIN main.users u ON u.id = n.user
          LEFT JOIN aside.${table} a ON a.${of} = n.${of} AND a.user = n.user
          WHERE n.${of} = m.${of} AND u.email != ${DELETED} u.id
          ORDER BY a.role IS NOT 'owner', ${last}, n.joined LIMIT 1)`);
  for (const table of ['taken_away', 'owned', 'out_of_team', 'out_of_project', 'left_empty'])
    db.exec(`DROP TABLE temp.${table}`);
}
/**
 * The front door (0.35.1): who may sign up and who runs this server stay as an operator last said it, or
 * an old copy would open a door that was closed since. A request that was deleted since the copy
 * stays deleted, and one that was answered stays answered.
 */
function keepDoor(db: Db, { since }: Parting) {
  db.exec(`INSERT OR REPLACE INTO main.meta(key, value)
      SELECT key, value FROM aside.meta WHERE key IN ('${SIGNUP}', '${WHO_RUNS}');
    DELETE FROM main.contacts WHERE id NOT IN (SELECT id FROM aside.contacts)
      AND id IN (SELECT target FROM aside.audit
        WHERE seq > ${since} AND action = 'contact.delete');
    INSERT INTO main.audit(at, actor, project, action, target, detail)
      SELECT at, actor, project, action, target, detail FROM aside.audit
        WHERE seq > ${since} AND action = 'contact.delete' ORDER BY seq;
    UPDATE main.contacts AS c SET answered = a.answered FROM aside.contacts a WHERE a.id = c.id;`);
}
/**
 * Threads between two people (threads.ts). A person's newest switch and the stamp of their rules: else
 * a computer of theirs that was off since the copy would hold the newest rules again, and answer by
 * ones they have changed. What was deleted: a thread that someone deleted stays deleted for both
 * people, and a message taken back stays out of its thread, which is then where the messages that
 * are left put it, as after any take-back (`afterTakeBack` in thread-store.ts). And what a team's page
 * said of its weeks: worked out again it would say something else (thread-weeks.ts).
 */
function keepThreads(db: Db) {
  db.exec(`INSERT INTO team_agents(team, user, "on", answers, code, work, stamp, rules, at)
          SELECT a.team, a.user, a."on", a.answers, a.code, a.work, a.stamp, a.rules, a.at
          FROM aside.team_agents a JOIN main.team_members m ON m.team = a.team AND m.user = a.user
          WHERE true
          ON CONFLICT(team, user) DO UPDATE SET "on" = excluded."on", answers = excluded.answers,
            code = excluded.code, work = excluded.work, stamp = excluded.stamp,
            rules = excluded.rules, at = excluded.at WHERE excluded.stamp >= team_agents.stamp;
        INSERT OR IGNORE INTO thread_gone(user, id, seq, started)
          SELECT g.user, g.id, g.seq, g.started FROM aside.thread_gone g
          JOIN main.users u ON u.id = g.user;
        DELETE FROM main.threads WHERE EXISTS (SELECT 1 FROM aside.thread_gone g
          WHERE g.id = threads.id AND g.user = threads.asker);
        CREATE TEMP TABLE taken AS SELECT t.key AS thread, x.id, x.author
          FROM aside.thread_taken x JOIN aside.threads a ON a.key = x.thread
          JOIN main.threads t ON t.id = a.id AND t.asker = a.asker;
        INSERT OR IGNORE INTO main.thread_taken(thread, id, author)
          SELECT thread, id, author FROM temp.taken;
        DELETE FROM main.thread_messages
          WHERE (thread, id) IN (SELECT thread, id FROM temp.taken);
        UPDATE main.threads SET state = (
            SELECT CASE
              WHEN m.author = threads.asker THEN
                CASE threads.state WHEN 'answered' THEN 'passed' ELSE threads.state END
              WHEN threads.kind = 'work' AND m.via = 'mypi' THEN 'proposed'
              ELSE 'answered' END
            FROM main.thread_messages m WHERE m.thread = threads.key ORDER BY m.at DESC LIMIT 1)
          WHERE state IN ('waiting', 'passed', 'answered')
            AND key IN (SELECT thread FROM temp.taken);
        UPDATE main.threads SET pull = NULL WHERE key IN (SELECT thread FROM temp.taken)
          AND NOT EXISTS (SELECT 1 FROM main.thread_messages m
            WHERE m.thread = threads.key AND instr(lower(m.body), threads.pull));
        DROP TABLE temp.taken;
        INSERT OR REPLACE INTO main.thread_shown(team, week, weeks, shown)
          SELECT s.team, s.week, s.weeks, s.shown FROM aside.thread_shown s
          JOIN main.teams t ON t.id = s.team;`);
}
/**
 * A team's board (0.36). A goal that was deleted since stays deleted. Names of files go: they are three days old at most,
 * and each computer sends its own again. A yes to them that was taken back since stays taken back.
 */
function keepGoals(db: Db) {
  db.exec(`INSERT OR IGNORE INTO main.goal_gone(id, project, author, created, seq)
      SELECT g.id, g.project, g.author, g.created, g.seq FROM aside.goal_gone g
      JOIN main.projects p ON p.id = g.project;
    DELETE FROM main.goals WHERE id IN (SELECT id FROM aside.goal_gone);
    DELETE FROM main.file_touches;
    DELETE FROM main.file_yes WHERE (project, user) NOT IN (SELECT project, user FROM aside.file_yes);`);
}
/** Keep away what was taken away since the copy in `db` was made. `aside`: a copy of what it replaces. */
export function keepTaken(db: Db, aside: string) {
  db.exec(`ATTACH DATABASE '${aside.replace(/'/g, "''")}' AS aside`);
  try {
    const has = (table: string) =>
      !!db.prepare('SELECT 1 FROM aside.sqlite_master WHERE name = ?').get(table);
    transaction(db, () => {
      // Asked once, before any of these adds a line to the log: by its lines the two are told apart.
      const parting = partingOf(db);
      // Data from before workspaces (0.13), threads (0.35), Reach out (0.35.1), switches (0.35.8) or the board (0.36)
      // has none of this.
      if (parting && has('team_members')) keepWaysIn(db, parting);
      if (parting && has('contacts')) keepDoor(db, parting);
      if (has('thread_gone')) keepThreads(db);
      if (has('switches')) keepSwitches(db);
      if (has('goal_gone')) keepGoals(db);
    });
  } finally {
    db.exec('DETACH DATABASE aside');
  }
}
