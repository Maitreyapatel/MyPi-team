// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import {
  keyKind,
  OWN_KEYS,
  PERSONAL_KEYS,
  type InviteLink,
  type KeyKind,
  type ProjectDetail,
} from '@mypi/protocol';
import { createInvite } from './auth.js';
import { needInviteRoom } from './invites.js';
import { baseUrl, fail, type Ctx, type Route } from './ctx.js';
import { audit, now, role, transaction, userById, type Row } from './db.js';
import { forgetWaitingOf } from './github-cards.js';
import { keyTaken, sameKey } from './github-installations.js';
import { startingPoints } from './github-start.js';
import { deleteGoalsOf, leaveGoals } from './goal-store.js';
import { cutName, plainName } from './names.js';
import {
  deleteAuthored,
  forgetProject,
  forgetLeftBehind,
  keepPersonal,
  leaveBehind,
  mergeProject,
  Refused,
} from './records.js';
import { refuseOff } from './switches.js';
import {
  ensureOrg,
  ensurePersonal,
  findTeam,
  moveProject,
  orgIsOpen,
  QUOTA,
  shareWithTeam,
  teamOfProject,
  teamRole,
} from './teams.js';

export function projectInfo(ctx: Ctx, id: string, user: string) {
  const project = ctx.db
    .prepare('SELECT p.*, t.personal FROM projects p JOIN teams t ON t.id = p.team WHERE p.id = ?')
    .get(id) as Row | undefined;
  if (!project) return null;
  // A handbook is read by the team: count the team, not member rows (it has none).
  const count = ctx.db
    .prepare(
      keyKind(String(project.remote)) === 'handbook'
        ? 'SELECT COUNT(*) AS n FROM team_members WHERE team = ?'
        : 'SELECT COUNT(*) AS n FROM members WHERE project = ?',
    )
    .get(keyKind(String(project.remote)) === 'handbook' ? String(project.team) : id) as Row;
  return {
    id,
    name: String(project.name),
    remote: String(project.remote),
    role: role(ctx.db, id, user),
    members: Number(count.n),
    team: String(project.team),
    personal: !!project.personal,
    ...(project.merged_into ? { mergedInto: String(project.merged_into) } : {}),
  };
}
const requireRole = (ctx: Ctx, project: string, user: string, need: 'member' | 'owner') => {
  const mine = role(ctx.db, project, user);
  if (!mine) fail(404, 'No such project, or you are not a member.');
  if (need === 'owner' && mine !== 'owner') fail(403, 'Only a project owner can do this.');
  return mine!;
};
const kindOf = (ctx: Ctx, project: string): KeyKind | null => {
  const row = ctx.db.prepare('SELECT remote FROM projects WHERE id = ?').get(project) as
    | Row
    | undefined;
  return row ? keyKind(String(row.remote)) : null;
};
/** Your `me:` project and teams' handbooks are not shared by invite and never deleted by hand. */
const ordinary = (ctx: Ctx, project: string) => {
  const kind = kindOf(ctx, project);
  if (kind === 'handbook')
    fail(409, 'A handbook belongs to its team. Invite people to the team instead.');
  if (kind === 'me') fail(409, 'Your own project stays yours alone.');
};
const owners = (ctx: Ctx, project: string) =>
  Number(
    (
      ctx.db
        .prepare("SELECT COUNT(*) AS n FROM members WHERE project = ? AND role = 'owner'")
        .get(project) as Row
    ).n,
  );

/** Why a project is not moved into a team from a browser, and how it is (0.34.2): the page's words. */
export const MOVE_WHY =
  'You may keep some of this project’s notes to yourself, and only your computers know which.';
