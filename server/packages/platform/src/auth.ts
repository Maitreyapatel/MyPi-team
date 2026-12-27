// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { Ctx } from './ctx.js';
import { audit, now, ORG, role, transaction, userById, type Db, type Row } from './db.js';
import { pkceChallenge, safeEqual, sha256, UserError } from './lib.js';
import { isAMyPis, isPlainName } from './names.js';
import { ensureOrg, ensurePersonal, joinTeam, teamById, teamRole } from './teams.js';

const scryptRaw = promisify(scrypt) as (
  password: string,
  salt: Buffer,
  length: number,
  options: { N: number; r: number; p: number },
) => Promise<Buffer>;
// Hashing a password is slow and takes memory on purpose. A few run at once and the rest wait
// their turn, so a burst of sign-ins cannot starve everything else; a long queue is turned away.
const SLOTS = 4;
const QUEUE = 64;
let hashing = 0;
const waiting: (() => void)[] = [];
const scryptAsync: typeof scryptRaw = async (...args) => {
  if (hashing >= SLOTS) {
    if (waiting.length >= QUEUE) throw new UserError('The server is busy. Try again in a moment.');
    await new Promise<void>((turn) => waiting.push(turn));
  }
  hashing++;
  try {
    return await scryptRaw(...args);
  } finally {
    hashing--;
    waiting.shift()?.();
  }
};
const random = (bytes: number) => randomBytes(bytes).toString('base64url');
export const DAY = 86_400_000;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt, 32, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}
async function passwordMatches(password: string, stored: string): Promise<boolean> {
  const [, salt = '', hash = ''] = stored.split('$');
  const actual = await scryptAsync(password, Buffer.from(salt, 'base64url'), 32, {
    N: 16384,
    r: 8,
    p: 1,
  });
  const expected = Buffer.from(hash, 'base64url');
  return expected.length === actual.length && timingSafeEqual(actual, expected);
}
/** True when this is the account's password (false for an account that has none). */
export const passwordIs = async (user: Row, password: string) =>
  !!user.password && (await passwordMatches(password, String(user.password)));
export const passwordProblem = (password: string) =>
  password.length < 10 ? 'Use at least 10 characters for the password.' : null;
/**
 * Why a person cannot be called this, or null. Teammates see the name beside notes, and the App
 * writes it on GitHub, so it holds no character that hides text or turns it around (0.34). Nor is it
 * how a MyPi is named, which stands in the same place beside what it says (0.35).
 */
export function nameProblem(name: string): string | null {
  if (!name.trim() || name.trim().length > 60) return 'Give your name (up to 60 characters).';
  if (!isPlainName(name.trim()))
    return 'Your name holds a character people cannot see. Type it again.';
  return isAMyPis(name) ? 'That is how a MyPi is named. Give your own name.' : null;
}
const LOCK = 15 * 60_000;
/** Wrong tries from anywhere that lock an address, whether it has an account or not. */
const LOCKS_ACCOUNT = 50;
/** Count a wrong try for one key; true once it is locked out. */
function missed(ctx: Ctx, key: string, most = 5) {
  // Addresses are anybody's to type, so there is an end to how many are kept (0.35.1). Whoever is
  // locked out stays so.
  if (ctx.tries.size > 20_000)
    for (const [k, v] of ctx.tries) if (v.until < now()) ctx.tries.delete(k);
  const tried = ctx.tries.get(key) ?? { n: 0, until: 0 };
  tried.n += 1;
  if (tried.n >= most) Object.assign(tried, { n: 0, until: now() + LOCK });
  ctx.tries.set(key, tried);
  return tried.until > now();
}
/**
 * Check a password. Five wrong tries from one address lock that address out of the account for
 * 15 minutes, so someone who only knows your email cannot lock you out. Fifty wrong tries from
 * anywhere lock the account itself, which keeps guessing slow. An address without an account, or
 * without a password, is locked by the same number (0.35.1): else the lock would say who has one.
 */
