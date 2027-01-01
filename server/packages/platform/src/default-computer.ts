// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Your default computer (0.39, STEP2B A6): one of your links (remote use, links.ts), where the dashboard starts work unless
// you pick another. It is one choice on the server, so it holds in each of your browsers. Only you read it.
import { fail, type Route } from './ctx.js';
import type { Db, Row } from './db.js';

/** A default that names a link that is gone is no default: it is forgotten here. */
export const forgetGoneDefault = (db: Db, user: string) =>
  db
    .prepare(
      `UPDATE users SET default_link = NULL WHERE id = ? AND default_link IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM links l WHERE l.id = users.default_link AND l.user = users.id)`,
    )
    .run(user);
/** This person's default computer: the id of one of their links, or null. */
export function defaultComputer(db: Db, user: string): string | null {
  const row = db
    .prepare(
      `SELECT u.default_link AS link, l.id AS there FROM users u
       LEFT JOIN links l ON l.id = u.default_link AND l.user = u.id WHERE u.id = ?`,
    )
    .get(user) as Row | undefined;
  if (!row?.link) return null;
  if (row.there) return String(row.link);
  // Its link went by a way that did not say so here, such as a sign-in that was removed.
  forgetGoneDefault(db, user);
  return null;
}

export const DEFAULT_COMPUTER_ROUTES: Route[] = [
  {
    // Make one of your computers your default, or none: `{ link }`, `{ link: null }`.
    method: 'PUT',
    path: 'me/default-computer',
    auth: 'web',
    scope: 'self',
    run(ctx, call) {
      const me = String(call.user.id);
      const { link } = call.body;
      if (link !== null && typeof link !== 'string') fail(400, 'Send { link } or { link: null }.');
      if (
        typeof link === 'string' &&
        !ctx.db.prepare('SELECT 1 FROM links WHERE id = ? AND user = ?').get(link, me)
      )
        fail(404, 'No such computer.');
      ctx.db
        .prepare('UPDATE users SET default_link = ? WHERE id = ?')
        .run(link as string | null, me);
      return { defaultComputer: defaultComputer(ctx.db, me) };
    },
  },
];
