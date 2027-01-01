// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { existsSync, mkdirSync, readdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDb, serverCli, startServer } from '@mypi/platform';
import { PAGES, pageFor, pagesFor, readOwn } from '../../apps/dashboard/src/docs-pages.js';
import { cloudStart } from '../../apps/dashboard/src/today/start.js';
import { forgetOldCopies } from '../../packages/platform/src/lib.js';
import { ORG } from '../../packages/platform/src/db.js';
import { projectsFor, teamById } from '../../packages/platform/src/teams.js';
import { createInvite } from '../../packages/platform/src/auth.js';
import { api, joinWithAccount, postForm } from '../helpers/team.js';
import { freePort, note, op } from '../helpers/cloud.js';
import { tempDir } from '../helpers/tmp.js';
import { SERVER_PROGRAM } from '../helpers/server-program.js';

// A server of one's own, as someone meets it who has only its README. A tester shared a project, read that it was with
// the team now, and nobody saw it: projects there were for whoever was invited to each (0.35.5).
const PASSWORD = 'correct horse battery';
let dir: { path: string; cleanup: () => Promise<void> };
let server: Awaited<ReturnType<typeof startServer>>;
let base: string;
const start = async (who?: 'team' | 'invited') => {
  server = await startServer({ dir: join(dir.path, 'own'), port: 0, name: 'Acme' });
  base = `http://127.0.0.1:${server.port}`;
  // `mypi-team start` decides this before the first start. Here the server has made its team already.
  if (who)
    server.ctx.db
      .prepare('UPDATE teams SET open = ? WHERE id = ?')
      .run(who === 'team' ? 1 : 0, ORG);
};
const enter = (name: string, admin = false) =>
  joinWithAccount(`${base}/i/${createInvite(server.ctx.db, { admin, by: null }).token}`, {
    name,
    email: `${name.toLowerCase()}@example.com`,
  });
type Who = Awaited<ReturnType<typeof enter>>;
const share = async (who: Who, name: string) =>
  (
    await api<{ id: string }>(base, who.token, 'POST', 'projects', {
      name,
      remote: `github.com/acme/${name}`,
    })
  ).body.id;
const sees = async (who: Who) =>
  (
    await api<{ projects: { name: string; remote: string }[] }>(base, who.token, 'GET', 'me')
  ).body.projects
    .filter((p) => !p.remote.startsWith('handbook:'))
    .map((p) => p.name)
    .sort();
beforeEach(async () => {
  dir = await tempDir();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await server?.close().catch(() => {});
  await dir.cleanup();
});

describe('a project shared on a server of one’s own', () => {
  it('is there for everyone in the team, also for who joins later', async () => {
    await start('team');
    const ann = await enter('Ann', true);
    const ben = await enter('Ben');
    await share(ben, 'shop');
    expect(await sees(ann)).toEqual(['shop']);
    expect(await sees(await enter('Carl'))).toEqual(['shop']);
  });

  it('has no link of its own there: whoever comes by one would see every project', async () => {
    await start('team');
    await enter('Ann', true);
    const ben = await enter('Ben');
    const shop = await share(ben, 'shop');
    const refused = await api<{ error: { message: string } }>(
      base,
      ben.token,
      'POST',
      `projects/${shop}/invites`,
      {},
    );
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toBe(
      'Everyone in Acme sees this project already. An owner or an admin invites more people: `mypi team invite --team org`.',
    );
    // And Ben, a member, invites nobody into the team.
    expect((await api(base, ben.token, 'POST', `teams/${ORG}/invites`, {})).status).toBe(403);
  });

  it('is for whoever was invited to it, where the server was started so', async () => {
    await start('invited');
    const ann = await enter('Ann', true);
    const ben = await enter('Ben');
    const shop = await share(ben, 'shop');
    expect(await sees(ann)).toEqual([]);
    expect((await api(base, ben.token, 'POST', `projects/${shop}/invites`, {})).status).toBe(200);
  });
});

