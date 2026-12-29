// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// A platform in cloud mode on a free port, and people who sign up and sign their computers in.
import { closeSync, mkdirSync, openSync, statSync, utimesSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCode, startServer } from '@mypi/platform';
import { later } from './later.js';
import { pkce, postForm, TEST_KEEP_ALIVE } from './team.js';

/**
 * The ports `freePort` gives. The system hands out none of these by itself (Linux from 32768 on, macOS
 * from 49152): one of its own, asked for and closed again, went to another test's connection or
 * server before it was used (EADDRINUSE).
 */
const PORTS = { from: 10_240, to: 32_000 };
/** Where this process begins, so that two at once do not try the same ones, and how many it tried. */
const first = (process.pid * 997) % (PORTS.to - PORTS.from);
let tried = 0;
const isFree = (port: number) =>
  new Promise<boolean>((resolve, reject) => {
    const probe = createServer();
    probe.once('error', (error: NodeJS.ErrnoException) =>
      error.code === 'EADDRINUSE' || error.code === 'EACCES' ? resolve(false) : reject(error),
    );
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
  });
/** Ports that were given are written down, for the test files beside this one: free is not yet unused. */
const GIVEN = join(tmpdir(), 'mypi-test-ports');
const HOUR = 3_600_000;
function mine(port: number): boolean {
  const file = join(GIVEN, String(port));
  mkdirSync(GIVEN, { recursive: true });
  try {
    closeSync(openSync(file, 'wx'));
    return true;
  } catch {
    // Given long ago, by a test that is over.
    if (Date.now() - statSync(file).mtimeMs < HOUR) return false;
    utimesSync(file, new Date(), new Date());
    return true;
  }
}
/** A port to start a server on whose address must be known before. Never the same one twice. */
export async function freePort(): Promise<number> {
  for (;;) {
    const port = PORTS.from + ((first + tried++) % (PORTS.to - PORTS.from));
    if (mine(port) && (await isFree(port))) return port;
    if (tried > PORTS.to - PORTS.from) throw new Error('No port is free.');
  }
}
export async function cloudServer(
  dir: string,
  options: Partial<Parameters<typeof startServer>[0]> = {},
) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const server = await startServer({
    dir: join(dir, 'server'),
    port,
    name: 'MyPi Cloud',
    mode: 'cloud',
    url: base,
    keepAlive: TEST_KEEP_ALIVE,
    ...options,
  });
  return { ...server, base, code: (uses = 1) => createCode(server.ctx.db, { uses }) };
}
export type Cloud = Awaited<ReturnType<typeof cloudServer>>;
export interface Person {
  name: string;
  email: string;
  cookie: string;
  token: string;
  id: string;
}
const cookieOf = (res: Response) =>
  (res.headers.getSetCookie?.() ?? [])
    .map((c) => c.split(';')[0]!)
    .filter((c) => c.startsWith('mypi_s='))
    .at(-1) ?? '';
