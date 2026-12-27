// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// How many people one person may invite to MyPi Cloud: up to 10 people of their own (an invite to
// MyPi Cloud, with no team or project), and up to 50 invites across all their teams and projects.
// An invite counts once it is accepted, or while its link is still open; a link that expired
// unused, or was cancelled, frees its place. Operators have no limit, and neither has a team
// server, where an organisation's admins invite everyone.
import { createInvite } from './auth.js';
import { baseUrl, fail, type Ctx, type Route } from './ctx.js';
import { now, type Db, type Row } from './db.js';

export const INVITE_LIMITS = { personal: 10, team: 50 } as const;
export type InviteKind = keyof typeof INVITE_LIMITS;
const WHERE = {
  personal: 'project IS NULL AND team IS NULL',
  team: '(project IS NOT NULL OR team IS NOT NULL)',
};
/** How many invites of this kind count against this person now. */
export function invitesUsed(ctx: Ctx, user: string, kind: InviteKind): number {
  const row = ctx.db
    .prepare(
      `SELECT COUNT(*) AS n FROM invites WHERE created_by = ? AND kind = 'join' AND revoked = 0
       AND (used IS NOT NULL OR expires > ?) AND ${WHERE[kind]}`,
    )
    .get(user, now()) as Row;
  return Number(row.n);
}
/** Whether this person has a limit at all (cloud mode, not an operator). */
const limited = (ctx: Ctx, user: Row) => ctx.mode === 'cloud' && !user.operator;
/** Each kind's use and limit (no limit: null), for the dashboard. */
export function inviteQuota(ctx: Ctx, user: Row) {
  const me = String(user.id);
  // `exempt`: an operator (or a team server) is not held to the limit, but still sees it.
  const of = (kind: InviteKind) => ({
    used: invitesUsed(ctx, me, kind),
    limit: INVITE_LIMITS[kind],
    exempt: !limited(ctx, user),
  });
  return { personal: of('personal'), team: of('team') };
}
/** Refuse a new invite when this person has used all of this kind. */
export function needInviteRoom(ctx: Ctx, user: Row, kind: InviteKind) {
  if (!limited(ctx, user)) return;
  if (invitesUsed(ctx, String(user.id), kind) < INVITE_LIMITS[kind]) return;
  fail(
    409,
    kind === 'personal'
      ? `You have invited ${INVITE_LIMITS.personal} people, the most for now. A link that expires unused, or that you cancel, frees its place.`
      : `You have sent ${INVITE_LIMITS.team} invites to teams and projects, the most for now. A link that expires unused, or that you cancel, frees its place.`,
  );
}
/**
 * Invites nobody can use any more, a month after their time: cancelled, or never opened (0.35.1). Making
 * and cancelling them would fill the table for good. One that was accepted stays: it counts. A
 * restore cannot make one of these good again, since its time is over in the copy too.
 */
export const forgetOldInvites = (db: Db) =>
  db.prepare('DELETE FROM invites WHERE used IS NULL AND expires < ?').run(now() - 30 * 86_400_000);
const me = (call: { user: Row }) => String(call.user.id);
/** The dashboard's routes for inviting people to MyPi Cloud itself (no team or project). */
export const INVITE_ROUTES: Route[] = [
  {
    method: 'GET',
    path: 'invites',
    auth: 'web',
    scope: 'self',
    modes: ['cloud'],
    run: (ctx, call) => ({
      quota: inviteQuota(ctx, call.user),
      invites: ctx.db
        .prepare(
          `SELECT i.id, i.created, i.expires, i.used, u.name AS joined FROM invites i
           LEFT JOIN users u ON u.id = i.used_by
           WHERE i.created_by = ? AND i.kind = 'join' AND i.revoked = 0
             AND i.project IS NULL AND i.team IS NULL AND (i.used IS NOT NULL OR i.expires > ?)
           ORDER BY i.created DESC LIMIT 50`,
        )
        .all(me(call), now()),
    }),
  },
  {
    method: 'POST',
    path: 'invites',
    auth: 'web',
    scope: 'self',
    modes: ['cloud'],
    run(ctx, call) {
      needInviteRoom(ctx, call.user, 'personal');
      const days = Number(call.body.days ?? 7);
      const invite = createInvite(ctx.db, { by: me(call), days: Number.isFinite(days) ? days : 7 });
      return {
        id: invite.id,
        link: `${baseUrl(ctx, call.req)}/i/${invite.token}`,
        expires: invite.expires,
      };
    },
  },
  {
    method: 'DELETE',
    path: 'invites/:invite',
    auth: 'web',
    scope: 'self',
    modes: ['cloud'],
    run(ctx, call) {
      const changed = ctx.db
        .prepare(
          `UPDATE invites SET revoked = 1 WHERE id = ? AND created_by = ? AND used IS NULL
           AND project IS NULL AND team IS NULL`,
        )
        .run(call.params.invite!, me(call)).changes;
      if (!Number(changed)) fail(404, 'No such open invite.');
      return { ok: true };
    },
  },
];