describe('the pages of a server of one’s own', () => {
  const read = async (path: string, cookie = '') =>
    (await fetch(`${base}${path}`, { headers: { cookie, accept: 'text/html' } })).text();
  const plain = (html: string) =>
    html
      .replace(/<style>[\s\S]*?<\/style>/g, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ');

  it('take someone new from the link to a computer that is signed in', async () => {
    await start('team');
    const { token } = createInvite(server.ctx.db, { admin: true, by: null });
    const invited = plain(await read(`/i/${token}`));
    expect(invited).not.toMatch(/private workspace|MyPi Cloud/);
    expect(invited).toContain('so do notes about you and session summaries');
    const done = plain(
      await (
        await postForm(`${base}/i/${token}`, {
          action: 'create',
          name: 'Ann',
          email: 'ann@example.com',
          password: PASSWORD,
        })
      ).text(),
    );
    // The app first: nothing had told the tester to install it. Then this server's own command.
    expect(done).toContain('curl -fsSL https://mypi.orqira.dev/install.sh | sh');
    expect(done).toContain(`mypi team login ${base}`);
    expect(done).not.toContain('mypi login');
  });

  it('ask about the command that was typed, before a computer is signed in', async () => {
    await start('team');
    const ann = await enter('Ann', true);
    const ask = new URLSearchParams({
      cb: 'http://127.0.0.1:4999/callback',
      state: 's',
      challenge: 'c'.repeat(43),
      label: 'a laptop',
    });
    expect(await read(`/cli?${ask}`, ann.cookie)).toContain('<code>mypi team login</code>');
  });

  it('tell the dashboard where the app is, and that computers are not used from here', async () => {
    await start('team');
    const ann = await enter('Ann', true);
    const me = (await (
      await fetch(`${base}/app/api/me`, { headers: { cookie: ann.cookie } })
    ).json()) as { server: Record<string, unknown> };
    expect(me.server).toMatchObject({
      mode: 'team',
      install: 'https://mypi.orqira.dev/install.sh',
      remote: false,
    });
  });

  it('show an owner the links made at the server too, and cancel them', async () => {
    await start('team');
    const ann = await enter('Ann', true);
    const made = createInvite(server.ctx.db, { admin: false, by: null });
    createInvite(server.ctx.db, { kind: 'reset', user: 'u_nobody', by: null });
    const team = async () =>
      (
        (await (
          await fetch(`${base}/app/api/teams/${ORG}`, { headers: { cookie: ann.cookie } })
        ).json()) as { invites: { id: string; by: string | null }[] }
      ).invites;
    expect(await team()).toEqual([expect.objectContaining({ id: made.id, by: null })]);
    const cancelled = await fetch(`${base}/app/api/teams/${ORG}/invites/${made.id}`, {
      method: 'DELETE',
      headers: { cookie: ann.cookie, origin: base, 'x-mypi-csrf': '1' },
    });
    expect(cancelled.status).toBe(200);
    expect(await team()).toEqual([]);
    expect(plain(await read(`/i/${made.token}`))).toContain('This invite link was cancelled.');
    // Which open link makes an admin has to be seen: it looked like any other.
    createInvite(server.ctx.db, { admin: true, by: null });
    expect(await team()).toEqual([expect.objectContaining({ role: 'admin' })]);
  });

  it('count the notes that are new in the team’s projects', async () => {
    await start('team');
    const ann = await enter('Ann', true);
    const ben = await enter('Ben');
    const shop = await share(ben, 'shop');
    const push = await api<{ results: { error?: unknown }[] }>(base, ben.token, 'POST', 'push', {
      ops: [op(shop, { kind: 'note', uid: 'n1', patch: note('Staging runs on port 4310') })],
    });
    expect(push.body.results).toHaveLength(1);
    expect(push.body.results[0]).not.toHaveProperty('error');
    const today = (await (
      await fetch(`${base}/app/api/today`, { headers: { cookie: ann.cookie } })
    ).json()) as { since: { memory: { added: number } } };
    expect(today.since.memory.added).toBe(1);
  });

  it('lead from an invite to the first guide of this server', async () => {
    const assets = join(dir.path, 'assets');
    mkdirSync(assets, { recursive: true });
    writeFileSync(join(assets, 'docs.html'), '<html><head></head></html>');
    server = await startServer({ dir: join(dir.path, 'own'), port: 0, name: 'Acme', assets });
    base = `http://127.0.0.1:${server.port}`;
    const html = await read(`/i/${createInvite(server.ctx.db, { admin: true, by: null }).token}`);
    const about = /<nav aria-label="About MyPi">(.*?)<\/nav>/.exec(html)![1];
    expect(about).toBe('<a href="/docs/welcome">Guides</a>');
  });
});

describe('the guides on a server of one’s own', () => {
  const own = { name: 'Acme & Söhne "A"', url: 'https://mypi.acme.example', install: null };

  it('say whose server it is, and never begin at MyPi Cloud', async () => {
    const assets = join(dir.path, 'assets');
    mkdirSync(assets, { recursive: true });
    writeFileSync(join(assets, 'docs.html'), '<!doctype html><html><head></head></html>');
    const mark = async (options: Partial<Parameters<typeof startServer>[0]>) => {
      const one = await startServer({ dir: join(dir.path, 'docs'), port: 0, assets, ...options });
      const html = await (await fetch(`http://127.0.0.1:${one.port}/docs/get-started`)).text();
      await one.close();
      return /name="mypi-own-server" content="([^"]*)"/.exec(html)?.[1];
    };
    const written = await mark({ mode: 'team', name: own.name, url: own.url });
    expect(
      readOwn(
        written!
          .replace(/&quot;/g, '"')
          .replace(/&lt;/g, '<')
          .replace(/&amp;/g, '&'),
      ),
    ).toEqual({ ...own, install: 'https://mypi.orqira.dev/install.sh' });
    await rm(join(dir.path, 'docs'), { recursive: true });
    expect(await mark({ mode: 'cloud', url: 'https://cloud.example' })).toBeUndefined();
  });

  it('begin with a page of their own, and leave out the one about MyPi Cloud', () => {
    const first = pagesFor(own)[0]!;
    expect(first.id).toBe('welcome');
    expect(first.text).toContain('`mypi team login https://mypi.acme.example`');
    expect(first.text).toContain('[privacy page](https://mypi.acme.example/privacy)');
    expect(first.text).not.toMatch(/Start on|create your account, install MyPi|cloud\.orqira/);
    expect(pagesFor(own).map((p) => p.id)).not.toContain('cloud');
    expect(pagesFor(null)).toBe(PAGES);
    // A link in another guide still finds it: the page then says that it is not about this server.
    expect(pageFor('/docs/cloud', own)?.id).toBe('cloud');
    expect(pageFor('/docs', own)?.text).toBe(first.text);
    // No guide of such a server sends anyone to MyPi Cloud, or gives a command that is refused here.
    for (const page of pagesFor(own)) {
      expect(page.text, page.id).not.toMatch(/<!-- (\/?cloud|own: )/);
      if (['commands', 'team'].includes(page.id)) continue;
      const blocks = [...page.text.matchAll(/```sh\n([\s\S]*?)```/g)].map((m) => m[1]).join('\n');
      expect(blocks, page.id).not.toMatch(/^mypi (login|team create)\b/m);
    }
    const started = pagesFor(own).find((p) => p.id === 'get-started')!.text;
    expect(started).toContain('First, open your invite link');
    expect(started).toContain('**Your team is here already.**');
    expect(PAGES.find((p) => p.id === 'get-started')!.text).toContain(
      'First, create your account on',
    );
    expect(readOwn('nonsense')).toBeNull();
    expect(readOwn(null)).toBeNull();
  });
});