export async function signIn(
  ctx: Ctx,
  email: string,
  password: string,
  ip: string,
): Promise<Row | string> {
  const { db } = ctx;
  // No account's address is longer than this (`emailProblem`), whatever someone types.
  const key = `${email.trim().toLowerCase().slice(0, 200)} ${ip}`;
  const tooMany = 'Too many wrong tries. Try again in 15 minutes.';
  if ((ctx.tries.get(key)?.until ?? 0) > now()) return tooMany;
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email.trim()) as
    | Row
    | undefined;
  const wrong = 'Wrong email or password.';
  if (!user?.password || user.disabled) {
    const anywhere = `* ${email.trim().toLowerCase().slice(0, 200)}`;
    if ((ctx.tries.get(anywhere)?.until ?? 0) > now()) return tooMany;
    await hashPassword(password); // same time either way
    missed(ctx, key);
    missed(ctx, anywhere, LOCKS_ACCOUNT);
    return wrong;
  }
  if (Number(user.locked_until) > now()) return tooMany;
  const right = await passwordMatches(password, String(user.password));
  // Checking a password takes a while. Meanwhile others may have been tried, or a new one was set. So the
  // database counts, and what holds now decides, not what was read before (0.35.4).
  const current = userById(db, String(user.id));
  if (!current || current.disabled || current.password !== user.password) return wrong;
  const locked = Number(current.locked_until) > now();
  if (!right) {
    missed(ctx, key);
    const { failures } = db
      .prepare('UPDATE users SET failures = failures + 1 WHERE id = ? RETURNING failures')
      .get(user.id as string) as Row;
    if (Number(failures) >= LOCKS_ACCOUNT && !locked) {
      db.prepare('UPDATE users SET failures = 0, locked_until = ? WHERE id = ?').run(
        now() + LOCK,
        user.id as string,
      );
      audit(db, String(user.id), 'user.locked');
    }
    return wrong;
  }
  if (locked) return tooMany;
  ctx.tries.delete(key);
  db.prepare('UPDATE users SET failures = 0, locked_until = 0 WHERE id = ?').run(user.id as string);
  return user;
}
/** Why this cannot be somebody's email address, or null. Nobody here can check that it is theirs. */
export function emailProblem(email: string): string | null {
  const wrong =
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200 || !isPlainName(email);
  return wrong ? 'Give a valid email address.' : null;
}
/**
 * The same for an address that somebody types. GitHub's own address for a person is taken only from
 * GitHub: whoever typed one would keep that person out (cloud-pages.ts).
 */
export const typedEmailProblem = (email: string): string | null =>
  emailProblem(email) ??
  (/@users\.noreply\.github\.com$/i.test(email) ? 'Give an address where you get mail.' : null);
