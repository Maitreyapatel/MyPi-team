// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { serverCli } from '@mypi/platform';
import { SIGN_IN_FILE } from '../../packages/platform/src/github-signin.js';
import {
  app,
  cloudServer,
  newOperator,
  openToAll,
  pressGitHub,
  signUp,
  v1,
  type Cloud,
  type Person,
} from '../helpers/cloud.js';
import { newKeys, standInGitHub, type GitHubStandIn } from '../helpers/github.js';
import { tempDir } from '../helpers/tmp.js';

// The two keys for "Sign in with GitHub", pasted on the Operator page (0.35.1). Ann runs the server.
// The secret is kept in one file that only the server's user may read, and is seen nowhere else.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let gh: GitHubStandIn;
let ann: Person;
let data: string;
let logs: string[];
/** Every answer of the server to the calls below: its headers and its text. */
let seen: string[];
const file = () => join(data, SIGN_IN_FILE);
const start = (more: Parameters<typeof cloudServer>[1] = {}) =>
  cloudServer(dir.path, { fetch: gh.fetch, ...more });
beforeEach(async () => {
  dir = await tempDir();
  data = join(dir.path, 'server');
  logs = [];
  seen = [];
  for (const stream of [process.stdout, process.stderr])
    vi.spyOn(stream, 'write').mockImplementation((text) => {
      logs.push(String(text));
      return true;
    });
  gh = standInGitHub();
  server = await start();
  ann = await newOperator(server, 'Ann');
});
afterEach(async () => {
  vi.restoreAllMocks();
  await server.close().catch(() => {});
  await dir.cleanup();
});
interface Status {
  set: boolean;
  source: string | null;
  id: string | null;
  callback: string;
  problem: string | null;
  only: number;
  checked?: boolean;
  closed?: boolean;
}
async function ask(method: string, body?: unknown, cookie = ann.cookie) {
  const res = await app<Status>(server.base, cookie, method, 'admin/github-signin', body);
  seen.push(res.text);
  return res;
}
const paste = (keys = gh.keys) => ask('POST', keys);
const audits = () =>
  server.ctx.db
    .prepare(
      "SELECT actor, action, project, target, detail FROM audit WHERE action LIKE '%signin.%'",
    )
    .all();

