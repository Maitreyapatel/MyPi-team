// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { createInvite, openDb, serverCli, startServer } from '@mypi/platform';
import type { MemoryItem } from '@mypi/shared';
import { cloudStart } from '../../apps/dashboard/src/today/start.js';
import type { Me, Setup } from '../../apps/dashboard/src/types.js';
import { haveClient, mypi, ROOT, testEnv, type Env } from '../helpers/cli.js';
import { app, cloudServer, freePort, signUp, type Cloud, type Person } from '../helpers/cloud.js';
import { postForm } from '../helpers/team.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

// A real MyPi client (its command line, from the checkout) against the platform in cloud mode:
// sign in, sync a repository to the private workspace, move it to a team, a teammate joins.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
let annEnv: Env;
let bobEnv: Env;
let repoA: string;
let repoB: string;
const browser = join(ROOT, 'tests', 'helpers', 'fake-browser.mjs');
const home = (name: string, extra: Record<string, string>) =>
  testEnv(join(dir.path, name), { MYPI_TEAM_KEYRING: 'off', BROWSER: browser, ...extra });
/**
 * Claude Code, signed in: a stand-in on Ann's PATH (it answers only what MyPi asks to find it), so
 * her computer has an agent to do the work. Only a computer can see that (Get started, 0.32).
 */
function fakeClaude(bin: string) {
  mkdirSync(bin, { recursive: true });
  const script = `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === '--version') console.log('9.9.9 (Claude Code)');
if (args[0] === 'auth' && args[1] === 'status')
  console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' }));
`;
  writeFileSync(join(bin, 'claude'), script, { mode: 0o755 });
  return bin;
}
const stored = () =>
  (
    server.ctx.db.prepare("SELECT data FROM records WHERE kind = 'note' AND deleted = 0").all() as {
      data: string;
    }[]
  ).map((r) => String((JSON.parse(r.data) as { text: string }).text));