/** Sign a computer in the way `mypi login` does: the browser approves, the terminal gets a token. */
export async function signInComputer(base: string, cookie: string, label = 'a laptop') {
  const { verifier, challenge } = pkce();
  const res = await postForm(
    `${base}/cli`,
    { cb: 'http://127.0.0.1:9/callback', state: 's1', challenge, label, action: 'approve' },
    cookie,
  );
  if (res.status !== 303) throw new Error(`computer sign-in failed: ${res.status}`);
  const code = new URL(res.headers.get('location')!).searchParams.get('code');
  const exchanged = await fetch(`${base}/v1/auth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-mypi-api': '2' },
    body: JSON.stringify({ grant: 'code', code, verifier }),
  });
  const body = (await exchanged.json()) as { token: string; user: { id: string } };
  return { token: body.token, id: body.user.id };
}
/**
 * Press "Continue with GitHub" as a browser does: GitHub's address, and the cookie and the state of the
 * trip. `fields` is what the button's form holds (`next`, `code`, `invite`, `new`).
 */
export async function pressGitHub(
  base: string,
  fields: Record<string, string> = {},
  cookie = '',
  headers: Record<string, string> = {},
): Promise<{ res: Response; to: URL | null; state: string; flow: string }> {
  const res = await postForm(`${base}/auth/github`, fields, cookie, headers);
  const at = res.headers.get('location') ?? '';
  const to = at.startsWith('https://github.com/') ? new URL(at) : null;
  const flow = res.headers
    .getSetCookie()
    .find((c) => c.startsWith('mypi_flow='))
    ?.split(';')[0];
  return { res, to, state: to?.searchParams.get('state') ?? '', flow: flow ?? '' };
}
/** Create an account with a fresh beta code, with no computer signed in yet. */
export async function newAccount(server: Cloud, name: string, code?: string) {
  const email = `${name.toLowerCase()}@example.com`;
  const res = await postForm(`${server.base}/signup`, {
    name,
    email,
    password: 'correct horse battery',
    code: code ?? server.code(),
  });
  if (res.status !== 303) throw new Error(`sign-up failed: ${res.status} ${await res.text()}`);
  return { name, email, cookie: cookieOf(res) };
}
/** Create an account and make it an operator's, as `mypi-cloud users operator` does. */
export async function newOperator(server: Cloud, name: string) {
  const account = await signUp(server, name);
  server.ctx.db.prepare('UPDATE users SET operator = 1 WHERE id = ?').run(account.id);
  return account;
}
/** Let anyone sign up, as an operator does it on their page. GitHub sign-in must be set up. */
export async function openToAll(server: Cloud, operator: { cookie: string }, perDay?: number) {
  const steps = [
    await app(server.base, operator.cookie, 'POST', 'admin/who-runs', { name: 'Acme Hosting' }),
    await app(server.base, operator.cookie, 'POST', 'admin/signup', {
      who: 'open',
      ...(perDay ? { perDay } : {}),
    }),
  ];
  for (const step of steps)
    if (step.status !== 200) throw new Error(`could not open sign-up: ${step.text}`);
}
/** Create an account with a fresh beta code and sign one computer in. */
export async function signUp(server: Cloud, name: string, code?: string): Promise<Person> {
  const account = await newAccount(server, name, code);
  return {
    ...account,
    ...(await signInComputer(server.base, account.cookie, `${name}'s laptop`)),
  };
}
/** Accept an invite link with a new account (no beta code needed). */
export async function joinByInvite(server: Cloud, link: string, name: string): Promise<Person> {
  const email = `${name.toLowerCase()}@example.com`;
  const res = await postForm(link, {
    action: 'create',
    name,
    email,
    password: 'correct horse battery',
  });
  if (res.status !== 200) throw new Error(`invite failed: ${res.status} ${await res.text()}`);
  const cookie = cookieOf(res);
  return {
    name,
    email,
    cookie,
    ...(await signInComputer(server.base, cookie, `${name}'s laptop`)),
  };
}
/** Call the sync API as a signed-in computer (speaking the current API). */
export async function v1<T = unknown>(
  base: string,
  token: string,
  method: string,
  path: string,
  body?: unknown,
  /** The sync API the call speaks: 2 (0.14–0.19) unless a test says 3 (0.20). */
  api = 2,
): Promise<{ status: number; body: T }> {
  await later();
  const res = await fetch(`${base}/v1/${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'x-mypi-api': String(api),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json().catch(() => null)) as T };
}
/** Call the dashboard API as a signed-in browser. */
export async function app<T = unknown>(
  base: string,
  cookie: string,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = { origin: base, 'x-mypi-csrf': '1' },
): Promise<{ status: number; body: T; text: string }> {
  await later();
  const res = await fetch(`${base}/app/api/${path}`, {
    method,
    headers: { cookie, 'content-type': 'application/json', ...(method === 'GET' ? {} : headers) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, body: parsed as T, text };
}
let n = 0;
export const op = (project: string, fields: Record<string, unknown>) => ({
  opId: `op-${Date.now()}-${++n}-xx`,
  project,
  ...fields,
});
export const note = (text: string, extra: Record<string, unknown> = {}) => ({
  text,
  type: 'fact',
  status: 'active',
  source: 'session',
  learned: 1,
  ...extra,
});