export const MOVE_WHERE = 'In the project’s folder on one of them';
export const moveCommand = (slug: string) => `mypi team share --team ${slug}`;
/** /v1/projects…: create, read, invite, change roles, remove members, leave. */
export const PROJECT_ROUTES: Route[] = [
  {
    method: 'POST',
    path: 'projects',
    auth: 'device',
    scope: 'self',
    run(ctx, { user, body }) {
      const me = String(user.id);
      // A computer names a project after its folder: what nobody can see in it is left out, since a
      // refusal would only stop that project's sync.
      const name = plainName(cutName(String(body.name ?? ''), 80));
      const remote = String(body.remote ?? '')
        .trim()
        .toLowerCase();
      // A git address (every API); from 0.20 also a first commit, a folder id, home or unsorted.
      const kind = keyKind(remote);
      if (!name || !kind || !OWN_KEYS.includes(kind))
        fail(400, 'Give a name and a git remote like github.com/team/repo.');
      // Where it goes: the team named in the request, else your private workspace (cloud) or the
      // organisation (a server for one organisation).
      const wanted =
        typeof body.team === 'string' && body.team ? findTeam(ctx.db, body.team) : null;
      if (body.team && (!wanted || !teamRole(ctx.db, String(wanted.id), me)))
        fail(404, 'No such team, or you are not in it.');
      // A repository syncs to one place: if you already have a project for it, that one is used.
      const mine = sameKey(ctx.db, remote, { user: me });
      const exact = mine.filter((p) => p.remote === remote);
      // Merged into another project (0.25): that one holds its notes now.
      if (exact.length && exact.every((p) => p.merged_into))
        fail(409, 'This project was merged into another one. Update MyPi, then try again.');
      // The same repository under a key that differs only by git's port is that project too.
      // One under exactly this key comes first.
      const other = mine.filter((p) => p.remote !== remote && !p.merged_into);
      const pick = (among: Row[]) => (wanted ? among.find((p) => p.team === wanted.id) : among[0]);
      const existing = pick(exact) ?? pick(other);
      if (existing) return projectInfo(ctx, String(existing.id), me);
      const team = wanted
        ? String(wanted.id)
        : ctx.mode === 'cloud'
          ? ensurePersonal(ctx.db, user)
          : ensureOrg(ctx.db);
      if (!teamRole(ctx.db, team, me)) fail(403, "You are not a member of this server's team.");
      if (PERSONAL_KEYS.includes(kind!) && !teamOfProjectTeam(ctx, team))
        fail(409, 'This project stays in your private workspace.');
      if (teamOfProjectTeam(ctx, team)) refuseOff(ctx.db, me, remote);
      // One project for a repository in a team, whatever port its key names.
      if (keyTaken(ctx.db, remote, team))
        fail(
          409,
          'This repository is already a team project. Ask one of its owners for an invite.',
        );
      const size = ctx.db.prepare('SELECT COUNT(*) AS n FROM projects WHERE team = ?').get(team);
      if (ctx.mode === 'cloud' && Number((size as Row).n) >= QUOTA.projectsPerTeam)
        fail(409, `A workspace can hold up to ${QUOTA.projectsPerTeam} projects during the beta.`);
      const id = `p_${Math.random().toString(36).slice(2, 12)}`;
      transaction(ctx.db, () => {
        ctx.db
          .prepare(
            'INSERT INTO projects(id, team, name, remote, created_by, created) VALUES (?, ?, ?, ?, ?, ?)',
          )
          .run(id, team, name, remote, me, now());
        ctx.db
          .prepare("INSERT INTO members(project, user, role, joined) VALUES (?, ?, 'owner', ?)")
          .run(id, me, now());
        shareWithTeam(ctx.db, id, team);
        audit(ctx.db, me, 'project.create', { project: id, detail: { name, remote } });
      });
      // The one place a project gets its team and its key. When that team's GitHub connection
      // covers the repository, its starting point is read, after this answer.
      startingPoints(ctx, team, { project: id });
      ctx.live.send(id, 'member');
      return projectInfo(ctx, id, me);
    },
  },
  {
    method: 'GET',
    path: 'projects/:id',
    auth: 'device',
    scope: 'project',
    run(ctx, { user, params }): ProjectDetail {
      const me = String(user.id);
      const project = params.id!;
      requireRole(ctx, project, me, 'member');
      const members = ctx.db
        .prepare(
          `SELECT u.id, u.name, u.email, m.role, m.joined FROM members m JOIN users u ON u.id = m.user
           WHERE m.project = ? ORDER BY m.joined`,
        )
        .all(project) as Row[];
      const invites = ctx.db
        .prepare(
          `SELECT i.id, i.role, i.created, i.expires, u.name AS by FROM invites i LEFT JOIN users u ON u.id = i.created_by
           WHERE i.project = ? AND i.used IS NULL AND i.revoked = 0 AND i.expires > ? ORDER BY i.created DESC`,
        )
        .all(project, now()) as Row[];
      return {
        project: projectInfo(ctx, project, me) as ProjectDetail['project'],
        members: members.map((m) => ({ ...m, joined: Number(m.joined) })) as never,
        invites: invites.map((i) => ({
          ...i,
          created: Number(i.created),
          expires: Number(i.expires),
        })) as never,
      };
    },
  },
  {
    method: 'POST',
    path: 'projects/:id/invites',
    auth: 'device',
    scope: 'project',
    run(ctx, { req, user, params, body }): InviteLink {
      const me = String(user.id);
      const project = params.id!;
      const mine = requireRole(ctx, project, me, 'member');
      ordinary(ctx, project);
      const home = teamOfProject(ctx.db, project);
      if (home?.personal)
        fail(409, 'This project is private to you. Move it to a team to work on it with others.');
      // There, whoever has an account is in the team, and sees every project. A link for one would say otherwise.
      if (orgIsOpen(home))
        fail(
          409,
          `Everyone in ${String(home!.name)} sees this project already. An owner or an admin invites more people: \`mypi team invite --team org\`.`,
        );
      const asOwner = body.role === 'owner';
      if (asOwner && mine !== 'owner') fail(403, 'Only an owner can invite another owner.');
      needInviteRoom(ctx, user, 'team');
      const days = Number(body.days ?? 3);
      const invite = createInvite(ctx.db, {
        project,
        role: asOwner ? 'owner' : 'member',
        by: me,
        days: Number.isFinite(days) ? days : 3,
      });
      return {
        id: invite.id,
        link: `${baseUrl(ctx, req)}/i/${invite.token}`,
        expires: invite.expires,
      };
    },
  },
  {
    method: 'DELETE',
    path: 'projects/:id/invites/:invite',
    auth: 'device',
    scope: 'project',
    run(ctx, { user, params }) {
      const me = String(user.id);
      const project = params.id!;
      const mine = requireRole(ctx, project, me, 'member');
      const changes = ctx.db
        .prepare(
          'UPDATE invites SET revoked = 1 WHERE id = ? AND project = ? AND used IS NULL AND (created_by = ? OR ?)',
        )
        .run(params.invite!, project, me, mine === 'owner' ? 1 : 0).changes;
      if (!Number(changes)) fail(404, 'No such open invite that you can cancel.');
      audit(ctx.db, me, 'invite.cancel', { project, target: params.invite! });
      return { ok: true };
    },
  },
  {
    method: 'POST',
    path: 'projects/:id/members/:user',
    auth: 'device',
    scope: 'project',
    run(ctx, { user, params, body }) {
      const me = String(user.id);
      const project = params.id!;
      requireRole(ctx, project, me, 'member');
      ordinary(ctx, project);
      const target = params.user === 'me' ? me : params.user!;
      const theirs = role(ctx.db, project, target);
      if (!theirs) fail(404, 'That person is not a member.');
      requireRole(ctx, project, me, 'owner');
      const next = body.role === 'owner' ? 'owner' : 'member';
      if (theirs === 'owner' && next === 'member' && owners(ctx, project) < 2)
        fail(409, 'A project needs at least one owner. Make someone else an owner first.');
      ctx.db
        .prepare('UPDATE members SET role = ? WHERE project = ? AND user = ?')
        .run(next, project, target);
      audit(ctx.db, me, 'member.role', { project, target, detail: { role: next } });
      ctx.live.send(project, 'member');
      return { ok: true, role: next };
    },
  },
  {
    method: 'DELETE',
    path: 'projects/:id/members/:user',
    auth: 'device',
    scope: 'project',
    run(ctx, { user, params, body }) {
      const me = String(user.id);
      const project = params.id!;
      requireRole(ctx, project, me, 'member');
      ordinary(ctx, project);
      const target = params.user === 'me' ? me : params.user!;
      const theirs = role(ctx.db, project, target);
      if (!theirs) fail(404, 'That person is not a member.');
      if (target !== me) requireRole(ctx, project, me, 'owner');
      const left = Number(
        (ctx.db.prepare('SELECT COUNT(*) AS n FROM members WHERE project = ?').get(project) as Row)
          .n,
      );
      if (theirs === 'owner' && owners(ctx, project) < 2 && left > 1)
        fail(409, 'Make someone else an owner before the last owner leaves.');
      const removed = transaction(ctx.db, () => {
        const count = body.notes === 'delete' ? deleteAuthored(ctx.db, me, project, target) : 0;
        if (body.notes === 'delete') deleteGoalsOf(ctx.db, project, target);
        leaveGoals(ctx.db, project, target);
        ctx.db.prepare('DELETE FROM members WHERE project = ? AND user = ?').run(project, target);
        forgetLeftBehind(ctx.db, project, target);
        forgetWaitingOf(ctx.db, project, target);
        audit(ctx.db, me, target === me ? 'member.leave' : 'member.remove', {
          project,
          target,
          detail: { name: userById(ctx.db, target)?.name, notes: count },
        });
        if (left === 1) forgetProject(ctx.db, project);
        return count;
      });
      ctx.live.send(project, 'member');
      ctx.live.send(project, 'nudge');
      return { ok: true, deleted: removed, projectDeleted: left === 1 };
    },
  },
  {
    // Stop syncing a project: it is deleted here with everything in it. Local notes stay.
    method: 'DELETE',
    path: 'projects/:id',
    auth: 'device',
    scope: 'project',
    run(ctx, { user, params }) {
      const me = String(user.id);
      const project = params.id!;
      requireRole(ctx, project, me, 'owner');
      ordinary(ctx, project);
      ctx.live.send(project, 'member');
      transaction(ctx.db, () => {
        audit(ctx.db, me, 'project.delete', { project });
        forgetProject(ctx.db, project);
      });
      return { ok: true };
    },
  },
  {
    // From your private workspace into a team.
    method: 'POST',
    path: 'projects/:id/move',
    auth: 'device',
    scope: 'project',
    run(ctx, { user, params, body, api }) {
      const me = String(user.id);
      const project = params.id!;
      requireRole(ctx, project, me, 'owner');
      const team = findTeam(ctx.db, String(body.team ?? ''));
      if (!team || !teamRole(ctx.db, String(team.id), me))
        fail(404, 'No such team, or you are not in it.');
      const kind = kindOf(ctx, project);
      if (!kind || PERSONAL_KEYS.includes(kind) || kind === 'handbook')
        fail(409, 'This project stays in your private workspace.');
      // A MyPi from before 0.20 does not keep notes that look personal out of the team first.
      const hasMe = ctx.db
        .prepare(
          "SELECT 1 FROM projects p JOIN members m ON m.project = p.id WHERE p.remote = 'me:' AND m.user = ?",
        )
        .get(me);
      if ((api ?? 1) < 3 && hasMe) fail(409, 'Update MyPi on this computer, then share again.');
      // Changed since this computer looked: it pulls, checks what goes, and asks again.
      if (typeof body.seen === 'number') {
        const top = ctx.db
          .prepare('SELECT max(seq) AS seq FROM records WHERE project = ?')
          .get(project) as Row;
        if (Number(top.seq ?? 0) > body.seen)
          fail(409, 'This project changed on another computer. Try again.');
      }
      moveProject(ctx.db, project, String(team!.id), me, () => {
        keepPersonal(ctx.db, project, me);
        leaveBehind(ctx.db, project, me);
      });
      startingPoints(ctx, String(team!.id), { project });
      ctx.live.send(project, 'member');
      ctx.live.send(project, 'nudge');
      return projectInfo(ctx, project, me);
    },
  },
  {
    // 0.25: one of your private projects merges into another of yours (say, a folder that moved):
    // its notes move there with their authors, votes and comments, and it points there afterwards.
    method: 'POST',
    path: 'projects/:id/merge',
    auth: 'device',
    scope: 'project',
    run(ctx, { user, token, params, body }) {
      const me = String(user.id);
      const from = params.id!;
      const into = String(body.into ?? '');
      requireRole(ctx, from, me, 'owner');
      if (!teamOfProject(ctx.db, from)?.personal)
        fail(409, 'Only a project in your private workspace can be merged into another.');
      if (!into || into === from || !role(ctx.db, into, me))
        fail(404, 'No such project to merge into, or you are not a member.');
      for (const id of [from, into]) {
        const kind = kindOf(ctx, id);
        if (!kind || PERSONAL_KEYS.includes(kind) || kind === 'handbook')
          fail(409, 'Your own project and handbooks cannot be merged.');
        const row = ctx.db.prepare('SELECT merged_into FROM projects WHERE id = ?').get(id) as Row;
        if (row.merged_into) fail(409, 'One of these projects was merged already. Try again.');
      }
      // Changed since this computer looked: it pulls, and asks again.
      if (typeof body.seen === 'number') {
        const top = ctx.db
          .prepare('SELECT max(seq) AS seq FROM records WHERE project = ?')
          .get(from) as Row;
        if (Number(top.seq ?? 0) > body.seen)
          fail(409, 'This project changed on another computer. Try again.');
      }
      // A computer of yours that does not follow merges (MyPi before 0.25) would keep sending
      // notes to the old project.
      const old = ctx.db
        .prepare(
          `SELECT label FROM tokens WHERE user = ? AND kind = 'device' AND id != ? AND used > ?
           AND follows_merges = 0 LIMIT 1`,
        )
        .get(me, String(token.id), now() - 30 * 86_400_000) as Row | undefined;
      if (old)
        fail(
          409,
          `Update MyPi on ${String(old.label) || 'your other computer'}, or sign it out, then merge again.`,
        );
      try {
        mergeProject(ctx.db, from, into, me);
      } catch (error) {
        if (error instanceof Refused) fail(409, error.message);
        throw error;
      }
      ctx.live.send(from, 'member');
      ctx.live.send(into, 'nudge');
      return projectInfo(ctx, into, me);
    },
  },
  {
    // A folder of yours got a git remote (0.20): its project is known by that address from now on.
    method: 'POST',
    path: 'projects/:id/key',
    auth: 'device',
    scope: 'project',
    run(ctx, { user, params, body }) {
      const me = String(user.id);
      const project = params.id!;
      requireRole(ctx, project, me, 'owner');
      const key = String(body.key ?? '')
        .trim()
        .toLowerCase();
      const from = kindOf(ctx, project);
      if (!teamOfProject(ctx.db, project)?.personal || (from !== 'gitroot' && from !== 'folder'))
        fail(409, 'Only a project in your private workspace without a git remote changes its key.');
      if (keyKind(key) !== 'address') fail(400, 'Give the git remote, like github.com/team/repo.');
      refuseOff(ctx.db, me, key);
      const team = String(teamOfProject(ctx.db, project)!.id);
      if (keyTaken(ctx.db, key, team))
        fail(409, 'Your private workspace already has a project for that address.');
      transaction(ctx.db, () => {
        ctx.db.prepare('UPDATE projects SET remote = ? WHERE id = ?').run(key, project);
        audit(ctx.db, me, 'project.key', { project, detail: { key } });
      });
      startingPoints(ctx, team, { project });
      ctx.live.send(project, 'member');
      return projectInfo(ctx, project, me);
    },
  },
];
/** Whether a workspace is someone's private one. */
function teamOfProjectTeam(ctx: Ctx, team: string) {
  const row = ctx.db.prepare('SELECT personal FROM teams WHERE id = ?').get(team) as
    | Row
    | undefined;
  return !!row?.personal;
}