describe.skipIf(!haveClient)('a real client and MyPi Cloud', () => {
  beforeAll(async () => {
    dir = await tempDir('mypi-cloud-e2e-');
    server = await cloudServer(dir.path);
    ann = await signUp(server, 'Ann');
    const agents = fakeClaude(join(dir.path, 'ann-bin'));
    annEnv = home('ann', {
      FAKE_COOKIE: ann.cookie,
      PATH: `${agents}${delimiter}${process.env.PATH ?? ''}`,
    });
    bobEnv = home('bob', { FAKE_NAME: 'Bob', FAKE_EMAIL: 'bob@example.com' });
    repoA = await gitRepo(join(dir.path, 'a', 'api'), { 'README.md': '# api\n' });
    repoB = await gitRepo(join(dir.path, 'b', 'api'), { 'README.md': '# api\n' });
    for (const repo of [repoA, repoB])
      git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');
  }, 60_000);
  afterAll(async () => {
    for (const env of [annEnv, bobEnv]) await mypi(env, repoA, 'daemon', 'stop').catch(() => {});
    await server.close();
    await dir.cleanup();
  });

  it('`mypi login` signs in after the person approves in the browser', async () => {
    const out = await mypi(annEnv, repoA, 'login', server.base);
    expect(out).toContain('Signed in to MyPi Cloud as Ann (ann@example.com).');
    // One screen says what syncs and what stays (0.20).
    expect(out).toContain('Your notes sync to your private workspace on MyPi Cloud.');
    expect(out).toContain('New projects join the first time you work in them.');
    // Then what to do next, and where the dashboard is.
    expect(out).toContain('Next:\n  1. Work in a repository with `mypi`.');
    expect(out).toContain('  2. Bring your team: `mypi team create "My team"`.');
    expect(out).toContain(`  3. The dashboard: ${server.base}/app`);
    const devices = await app<{ devices: { label: string }[] }>(
      server.base,
      ann.cookie,
      'GET',
      'devices',
    );
    // The laptop from sign-up in the test helper, and this computer.
    expect(devices.body.devices.some((d) => d.label.endsWith('(mypi)'))).toBe(true);
  }, 60_000);

  it('a repository syncs to the private workspace and shows in the dashboard API', async () => {
    await mypi(annEnv, repoA, 'settings', 'team-publish-delay', '0');
    await mypi(annEnv, repoA, 'remember', '--project', 'Run pnpm test:unit before pushing');
    await mypi(annEnv, repoA, 'remember', '--global', 'I prefer short answers');
    // A note saved in the repository is work there: it joins by itself (0.20).
    for (let i = 0; i < 100 && !stored().includes('Run pnpm test:unit before pushing'); i++)
      await new Promise((r) => setTimeout(r, 100));
    expect(await mypi(annEnv, repoA, 'cloud', 'on')).toContain('This project already syncs.');
    expect(stored()).toContain('Run pnpm test:unit before pushing');
    const me = await app<{ teams: { id: string; personal: boolean }[] }>(
      server.base,
      ann.cookie,
      'GET',
      'me',
    );
    const mine = me.body.teams.find((t) => t.personal)!;
    const detail = await app<{ projects: { name: string; notes: number }[] }>(
      server.base,
      ann.cookie,
      'GET',
      `teams/${mine.id}`,
    );
    expect(detail.body.projects).toMatchObject([{ name: 'api', notes: 1 }]);
    expect(await mypi(annEnv, repoA, 'cloud')).toContain('Here: api syncs (private to you).');
  }, 120_000);

  it('moves to a team; a teammate joins with an invite link and gets the note', async () => {
    expect(await mypi(annEnv, repoA, 'team', 'create', 'Acme Robotics')).toContain(
      'Created the team Acme Robotics.',
    );
    await mypi(annEnv, repoA, 'team', 'share', '--team', 'acme-robotics', '--yes');
    const link = (
      await app<{ link: string }>(
        server.base,
        ann.cookie,
        'POST',
        'teams/acme-robotics/invites',
        {},
      )
    ).body.link;
    const joined = await mypi(bobEnv, repoB, 'team', 'join', link);
    expect(joined).toContain('Signed in to MyPi Cloud as Bob');
    expect(joined).toContain('Projects: api (member, 2 people)');
    const notes = JSON.parse(await mypi(bobEnv, repoB, 'memory', 'list', '--json')) as MemoryItem[];
    expect(notes.map((n) => [n.text, n.authorName])).toEqual([
      ['Run pnpm test:unit before pushing', 'Ann'],
    ]);
    // Bob has a private workspace too, and Ann's private things are not in it.
    const status = await mypi(bobEnv, repoB, 'cloud');
    expect(status).toMatch(/api\s+Acme Robotics\s+github\.com\/acme\/api/);
  }, 120_000);

  it('the computer and the dashboard tick the same Get started steps', async () => {
    // Get started has three steps (0.32), and in a team one for being asked by it (0.35.1). Something only
    // the computer can see, after the team the server saw: an agent to do the work (Claude Code, signed in).
    const status = JSON.parse(await mypi(annEnv, repoA, 'status', '--json')) as {
      start: { steps: { id: string; done: boolean }[] };
    };
    const ids = ['install', 'connect', 'asked', 'research'];
    expect(status.start.steps.map((s) => s.id)).toEqual(ids);
    const here = status.start.steps.filter((s) => s.done).map((s) => s.id);
    const web = (await app<Setup>(server.base, ann.cookie, 'GET', 'setup')).body;
    // The dashboard's card, from what the server answers.
    const me = (await app<Me>(server.base, ann.cookie, 'GET', 'me')).body;
    const steps = cloudStart(me.server, web, null, true).steps;
    // One step is only the dashboard's: a team is made there (0.35.1). Someone joined Ann's.
    expect(steps.find((s) => s.id === 'cloud')).toMatchObject({ label: 'Your team', done: true });
    const card = steps.filter((s) => s.id !== 'cloud');
    expect(card.map((s) => s.id)).toEqual(ids);
    expect(card.filter((s) => s.done).map((s) => s.id)).toEqual(here);
    expect(here).toEqual(['install', 'connect']);
    // The steps until 0.31 stay in the answer, for computers that still show them.
    expect(web.done).toEqual(expect.arrayContaining(['install', 'learn', 'cloud', 'connect']));
  }, 60_000);

  it('signs out and keeps the notes on the computer', async () => {
    expect(await mypi(annEnv, repoA, 'logout')).toContain('Signed out of MyPi Cloud');
    const notes = JSON.parse(await mypi(annEnv, repoA, 'memory', 'list', '--json')) as MemoryItem[];
    expect(notes.some((n) => n.text.includes('pnpm test:unit'))).toBe(true);
  }, 60_000);

  it('the team moves to a server of its own; both computers carry on', async () => {
    // Bob also has a repository only he sees. It stays on his computer and goes nowhere.
    const tools = await gitRepo(join(dir.path, 'b', 'tools'), { 'README.md': '# tools\n' });
    git(tools, 'remote', 'add', 'origin', 'git@github.com:bob/tools.git');
    await mypi(bobEnv, tools, 'settings', 'team-publish-delay', '0');
    await mypi(bobEnv, tools, 'remember', '--project', 'The tools repo builds with make');
    for (let i = 0; i < 100 && !stored().includes('The tools repo builds with make'); i++)
      await new Promise((r) => setTimeout(r, 100));
    expect(stored()).toContain('The tools repo builds with make');
    // The operator's command, as typed.
    const out = join(dir.path, 'moved');
    const said: string[] = [];
    const write = vi.spyOn(process.stdout, 'write').mockImplementation((text) => {
      said.push(String(text));
      return true;
    });
    const data = join(dir.path, 'server');
    try {
      await expect(serverCli(['teams', 'export', '--dir', data])).rejects.toThrow(
        'Usage: mypi-cloud teams export ADDRESS --to FOLDER',
      );
      await serverCli(['teams', 'export', 'acme-robotics', '--to', out, '--dir', data]);
    } finally {
      write.mockRestore();
    }
    expect(said.join('')).toContain(
      `Exported Acme Robotics to ${out}: 2 people, 1 project and the team handbook, `,
    );
    expect(readFileSync(join(out, 'server.sqlite')).toString('latin1')).not.toContain(
      'builds with make',
    );
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const moved = await startServer({ dir: out, port, mode: 'team', url: base });
    try {
      // Each person sets a password with a link from the operator, then signs in in the browser.
      const arrive = async (email: string) => {
        const db = openDb(out);
        const user = (
          db.prepare('SELECT id FROM users WHERE email = ?').get(email) as { id: string }
        ).id;
        const link = createInvite(db, { kind: 'reset', user, by: null, days: 1 });
        db.close();
        await postForm(`${base}/i/${link.token}`, { password: 'correct horse battery' });
        const res = await postForm(`${base}/signin`, { email, password: 'correct horse battery' });
        return res.headers
          .getSetCookie()
          .map((c) => c.split(';')[0]!)
          .find((c) => c.startsWith('mypi_s='))!;
      };
      const bobHere = { ...bobEnv, FAKE_COOKIE: await arrive('bob@example.com') };
      const annHere = { ...annEnv, FAKE_COOKIE: await arrive('ann@example.com') };
      // Bob's computer was signed in to the cloud; Ann's had signed out.
      expect(await mypi(bobHere, repoB, 'logout')).toContain('Signed out of MyPi Cloud');
      const bobIn = await mypi(bobHere, repoB, 'team', 'login', base);
      expect(bobIn).toContain('Signed in to Acme Robotics as Bob (bob@example.com).');
      expect(bobIn).toContain('Projects: api (member, 2 people)');
      expect(await mypi(annHere, repoA, 'team', 'login', base)).toContain(
        'Signed in to Acme Robotics as Ann (ann@example.com).',
      );
      const list = async (env: Env, repo: string) =>
        (JSON.parse(await mypi(env, repo, 'memory', 'list', '--json')) as MemoryItem[]).map((n) => [
          n.text,
          n.authorName ?? null,
        ]);
      // Nothing doubled and nothing lost. Bob's own repository is no longer synced, its note stays.
      expect(await list(bobHere, repoB)).toEqual([['Run pnpm test:unit before pushing', 'Ann']]);
      expect(await list(bobHere, tools)).toEqual([['The tools repo builds with make', null]]);
      expect(
        (await list(annHere, repoA)).filter(([text]) => String(text).includes('pnpm test:unit')),
      ).toHaveLength(1);
      expect(await mypi(bobHere, tools, 'team', 'status')).not.toContain('tools');
      // A note Ann writes now goes to the new server, not to the cloud, and reaches Bob.
      await mypi(annHere, repoA, 'remember', '--project', 'Deploys go out on Tuesdays');
      const onNew = () =>
        (
          moved.ctx.db.prepare("SELECT data FROM records WHERE kind = 'note'").all() as {
            data: string;
          }[]
        ).some((r) => r.data.includes('Deploys go out on Tuesdays'));
      const until = async (done: () => boolean | Promise<boolean>) => {
        for (let i = 0; i < 60 && !(await done()); i++)
          await new Promise((r) => setTimeout(r, 500));
        return done();
      };
      expect(await until(onNew)).toBe(true);
      expect(
        await until(async () =>
          (await list(bobHere, repoB)).some(([text]) => text === 'Deploys go out on Tuesdays'),
        ),
      ).toBe(true);
      expect(stored()).not.toContain('Deploys go out on Tuesdays');
    } finally {
      for (const env of [annEnv, bobEnv]) await mypi(env, repoA, 'daemon', 'stop').catch(() => {});
      await moved.close();
    }
  }, 240_000);
});
