// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Who may make an account on MyPi Cloud (0.35.1), and what keeps that from being abused.
//
// An operator chooses it on the Operator page: `open`, `code` (a code of the operator's, or an invite) or
// `closed`. No mail goes out from here, so nobody can check a typed address or send a new password.
// So a stranger's way in is GitHub, which has checked their address. A name, an address and a
// password are for whoever holds an invite or a code. Open therefore needs GitHub sign-in to be set
// up, and a name for who runs this server (who-runs.ts). While either is missing, codes are needed,
// whatever was chosen.
//
// Nothing here is ever asked of someone who has an account: signing in does not come this way. What a
// stranger can do and what holds each of it is in docs/architecture.md, "Strangers".
import { fail, type Call, type Caller, type Ctx, type Route } from './ctx.js';
import { audit, now, transaction, userByEmail, type Db, type Row } from './db.js';
import { githubSignIn } from './github-signin.js';
import { getMeta, setMeta, SIGNUP } from './lib.js';
import { neededForNew } from './room.js';
import { whoRuns } from './who-runs.js';

export type WhoMay = 'open' | 'code' | 'closed';
const CHOICES: readonly WhoMay[] = ['open', 'code', 'closed'];
export interface SignupSettings {
  who: WhoMay;
  /** New accounts in 24 hours, for the whole server. */
  perDay: number;
}
/** How many, until an operator says otherwise. */
export const PER_DAY = 200;
/** The most an operator may set it to. */
export const PER_DAY_MOST = 10_000;
/**
 * New accounts in 24 hours from one network (`callerOf`). `invited`: for someone with an invite. Anyone who
 * has an account can make those, so they have an end too, or one stranger could let in hundreds. A
 * larger office or a class comes in with codes, which only an operator makes: those have none.
 */
export const PER_NETWORK = { alone: 10, invited: 30 };
/** How many times as much the wider network of an IPv6 caller may have. */
const WIDE = 5;
/** Times a day someone in one network is told that an address has an account here. */
export const PER_NETWORK_TAKEN = 20;

/** What an operator chose, or a new server started with. */
export const signupSettings = (db: Db): SignupSettings => ({
  who: 'code',
  perDay: PER_DAY,
  ...getMeta<Partial<SignupSettings>>(db, SIGNUP),
});
/** What a new server starts with (`--open-signup`). Once it is in the database, only a page changes it. */
export function startSignup(db: Db, who: 'open' | 'code') {
  if (!getMeta(db, SIGNUP)) setMeta(db, SIGNUP, { who, perDay: PER_DAY } satisfies SignupSettings);
}
/** What is missing before anyone may sign up: `github`, `name`. */
export const missingForOpen = (ctx: Ctx): ('github' | 'name')[] => [
  ...(githubSignIn(ctx) ? [] : (['github'] as const)),
  ...(whoRuns(ctx.db).name ? [] : (['name'] as const)),
];
/** Who may sign up now: what was chosen, or codes while Open lacks what it needs. */
export function signupNow(ctx: Ctx): WhoMay {
  const { who } = signupSettings(ctx.db);
  return who === 'open' && missingForOpen(ctx).length ? 'code' : who;
}
/** Accounts made in the last 24 hours, those deleted since too: making and deleting them is no way round. */
export const newAccounts = (db: Db) =>
  Number(
    (db.prepare('SELECT COUNT(*) AS n FROM users WHERE created > ?').get(now() - 86_400_000) as Row)
      .n,
  );

/** Why nobody new can come in this way now, in words for them. */
export interface Away {
  status: number;
  text: string;
}
/**
 * Whether a new account may be made now. `ticket`: they hold an invite or a code, which someone here gave
 * them. `from`: where they are.
 *
 * People with a ticket may go past the day's limit, up to twice the number: strangers who use it up do
 * not shut out a team that is bringing someone in. There is an end for them too, since a stranger's
 * account can make invites.
 */
