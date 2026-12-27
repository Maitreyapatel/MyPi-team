// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import type { InviteLink } from '@mypi/protocol';
import { createInvite } from './auth.js';
import { needInviteRoom } from './invites.js';
import { baseUrl, fail, type Ctx, type Route } from './ctx.js';
import { audit, now, ORG, role, transaction, userById, type Row } from './db.js';
import { dropForgottenTokens, formerOwner } from './github-installations.js';
import { projectInfo } from './projects.js';
import { tellThreads } from './thread-store.js';
import {
  createTeam,
  deleteTeam,
  ensureHandbook,
  findTeam,
  leaveTeam,
  peopleIn,
  TEAM_FULL,
  teamById,
  teamFull,
  teamRole,
  teamsOf,
  teamView,
  type TeamRole,
} from './teams.js';

/** The team for an id or short name, when the caller is in it (else "not found"). */
export function requireTeam(ctx: Ctx, key: string, user: string, need: TeamRole = 'member') {
  const team = findTeam(ctx.db, key);
  const mine = team ? teamRole(ctx.db, String(team.id), user) : null;
  if (!team || !mine) return fail(404, 'No such team, or you are not in it.');
  const rank = { member: 0, admin: 1, owner: 2 };
  if (rank[mine] < rank[need])
    fail(
      403,
      need === 'owner' ? 'Only a team owner can do this.' : 'Only a team admin can do this.',
    );
  return { team, mine };
}
/**
 * A link into a team (`?1`). On a server for one organisation also one that `mypi-team invite` made at its
 * terminal: it names no team, and an owner could neither see nor cancel it (0.35.5).
 */
export const OPEN_LINK = `(i.team = ?1 OR (?1 = '${ORG}' AND i.team IS NULL AND i.project IS NULL AND i.kind != 'reset'))`;
/**
 * A team with its people, open invites and the projects the caller can see. In an invite-only team
 * that is not every project: the list goes through the `members` table like everything else.
 */
export function teamDetail(ctx: Ctx, team: Row, mine: TeamRole, user: string) {
  const id = String(team.id);
  const members = ctx.db
    .prepare(
      `SELECT u.id, u.name, m.role, m.joined FROM team_members m JOIN users u ON u.id = m.user
       WHERE m.team = ? ORDER BY m.joined`,
    )
    .all(id) as Row[];
  const invites = ctx.db
    .prepare(
      `SELECT i.id, CASE WHEN i.admin = 1 THEN 'admin' ELSE i.role END AS role, i.created, i.expires,
         u.name AS by FROM invites i
       LEFT JOIN users u ON u.id = i.created_by
       WHERE ${OPEN_LINK} AND i.used IS NULL AND i.revoked = 0 AND i.expires > ?2 ORDER BY i.created DESC`,
    )
    .all(id, now()) as Row[];
  const projects = ctx.db
    .prepare(
      `SELECT p.id, p.name, p.remote, p.created,
         (SELECT COUNT(*) FROM records r WHERE r.project = p.id AND r.kind = 'note' AND r.deleted = 0
            AND json_extract(r.data, '$.status') IN ('active', 'pinned')) AS notes,
         (SELECT COUNT(*) FROM records r WHERE r.project = p.id AND r.kind = 'run' AND r.deleted = 0) AS runs,
         (SELECT MAX(updated) FROM records r WHERE r.project = p.id) AS updated
       FROM projects p JOIN members m ON m.project = p.id AND m.user = ?
       WHERE p.team = ? AND p.remote != 'me:' AND p.remote NOT LIKE 'handbook:%'
       ORDER BY p.name COLLATE NOCASE`,
    )
    .all(user, id) as Row[];
  const count = (sql: string, ...args: string[]) =>
    Number((ctx.db.prepare(sql).get(...args) as Row | undefined)?.n ?? 0);
  // Your own project, in your private workspace: what of yours your computers share (0.20).
  const own = team.personal
    ? (ctx.db
        .prepare(
          "SELECT p.id FROM projects p JOIN members m ON m.project = p.id AND m.user = ? WHERE p.team = ? AND p.remote = 'me:'",
        )
        .get(user, id) as Row | undefined)
    : undefined;
  const me = own
    ? {
        id: String(own.id),
        aboutYou: count(
          "SELECT COUNT(*) AS n FROM records WHERE project = ? AND kind = 'note' AND deleted = 0 AND coalesce(json_extract(data, '$.scope'), '') = '' AND json_extract(data, '$.status') IN ('active', 'pinned')",
          String(own.id),
        ),
        kept: count(
          "SELECT COUNT(*) AS n FROM records WHERE project = ? AND kind = 'note' AND deleted = 0 AND coalesce(json_extract(data, '$.scope'), '') != '' AND json_extract(data, '$.status') IN ('active', 'pinned')",
          String(own.id),
        ),
        summaries: count(
          "SELECT COUNT(*) AS n FROM records WHERE project = ? AND kind = 'summary' AND deleted = 0",
          String(own.id),
        ),
      }
    : null;
  // The team's handbook, for those who read it.
  const book = team.personal
    ? undefined
    : (ctx.db
        .prepare('SELECT id FROM projects WHERE team = ? AND remote = ?')
        .get(id, `handbook:${id}`) as Row | undefined);
  const handbook =
    book && role(ctx.db, String(book.id), user)
      ? {
          id: String(book.id),
          notes: count(
            "SELECT COUNT(*) AS n FROM records WHERE project = ? AND kind = 'note' AND deleted = 0 AND json_extract(data, '$.status') IN ('active', 'pinned')",
            String(book.id),
          ),
        }
      : null;
  return {
    team: teamView(team, mine),
    members: members.map((m) => ({ ...m, joined: Number(m.joined) })),
    invites: mine === 'member' ? [] : invites,
    projects,
    me,
    handbook,
    // How many people it has, and may have (0.35.1): said where people are invited. `full`: why nobody
    // can be added now.
    ...(ctx.mode === 'cloud' && !team.personal
      ? { size: { ...peopleIn(ctx.db, team), full: teamFull(ctx.db, team) } }
      : {}),
  };
}
export function teamInvite(
  ctx: Ctx,
  base: string,
  team: string,
  by: string,
  body: Row,
): InviteLink {
  const inviter = userById(ctx.db, by);
  if (inviter) needInviteRoom(ctx, inviter, 'team');
  // A link to a full team would let nobody in. It is said here, and not to whoever opens it.
  const full = ctx.mode === 'cloud' ? teamFull(ctx.db, teamById(ctx.db, team)!) : null;
  if (full) fail(409, `${full.replace(/\.$/, '')}: ${base}/contact`, TEAM_FULL);
  const days = Number(body.days ?? 7);
  const invite = createInvite(ctx.db, {
    team,
    role: body.role === 'admin' ? 'admin' : 'member',
    by,
    days: Number.isFinite(days) ? days : 7,
  });
  return { id: invite.id, link: `${base}/i/${invite.token}`, expires: invite.expires };
}
export function setTeamRole(ctx: Ctx, team: string, by: string, user: string, next: unknown) {
  const wanted: TeamRole = next === 'owner' ? 'owner' : next === 'admin' ? 'admin' : 'member';
  const theirs = teamRole(ctx.db, team, user);
  if (!theirs) fail(404, 'That person is not in the team.');
  const owners = Number(
    (
      ctx.db
        .prepare("SELECT COUNT(*) AS n FROM team_members WHERE team = ? AND role = 'owner'")
        .get(team) as Row
    ).n,
  );
  if (theirs === 'owner' && wanted !== 'owner' && owners < 2)
    fail(409, 'A team needs an owner. Make someone else an owner first.');
  transaction(ctx.db, () => {
    ctx.db
      .prepare('UPDATE team_members SET role = ? WHERE team = ? AND user = ?')
      .run(wanted, team, user);
    // No longer an owner: what they showed of GitHub leaves the team's lists (0.33).
    formerOwner(ctx.db, team, user);
    audit(ctx.db, by, 'team.role', { target: team, detail: { user, role: wanted } });
  });
  return { ok: true, role: wanted };
}

