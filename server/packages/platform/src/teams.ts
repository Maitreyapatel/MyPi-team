// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import type { TeamWorkspace } from '@mypi/protocol';
import { fail } from './ctx.js';
import {
  audit,
  now,
  ORG,
  role,
  settings,
  transaction,
  unnameTeam,
  type Db,
  type Row,
} from './db.js';
import { peopleAgreed } from './free-people.js';
import { forgetProjectCards, forgetWaitingOf } from './github-cards.js';
import {
  forgetUncounted,
  forgetUnusedInstallations,
  formerOwner,
  keyTaken,
  plainKey,
} from './github-installations.js';
import { cutName, isPlainName } from './names.js';
import { leaveGoals } from './goal-store.js';
import { forgetTeamThreads, leaveThreads, type Told } from './thread-store.js';

export type TeamRole = 'owner' | 'admin' | 'member';
/** Limits that keep one account from filling the server (cloud mode). */
export const QUOTA = {
  teamsPerPerson: 5,
  /** People in a team on MyPi Cloud (0.35.1). An operator may raise it for one team. */
  membersPerTeam: 10,
  /** People on a server for one organisation. It only keeps a mistake small: the license locks nobody out. */
  membersOfOrg: 1_000,
  projectsPerTeam: 300,
  recordsPerProject: 20_000,
  /** Your own `me:` project holds notes about you and every session summary (0.20). */
  recordsInMe: 100_000,
};
const random = () => Math.random().toString(36).slice(2, 12);
const count = (db: Db, sql: string, ...args: string[]) =>
  Number((db.prepare(sql).get(...args) as Row).n);

/** The most people an operator may give one team. */
export const PEOPLE_MOST = 1_000;
/** The code of a refusal because a team is full: the pages show where to reach out with it. */
export const TEAM_FULL = 'team-full';
/** How many people are in a team, and how many it may have. Guests of a project are not in its team. */
export function peopleIn(db: Db, team: Row): { n: number; most: number } {
  const id = String(team.id);
  return {
    n: count(db, 'SELECT COUNT(*) AS n FROM team_members WHERE team = ?', id),
    most:
      id === ORG
        ? Math.max(QUOTA.membersOfOrg, peopleAgreed(db))
        : Number(team.people_max ?? QUOTA.membersPerTeam),
  };
}
/** Why nobody can be added to a team, or null. A team that has more people than this keeps them. */
export function teamFull(db: Db, team: Row): string | null {
  const { n, most } = peopleIn(db, team);
  if (n < most) return null;
  if (String(team.id) === ORG)
    return `This server can have up to ${most} people. For more, its owner can reach out to us.`;
  const which = team.people_max == null ? 'A team on MyPi Cloud' : 'This team';
  return `${which} can have up to ${most} ${most === 1 ? 'person' : 'people'}. For more, reach out to us.`;
}
/** An operator says how many people one team may have. Null: as many as any team. */
export function setPeopleMost(db: Db, team: Row, most: number | null, by: string) {
  const id = String(team.id);
  transaction(db, () => {
    db.prepare('UPDATE teams SET people_max = ? WHERE id = ?').run(most, id);
    audit(db, by, 'team.size', { target: id, detail: { most, was: team.people_max ?? null } });
  });
}

export const teamById = (db: Db, id: string) =>
  db.prepare('SELECT * FROM teams WHERE id = ?').get(id) as Row | undefined;
/** A team by its id or its short name (the part people type). */
export const findTeam = (db: Db, key: string) =>
  (db.prepare('SELECT * FROM teams WHERE id = ? OR slug = ?').get(key, key) as Row | undefined) ??
  null;
export function teamRole(db: Db, team: string, user: string): TeamRole | null {
  const row = db
    .prepare('SELECT role FROM team_members WHERE team = ? AND user = ?')
    .get(team, user) as Row | undefined;
  return row ? (String(row.role) as TeamRole) : null;
}
export const teamOfProject = (db: Db, project: string) =>
  db
    .prepare('SELECT t.* FROM teams t JOIN projects p ON p.team = t.id WHERE p.id = ?')
    .get(project) as Row | undefined;
