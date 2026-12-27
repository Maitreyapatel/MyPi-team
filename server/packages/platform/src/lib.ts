// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Small helpers the server owns (no dependency on the MyPi client's packages).
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
} from 'node:fs';
import { chmod, mkdir, readdir, rename, rm } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { basename, dirname, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

type Row = Record<string, unknown>;
/** An error a person can act on: what happened, and what to do next. */
export class UserError extends Error {
  constructor(
    message: string,
    readonly fix?: string,
    readonly code = 'USER_ERROR',
  ) {
    super(message);
    this.name = 'UserError';
  }
}
export const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
export const sha256 = (value: string | Uint8Array): string =>
  createHash('sha256').update(value).digest('hex');
/** The PKCE S256 challenge for a verifier (RFC 7636). */
export const pkceChallenge = (verifier: string): string =>
  createHash('sha256').update(verifier).digest('base64url');
export const safeEqual = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
/** HMAC-SHA256 of the exact bytes, as lower-case hex: how GitHub signs what it sends a webhook. */
export const hmacHex = (secret: string, bytes: string | Uint8Array): string =>
  createHmac('sha256', secret).update(bytes).digest('hex');
/**
 * Whether two texts are the same, in time that depends on neither. Both are hashed first, so the
 * comparison is always of 32 bytes: a text of another length is not told apart any sooner.
 */
export const sameText = (a: string, b: string) =>
  timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());

/** Headers every response carries (pages add their own content-security-policy). */
export const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
};
export function cookie(req: IncomingMessage, name: string): string {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) return value.join('=');
  }
  return '';
}
/** Read a request body (JSON or a form) up to `max` bytes. */
export async function readBody(req: IncomingMessage, max = 1024 * 1024): Promise<string> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req) {
    size += (part as Buffer).length;
    if (size > max) throw new UserError('Request too large.');
    parts.push(part as Buffer);
  }
  return Buffer.concat(parts).toString('utf8');
}
export async function readJson(
  req: IncomingMessage,
  max?: number,
): Promise<Record<string, unknown>> {
  const text = await readBody(req, max);
  if (!text) return {};
  try {
    const value = JSON.parse(text) as unknown;
    if (value && typeof value === 'object' && !Array.isArray(value))
      return value as Record<string, unknown>;
  } catch {
    /* fall through */
  }
  throw new UserError('The request is not valid JSON.', undefined, 'BAD_REQUEST');
}
export function sendJson(
  res: ServerResponse,
  status: number,
  value: unknown,
  headers: Record<string, string> = {},
) {
  res.writeHead(status, { ...SECURITY_HEADERS, 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(value ?? null));
}

/** Monday 00:00 UTC of the week that holds `at`. */
export function weekOf(at: number): number {
  const day = new Date(at);
  const midnight = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate());
  // getUTCDay counts from Sunday: Monday is 0 here.
  return midnight - ((day.getUTCDay() + 6) % 7) * 86_400_000;
}