/** /v1/teams…: the same operations the dashboard uses, for the command line. */
export const TEAM_ROUTES: Route[] = [
  {
    method: 'GET',
    path: 'teams',
    auth: 'device',
    scope: 'self',
    run: (ctx, { user }) => teamsOf(ctx.db, String(user.id)),
  },
  {
    method: 'POST',
    path: 'teams',
    auth: 'device',
    scope: 'self',
    modes: ['cloud'],
    run(ctx, { user, body }) {
      const team = createTeam(ctx.db, String(user.id), String(body.name ?? ''));
      return teamView(team, 'owner');
    },
  },
  {
    method: 'GET',
    path: 'teams/:team',
    auth: 'device',
    scope: 'team',
    run(ctx, { user, params }) {
      const { team, mine } = requireTeam(ctx, params.team!, String(user.id));
      return teamDetail(ctx, team, mine, String(user.id));
    },
  },
  {
    // A team's handbook: notes about the team, recalled in every project it shares (0.20).
    method: 'POST',
    path: 'teams/:team/handbook',
    auth: 'device',
    scope: 'team',
    run(ctx, { user, params, api }) {
      const me = String(user.id);
      const { team } = requireTeam(ctx, params.team!, me);
      if (team.personal) fail(409, 'A private workspace has no handbook.');
      if ((api ?? 1) < 3) fail(409, 'Update MyPi on this computer to use the team handbook.');
      const id = ensureHandbook(ctx.db, team, me);
      return projectInfo(ctx, id, me);
    },
  },
  {
    method: 'POST',
    path: 'teams/:team/invites',
    auth: 'device',
    scope: 'team',
    run(ctx, { req, user, params, body }) {
      const { team } = requireTeam(ctx, params.team!, String(user.id), 'admin');
      if (team.personal) fail(409, 'A private workspace has one person. Create a team to invite.');
      return teamInvite(ctx, baseUrl(ctx, req), String(team.id), String(user.id), body);
    },
  },
  {
    method: 'POST',
    path: 'teams/:team/members/:user',
    auth: 'device',
    scope: 'team',
    run(ctx, { user, params, body }) {
      const { team } = requireTeam(ctx, params.team!, String(user.id), 'owner');
      return setTeamRole(ctx, String(team.id), String(user.id), params.user!, body.role);
    },
  },
  {
    method: 'DELETE',
    path: 'teams/:team/members/:user',
    auth: 'device',
    scope: 'team',
    run(ctx, { user, params }) {
      const me = String(user.id);
      const target = params.user === 'me' ? me : params.user!;
      const { team } = requireTeam(ctx, params.team!, me, target === me ? 'member' : 'admin');
      tellThreads(ctx, leaveTeam(ctx.db, String(team.id), target, me));
      ctx.live.drop(target);
      return { ok: true };
    },
  },
  {
    method: 'DELETE',
    path: 'teams/:team',
    auth: 'device',
    scope: 'team',
    run(ctx, { user, params }) {
      const { team } = requireTeam(ctx, params.team!, String(user.id), 'owner');
      tellThreads(ctx, deleteTeam(ctx.db, String(team.id), String(user.id)));
      // An installation only this team used is forgotten: its token goes from memory too.
      dropForgottenTokens(ctx);
      return { ok: true };
    },
  },
];