describe('Get started on Today', () => {
  const steps = (invites: boolean) =>
    cloudStart(
      {
        ...{ name: 'Acme', mode: 'team', version: '1', url: 'https://mypi.acme.example' },
        install: 'https://mypi.orqira.dev/install.sh',
      },
      { done: ['install'], hidden: false, answers: false },
      null,
      true,
      invites,
    ).steps;

  it('asks whoever may invite to bring the team, and everyone to share and be asked', () => {
    const owner = steps(true);
    expect(owner.map((step) => step.id).slice(0, 4)).toEqual([
      'install',
      'connect',
      'cloud',
      'asked',
    ]);
    expect(owner[2]).toMatchObject({ hrefLabel: 'Invite people', done: false });
    expect(steps(false).map((step) => step.id)).not.toContain('cloud');
    expect(steps(false).map((step) => step.id)).toContain('asked');
    // The app first, then this server's own command.
    expect(owner[0]!.commands!.map((c) => c.command)).toEqual([
      'curl -fsSL https://mypi.orqira.dev/install.sh | sh',
      'mypi team login https://mypi.acme.example',
    ]);
  });
});

describe('start --projects', () => {
  it('begins with the team, and keeps what an older server had', async () => {
    await start();
    const { db } = server.ctx;
    const open = () => Number(teamById(db, ORG)!.open);
    db.prepare('DELETE FROM teams WHERE id = ?').run(ORG);
    expect(projectsFor(db)).toBeNull();
    expect(open()).toBe(1);
    // A server from before 0.35.5: nothing changes unless someone says so.
    db.prepare('UPDATE teams SET open = 0 WHERE id = ?').run(ORG);
    expect(projectsFor(db)).toBeNull();
    expect(open()).toBe(0);
    expect(projectsFor(db, 'team')).toBeNull();
    expect(open()).toBe(1);
    expect(projectsFor(db, 'invited')).toBeNull();
    expect(open()).toBe(0);
  });

  it('does not open a server on which a project is hidden from someone', async () => {
    await start('invited');
    await enter('Ann', true);
    const shop = await share(await enter('Ben'), 'shop');
    const { db } = server.ctx;
    expect(projectsFor(db, 'team')).toBe(
      '1 project is here that not everyone in the team sees. Invite everyone to it first, or start without `--projects team`.',
    );
    expect(Number(teamById(db, ORG)!.open)).toBe(0);
    db.prepare(
      `INSERT INTO members(project, user, role, joined)
       SELECT ?, id, 'member', 0 FROM users WHERE email = 'ann@example.com'`,
    ).run(shop);
    expect(projectsFor(db, 'team')).toBeNull();
  });
});