/** True when the project is in someone's private workspace. */
export const isPersonal = (db: Db, project: string) => !!teamOfProject(db, project)?.personal;
export const teamView = (team: Row, mine: TeamRole): TeamWorkspace => ({
  id: String(team.id),
  slug: String(team.slug),
  name: String(team.name),
  personal: !!team.personal,
  role: mine,
  // False: an invite-only team, where being in the team does not show you a project.
  open: !!team.open,
});
/** The workspaces a person belongs to: their private one first, then teams by name. */
export function teamsOf(db: Db, user: string): TeamWorkspace[] {
  return (
    db
      .prepare(
        `SELECT t.*, m.role AS mine FROM teams t JOIN team_members m ON m.team = t.id
         WHERE m.user = ? ORDER BY t.personal DESC, t.name COLLATE NOCASE`,
      )
      .all(user) as Row[]
  ).map((t) => teamView(t, String(t.mine) as TeamRole));
}
function freeSlug(db: Db, wanted: string) {
  const base =
    wanted
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 30) || 'team';
  for (let i = 0; ; i++) {
    const slug = i ? `${base}-${i + 1}` : base;
    if (!db.prepare('SELECT 1 FROM teams WHERE slug = ?').get(slug)) return slug;
  }
}
/**
 * The organisation's team on a server for one organisation; made on first use. `open`: everyone in it sees every
 * project, as in a team on MyPi Cloud.
 */
export function ensureOrg(db: Db, open = false) {
  if (!teamById(db, ORG))
    db.prepare(
      'INSERT INTO teams(id, slug, name, personal, open, created) VALUES (?, ?, ?, 0, ?, ?)',
    ).run(ORG, 'org', settings(db).name, open ? 1 : 0, now());
  return ORG;
}
/** On a server for one organisation the team is called what the server is called, also after another `--name`. */
export const nameOrg = (db: Db) =>
  db.prepare('UPDATE teams SET name = ? WHERE id = ?').run(settings(db).name, ensureOrg(db));
/** Whether a team has an owner. On a server for one organisation the first admin link makes one. */
export const hasOwner = (db: Db, team: string) =>
  !!db.prepare("SELECT 1 FROM team_members WHERE team = ? AND role = 'owner'").get(team);
/** Whether this is the team of a server for one organisation where everyone sees every project. */
export const orgIsOpen = (team: Row | undefined) => team?.id === ORG && !!team.open;
/**
 * Who sees a project on a server for one organisation (`start --projects`, 0.35.5): the whole team, or only who
 * was invited to it. A new server begins with the team. An older one keeps what it has until someone says otherwise.
 * Returns why it cannot be changed, or null.
 */
