// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { MYPI, mypi, ROOT, testEnv, type Env } from '../helpers/cli.js';
import { tempDir } from '../helpers/tmp.js';
import { api, invite, postForm, testServer } from '../helpers/team.js';

let dir: { path: string; cleanup: () => Promise<void> };
let server: Awaited<ReturnType<typeof testServer>>;
const browser = join(ROOT, 'tests', 'helpers', 'fake-browser.mjs');
let people: Env[] = [];
const env = (name: string, extra: Record<string, string> = {}): Env => {
  const person = testEnv(join(dir.path, name), {
    MYPI_TEAM_KEYRING: 'off',
    BROWSER: browser,
    ...extra,
  });
  people.push(person);
  return person;
};
const tokenOf = (e: Env) => {
  const folder = join(e.MYPI_CONFIG_DIR, 'team');
  const file = join(folder, readdirSync(folder)[0]!);
  return { file, token: readFileSync(file, 'utf8').trim(), folder };
};
beforeEach(async () => {
  people = [];
  dir = await tempDir();
  server = await testServer(dir.path);
});
afterEach(async () => {
  // Joining starts each person's background service; stop it before the folder goes.
  for (const person of people) await mypi(person, dir.path, 'daemon', 'stop').catch(() => {});
  await server.close();
  await dir.cleanup();
});

describe('mypi team sign-in', () => {
  it('joins with an invite link in the browser, once, and keeps the token private', async () => {
    const link = invite(dir.path, server.base);
    const alice = env('alice', { FAKE_NAME: 'Alice', FAKE_EMAIL: 'alice@example.com' });
    const joined = await mypi(alice, dir.path, 'team', 'join', link);
    expect(joined).toContain('Signed in to Acme as Alice (alice@example.com).');
    expect(joined).toContain('mypi team share');
    const { file, token, folder } = tokenOf(alice);
    expect(token).toMatch(/^mpt_/);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(folder).mode & 0o777).toBe(0o700);

    const status = await mypi(alice, dir.path, 'team', 'status');
    expect(status).toContain(`Acme at ${server.base}, signed in as Alice`);

    const bob = env('bob', { FAKE_NAME: 'Bob', FAKE_EMAIL: 'bob@example.com' });
    await expect(mypi(bob, dir.path, 'team', 'join', link)).rejects.toThrow('already used');
  });

  it('signs in a second computer with a code, and signs it out again', async () => {
    const alice = env('alice', { FAKE_NAME: 'Alice', FAKE_EMAIL: 'alice@example.com' });
    await mypi(alice, dir.path, 'team', 'join', invite(dir.path, server.base));
    const laptop = env('laptop');
    // No browser on this computer: approve it with a code on another device.
    const child = spawn(MYPI, ['login', server.base, '--no-browser'], {
      env: laptop,
      cwd: dir.path,
    });
    let output = '';
    child.stdout.on('data', (d: Buffer) => (output += String(d)));
    child.stderr.on('data', (d: Buffer) => (output += String(d)));
    const done = new Promise<number>((resolve) => child.on('exit', (code) => resolve(code ?? 1)));
    while (!/[B-Z]{4}-[B-Z]{4}/.test(output)) await new Promise((r) => setTimeout(r, 100));
    const code = /([B-Z]{4}-[B-Z]{4})/.exec(output)![1]!;
    const signin = await postForm(`${server.base}/signin`, {
      email: 'alice@example.com',
      password: 'correct horse battery',
    });
    const cookie = signin.headers.get('set-cookie')!.split(';')[0]!;
    const approved = await postForm(`${server.base}/device`, { code, action: 'approve' }, cookie);
    expect(approved.status).toBe(200);
    expect(await done).toBe(0);
    expect(output).toContain('Signed in to Acme as Alice');

    const { token } = tokenOf(laptop);
    expect((await api(server.base, token, 'GET', 'me')).status).toBe(200);
    expect(await mypi(laptop, dir.path, 'team', 'logout')).toContain('Signed out of Acme');
    expect((await api(server.base, token, 'GET', 'me')).status).toBe(401);
    expect(await mypi(laptop, dir.path, 'team', 'status')).toContain('Not in a team.');
    // The first computer is still signed in.
    expect(await mypi(alice, dir.path, 'team', 'status')).toContain('signed in as Alice');
  }, 60_000);

  it('refuses plain http to a public address', async () => {
    const someone = env('someone');
    await expect(
      mypi(
        someone,
        dir.path,
        'team',
        'join',
        'http://mypi.example.com/i/mpi_abcdefghijklmnopqrstuvwxyzABCDEF',
      ),
    ).rejects.toThrow('plain http');
  });
});