/** An account's row. `hash`: its password as `hashPassword` made it, or null when it has none. */
export function insertUser(
  db: Db,
  input: { email: string; name: string; hash: string | null; admin?: boolean },
): Row {
  const id = `u_${random(9)}`;
  db.prepare(
    'INSERT INTO users(id, email, name, password, admin, created) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, input.email.trim(), input.name.trim(), input.hash, input.admin ? 1 : 0, now());
  audit(db, id, 'user.create', { detail: { name: input.name.trim() } });
  return userById(db, id)!;
}
export async function createUser(
  db: Db,
  input: { email: string; name: string; password: string | null; admin?: boolean },
): Promise<Row> {
  const hash = input.password === null ? null : await hashPassword(input.password);
  return insertUser(db, { ...input, hash });
}
/** Why an account was not made after all: nothing of it is there, and whatever let them in is unused. */
export class NotMade extends Error {}
/**
 * Make an account with all that comes with it, in one step or not at all: the row, its workspace, and
 * what `also` does (use up the invite or the code, link GitHub). `also` throws `NotMade` to undo it.
 */
export function makeAccount(
  ctx: Ctx,
  input: Parameters<typeof insertUser>[1],
  also: (user: Row) => void = () => {},
): Row {
  return transaction(ctx.db, () => {
    // Asked before too, in better words. Another request may have come first since.
    if (ctx.db.prepare('SELECT 1 FROM users WHERE email = ?').get(input.email.trim()))
      throw new NotMade('There is already an account with this email. Sign in instead.');
    const user = insertUser(ctx.db, input);
    also(user);
    provision(ctx, user);
    return user;
  });
}
/** What every new account gets: a private workspace in the cloud, the organisation's team elsewhere. */
export function provision(ctx: Ctx, user: Row) {
  if (ctx.mode === 'cloud') ensurePersonal(ctx.db, user);
  else joinTeam(ctx.db, ensureOrg(ctx.db), String(user.id));
}
/**
 * What someone who signs in needs to have. On a server for one organisation that is nothing: whoever was
 * removed from it stays out, until an invite lets them in again (0.35.4).
 */
export function welcomeBack(ctx: Ctx, user: Row) {
  if (ctx.mode === 'cloud') ensurePersonal(ctx.db, user);
}
/**
 * End every way in that is open for a person: browsers, computers, and a computer that waits to be let in. The
 * last one matters after a password was stolen (0.35.4).
 */
export function endSignIns(db: Db, user: string) {
  for (const table of ['tokens', 'grants', 'devices'])
    db.prepare(`DELETE FROM ${table} WHERE user = ?`).run(user);
}

/**
 * How many sign-ins one person keeps (0.35.1). A browser past it signs out the one that signed in
 * longest ago. On MyPi Cloud a computer past it is not signed in: the page says to remove one first.
 */
export const SIGN_INS = { web: 100, device: 100 };
/** Whether a person has as many computers signed in as they may. */
export const tooManyComputers = (ctx: Ctx, user: Row) =>
  ctx.mode === 'cloud' &&
  !user.operator &&
  Number(
    (
      ctx.db
        .prepare("SELECT COUNT(*) AS n FROM tokens WHERE user = ? AND kind = 'device'")
        .get(String(user.id)) as Row
    ).n,
  ) >= SIGN_INS.device;
export const TOO_MANY_COMPUTERS = `You have ${SIGN_INS.device} computers signed in, which is the most. Remove one under Account → Computers, then try again.`;
/**
 * Browsers whose sign-in is over: nobody can use it any more. And codes for a computer that are a day past
 * their time: each holds the network address it was asked from (legal.ts says how long).
 */
export const forgetOldSignIns = (db: Db) => {
  db.prepare('DELETE FROM tokens WHERE expires IS NOT NULL AND expires < ?').run(now());
  db.prepare('DELETE FROM devices WHERE expires < ?').run(now() - DAY);
};

// Tokens: mpt_<id>_<secret>. Only a hash is stored.
export function issueToken(db: Db, user: string, kind: 'device' | 'web', label: string) {
  const id = random(9);
  const token = `mpt_${id}_${random(24)}`;
  db.prepare(
    'INSERT INTO tokens(id, user, hash, kind, label, created, used, expires) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    id,
    user,
    sha256(token),
    kind,
    label.slice(0, 80),
    now(),
    now(),
    kind === 'web' ? now() + 14 * DAY : null,
  );
  if (kind === 'device') audit(db, user, 'device.add', { detail: { label: label.slice(0, 80) } });
  else
    db.prepare(
      `DELETE FROM tokens WHERE id IN (SELECT id FROM tokens WHERE user = ? AND kind = 'web'
         ORDER BY created DESC, rowid DESC LIMIT -1 OFFSET ?)`,
    ).run(user, SIGN_INS.web);
  return { id, token };
}
/** The user and token row for a token, or null. */
export function checkToken(db: Db, token: string): { user: Row; token: Row } | null {
  const match = /^mpt_([\w-]{12})_[\w-]{32}$/.exec(token);
  if (!match) return null;
  const row = db.prepare('SELECT * FROM tokens WHERE id = ?').get(match[1]!) as Row | undefined;
  if (!row || !safeEqual(String(row.hash), sha256(token))) return null;
  if (row.expires && Number(row.expires) < now()) return null;
  const user = userById(db, String(row.user));
  if (!user || user.disabled) return null;
  if (now() - Number(row.used) > 60_000)
    db.prepare('UPDATE tokens SET used = ? WHERE id = ?').run(now(), String(row.id));
  return { user, token: row };
}
export const bearer = (header: string | undefined) =>
  /^Bearer\s+(\S+)$/i.exec(header ?? '')?.[1] ?? '';

// Invites: mpi_<secret>, single use. Kinds: join (team or a project) and reset (a new password).
export function createInvite(
  db: Db,
  input: {
    kind?: 'join' | 'reset';
    project?: string | null;
    team?: string | null;
    role?: 'owner' | 'member' | 'admin';
    admin?: boolean;
    user?: string | null;
    by: string | null;
    days?: number | undefined;
  },
) {
  const token = `mpi_${random(24)}`;
  const id = random(6);
  const expires = now() + Math.min(30, Math.max(1, input.days ?? 3)) * DAY;
  // A new link for a password ends the ones before it, which may be in the wrong hands (0.35.4).
  if (input.kind === 'reset' && input.user) endResets(db, input.user);
  db.prepare(
    `INSERT INTO invites(id, hash, kind, project, team, role, admin, user, created_by, created, expires)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    sha256(token),
    input.kind ?? 'join',
    input.project ?? null,
    input.team ?? null,
    input.role ?? 'member',
    input.admin ? 1 : 0,
    input.user ?? null,
    input.by,
    now(),
    expires,
  );
  audit(db, input.by, `invite.${input.kind ?? 'join'}`, {
    project: input.project ?? null,
    target: id,
    detail: { role: input.role ?? 'member', admin: !!input.admin },
  });
  return { id, token, expires };
}
/** The links for a new password that a person still has open end. */
const endResets = (db: Db, user: string) =>
  db
    .prepare("UPDATE invites SET revoked = 1 WHERE kind = 'reset' AND user = ? AND used IS NULL")
    .run(user);
/**
 * Whether the one who made this invite could still make it (0.35.4). Someone who left, was removed, lost the
 * role or was turned off takes their open links along. Else they could come back in by one of their own.
 */
export function inviterMay(db: Db, invite: Row): boolean {
  // Made at the server's own terminal.
  if (!invite.created_by) return true;
  const by = String(invite.created_by);
  const account = userById(db, by);
  if (!account || account.disabled) return false;
  if (invite.project) {
    const mine = role(db, String(invite.project), by);
    return invite.role === 'owner' ? mine === 'owner' : !!mine;
  }
  if (invite.team) {
    const mine = teamRole(db, String(invite.team), by);
    return mine === 'owner' || mine === 'admin';
  }
  return true;
}
const CANCELLED = 'This invite link was cancelled. Ask for a new one.';
/** A usable invite for this token, or why it cannot be used. */
export function findInvite(db: Db, token: string): Row | string {
  const row = /^mpi_[\w-]{32}$/.test(token)
    ? (db.prepare('SELECT * FROM invites WHERE hash = ?').get(sha256(token)) as Row | undefined)
    : undefined;
  if (!row) return 'This invite link is not valid. Ask for a new one.';
  if (row.used) return 'This invite link was already used. Ask for a new one.';
  if (row.revoked) return CANCELLED;
  if (Number(row.expires) < now()) return 'This invite link has expired. Ask for a new one.';
  if (!inviterMay(db, row)) return CANCELLED;
  return row;
}
/** Use an invite once for this user: join its project (or the team, or become admin). */
export function useInvite(db: Db, invite: Row, user: string): boolean {
  return transaction(db, () => {
    // Asked again here: whoever made it may have been removed while the page was open.
    if (!inviterMay(db, invite)) return false;
    const used = db
      .prepare(
        'UPDATE invites SET used = ?, used_by = ? WHERE id = ? AND used IS NULL AND revoked = 0',
      )
      .run(now(), user, String(invite.id));
    if (!Number(used.changes)) return false;
    if (invite.kind === 'reset') endResets(db, user);
    const project = invite.project ? String(invite.project) : null;
    const team = invite.team ? String(invite.team) : null;
    // On a server for one organisation, an invite to the server itself joins the organisation.
    // A link for a new password lets nobody in who was removed (0.35.4).
    const org = invite.kind !== 'reset' && !project && !team && teamById(db, ORG) ? ORG : null;
    if (team) joinTeam(db, team, user, invite.role === 'admin' ? 'admin' : 'member');
    if (org) {
      const first = !db
        .prepare("SELECT 1 FROM team_members WHERE team = ? AND role = 'owner'")
        .get(org);
      if (invite.admin) db.prepare('UPDATE users SET admin = 1 WHERE id = ?').run(user);
      joinTeam(db, org, user, invite.admin ? (first ? 'owner' : 'admin') : 'member');
    }
    if (project && !role(db, project, user)) {
      db.prepare('INSERT INTO members(project, user, role, joined) VALUES (?, ?, ?, ?)').run(
        project,
        user,
        String(invite.role),
        now(),
      );
      audit(db, user, 'member.join', { project, target: user, detail: { role: invite.role } });
    }
    return true;
  });
}

// Loopback sign-in for `mypi team join`: a 60-second code, exchanged with a PKCE verifier.
export function loopbackAllowed(callback: string): boolean {
  try {
    const url = new URL(callback);
    return (
      url.protocol === 'http:' &&
      (url.hostname === '127.0.0.1' || url.hostname === 'localhost') &&
      !!url.port &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}
export function createGrant(db: Db, user: string, challenge: string, label: string) {
  const code = random(24);
  db.prepare('DELETE FROM grants WHERE expires < ?').run(now());
  db.prepare(
    'INSERT INTO grants(hash, user, challenge, label, expires) VALUES (?, ?, ?, ?, ?)',
  ).run(sha256(code), user, challenge, label.slice(0, 80), now() + 60_000);
  return code;
}
export function redeemGrant(db: Db, code: string, verifier: string) {
  const row = db.prepare('DELETE FROM grants WHERE hash = ? RETURNING *').get(sha256(code)) as
    | Row
    | undefined;
  if (!row || Number(row.expires) < now()) return null;
  const challenge = pkceChallenge(verifier);
  if (!safeEqual(challenge, String(row.challenge))) return null;
  return issueToken(db, String(row.user), 'device', String(row.label));
}

// Device codes (RFC 8628) for `mypi team login` on any computer.
const LETTERS = 'BCDFGHJKLMNPQRSTVWXZ';
export const normalizeCode = (code: string) =>
  code
    .toUpperCase()
    .replace(/[^A-Z]/g, '')
    .replace(/^(.{4})(.{4})$/, '$1-$2');
export function startDevice(db: Db, label: string, ip: string) {
  db.prepare('DELETE FROM devices WHERE expires < ?').run(now() - DAY);
  const deviceCode = random(24);
  const userCode = normalizeCode(
    Array.from({ length: 8 }, () => LETTERS[randomInt(LETTERS.length)]).join(''),
  );
  db.prepare(
    'INSERT INTO devices(hash, code, label, ip, created, expires) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(
    sha256(deviceCode),
    userCode,
    label.slice(0, 80) || 'A computer',
    ip,
    now(),
    now() + 600_000,
  );
  return { deviceCode, userCode, expiresIn: 600, interval: 5 };
}
export const deviceByCode = (db: Db, code: string) =>
  db
    .prepare("SELECT * FROM devices WHERE code = ? AND state = 'pending' AND expires > ?")
    .get(normalizeCode(code), now()) as Row | undefined;
export function decideDevice(db: Db, code: string, user: string, approve: boolean) {
  return (
    Number(
      db
        .prepare(
          "UPDATE devices SET state = ?, user = ? WHERE code = ? AND state = 'pending' AND expires > ?",
        )
        .run(approve ? 'approved' : 'denied', user, normalizeCode(code), now()).changes,
    ) > 0
  );
}
/** Poll for a device code: a token once approved, else an RFC 8628 error. */
export function pollDevice(db: Db, deviceCode: string) {
  const row = db.prepare('SELECT * FROM devices WHERE hash = ?').get(sha256(deviceCode)) as
    | Row
    | undefined;
  if (!row || Number(row.expires) < now()) return { error: 'expired_token' };
  if (now() - Number(row.polled) < 4000) return { error: 'slow_down' };
  db.prepare('UPDATE devices SET polled = ? WHERE hash = ?').run(now(), String(row.hash));
  if (row.state === 'denied') return { error: 'access_denied' };
  if (row.state !== 'approved') return { error: 'authorization_pending' };
  db.prepare("UPDATE devices SET state = 'used' WHERE hash = ?").run(String(row.hash));
  return issueToken(db, String(row.user), 'device', String(row.label));
}

// Beta codes: MYPI-XXXX-XXXX, stored as hashes, each good for a set number of sign-ups.
const codeKey = (code: string) => sha256(code.toUpperCase().replace(/[^A-Z0-9]/g, ''));
export function createCode(db: Db, input: { uses?: number; label?: string; days?: number } = {}) {
  const part = () => Array.from({ length: 4 }, () => LETTERS[randomInt(LETTERS.length)]).join('');
  const code = `MYPI-${part()}-${part()}`;
  db.prepare(
    'INSERT INTO codes(hash, label, max_uses, created, expires) VALUES (?, ?, ?, ?, ?)',
  ).run(
    codeKey(code),
    (input.label ?? '').slice(0, 80),
    Math.max(1, Math.floor(input.uses ?? 1)),
    now(),
    input.days ? now() + input.days * DAY : null,
  );
  return code;
}
/** Use a beta code once. False when it is unknown, used up or expired. */
export function redeemCode(db: Db, code: string): boolean {
  return (
    Number(
      db
        .prepare(
          `UPDATE codes SET uses = uses + 1 WHERE hash = ? AND uses < max_uses
           AND (expires IS NULL OR expires > ?)`,
        )
        .run(codeKey(code), now()).changes,
    ) > 0
  );
}
/** True when a code could still be used (checked before the account is made). */
export const codeUsable = (db: Db, code: string) =>
  !!db
    .prepare(
      'SELECT 1 FROM codes WHERE hash = ? AND uses < max_uses AND (expires IS NULL OR expires > ?)',
    )
    .get(codeKey(code), now());