describe('the first start of the program', () => {
  /** `mypi-team start`, as a person types it, until it runs or gives up. */
  const first = (...args: string[]) =>
    new Promise<string>((resolve) => {
      const child = spawn(process.execPath, [...SERVER_PROGRAM, 'start', ...args], {
        env: { ...process.env, MYPI_SERVER_PROGRAM: 'mypi-team', MYPI_SERVER_MODE: 'team' },
      });
      let out = '';
      const add = (text: Buffer) => {
        out += String(text);
        if (out.includes('/i/mpi_')) child.kill('SIGTERM');
      };
      child.stdout.on('data', add);
      child.stderr.on('data', add);
      child.once('exit', () => resolve(out));
    });
  const team = (folder: string) => {
    const db = openDb(folder);
    const row = db.prepare('SELECT name, open FROM teams').all();
    db.close();
    return row;
  };

  it('names the team as the server, and opens its projects to the team', async () => {
    const folder = join(dir.path, 'new');
    const where = async () => ['--dir', folder, '--port', String(await freePort())];
    expect(await first(...(await where()), '--name', 'Acme')).toContain('Acme is running at');
    expect(team(folder)).toEqual([{ name: 'Acme', open: 1 }]);
    // No copy yet: with nobody here it would be empty, and look like one.
    expect(existsSync(join(folder, 'backups'))).toBe(false);
    // Another name later is the team's name too. Nothing else changes by itself.
    await first(...(await where()), '--name', 'Acme Robotics');
    expect(team(folder)).toEqual([{ name: 'Acme Robotics', open: 1 }]);
    await first(...(await where()), '--projects', 'invited');
    expect(team(folder)).toEqual([{ name: 'Acme Robotics', open: 0 }]);
  }, 60_000);

  it('says in words when its port is wrong or in use (0.39.1)', async () => {
    const folder = join(dir.path, 'port');
    for (const wrong of ['abc', '70000', '0', '84.5']) {
      const out = await first('--dir', folder, '--port', wrong);
      expect(out).toContain(`The port is a whole number from 1 to 65535, not "${wrong}".`);
      expect(out).toContain('Start with --port 8420, or another number.');
    }
    const port = await freePort();
    const busy = createServer();
    await new Promise<void>((done) => busy.listen(port, '127.0.0.1', done));
    try {
      const out = await first('--dir', folder, '--port', String(port));
      expect(out).toContain(`Port ${port} is in use.`);
      expect(out).toContain('Stop what uses it, or start with --port and another number.');
      expect(out).not.toContain('EADDRINUSE');
    } finally {
      await new Promise((done) => busy.close(done));
    }
    // And on a free one it runs.
    expect(await first('--dir', folder, '--port', String(await freePort()))).toContain(
      'is running at',
    );
  }, 60_000);

  it('says so when its address would carry sign-ins in plain text', async () => {
    const at = async (url: string) =>
      first(...['--dir', join(dir.path, 'http'), '--port', String(await freePort()), '--url', url]);
    expect(await at('http://mypi.acme.example')).toContain('This address is plain http');
    expect(await at('https://mypi.acme.example')).not.toContain('plain http');
    expect(await at('http://127.0.0.1:8420')).not.toContain('plain http');
  }, 60_000);
});

