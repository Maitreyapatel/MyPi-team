// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { request } from 'node:http';
import { join } from 'node:path';
import { createInvite, issueToken, limited, openDb, startServer, type Ctx } from '@mypi/platform';
import type { PushResult } from '@mypi/protocol';
import { tempDir } from '../helpers/tmp.js';
import { api, invite, joinWithAccount, postForm } from '../helpers/team.js';

let dir: { path: string; cleanup: () => Promise<void> };
let server: Awaited<ReturnType<typeof startServer>>;
let base: string;
const start = async (options: Partial<Parameters<typeof startServer>[0]> = {}) => {
  server = await startServer({ dir: join(dir.path, 'server'), port: 0, name: 'Acme', ...options });
  base = `http://127.0.0.1:${server.port}`;
};
const person = (name: string) =>
  joinWithAccount(invite(dir.path, base), { name, email: `${name.toLowerCase()}@example.com` });
beforeEach(async () => {
  dir = await tempDir();
});
afterEach(async () => {
  await server.close().catch(() => {});
  await dir.cleanup();
});

describe('server safety', () => {
  it('takes the caller’s address from the proxy, not from what the caller claims', async () => {
    await start({ trustProxy: true });
    const call = (headers: Record<string, string>) =>
      fetch(`${base}/v1/auth/device`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify({ label: 'laptop' }),
      }).then((r) => r.json() as Promise<{ userCode: string }>);
    const ipOf = (code: string) =>
      (server.ctx.db.prepare('SELECT ip FROM devices WHERE code = ?').get(code) as { ip: string })
        .ip;
    const forwarded = await call({ 'x-forwarded-for': '1.2.3.4, 10.9.8.7' });
    expect(ipOf(forwarded.userCode)).toBe('10.9.8.7');
    await server.close();
    await start({ ipHeader: 'CF-Connecting-IP' });
    const named = await call({ 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '6.6.6.6' });
    expect(ipOf(named.userCode)).toBe('203.0.113.9');
  });

  it('wrong passwords lock out the address that sent them, not the account', async () => {
    await start({ trustProxy: true });
    await person('Dan');
    const signIn = (password: string, from: string) =>
      fetch(`${base}/signin`, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          origin: base,
          'x-forwarded-for': from,
        },
        body: new URLSearchParams({ email: 'dan@example.com', password }).toString(),
      });
    for (let i = 0; i < 5; i++)
      expect((await signIn('wrong password', '198.51.100.1')).status).toBe(401);
    const locked = await signIn('correct horse battery', '198.51.100.1');
    expect(await locked.text()).toContain('Too many wrong tries');
    // Dan, at home, still gets in.
    expect((await signIn('correct horse battery', '198.51.100.77')).status).toBe(303);
  });

  it('fifty wrong tries say nothing of who has an account', async () => {
    await start({ trustProxy: true });
    await person('Dan');
    let at = 0;
    const signIn = async (email: string, password = 'wrong password') => {
      server.ctx.hits.clear();
      const res = await fetch(`${base}/signin`, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          origin: base,
          // Each from a network of its own: none of them is locked out by itself.
          'x-forwarded-for': `203.0.${Math.floor(++at / 250)}.${at % 250}`,
        },
        body: new URLSearchParams({ email, password }).toString(),
      });
      const text = res.status === 303 ? 'in' : await res.text();
      return /Too many wrong tries|Wrong email or password|^in$/.exec(text)?.[0];
    };
    const said = { 'dan@example.com': [] as unknown[], 'nobody@example.com': [] as unknown[] };
    for (const email of Object.keys(said) as (keyof typeof said)[])
      for (let i = 0; i < 52; i++) said[email].push(await signIn(email));
    expect(said['dan@example.com']).toEqual(said['nobody@example.com']);
    expect(said['dan@example.com'].slice(49)).toEqual([
      'Wrong email or password',
      'Too many wrong tries',
      'Too many wrong tries',
    ]);
    // It ends for both, and Dan gets in again.
    server.ctx.db.exec('UPDATE users SET locked_until = 0');
    for (const tried of server.ctx.tries.values()) tried.until = 0;
    expect(await signIn('dan@example.com', 'correct horse battery')).toBe('in');
    expect(await signIn('nobody@example.com')).toBe('Wrong email or password');
  }, 60_000);

  it('a new password signs every browser and computer out', async () => {
    await start();
    const dan = await person('Dan');
    expect((await api(base, dan.token, 'GET', 'me')).status).toBe(200);
    const db = openDb(join(dir.path, 'server'));
    const user = (db.prepare('SELECT id FROM users').get() as { id: string }).id;
    const reset = createInvite(db, { kind: 'reset', user, by: null, days: 1 });
    db.close();
    const res = await postForm(`${base}/i/${reset.token}`, { password: 'a brand new password' });
    expect(res.status).toBe(200);
    expect((await api(base, dan.token, 'GET', 'me')).status).toBe(401);
    expect(
      (await fetch(`${base}/`, { headers: { cookie: dan.cookie } }).then((r) => r.text())).includes(
        'Signed in as',
      ),
    ).toBe(false);
  });

  it('a sign-in that is taken away while its call is on its way writes nothing (0.35)', async () => {
    await start();
    const dan = await person('Dan');
    const db = openDb(join(dir.path, 'server'));
    const user = (db.prepare('SELECT id FROM users').get() as { id: string }).id;
    const names = () =>
      (db.prepare('SELECT name FROM projects').all() as { name: string }[]).length;
    const before = names();
    for (const [path, kind, headers, body] of [
      [
        '/v1/projects',
        'device',
        (token: string) => ({ authorization: `Bearer ${token}`, 'x-mypi-api': '3' }),
        { name: 'late', remote: 'github.com/acme/late' },
      ],
      [
        '/app/api/account/name',
        'web',
        (token: string) => ({ cookie: `mypi_s=${token}`, origin: base, 'x-mypi-csrf': '1' }),
        { name: 'Someone else' },
      ],
    ] as const) {
      const { id, token } = issueToken(db, user, kind, 'stolen');
      const text = JSON.stringify(body);
      const status = await new Promise<number>((resolve, reject) => {
        const req = request(
          `${base}${path}`,
          {
            method: 'POST',
            headers: {
              ...headers(token),
              'content-type': 'application/json',
              'content-length': Buffer.byteLength(text),
            },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode!);
          },
        );
        req.on('error', reject);
        // The beginning is there, so the caller is known. Then the sign-in goes, then the rest comes.
        req.write(text.slice(0, 5));
        setTimeout(() => {
          db.prepare('DELETE FROM tokens WHERE id = ?').run(id);
          req.end(text.slice(5));
        }, 200);
      });
      expect(status, path).toBe(401);
    }
    expect(names()).toBe(before);
    expect(
      (await api<{ user: { name: string } }>(base, dan.token, 'GET', 'me')).body.user.name,
    ).toBe('Dan');
    db.close();
  });

  it('the live channel closes when its sign-in is revoked', async () => {
    await start();
    const dan = await person('Dan');
    const stream = await fetch(`${base}/v1/events`, {
      headers: { authorization: `Bearer ${dan.token}` },
    });
    const reader = stream.body!.getReader();
    await reader.read(); // the hello comment
    await api(base, dan.token, 'POST', 'auth/revoke', {});
    const ended = await Promise.race([
      (async () => {
        for (;;) if ((await reader.read()).done) return true;
      })(),
      new Promise<boolean>((r) => setTimeout(() => r(false), 3000)),
    ]);
    expect(ended).toBe(true);
  });

  it('a repeated change is answered from memory only for the person who sent it', async () => {
    await start();
    const ann = await person('Ann');
    const project = (
      await api<{ id: string }>(base, ann.token, 'POST', 'projects', {
        name: 'api',
        remote: 'github.com/acme/api',
      })
    ).body.id;
    const op = {
      opId: 'same-op-id-1234',
      kind: 'note',
      uid: 'n1',
      project,
      patch: { text: 'Only for the team.', type: 'fact', status: 'active', source: 'session' },
    };
    const push = (token: string) =>
      api<{ results: PushResult[] }>(base, token, 'POST', 'push', { ops: [op] });
    const first = (await push(ann.token)).body.results[0]!;
    expect(first.record?.data.text).toBe('Only for the team.');
    expect((await push(ann.token)).body.results[0]).toEqual(first);
    // Someone outside the project who sends the same op id learns nothing.
    const eve = await person('Eve');
    const stolen = (await push(eve.token)).body.results[0]!;
    expect(stolen.ok).toBe(false);
    expect(JSON.stringify(stolen)).not.toContain('Only for the team.');
  });

  it('over https it sends HSTS; the rate limiter refuses a flood without resetting anyone', async () => {
    await start({ url: 'https://mypi.example.com' });
    expect((await fetch(`${base}/health`)).headers.get('strict-transport-security')).toContain(
      'max-age=',
    );
    await server.close();
    await start();
    expect((await fetch(`${base}/health`)).headers.get('strict-transport-security')).toBeNull();
    // One caller near their limit, then a flood of new callers in the same minute. The limiter
    // counts by the clock's minute, so the clock stays at the start of one: a real one could turn
    // over mid-flood and start every count again.
    vi.useFakeTimers({ now: new Date('2026-01-01T00:00:05Z'), toFake: ['Date'] });
    try {
      const ctx = { hits: new Map() } as unknown as Ctx;
      for (let i = 0; i < 5; i++) limited(ctx, 'steady', 5);
      expect(limited(ctx, 'steady', 5)).toBe(true);
      for (let i = 0; i < 25_000; i++) limited(ctx, `flood-${i}`, 5);
      expect(limited(ctx, 'steady', 5)).toBe(true);
      expect(limited(ctx, 'one-more-new-caller', 5)).toBe(true);
      expect(ctx.hits.size).toBeLessThanOrEqual(20_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('many sign-ins at once all finish: password hashing waits its turn', async () => {
    await start();
    await person('Dan');
    const tries = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        fetch(`${base}/signin`, {
          method: 'POST',
          redirect: 'manual',
          headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base },
          body: new URLSearchParams({
            email: i === 0 ? 'dan@example.com' : `nobody${i}@example.com`,
            password: 'correct horse battery',
          }).toString(),
        }).then((r) => r.status),
      ),
    );
    expect(tries[0]).toBe(303);
    expect(tries.slice(1).every((status) => status === 401)).toBe(true);
  });

  it('tells a client that is too old to update, in words', async () => {
    await start({ oldestApi: 2 });
    const old = await fetch(`${base}/v1/me`, { headers: { 'x-mypi-api': '1' } });
    expect(old.status).toBe(426);
    expect(((await old.json()) as { error: { message: string } }).error.message).toContain(
      'newer MyPi',
    );
    const info = await fetch(`${base}/v1/info`, { headers: { 'x-mypi-api': '1' } });
    expect(await info.json()).toMatchObject({ api: 3, oldestApi: 2, mode: 'team' });
    // A client that speaks the current API gets the usual answer (here: not signed in).
    expect((await fetch(`${base}/v1/me`, { headers: { 'x-mypi-api': '2' } })).status).toBe(401);
  });
});
