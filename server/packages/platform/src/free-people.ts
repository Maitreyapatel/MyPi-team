// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// A server of one's own is free for up to ten people of an organization (LICENSE, 0.35.5). Past that, its
// owners read here whom to ask. It is a line, not a lock: nobody is turned away for it, and this server
// tells no one. An agreement for more people is a number at the start (`--people N`).
import { getMeta, type Db, type Row } from './db.js';

export const FREE_PEOPLE = 10;
/** Where to ask for more, or for anything else the license does not give. */
export const ASK = 'https://cloud.orqira.dev/contact';
const AGREED = 'people_agreed';

/** Keep the number of an agreement: `--people N`. Ten takes it back. */
export const AGREED_PEOPLE = {
  key: AGREED,
  /** A whole number from ten on, or what is wrong with it. */
  read(text: string): number | string {
    const n = Number(text);
    return Number.isInteger(n) && n >= FREE_PEOPLE && n <= 100_000
      ? n
      : `--people is a whole number of people, from ${FREE_PEOPLE} on.`;
  },
};
/** How many people may use this server: the number of an agreement, or ten. */
export const peopleAgreed = (db: Db) =>
  Math.max(FREE_PEOPLE, getMeta<number>(db, AGREED) ?? FREE_PEOPLE);
/** The people who use it: whoever can sign in. An account that is switched off does not count. */
export const peopleHere = (db: Db) =>
  Number((db.prepare('SELECT COUNT(*) AS n FROM users WHERE disabled = 0').get() as Row).n);
/**
 * What an owner reads once more people are here than that, or null. `coming`: people who are not here yet,
 * such as the one an invite is for.
 */
export function pastFree(db: Db, coming = 0): { title: string; detail: string } | null {
  const here = peopleHere(db);
  const most = peopleAgreed(db);
  if (here + coming <= most) return null;
  return {
    title: `${here} people use this server`,
    detail:
      most > FREE_PEOPLE
        ? `Your agreement is for ${most} people. For more, ask us within 30 days: ${ASK}`
        : `MyPi Team is free for up to ${FREE_PEOPLE} people of an organization. For more, ask us within 30 days: ${ASK}`,
  };
}