describe('the keys for signing in with GitHub', () => {
  it('are an operator’s to read and to set, and nobody else’s', async () => {
    const ben = await signUp(server, 'Ben');
    const chen = await signUp(server, 'Chen');
    // Ben owns a team. Chen is a person like any other. Neither runs the server.
    await v1(server.base, ben.token, 'POST', 'teams', { name: 'Acme' });
    await paste();
    const before = readFileSync(file(), 'utf8');
    const others = newKeys();
    for (const [who, status] of [
      [ben.cookie, 404],
      [chen.cookie, 404],
      ['', 401],
    ] as const)
      for (const [method, body] of [
        ['GET', undefined],
        ['POST', others],
        ['DELETE', undefined],
      ] as const) {
        const res = await ask(method, body, who);
        expect(res.status, `${method} as ${who.slice(0, 12)}`).toBe(status);
        expect(res.text).not.toContain(gh.keys.id);
      }
    // Ann's own browser, but a page of another site; and her computer's sign-in.
    for (const headers of [
      { origin: 'https://evil.example', 'x-mypi-csrf': '1' },
      { origin: server.base },
      {},
    ] as Record<string, string>[])
      for (const method of ['POST', 'DELETE'])
        expect(
          (await app(server.base, ann.cookie, method, 'admin/github-signin', others, headers))
            .status,
        ).toBe(403);
    for (const method of ['GET', 'POST', 'DELETE'])
      expect(
        (
          await v1(
            server.base,
            ann.token,
            method,
            'admin/github-signin',
            method === 'GET' ? undefined : others,
          )
        ).status,
      ).toBe(404);
    expect(readFileSync(file(), 'utf8')).toBe(before);
    expect(server.ctx.github?.id).toBe(gh.keys.id);
  });

  it('work from the moment they are pasted, and after a restart', async () => {
    expect((await ask('GET')).body).toEqual({
      set: false,
      source: null,
      id: null,
      callback: `${server.base}/auth/github/callback`,
      problem: null,
      only: 0,
    });
    const button = async () =>
      (await fetch(`${server.base}/signin`).then((res) => res.text())).includes(
        'Continue with GitHub',
      );
    expect(await button()).toBe(false);
    expect((await pressGitHub(server.base)).res.status).toBe(404);
    const set = await paste();
    expect(set.status).toBe(200);
    expect(set.body).toEqual({
      set: true,
      source: 'file',
      id: gh.keys.id,
      callback: `${server.base}/auth/github/callback`,
      problem: null,
      only: 0,
      checked: true,
    });
    // GitHub was asked whether it knows them, and for nothing else.
    expect(gh.calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'POST https://github.com/login/oauth/access_token',
    ]);
    expect(statSync(file()).mode & 0o777).toBe(0o600);
    expect(readdirSync(data).filter((name) => name.includes('.tmp'))).toEqual([]);
    expect(await button()).toBe(true);
    const octo = gh.person('octo');
    const code = server.code();
    expect((await gh.trip(server.base, octo, { code, new: '1' })).back.status).toBe(303);
    await server.close();
    server = await start();
    expect((await ask('GET')).body).toMatchObject({ set: true, source: 'file', only: 1 });
    expect((await gh.trip(server.base, octo)).back.status).toBe(303);
  });

  it('the secret is in no answer, log line, audit row, copy or export', async () => {
    const ben = await signUp(server, 'Ben');
    const team = (
      await v1<{ id: string }>(server.base, ben.token, 'POST', 'teams', { name: 'Acme' })
    ).body.id;
    await openToAll(server, ann).catch(() => {});
    // Pasted, refused, replaced, used and looked at.
    const wrong = newKeys();
    await paste(wrong);
    await ask('POST', { id: gh.keys.secret, secret: gh.keys.id });
    await ask('POST', { id: gh.keys.id, secret: `${gh.keys.secret} x` });
    await paste();
    await paste();
    await openToAll(server, ann);
    const octo = gh.person('octo');
    const trip = await gh.trip(server.base, octo, { new: '1' });
    seen.push(trip.text, inspect([...trip.back.headers]), trip.to!.href);
    gh.down = 'all';
    seen.push((await gh.trip(server.base, octo)).text);
    gh.down = '';
    for (const path of [
      'me',
      'admin/overview',
      'admin/github',
      'account/export',
      'today',
      'activity',
    ])
      seen.push((await app(server.base, ann.cookie, 'GET', path)).text);
    seen.push((await app(server.base, ben.cookie, 'GET', `teams/${team}/export`)).text);
    for (const path of ['/', '/signup', '/signin', '/privacy', '/terms', '/health', '/v1/info'])
      seen.push(await fetch(`${server.base}${path}`).then((res) => res.text()));
    await server.backup();
    const copies = join(dir.path, 'copies');
    await serverCli(['backup', '--to', copies, '--dir', data]);
    // An error or the whole context, as a log line would print it.
    logs.push(inspect(server.ctx.github, { depth: 9 }), JSON.stringify(server.ctx.github));

    const files: string[] = [];
    const walk = (at: string) => {
      for (const entry of readdirSync(at, { withFileTypes: true })) {
        const full = join(at, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (full !== file()) files.push(full);
      }
    };
    walk(dir.path);
    for (const folder of [join(data, 'backups'), copies])
      expect(files.some((name) => name.startsWith(folder) && name.endsWith('.sqlite'))).toBe(true);
    const tables = server.ctx.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => String(row.name));
    const places: Record<string, string> = {
      answers: seen.join('\n'),
      logs: logs.join('\n'),
      ...Object.fromEntries(files.map((name) => [name, readFileSync(name).toString('latin1')])),
      ...Object.fromEntries(
        tables.map((table) => [
          `table ${table}`,
          JSON.stringify(server.ctx.db.prepare(`SELECT * FROM "${table}"`).all()),
        ]),
      ),
    };
    expect(seen.length).toBeGreaterThan(20);
    for (const [place, content] of Object.entries(places))
      for (const secret of [...gh.secrets, wrong.secret])
        expect(content.includes(secret), `${place} holds a secret`).toBe(false);
    // It is where it belongs: in the one file.
    expect(readFileSync(file(), 'utf8')).toContain(gh.keys.secret);
    // The log says who did it, and nothing of the keys.
    expect(audits()).toEqual([
      ...[false, true].map((replaced) => ({
        actor: ann.id,
        action: 'github.signin.set',
        project: null,
        target: null,
        detail: JSON.stringify({ replaced }),
      })),
    ]);
  });

  it('are asked about at GitHub before they are kept', async () => {
    const refused = await paste(newKeys());
    expect(refused.status).toBe(400);
    expect(refused.text).toContain('GitHub does not know these two keys.');
    gh.callback = 'https://elsewhere.example/auth/github/callback';
    const elsewhere = await paste();
    expect(elsewhere.status).toBe(400);
    expect(elsewhere.text).toContain('The app on GitHub has another callback address.');
    expect(existsSync(file())).toBe(false);
    expect(server.ctx.github).toBeNull();
    // The secret in the wrong box is not taken, and not said back.
    const swapped = await ask('POST', { id: gh.keys.secret, secret: gh.keys.id });
    expect(swapped.status).toBe(400);
    expect(swapped.text).toContain('That is not a Client ID.');
    for (const body of [
      {},
      { id: gh.keys.id },
      { id: gh.keys.id, secret: '' },
      { id: gh.keys.id, secret: 'short' },
      { id: gh.keys.id, secret: 'has spaces in it and is long enough' },
      { id: '../../etc/passwd', secret: gh.keys.secret },
      { id: 7, secret: gh.keys.secret },
      { id: gh.keys.id, secret: 'x'.repeat(300) },
    ]) {
      server.ctx.hits.clear();
      expect((await ask('POST', body)).status, JSON.stringify(body).slice(0, 80)).toBe(400);
    }
    expect(existsSync(file())).toBe(false);
    // GitHub does not answer: they are kept, and the page says that nobody checked them.
    gh.callback = '';
    gh.down = 'all';
    expect((await paste()).body).toMatchObject({ set: true, checked: false });
    // Wrong ones never take the place of those that work.
    gh.down = '';
    expect((await paste(newKeys())).status).toBe(400);
    expect(server.ctx.github?.id).toBe(gh.keys.id);
    expect(readFileSync(file(), 'utf8')).toContain(gh.keys.secret);
  });

  it('take ten tries a minute, like the button of the GitHub App', async () => {
    // The clock stands still: a minute that turns over in the middle would start the count again.
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    const tries = [];
    for (let i = 0; i < 12; i++) tries.push((await paste(newKeys())).status);
    clock.mockRestore();
    expect(tries).toEqual([...Array<number>(10).fill(400), 429, 429]);
  });

  it('removing them turns open sign-up back to codes, and says so', async () => {
    await paste();
    await openToAll(server, ann);
    const octo = gh.person('octo');
    expect((await gh.trip(server.base, octo, { new: '1' })).back.status).toBe(303);
    // The page says how many people have no other way in, before Ann removes them.
    expect((await ask('GET')).body.only).toBe(1);
    const gone = await ask('DELETE');
    expect(gone.body).toMatchObject({ set: false, id: null, closed: true });
    expect(existsSync(file())).toBe(false);
    expect((await pressGitHub(server.base, { new: '1' })).res.status).toBe(404);
    const { signup } = (
      await app<{ signup: unknown }>(server.base, ann.cookie, 'GET', 'admin/overview')
    ).body;
    expect(signup).toMatchObject({ who: 'code', now: 'code', missing: ['github'] });
    expect(audits().map((row) => row.action)).toEqual([
      'github.signin.set',
      'github.signin.remove',
    ]);
    // Pasted again, sign-up stays with codes until Ann opens it.
    await paste();
    const again = await app<{ signup: unknown }>(server.base, ann.cookie, 'GET', 'admin/overview');
    expect(again.body.signup).toMatchObject({ who: 'code', now: 'code', missing: [] });
    // With sign-up on codes already, there is nothing to close.
    expect((await ask('DELETE')).body.closed).toBe(false);
  });

  it('the server’s own settings win, and are not changed from the page', async () => {
    await paste();
    await server.close();
    const env = standInGitHub();
    gh = env;
    server = await start({ github: env.keys, fetch: env.fetch });
    expect((await ask('GET')).body).toMatchObject({ set: true, source: 'env', id: env.keys.id });
    for (const res of [await ask('POST', newKeys()), await ask('DELETE')]) {
      expect(res.status).toBe(409);
      expect(res.text).toContain('The keys come from the server’s settings file, which wins.');
    }
    expect(existsSync(file())).toBe(true);
    const { to } = await pressGitHub(server.base);
    expect(to!.searchParams.get('client_id')).toBe(env.keys.id);
    // One of the two is no pair: the file counts.
    await server.close();
    server = await start({ github: { id: env.keys.id, secret: '' }, fetch: env.fetch });
    expect((await ask('GET')).body).toMatchObject({ set: true, source: 'file' });
  });

  it('a file that is damaged, or that others can read, leaves sign-in off and the server up', async () => {
    await paste();
    await openToAll(server, ann);
    const good = readFileSync(file(), 'utf8');
    const problems: [() => void, RegExp][] = [
      [() => writeFileSync(file(), good.slice(0, 40)), /is damaged\. Paste the two keys again\./],
      [() => writeFileSync(file(), '{}'), /is damaged/],
      [() => writeFileSync(file(), 'null'), /is damaged/],
      [() => writeFileSync(file(), JSON.stringify({ v: 1, id: 7, secret: 'x' })), /is damaged/],
      [() => (writeFileSync(file(), good), chmodSync(file(), 0o644)), /other users|600/i],
    ];
    for (const [spoil, words] of problems) {
      await server.close();
      spoil();
      server = await start();
      const { body, text } = await ask('GET');
      expect(body).toMatchObject({ set: false, id: null });
      expect(body.problem, text).toMatch(words);
      expect(text).not.toContain(gh.keys.secret.slice(0, 12));
      // Open rests on GitHub, so codes are needed meanwhile. Nothing was changed for later.
      const page = await fetch(`${server.base}/`).then((res) => res.text());
      expect(page).toContain('For now you need a code');
      chmodSync(file(), 0o600);
    }
    expect(logs.join('')).not.toContain(gh.keys.secret.slice(0, 12));
    // Pasted again, all is as it was.
    expect((await paste()).status).toBe(200);
    expect(await fetch(`${server.base}/`).then((res) => res.text())).toContain(
      'Continue with GitHub',
    );
  });

  it('does not write where it cannot, and says that nothing was changed', async () => {
    await paste();
    // A folder stands where the file is written: the new keys cannot take its place.
    const others = standInGitHub();
    const known = gh.keys;
    gh.keys = others.keys;
    const { rmSync } = await import('node:fs');
    rmSync(file());
    mkdirSync(join(file(), 'in-the-way'), { recursive: true });
    const failed = await paste(others.keys);
    expect(failed.status).toBe(503);
    expect(failed.text).toContain('Nothing was changed.');
    expect(server.ctx.github?.id).toBe(known.id);
    expect(readdirSync(data).filter((name) => name.includes('.tmp'))).toEqual([]);
  });
});
