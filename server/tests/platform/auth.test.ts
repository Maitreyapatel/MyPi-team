// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from '../helpers/tmp.js';
import { api, invite, joinWithAccount, pkce, postForm, testServer } from '../helpers/team.js';

let dir: { path: string; cleanup: () => Promise<void> };
let server: Awaited<ReturnType<typeof testServer>>;
beforeEach(async () => {
  dir = await tempDir();
  server = await testServer(dir.path);
});
afterEach(async () => {
  await server.close();
  await dir.cleanup();
});

describe('team server sign-in', () => {
  it('turns an invite link into an account, a session and a device token, once', async () => {
    const link = invite(dir.path, server.base);
    const page = await fetch(link);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('Join Acme as its owner');
    expect(page.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(html).not.toContain('<script');
    // With no-referrer, browsers send Origin: null on form posts and every sign-up would fail.
    expect(page.headers.get('referrer-policy')).toBe('same-origin');

    const alice = await joinWithAccount(link, { name: 'Alice', email: 'alice@example.com' });
    expect(alice.token).toMatch(/^mpt_/);
    const me = await api<{ user: { name: string; admin: boolean } }>(
      server.base,
      alice.token,
      'GET',
      'me',
    );
    expect(me.body.user).toMatchObject({ name: 'Alice', admin: true });

    // The link works once.
    const again = await fetch(link);
    expect(again.status).toBe(410);
    expect(await again.text()).toContain('already used');

    // Passwords are stored with scrypt; tokens and invites only as hashes.
    const row = server.ctx.db.prepare('SELECT password FROM users').get() as { password: string };
    expect(row.password).toMatch(/^scrypt\$/);
    const tokens = server.ctx.db.prepare('SELECT hash FROM tokens').all() as { hash: string }[];
    expect(tokens.every((t) => !t.hash.startsWith('mpt_'))).toBe(true);
  });

  it('refuses forms from other sites and callbacks that are not on this computer', async () => {
    const link = invite(dir.path, server.base);
    const cross = await fetch(link, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        origin: 'https://evil.example',
      },
      body: 'action=create&name=X&email=x%40example.com&password=0123456789',
    });
    expect(cross.status).toBe(403);
    const { challenge } = pkce();
    const res = await postForm(link, {
      action: 'create',
      name: 'Bob',
      email: 'bob@example.com',
      password: 'correct horse battery',
      cb: 'https://evil.example/steal',
      state: 'x',
      challenge,
    });
    expect(res.status).toBe(200); // joined, but no code goes to another site
    expect(res.headers.get('location')).toBeNull();
    expect(await res.text()).toContain('mypi team login');
  });

  it('rejects a wrong PKCE verifier and an expired invite', async () => {
    const link = invite(dir.path, server.base);
    const { challenge } = pkce();
    const res = await postForm(link, {
      action: 'create',
      name: 'Carol',
      email: 'carol@example.com',
      password: 'correct horse battery',
      cb: 'http://127.0.0.1:9/cb',
      state: 's',
      challenge,
    });
    const code = new URL(res.headers.get('location')!).searchParams.get('code');
    const wrong = await fetch(`${server.base}/v1/auth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ grant: 'code', code, verifier: pkce().verifier }),
    });
    expect(wrong.status).toBe(400);

    const old = invite(dir.path, server.base);
    server.ctx.db.prepare('UPDATE invites SET expires = 1 WHERE used IS NULL').run();
    expect((await fetch(old)).status).toBe(410);
  });

  it('locks an account after five wrong passwords', async () => {
    await joinWithAccount(invite(dir.path, server.base), { name: 'Dan', email: 'dan@example.com' });
    for (let i = 0; i < 5; i++) {
      const res = await postForm(`${server.base}/signin`, {
        email: 'dan@example.com',
        password: 'wrong password',
      });
      expect(res.status).toBe(401);
    }
    const res = await postForm(`${server.base}/signin`, {
      email: 'dan@example.com',
      password: 'correct horse battery',
    });
    expect(await res.text()).toContain('Too many wrong tries');
  });

  it('signs in another computer with a device code after approval in the browser', async () => {
    const alice = await joinWithAccount(invite(dir.path, server.base), {
      name: 'Alice',
      email: 'alice@example.com',
    });
    const start = await fetch(`${server.base}/v1/auth/device`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'build box' }),
    });
    const device = (await start.json()) as {
      deviceCode: string;
      userCode: string;
      verificationUriComplete: string;
    };
    expect(device.userCode).toMatch(/^[B-Z]{4}-[B-Z]{4}$/);
    const poll = () =>
      fetch(`${server.base}/v1/auth/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ grant: 'device', deviceCode: device.deviceCode }),
      }).then((r) => r.json() as Promise<{ error?: string; token?: string }>);
    expect((await poll()).error).toBe('authorization_pending');
    expect((await poll()).error).toBe('slow_down');

    // Without a browser session the page asks to sign in first.
    const anon = await fetch(device.verificationUriComplete, { redirect: 'manual' });
    expect(anon.status).toBe(303);
    const approvePage = await fetch(device.verificationUriComplete, {
      headers: { cookie: alice.cookie },
    });
    const html = await approvePage.text();
    expect(html).toContain('build box');
    expect(html).toContain('127.0.0.1');
    const approved = await postForm(
      `${server.base}/device`,
      { code: device.userCode, action: 'approve' },
      alice.cookie,
    );
    expect(await approved.text()).toContain('is signed in');
    server.ctx.db.prepare('UPDATE devices SET polled = 0').run();
    const done = await poll();
    expect(done.token).toMatch(/^mpt_/);
    const me = await api<{ user: { email: string } }>(server.base, done.token!, 'GET', 'me');
    expect(me.body.user.email).toBe('alice@example.com');

    // Signing out everywhere cuts every token.
    await api(server.base, done.token!, 'POST', 'auth/revoke', { all: true });
    expect((await api(server.base, alice.token, 'GET', 'me')).status).toBe(401);
  });

  it('keeps daily backups', async () => {
    const path = await server.backup();
    expect(path && existsSync(path)).toBe(true);
    const files = readdirSync(join(dir.path, 'server', 'backups'));
    expect(files[0]).toMatch(/^server-\d{4}-\d{2}-\d{2}\.sqlite$/);
    expect(statSync(path as string).mode & 0o777).toBe(0o600);
  });
});
