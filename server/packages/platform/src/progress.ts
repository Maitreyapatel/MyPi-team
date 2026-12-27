// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Get started's six steps, one answer for every page: a step is done once this server or any of
// the person's computers saw it. Computers report what they saw (session, learn, connect,
// research); the server sees the install (a signed-in computer), projects, notes, teammates and
// runs itself. Steps only ever turn on. Hiding Get started anywhere hides it everywhere.
import { isProgressStep, type ProgressResponse, type ProgressStep } from '@mypi/protocol';
import type { Ctx, Route } from './ctx.js';
import { now, type Row } from './db.js';
import { invitesUsed } from './invites.js';

/** What a computer may say it saw; the server decides `install` and `cloud` on its own. */
const REPORTED: readonly ProgressStep[] = ['session', 'learn', 'connect', 'research'];
const me = (call: { user: Row }) => String(call.user.id);
const has = (ctx: Ctx, sql: string, ...args: string[]) => !!ctx.db.prepare(sql).get(...args);

/** The steps this server can see for itself. */
export function seenHere(ctx: Ctx, user: string): Record<ProgressStep, boolean> {
  return {
    install: has(ctx, "SELECT 1 FROM tokens WHERE user = ? AND kind = 'device'", user),
    session: has(ctx, 'SELECT 1 FROM projects WHERE created_by = ?', user),
    learn: has(
      ctx,
      "SELECT 1 FROM records WHERE author = ? AND kind = 'note' AND deleted = 0",
      user,
    ),
    // A teammate in one of your projects, or an invite you sent to a team or project.
    cloud:
      has(
        ctx,
        `SELECT 1 FROM members a JOIN members b ON b.project = a.project AND b.user != a.user
         WHERE a.user = ?`,
        user,
      ) || invitesUsed(ctx, user, 'team') > 0,
    connect: false,
    research:
      has(ctx, "SELECT 1 FROM records WHERE author = ? AND kind = 'run' AND deleted = 0", user) ||
      ctx.live.list(user).some((card) => card.author === user),
  };
}
function stored(ctx: Ctx, user: string) {
  const row = ctx.db.prepare('SELECT done, hidden FROM progress WHERE user = ?').get(user) as
    | Row
    | undefined;
  let done: ProgressStep[] = [];
  try {
    done = (JSON.parse(String(row?.done ?? '[]')) as unknown[]).filter(isProgressStep);
  } catch {
    done = [];
  }
  return { done, hidden: Number(row?.hidden ?? 0) === 1 };
}
/**
 * Whether a teammate can get an answer from this person's MyPi (0.35.1): it is on in a team, and there is a
 * note of theirs in one of that team's projects. For the dashboard only: computers know it themselves.
 */
export const answersTeammates = (ctx: Ctx, user: string): boolean =>
  has(
    ctx,
    `SELECT 1 FROM team_agents a JOIN projects p ON p.team = a.team
     JOIN records r ON r.project = p.id AND r.kind = 'note' AND r.deleted = 0 AND r.author = a.user
     WHERE a.user = ? AND a."on" = 1 AND a.answers = 1`,
    user,
  );
/** The person's progress: what the server sees, with what their computers said. */
export function progressOf(ctx: Ctx, user: string): ProgressResponse {
  const here = seenHere(ctx, user);
  const kept = stored(ctx, user);
  return {
    done: (Object.keys(here) as ProgressStep[]).filter(
      (step) => here[step] || kept.done.includes(step),
    ),
    hidden: kept.hidden,
  };
}
/** Add steps a computer saw (never removes one), and hide or show Get started. */
export function recordProgress(
  ctx: Ctx,
  user: string,
  change: { done?: ProgressStep[]; hidden?: boolean },
) {
  const kept = stored(ctx, user);
  const done = [...new Set([...kept.done, ...(change.done ?? [])])].sort();
  ctx.db
    .prepare(
      `INSERT INTO progress(user, done, hidden, updated) VALUES (?, ?, ?, ?)
       ON CONFLICT(user) DO UPDATE SET done = excluded.done, hidden = excluded.hidden,
         updated = excluded.updated`,
    )
    .run(user, JSON.stringify(done), (change.hidden ?? kept.hidden) ? 1 : 0, now());
}
/** A computer's report, with anything that is not a reportable step left out. */
function report(body: Row) {
  return (Array.isArray(body.done) ? (body.done as unknown[]) : [])
    .filter(isProgressStep)
    .filter((step) => REPORTED.includes(step));
}

/** `/v1/progress`: a signed-in computer reports what it saw and reads the person's progress. */
export const PROGRESS_ROUTES: Route[] = [
  {
    method: 'GET',
    path: 'progress',
    auth: 'device',
    scope: 'self',
    run: (ctx, call) => progressOf(ctx, me(call)),
  },
  {
    method: 'POST',
    path: 'progress',
    auth: 'device',
    scope: 'self',
    run(ctx, call) {
      const user = me(call);
      // A computer can hide Get started; showing it again happens on the dashboard.
      recordProgress(ctx, user, {
        done: report(call.body),
        ...(call.body.hidden === true ? { hidden: true } : {}),
      });
      return progressOf(ctx, user);
    },
  },
];