export function turnedAway(ctx: Ctx, from: Caller, ticket: 'invite' | 'code' | null): Away | null {
  if (ctx.mode !== 'cloud') return null;
  const who = signupNow(ctx);
  if (who === 'closed') return { status: 403, text: 'New accounts are closed for now.' };
  if (!ticket && who !== 'open')
    return {
      status: 403,
      text: 'MyPi Cloud is in beta. A new account needs a code, or an invite from a teammate.',
    };
  if (ctx.free() < neededForNew(ctx))
    return {
      status: 503,
      text: 'MyPi Cloud has no room for new accounts right now. Try again later.',
    };
  if (newAccounts(ctx.db) >= signupSettings(ctx.db).perDay * (ticket ? 2 : 1))
    return {
      status: 429,
      text: 'MyPi Cloud took in as many new people today as it can. Come back tomorrow.',
    };
  if (ticket !== 'code' && passed(ctx, 'signup', from, PER_NETWORK[ticket ? 'invited' : 'alone']))
    return {
      status: 429,
      text: 'Many new accounts came from your network today. Come back tomorrow.',
    };
  return null;
}
/** Whether a day's count of one network has reached its end, or that of the wider one it is in. */
const passed = (ctx: Ctx, what: string, { near, wide }: Caller, most: number) =>
  ctx.days.of(`${what}:${near}`) >= most ||
  (wide !== near && ctx.days.of(`${what}:${wide}`) >= most * WIDE);
const count = (ctx: Ctx, what: string, { near, wide }: Caller) => {
  ctx.days.add(`${what}:${near}`);
  if (wide !== near) ctx.days.add(`${what}:${wide}`);
};
/** Count an account that was just made from there, other than with a code of the operator's. */
export const cameIn = (ctx: Ctx, from: Caller) => count(ctx, 'signup', from);

/**
 * Why nobody can sign up with this typed address, or null. Whether an address has an account here is
 * nobody else's business, and a form must say it all the same. So after a few that had one, no
 * address is looked up any more for that network: neither answer tells anything.
 */
export function addressProblem(ctx: Ctx, from: Caller, email: string, taken: string): Away | null {
  const open = ctx.mode === 'cloud';
  if (open && passed(ctx, 'taken', from, PER_NETWORK_TAKEN))
    return { status: 429, text: 'Too many tries from your network today. Come back tomorrow.' };
  if (!userByEmail(ctx.db, email)) return null;
  if (open) count(ctx, 'taken', from);
  return { status: 400, text: taken };
}

/** Change the setting, with a line in the activity log that says what it was. */
function setSignup(db: Db, by: string, next: SignupSettings) {
  transaction(db, () => {
    const was = signupSettings(db);
    setMeta(db, SIGNUP, next);
    audit(db, by, 'signup.change', { detail: { ...next, was } });
  });
}
/** Open sign-up lost what it rests on: back to codes. Whether it was open. */
export function closeToCodes(db: Db, by: string): boolean {
  const was = signupSettings(db);
  if (was.who !== 'open') return false;
  setSignup(db, by, { ...was, who: 'code' });
  return true;
}
/** What the Operator page shows. */
export const signupStatus = (ctx: Ctx) => ({
  ...signupSettings(ctx.db),
  /** What holds now: not `open` while something is missing for it. */
  now: signupNow(ctx),
  missing: missingForOpen(ctx),
  today: newAccounts(ctx.db),
  /** False: everyone comes from one address, that of a proxy, so the limits for a network hold all. */
  seesCallers: !ctx.url.startsWith('https:') || ctx.tls || ctx.trustProxy || !!ctx.ipHeader,
});

const operator = (call: Call) => {
  if (!call.user.operator) fail(404, 'Not found.');
};
export const SIGNUP_ROUTES: Route[] = [
  {
    method: 'POST',
    path: 'admin/signup',
    auth: 'web',
    scope: 'self',
    modes: ['cloud'],
    run(ctx, call) {
      operator(call);
      const was = signupSettings(ctx.db);
      const who = (call.body.who ?? was.who) as WhoMay;
      const perDay = Number(call.body.perDay ?? was.perDay);
      if (!CHOICES.includes(who)) fail(400, 'Choose who may sign up.');
      if (!Number.isInteger(perDay) || perDay < 1 || perDay > PER_DAY_MOST)
        fail(400, `Give a whole number of new accounts a day, from 1 to ${PER_DAY_MOST}.`);
      const missing = who === 'open' ? missingForOpen(ctx) : [];
      if (missing.includes('github'))
        fail(
          409,
          'Set up “Sign in with GitHub” first. It is how a new person’s address is checked.',
        );
      if (missing.includes('name'))
        fail(409, 'Say who runs this server first. The privacy page and the terms name them.');
      if (who !== was.who || perDay !== was.perDay)
        setSignup(ctx.db, String(call.user.id), { who, perDay });
      return signupStatus(ctx);
    },
  },
];