describe('the program', () => {
  it('writes data that no other user of the machine can read, also in a folder that was there', async () => {
    // The guide's own steps make the folder first, and there everyone may look in.
    const own = join(dir.path, 'own');
    mkdirSync(own, { mode: 0o755 });
    const before = process.umask(0o022);
    try {
      await start();
    } finally {
      process.umask(before);
    }
    const files = readdirSync(own).filter((name) => name.startsWith('server.sqlite'));
    expect(files).toContain('server.sqlite-wal');
    for (const name of files) expect(statSync(join(own, name)).mode & 0o077, name).toBe(0);
  });

  it('makes someone an owner by that word, and says who is what', async () => {
    await start('team');
    await enter('Ann', true);
    await enter('Ben');
    const said: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((line) => (said.push(String(line)), true));
    const run = async (...args: string[]) => {
      said.length = 0;
      await serverCli([...args, '--dir', join(dir.path, 'own')], { program: 'mypi-team' });
      return said.join('');
    };
    expect(await run('users')).toMatch(/ann@example\.com\s+owner\n.*ben@example\.com\s+member\n/);
    expect(await run('users', 'owner', 'ben@example.com')).toBe('Ben is now an owner.\n');
    expect(await run('users')).toMatch(/ben@example\.com\s+owner\n/);
    expect(await run('users', 'member', 'ben@example.com')).toBe('Ben is no longer an owner.\n');
  });

  it('refuses an option it does not know, before it does anything', async () => {
    await expect(
      serverCli(['start', '--dir', join(dir.path, 'new'), '--backupto', '/mnt/disk'], {
        program: 'mypi-team',
      }),
    ).rejects.toThrow('There is no option --backupto.');
    expect(readdirSync(dir.path)).toEqual([]);
    await expect(
      serverCli(['start', '--dir', join(dir.path, 'new'), '--projects', 'all']),
    ).rejects.toThrow('--projects is "team"');
  });

  it('makes a copy by hand beside the others, and never in place of one', async () => {
    await start();
    const said: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((line) => (said.push(String(line)), true));
    const own = join(dir.path, 'own');
    const day = new Date().toISOString().slice(0, 10);
    mkdirSync(join(own, 'backups'), { recursive: true });
    writeFileSync(join(own, 'backups', `server-${day}.sqlite`), 'this morning');
    for (let i = 0; i < 2; i++) await serverCli(['backup', '--dir', own], { program: 'mypi-team' });
    const names = readdirSync(join(own, 'backups')).sort();
    expect(names).toHaveLength(3);
    expect(names.filter((name) => /^server-[\d-]+T[\d-]+Z\.sqlite$/.test(name))).toHaveLength(2);
    // They go after thirty days, like the copies from before an update: what was deleted must not stay in them.
    const old = new Date(Date.now() - 31 * 86_400_000);
    for (const name of names) utimesSync(join(own, 'backups', name), old, old);
    expect(forgetOldCopies(join(own, 'backups')).sort()).toEqual(
      names.filter((name) => name !== `server-${day}.sqlite`),
    );
  });
});
