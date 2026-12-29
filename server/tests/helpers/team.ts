// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { createInvite, openDb, startServer } from '@mypi/platform';
import { later } from './later.js';

/**
 * How long a test's server keeps an idle connection. Tests and server share a process: with the usual five seconds, a
 * test that counts for six cut its own next request (ECONNRESET, every time).
 */
export const TEST_KEEP_ALIVE = 60_000;
/** A team server on a free port in a temporary folder. */
export async function testServer(dir: string, name = 'Acme') {
  const server = await startServer({
    dir: join(dir, 'server'),
    port: 0,
    name,
    keepAlive: TEST_KEEP_ALIVE,
  });
  const base = `http://127.0.0.1:${server.port}`;
  return { ...server, base };
}
/** A fresh invite link made like `mypi server invite`. */
export function invite(dir: string, base: string, admin = true) {
  const db = openDb(join(dir, 'server'));
  const { token } = createInvite(db, { admin, by: null });
  db.close();
  return `${base}/i/${token}`;
}
/** Post a form the way a browser does from the server's own page. */
export async function postForm(
  url: string,
  fields: Record<string, string>,
  cookie = '',
  headers: Record<string, string> = {},
) {
  await later();
  return fetch(url, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      origin: new URL(url).origin,
      ...(cookie ? { cookie } : {}),
      ...headers,
    },
    body: new URLSearchParams(fields).toString(),
  });
}
export const pkce = () => {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
};
/** Accept an invite with a new account through the loopback hand-off; returns a device token. */
export async function joinWithAccount(
  link: string,
  person: { name: string; email: string; password?: string },
): Promise<{ token: string; cookie: string }> {
  const { verifier, challenge } = pkce();
  const res = await postForm(link, {
    action: 'create',
    name: person.name,
    email: person.email,
    password: person.password ?? 'correct horse battery',
    cb: 'http://127.0.0.1:9/callback',
    state: 's1',
    challenge,
    label: `${person.name}'s laptop`,
  });
  if (res.status !== 303) throw new Error(`join failed: ${res.status} ${await res.text()}`);
  const back = new URL(res.headers.get('location')!);
  const exchanged = await fetch(new URL('/v1/auth/token', link), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ grant: 'code', code: back.searchParams.get('code'), verifier }),
  });
  const body = (await exchanged.json()) as { token: string };
  return { token: body.token, cookie: res.headers.get('set-cookie')!.split(';')[0]! };
}
/** Call the sync API as someone. */
export async function api<T = unknown>(
  base: string,
  token: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; body: T }> {
  await later();
  const res = await fetch(`${base}/v1/${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json()) as T };
}
