// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// What the Operator page of MyPi Cloud shows and changes beside its counts (0.35.1): who may sign up, how
// full the disk is, and the size of one team. The rest has files of its own: the keys for signing in
// with GitHub (github-signin.ts), who runs this server (who-runs.ts), requests (contacts.ts), the
// GitHub App (github-admin.ts). Anyone who is no operator is told that there is no such address.
import { fail, type Call, type Ctx, type Route } from './ctx.js';
import type { Db, Row } from './db.js';
import { dataBytes, neededForNew, ROOM } from './room.js';
import { signupStatus } from './signup.js';
import { findTeam, peopleIn, PEOPLE_MOST, setPeopleMost, teamById } from './teams.js';
import { whoRuns } from './who-runs.js';

const operator = (call: Call) => {
  if (!call.user.operator) fail(404, 'Not found.');
};
const sizeOf = (db: Db, team: Row) => {
  const { n, most } = peopleIn(db, team);
  return { slug: String(team.slug), name: String(team.name), people: n, most };
};
/** What `GET admin/overview` says beside its counts. */
export function frontDoor(ctx: Ctx) {
  const free = ctx.free();
  return {
    whoRuns: whoRuns(ctx.db),
    ...(ctx.mode === 'cloud'
      ? {
          signup: signupStatus(ctx),
          disk: {
            data: dataBytes(ctx.db),
            // Not known where the data has no folder.
            free: Number.isFinite(free) ? free : null,
            // Under the first nobody new comes in, under the second nothing is added.
            forNew: neededForNew(ctx),
            forAll: ROOM.freeForAll,
          },
          /** Teams that may have more people, or fewer, than any team. */
          teamSizes: (
            ctx.db
              .prepare(
                'SELECT * FROM teams WHERE people_max IS NOT NULL ORDER BY name COLLATE NOCASE',
              )
              .all() as Row[]
          ).map((team) => sizeOf(ctx.db, team)),
        }
      : {}),
  };
}
export const OPERATOR_ROUTES: Route[] = [
  {
    // How many people one team may have. `people: null`: as many as any team again.
    method: 'POST',
    path: 'admin/team-size',
    auth: 'web',
    scope: 'self',
    modes: ['cloud'],
    run(ctx, call) {
      operator(call);
      const team = findTeam(ctx.db, String(call.body.team ?? '').trim());
      if (!team || team.personal)
        return fail(404, 'No team has that address. It is the part after /t/ in the team’s page.');
      const { people } = call.body;
      const most = people === null ? null : Number(people);
      if (most !== null && (!Number.isInteger(most) || most < 1 || most > PEOPLE_MOST))
        fail(400, `Give a whole number of people, from 1 to ${PEOPLE_MOST}.`);
      setPeopleMost(ctx.db, team, most, String(call.user.id));
      return sizeOf(ctx.db, teamById(ctx.db, String(team.id))!);
    },
  },
];