export function projectsFor(db: Db, who?: 'team' | 'invited'): string | null {
  const org = teamById(db, ORG);
  if (!org) ensureOrg(db, who !== 'invited');
  if (!org || !who || !!org.open === (who === 'team')) return null;
  if (who === 'team') {
    // Whoever joins an open team gets every project. So nothing may be there that somebody is not to see.
    const some = count(
      db,
      `SELECT COUNT(*) AS n FROM projects p WHERE p.team = ? AND p.remote NOT LIKE 'handbook:%'
         AND p.merged_into IS NULL AND EXISTS (
           SELECT 1 FROM team_members tm WHERE tm.team = p.team AND NOT EXISTS (
             SELECT 1 FROM members m WHERE m.project = p.id AND m.user = tm.user))`,
      ORG,
    );
    if (some)
      return `${some} ${some === 1 ? 'project is' : 'projects are'} here that not everyone in the team sees. Invite everyone to ${some === 1 ? 'it' : 'them'} first, or start without \`--projects team\`.`;
  }
  transaction(db, () => {
    db.prepare('UPDATE teams SET open = ? WHERE id = ?').run(who === 'team' ? 1 : 0, ORG);
    audit(db, null, 'team.projects', { target: ORG, detail: { who } });
  });
  return null;
}
/** A person's private workspace; made the first time it is needed. */
/** Your own project in your private workspace (0.20): notes about you, kept notes, summaries. */
export function ensureMe(db: Db, user: Row): string {
  const home = ensurePersonal(db, user);
  const found = db
    .prepare("SELECT id FROM projects WHERE team = ? AND remote = 'me:'")
    .get(home) as Row | undefined;
  if (found) return String(found.id);
  const id = `p_${random()}`;
  transaction(db, () => {
    db.prepare(
      "INSERT INTO projects(id, team, name, remote, created_by, created) VALUES (?, ?, 'Me', 'me:', ?, ?)",
    ).run(id, home, String(user.id), now());
    db.prepare("INSERT INTO members(project, user, role, joined) VALUES (?, ?, 'owner', ?)").run(
      id,
      String(user.id),
      now(),
    );
  });
  return id;
}
/** A team's handbook (0.20): made the first time someone in the team asks for it. */
export function ensureHandbook(db: Db, team: Row, by: string): string {
  const key = `handbook:${String(team.id)}`;
  const found = db
    .prepare('SELECT id FROM projects WHERE team = ? AND remote = ?')
    .get(String(team.id), key) as Row | undefined;
  if (found) return String(found.id);
  const id = `p_${random()}`;
  db.prepare(
    'INSERT INTO projects(id, team, name, remote, created_by, created) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, String(team.id), `${String(team.name)} handbook`, key, by, now());
  audit(db, by, 'project.create', { project: id, detail: { handbook: String(team.id) } });
  return id;
}
export function ensurePersonal(db: Db, user: Row): string {
  const me = String(user.id);
  const mine = db.prepare('SELECT id FROM teams WHERE created_by = ? AND personal = 1').get(me) as
    | Row
    | undefined;
  if (mine) return String(mine.id);
  const id = `t_${random()}`;
  // Its address says nothing of its person: a team made with the same name would have shown whether they have
  // an account here (0.35.4).
  transaction(db, () => {
    db.prepare(
      'INSERT INTO teams(id, slug, name, personal, open, created_by, created) VALUES (?, ?, ?, 1, 0, ?, ?)',
    ).run(id, freeSlug(db, `private-${random()}`), 'Private', me, now());
    db.prepare("INSERT INTO team_members(team, user, role, joined) VALUES (?, ?, 'owner', ?)").run(
      id,
      me,
      now(),
    );
  });
  return id;
}
export function createTeam(db: Db, user: string, name: string): Row {
  const clean = cutName(name, 60);
  if (clean.length < 2) fail(400, 'Give the team a name (2 to 60 characters).');
  if (!isPlainName(clean))
    fail(400, 'The team’s name holds a character people cannot see. Type it again.');
  if (
    count(db, 'SELECT COUNT(*) AS n FROM teams WHERE created_by = ? AND personal = 0', user) >=
    QUOTA.teamsPerPerson
  )
    fail(409, `You can create up to ${QUOTA.teamsPerPerson} teams during the beta.`);
  const id = `t_${random()}`;
  transaction(db, () => {
    db.prepare(
      'INSERT INTO teams(id, slug, name, personal, open, created_by, created) VALUES (?, ?, ?, 0, 1, ?, ?)',
    ).run(id, freeSlug(db, clean), clean, user, now());
    db.prepare("INSERT INTO team_members(team, user, role, joined) VALUES (?, ?, 'owner', ?)").run(
      id,
      user,
      now(),
    );
    audit(db, user, 'team.create', { target: id, detail: { name: clean } });
  });
  return teamById(db, id)!;
}
/**
 * Add someone to a team. In an open team they also get every project: as real member rows (marked
 * `via = 'team'`), so the two access functions stay the only gate.
 */
export function joinTeam(db: Db, team: string, user: string, as: TeamRole = 'member') {
  const row = teamById(db, team);
  if (!row) return fail(404, 'No such team.');
  if (row.personal) return fail(409, 'A private workspace has one person.');
  if (teamRole(db, team, user)) return;
  const full = teamFull(db, row);
  if (full) fail(409, full, TEAM_FULL);
  transaction(db, () => {
    db.prepare('INSERT INTO team_members(team, user, role, joined) VALUES (?, ?, ?, ?)').run(
      team,
      user,
      as,
      now(),
    );
    if (row.open)
      db.prepare(
        `INSERT OR IGNORE INTO members(project, user, role, joined, via)
         SELECT id, ?, 'member', ?, 'team' FROM projects WHERE team = ?`,
      ).run(user, now(), team);
    audit(db, user, 'team.join', { target: team, detail: { role: as } });
  });
}
/** After a project lands in a team: its people can see it (open teams only). */
export function shareWithTeam(db: Db, project: string, team: string) {
  if (!teamById(db, team)?.open) return;
  db.prepare(
    `INSERT OR IGNORE INTO members(project, user, role, joined, via)
     SELECT ?, user, 'member', ?, 'team' FROM team_members WHERE team = ?`,
  ).run(project, now(), team);
}
/**
 * Remove someone from a team and from its projects. A project they alone owned goes to `heir`. Their
 * threads in the team go for both people (0.35): the answer says whose computers to tell.
 */
export function leaveTeam(db: Db, team: string, user: string, by: string): Told {
  const mine = teamRole(db, team, user);
  if (!mine) return fail(404, 'That person is not in the team.');
  // An admin does not put out those above them (0.35.4).
  if (user !== by && mine === 'owner' && teamRole(db, team, by) !== 'owner')
    fail(403, 'Only an owner can remove an owner.');
  const owners = count(
    db,
    "SELECT COUNT(*) AS n FROM team_members WHERE team = ? AND role = 'owner'",
    team,
  );
  if (mine === 'owner' && owners < 2)
    fail(409, 'A team needs an owner. Make someone else an owner first, or delete the team.');
  const heir = (
    db
      .prepare(
        "SELECT user FROM team_members WHERE team = ? AND role = 'owner' AND user != ? ORDER BY joined",
      )
      .get(team, user) as Row
  ).user as string;
  return transaction(db, () => {
    const projects = (db.prepare('SELECT id FROM projects WHERE team = ?').all(team) as Row[]).map(
      (p) => String(p.id),
    );
    for (const project of projects) {
      const sole =
        role(db, project, user) === 'owner' &&
        count(
          db,
          "SELECT COUNT(*) AS n FROM members WHERE project = ? AND role = 'owner'",
          project,
        ) < 2;
      db.prepare('DELETE FROM members WHERE project = ? AND user = ?').run(project, user);
      db.prepare('DELETE FROM left_behind WHERE project = ? AND user = ?').run(project, user);
      forgetWaitingOf(db, project, user);
      leaveGoals(db, project, user);
      if (sole)
        db.prepare(
          `INSERT INTO members(project, user, role, joined, via) VALUES (?, ?, 'owner', ?, 'team')
           ON CONFLICT(project, user) DO UPDATE SET role = 'owner'`,
        ).run(project, heir, now());
    }
    const told = leaveThreads(db, team, user, by);
    db.prepare('DELETE FROM team_members WHERE team = ? AND user = ?').run(team, user);
    // What they showed of GitHub leaves the team's lists (0.33).
    formerOwner(db, team, user);
    audit(db, by, user === by ? 'team.leave' : 'team.remove', { target: team, detail: { user } });
    return told;
  });
}
/**
 * Delete a team with its projects and everything in them, its threads too (0.35): the answer says
 * whose computers to tell.
 */
export function deleteTeam(db: Db, team: string, by: string): Told {
  const row = teamById(db, team);
  if (!row) return fail(404, 'No such team.');
  if (row.personal || team === ORG) return fail(409, 'This workspace cannot be deleted.');
  return transaction(db, () => {
    const told = forgetTeamThreads(db, team, by);
    db.prepare(
      `DELETE FROM notes_fts WHERE rowid IN (SELECT r.rowid FROM records r JOIN projects p
       ON p.id = r.project WHERE p.team = ?)`,
    ).run(team);
    unnameTeam(db, team);
    db.prepare('DELETE FROM teams WHERE id = ?').run(team);
    // Its GitHub connections went with it (0.33); an installation no other team uses goes too,
    // and so do the pull request times of repositories no other team counts.
    forgetUnusedInstallations(db);
    forgetUncounted(db);
    audit(db, by, 'team.delete', { target: team });
    return told;
  });
}
/**
 * Move a project from a private workspace into a team. Research and web notes wait for a teammate's
 * OK again, and the team's people become members. Returns the ids of the records that changed.
 */
export function moveProject(
  db: Db,
  project: string,
  to: string,
  by: string,
  /** Runs first, in the same transaction (0.20: keep the mover's personal notes out). */
  first?: () => void,
) {
  const from = teamOfProject(db, project);
  const target = teamById(db, to);
  if (!from || !target) return fail(404, 'No such project or team.');
  if (!from.personal) return fail(409, 'Only a project in your private workspace can move.');
  if (target.personal) return fail(409, 'Choose a team to move the project to.');
  const remote = (db.prepare('SELECT remote FROM projects WHERE id = ?').get(project) as Row)
    .remote as string;
  // One project for a repository in a team: a key that differs only by git's port is the same.
  if (keyTaken(db, remote, to)) fail(409, 'That team already has a project for this repository.');
  transaction(db, () => {
    first?.();
    db.prepare('UPDATE projects SET team = ? WHERE id = ?').run(to, project);
    // The workspace it left may have counted its repository; the team it joined may not.
    forgetUncounted(db, [plainKey(remote)]);
    // Its evidence cards were written through the workspace it left (0.33): they go.
    forgetProjectCards(db, project);
    const held = db
      .prepare(
        `SELECT rowid AS row, data FROM records WHERE project = ? AND kind = 'note' AND deleted = 0
         AND json_extract(data, '$.source') IN ('research', 'web')
         AND coalesce(json_extract(data, '$.held'), 0) != 1`,
      )
      .all(project) as Row[];
    for (const r of held) {
      const seq = audit(db, by, 'note.update', { project });
      db.prepare(
        'UPDATE records SET data = ?, version = version + 1, seq = ?, updated = ?, updated_by = ? WHERE rowid = ?',
      ).run(
        JSON.stringify({ ...(JSON.parse(String(r.data)) as object), held: true }),
        seq,
        now(),
        by,
        Number(r.row),
      );
    }
    shareWithTeam(db, project, to);
    audit(db, by, 'project.move', { project, detail: { to } });
  });
}