/** Run fn in a transaction (nested calls use savepoints). */
export function transaction<T>(db: DatabaseSync, fn: () => T): T {
  const nested = db.isTransaction;
  const name = `sp${Math.random().toString(36).slice(2)}`;
  db.exec(nested ? `SAVEPOINT ${name}` : 'BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec(nested ? `RELEASE ${name}` : 'COMMIT');
    return result;
  } catch (error) {
    db.exec(nested ? `ROLLBACK TO ${name}; RELEASE ${name}` : 'ROLLBACK');
    throw error;
  }
}
/** Keys in `meta` of what an operator said last (signup.ts, who-runs.ts). A restore keeps it. */
export const SIGNUP = 'signup';
export const WHO_RUNS = 'who_runs';
export function getMeta<T>(db: DatabaseSync, key: string): T | undefined {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as Row | undefined;
  return row ? (JSON.parse(String(row.value)) as T) : undefined;
}
export function setMeta(db: DatabaseSync, key: string, value: unknown): void {
  db.prepare(
    'INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(key, JSON.stringify(value));
}
/** Bytes this user may still write on the disk that holds `dir`. */
export function freeBytes(dir: string): number {
  const stats = statfsSync(dir);
  return Number(stats.bavail) * Number(stats.bsize);
}
const onDisk = (path: string) =>
  [path, `${path}-wal`].reduce(
    (sum, file) => sum + (existsSync(file) ? statSync(file).size : 0),
    0,
  );
/** Refuse a copy the disk has no room for (twice the database, plus a little). */
function roomFor(db: DatabaseSync, directory: string) {
  const source = db.location();
  if (freeBytes(directory) < (source ? onDisk(source) : 0) * 2 + 1_000_000)
    throw new UserError(
      `Not enough free disk space in ${directory} to copy ${source ? basename(source) : 'the database'}.`,
      'Free some space, then try again. Nothing was changed.',
    );
}
/** A name no other process uses: two processes may copy the same database at the same moment. */
const tempName = (path: string) => `${path}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`;
/**
 * A consistent copy of an open database (VACUUM INTO), written under a temporary name and then
 * renamed, so a copy that fails half way never replaces a good one. Not inside a transaction.
 */
export function copyDatabase(db: DatabaseSync, target: string): string {
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  roomFor(db, dirname(target));
  const tmp = tempName(target);
  try {
    db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
    chmodSync(tmp, 0o600);
    renameSync(tmp, target);
  } finally {
    rmSync(tmp, { force: true });
  }
  return target;
}
/** How long a copy may keep what was deleted since. The privacy page says the same numbers. */
export const COPY_DAYS = { daily: 14, before: 30 };
/**
 * Delete copies that are older than that: a daily one by the day in its name, one from before an update or a
 * restore, or one that someone made by hand, by its time. The newest daily copy stays however old it is: it may
 * be the only one.
 */
export function forgetOldCopies(directory: string, now = Date.now()): string[] {
  const DAY = 86_400_000;
  const names = existsSync(directory) ? readdirSync(directory) : [];
  const daily = names.filter((name) => /^server-\d{4}-\d{2}-\d{2}\.sqlite$/.test(name)).sort();
  const old = [
    ...daily
      .slice(0, -1)
      .filter((name) => now - Date.parse(name.slice(7, 17)) > COPY_DAYS.daily * DAY),
    ...names
      .filter((name) => /^server-(before-.*|\d{4}-\d{2}-\d{2}T[\d-]+Z)\.sqlite$/.test(name))
      .filter((name) => now - statSync(join(directory, name)).mtimeMs > COPY_DAYS.before * DAY),
  ];
  for (const name of old) rmSync(join(directory, name), { force: true });
  return old;
}
/**
 * A consistent copy with VACUUM INTO, named PREFIX-DATE.sqlite: one a day, and the newest `keep` of them stay. With
 * `byHand` its name has the time as well (0.35.5): a copy someone asks for never replaces another, for it may be the
 * last one from before a mistake.
 */
export async function snapshot(
  db: DatabaseSync,
  directory: string,
  keep = 7,
  prefix = 'server',
  create = true,
  byHand = false,
): Promise<string> {
  // An extra folder (another disk) must already exist: an unmounted disk is noticed, not filled in.
  if (create) await mkdir(directory, { recursive: true, mode: 0o700 });
  else if (!existsSync(directory))
    throw new Error(`the backup folder ${directory} is missing (is its disk mounted?)`);
  roomFor(db, directory);
  const at = new Date().toISOString();
  const path = join(
    directory,
    `${prefix}-${byHand ? at.replace(/[:.]/g, '-') : at.slice(0, 10)}.sqlite`,
  );
  // Today's earlier copy stays until the new one is complete.
  const tmp = tempName(path);
  try {
    db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
    await chmod(tmp, 0o600);
    await rename(tmp, path);
  } finally {
    await rm(tmp, { force: true });
  }
  const pattern = new RegExp(`^${prefix}-\\d{4}-\\d{2}-\\d{2}\\.sqlite$`);
  const old = (await readdir(directory)).filter((name) => pattern.test(name)).sort();
  for (const name of old.slice(0, Math.max(0, old.length - keep)))
    await rm(join(directory, name), { force: true });
  return path;
}
