// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { runScenario, SCENARIOS, type PullResponse, type PushResult } from '@mypi/protocol';
import {
  app,
  cloudServer,
  joinByInvite,
  note,
  op,
  signInComputer,
  signUp,
  v1,
  type Cloud,
  type Person,
} from '../helpers/cloud.js';
import { tempDir } from '../helpers/tmp.js';
import { postForm } from '../helpers/team.js';

let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
beforeEach(async () => {
  dir = await tempDir();
  server = await cloudServer(dir.path);
});
afterEach(async () => {
  await server.close().catch(() => {});
  await dir.cleanup();
});
const project = async (who: Person, name: string, team?: string) =>
  (
    await v1<{ id: string; personal: boolean; team: string }>(
      server.base,
      who.token,
      'POST',
      'projects',
      { name, remote: `github.com/acme/${name}`, ...(team ? { team } : {}) },
    )
  ).body;
const push = async (who: Person, ops: Record<string, unknown>[]) =>
  (await v1<{ results: PushResult[] }>(server.base, who.token, 'POST', 'push', { ops })).body
    .results;
const pull = async (who: Person) =>
  (await v1<PullResponse>(server.base, who.token, 'GET', 'pull?since=')).body;

describe('MyPi Cloud: accounts', () => {
  it('sign-up needs a beta code, which works once, and gives a private workspace', async () => {
    const info = await fetch(`${server.base}/v1/info`).then((r) => r.json());
    expect(info).toMatchObject({ mode: 'cloud', personal: true, api: 3, oldestApi: 2 });
    const form = { name: 'Ann', email: 'ann@example.com', password: 'correct horse battery' };
    const none = await postForm(`${server.base}/signup`, { ...form, code: 'MYPI-NOPE-NOPE' });
    expect(none.status).toBe(400);
    expect(await none.text()).toContain('That code is not valid, or it was already used.');
    const code = server.code();
    const ann = await signUp(server, 'Ann', code);
    const again = await postForm(`${server.base}/signup`, {
      ...form,
      email: 'eve@example.com',
      code,
    });
    expect(again.status).toBe(400);
    const me = await v1<{ teams: { name: string; personal: boolean; role: string }[] }>(
      server.base,
      ann.token,
      'GET',
      'me',
    );
    expect(me.body.teams).toMatchObject([{ name: 'Private', personal: true, role: 'owner' }]);
    // A team people create is open: its members see its projects.
    const team = await v1<{ open: boolean }>(server.base, ann.token, 'POST', 'teams', {
      name: 'Acme',
    });
    expect(team.body.open).toBe(true);
  });

  it('answers a client that is too old in words, and never grants a computer on a GET', async () => {
    const ann = await signUp(server, 'Ann');
    const old = await fetch(`${server.base}/v1/me`, {
      headers: { authorization: `Bearer ${ann.token}`, 'x-mypi-api': '1' },
    });
    expect(old.status).toBe(426);
    const query = new URLSearchParams({
      cb: 'http://127.0.0.1:9/callback',
      state: 's',
      challenge: randomBytes(32).toString('base64url'),
      label: 'x',
      action: 'approve',
    });
    const get = await fetch(`${server.base}/cli?${query}`, {
      headers: { cookie: ann.cookie },
      redirect: 'manual',
    });
    expect(get.status).toBe(200);
    expect(await get.text()).toContain('Sign in this computer?');
    // Not signed in: sent to sign in first, and back afterwards.
    const anon = await fetch(`${server.base}/cli?${query}`, { redirect: 'manual' });
    expect(anon.headers.get('location')).toContain('/signin?next=%2Fcli%3F');
    // Only a loopback address can receive the code.
    query.set('cb', 'https://evil.example/callback');
    const evil = await postForm(`${server.base}/cli`, Object.fromEntries(query), ann.cookie);
    expect(evil.status).toBe(400);
  });
});

describe('MyPi Cloud: workspaces', () => {
  it('a new project is private: nothing waits for an OK, and nobody can be invited', async () => {
    const ann = await signUp(server, 'Ann');
    const mine = await project(ann, 'api');
    expect(mine.personal).toBe(true);
    const scenario = SCENARIOS.find((s) => s.personal)!;
    const problems = await runScenario(scenario, {
      id: () => ann.id,
      push: async (_who, change) =>
        (await push(ann, [op(mine.id, change as unknown as Record<string, unknown>)]))[0]!,
    });
    expect(problems).toEqual([]);
    const invite = await v1(server.base, ann.token, 'POST', `projects/${mine.id}/invites`, {});
    expect(invite.status).toBe(409);
    // Asking again for the same repository gives the same project.
    expect((await project(ann, 'api')).id).toBe(mine.id);
  });

  it('a team: invite by link, everyone sees its projects, and a private project can move in', async () => {
    const ann = await signUp(server, 'Ann');
    const team = (
      await v1<{ id: string; slug: string }>(server.base, ann.token, 'POST', 'teams', {
        name: 'Acme Robotics',
      })
    ).body;
    expect(team.slug).toBe('acme-robotics');
    const link = (
      await v1<{ link: string }>(server.base, ann.token, 'POST', `teams/${team.id}/invites`, {})
    ).body.link;
    const bob = await joinByInvite(server, link, 'Bob');
    const shared = await project(ann, 'robot', team.slug);
    expect(shared.personal).toBe(false);
    await push(ann, [
      op(shared.id, { kind: 'note', uid: 'n1', patch: note('Calibrate before each run') }),
    ]);
    expect((await pull(bob)).records.map((r) => r.data.text)).toEqual([
      'Calibrate before each run',
    ]);
    // A project made after Bob joined, and one made before: he has both.
    const earlier = await project(ann, 'firmware', team.id);
    const bobs = await v1<{ projects: { name: string; role: string }[] }>(
      server.base,
      bob.token,
      'GET',
      'me',
    );
    expect(bobs.body.projects.map((p) => p.name).sort()).toEqual(['firmware', 'robot']);
    expect(earlier.team).toBe(team.id);

    // Ann's private project, with a web note that did not need an OK there.
    const mine = await project(ann, 'notes');
    await push(ann, [
      op(mine.id, {
        kind: 'note',
        uid: 'w1',
        patch: note('The vendor docs moved', { source: 'web' }),
      }),
      op(mine.id, { kind: 'note', uid: 's1', patch: note('Use the staging key store') }),
    ]);
    expect((await pull(bob)).records.some((r) => r.uid === 'w1')).toBe(false);
    const moved = await v1<{ personal: boolean }>(
      server.base,
      ann.token,
      'POST',
      `projects/${mine.id}/move`,
      { team: team.slug },
    );
    expect(moved.body.personal).toBe(false);
    const after = (await pull(bob)).records.filter((r) => r.project === mine.id);
    expect(after.find((r) => r.uid === 'w1')!.data.held).toBe(true);
    expect(after.find((r) => r.uid === 's1')!.data.held).toBeUndefined();
    // Now a teammate can OK it.
    const ok = await push(bob, [op(mine.id, { kind: 'note', uid: 'w1', patch: { held: false } })]);
    expect(ok[0]!.record?.data.held).toBe(false);

    // Leaving the team takes its projects away.
    await v1(server.base, bob.token, 'DELETE', `teams/${team.id}/members/me`);
    expect(
      (await v1<{ projects: unknown[] }>(server.base, bob.token, 'GET', 'me')).body.projects,
    ).toEqual([]);
    expect((await pull(bob)).records).toEqual([]);
  });

  it('switching a repository off deletes its copy here', async () => {
    const ann = await signUp(server, 'Ann');
    const mine = await project(ann, 'api');
    await push(ann, [
      op(mine.id, { kind: 'note', uid: 'n1', patch: note('Gone with the project') }),
    ]);
    expect((await v1(server.base, ann.token, 'DELETE', `projects/${mine.id}`)).status).toBe(200);
    const left = server.ctx.db.prepare('SELECT COUNT(*) AS n FROM records').get();
    expect(left).toEqual({ n: 0 });
    expect(server.ctx.db.prepare('SELECT COUNT(*) AS n FROM notes_fts').get()).toEqual({ n: 0 });
  });
});

describe('MyPi Cloud: the dashboard API', () => {
  it('needs a browser session and the dashboard’s own header; a computer’s token is not enough', async () => {
    const ann = await signUp(server, 'Ann');
    expect((await app(server.base, ann.cookie, 'GET', 'me')).status).toBe(200);
    expect((await app(server.base, `mypi_s=${ann.token}`, 'GET', 'me')).status).toBe(401);
    expect((await app(server.base, '', 'GET', 'me')).status).toBe(401);
    // And a browser session cannot use the sync API.
    const session = ann.cookie.split('=')[1]!;
    expect((await v1(server.base, session, 'GET', 'me')).status).toBe(401);
    const forged = await app(
      server.base,
      ann.cookie,
      'POST',
      'teams',
      { name: 'Forged' },
      {
        origin: 'https://evil.example',
        'x-mypi-csrf': '1',
      },
    );
    expect(forged.status).toBe(403);
    const bare = await app(
      server.base,
      ann.cookie,
      'POST',
      'teams',
      { name: 'Bare' },
      { origin: server.base },
    );
    expect(bare.status).toBe(403);
    expect((await app(server.base, ann.cookie, 'POST', 'teams', { name: 'Real' })).status).toBe(
      200,
    );
  });

  it('shows notes with authors and votes; changes go through the sync rules and reach clients', async () => {
    const ann = await signUp(server, 'Ann');
    const team = (
      await app<{ id: string }>(server.base, ann.cookie, 'POST', 'teams', { name: 'Acme' })
    ).body;
    const link = (
      await app<{ link: string }>(server.base, ann.cookie, 'POST', `teams/${team.id}/invites`, {})
    ).body.link;
    const bob = await joinByInvite(server, link, 'Bob');
    const shared = await project(ann, 'api', team.id);
    await push(ann, [
      op(shared.id, { kind: 'note', uid: 'n1', patch: note('Deploys go out on Tuesdays') }),
      op(shared.id, {
        kind: 'note',
        uid: 'n2',
        patch: note('Batch 64 is fastest', { source: 'research' }),
      }),
    ]);
    type Notes = {
      notes: {
        uid: string;
        text: string;
        held: boolean;
        mine: boolean;
        votes: number;
        status: string;
        author: { name: string };
      }[];
    };
    const list = (await app<Notes>(server.base, bob.cookie, 'GET', `projects/${shared.id}/notes`))
      .body.notes;
    expect(list.map((n) => [n.uid, n.author.name, n.mine, n.held]).sort()).toEqual([
      ['n1', 'Ann', false, false],
      ['n2', 'Ann', false, true],
    ]);
    // Bob OKs the held note, votes, and corrects Ann's text: her note is replaced, not edited.
    const act = (uid: string, body: unknown) =>
      app<{ note: { uid: string; text: string }; replaced?: string }>(
        server.base,
        bob.cookie,
        'POST',
        `projects/${shared.id}/notes/${uid}`,
        body,
      );
    expect((await act('n2', { action: 'ok' })).status).toBe(200);
    await app(server.base, bob.cookie, 'POST', `projects/${shared.id}/notes/n1/vote`, { value: 1 });
    const edit = await act('n1', { action: 'edit', text: 'Deploys go out on Wednesdays' });
    expect(edit.body.replaced).toBe('n1');
    const records = (await pull(ann)).records;
    expect(records.find((r) => r.uid === 'n2')!.data.held).toBe(false);
    expect(records.find((r) => r.uid === 'n1')!.data).toMatchObject({
      status: 'superseded',
      text: 'Deploys go out on Tuesdays',
    });
    expect(records.find((r) => r.uid === edit.body.note.uid)!.data.text).toBe(
      'Deploys go out on Wednesdays',
    );
    // Restoring the replaced note makes it stand on its own again.
    const restored = await act('n1', { action: 'restore' });
    expect(restored.status).toBe(200);
    const back = (await pull(ann)).records.find((r) => r.uid === 'n1')!.data;
    expect(back).toMatchObject({ status: 'active', supersededBy: null });
    // The author cannot OK their own research note from the browser either.
    await push(ann, [
      op(shared.id, {
        kind: 'note',
        uid: 'n3',
        patch: note('Cache hits doubled', { source: 'web' }),
      }),
    ]);
    const self = await app(server.base, ann.cookie, 'POST', `projects/${shared.id}/notes/n3`, {
      action: 'ok',
    });
    expect(self.status).toBe(400);
    expect(self.text).toContain('teammate has to OK');
    // Search finds words, and a quote in the query is only a character.
    const found = await app<Notes>(
      server.base,
      ann.cookie,
      'GET',
      'search?q=' + encodeURIComponent('wednesdays" deploy'),
    );
    expect(found.body.notes.map((n) => n.text)).toEqual(['Deploys go out on Wednesdays']);
    // A secret typed in the browser is refused like one from a client.
    const secret = await app(server.base, bob.cookie, 'POST', `projects/${shared.id}/notes`, {
      text: 'token = sk-ant-abcdefgh12345678',
    });
    expect(secret.status).toBe(400);
  });

  it('export gives a workspace as data; deleting an account removes the private workspace', async () => {
    const ann = await signUp(server, 'Ann');
    const mine = await project(ann, 'api');
    await push(ann, [op(mine.id, { kind: 'note', uid: 'n1', patch: note('Keep this one') })]);
    const teams = (await app<{ teams: { id: string }[] }>(server.base, ann.cookie, 'GET', 'me'))
      .body.teams;
    const exported = await app<{ projects: { records: { data: { text: string } }[] }[] }>(
      server.base,
      ann.cookie,
      'GET',
      `teams/${teams[0]!.id}/export`,
    );
    expect(exported.body.projects[0]!.records[0]!.data.text).toBe('Keep this one');
    expect(
      (await app(server.base, ann.cookie, 'POST', 'account/delete', { confirm: 'nope' })).status,
    ).toBe(400);
    expect(
      (await app(server.base, ann.cookie, 'POST', 'account/delete', { confirm: 'ANN@example.com' }))
        .status,
    ).toBe(200);
    expect((await v1(server.base, ann.token, 'GET', 'me')).status).toBe(401);
    const db = server.ctx.db;
    expect(db.prepare('SELECT COUNT(*) AS n FROM records').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM teams').get()).toEqual({ n: 0 });
    expect(JSON.stringify(db.prepare('SELECT * FROM users').all())).not.toContain(
      'ann@example.com',
    );
  });

  it('changes a password: the old one stops working and other browsers are signed out', async () => {
    const ann = await signUp(server, 'Ann');
    const signIn = (password: string) =>
      postForm(`${server.base}/signin`, { email: 'ann@example.com', password });
    const other = (await signIn('correct horse battery')).headers.getSetCookie()[0]!.split(';')[0]!;
    const change = (body: unknown) =>
      app(server.base, ann.cookie, 'POST', 'account/password', body);
    expect((await change({ current: 'wrong', next: 'a brand new password' })).status).toBe(400);
    expect((await change({ current: 'correct horse battery', next: 'short' })).status).toBe(400);
    const done = await change({ current: 'correct horse battery', next: 'a brand new password' });
    expect(done.status).toBe(200);
    // This browser stays signed in, the other one is out, and the computer keeps syncing.
    expect((await app(server.base, ann.cookie, 'GET', 'me')).status).toBe(200);
    expect((await app(server.base, other, 'GET', 'me')).status).toBe(401);
    expect((await v1(server.base, ann.token, 'GET', 'me')).status).toBe(200);
    expect((await signIn('correct horse battery')).status).toBe(401);
    expect((await signIn('a brand new password')).status).toBe(303);
    // A new name shows up for the person; an empty or very long one is refused.
    const rename = (name: string) => app(server.base, ann.cookie, 'POST', 'account/name', { name });
    expect((await rename('  ')).status).toBe(400);
    expect((await rename('x'.repeat(61))).status).toBe(400);
    expect((await rename('Ann Lee')).status).toBe(200);
    const me = await app<{ user: { name: string } }>(server.base, ann.cookie, 'GET', 'me');
    expect(me.body.user.name).toBe('Ann Lee');
  });

  it('refuses a name with characters nobody can see, at sign-up, by invite and at a change', async () => {
    const NO = 'Your name holds a character people cannot see. Type it again.';
    const ann = await signUp(server, 'Ann');
    const team = (
      await v1<{ id: string }>(server.base, ann.token, 'POST', 'teams', { name: 'Acme' })
    ).body;
    const { link } = (
      await v1<{ link: string }>(server.base, ann.token, 'POST', `teams/${team.id}/invites`, {})
    ).body;
    const code = server.code();
    for (const name of ['Bob \u202egpj.exe', 'Bo\u200bb', 'Bob\u0007', '\u2066Bob']) {
      const fields = { name, email: 'bob@example.com', password: 'correct horse battery' };
      const signup = await postForm(`${server.base}/signup`, { ...fields, code });
      expect(signup.status).toBe(400);
      expect(await signup.text()).toContain(NO);
      const joined = await postForm(link, { ...fields, action: 'create' });
      expect(joined.status).toBe(400);
      expect(await joined.text()).toContain(NO);
      const renamed = await app(server.base, ann.cookie, 'POST', 'account/name', { name });
      expect(renamed.status).toBe(400);
      expect(renamed.text).toContain(NO);
    }
    expect(server.ctx.db.prepare('SELECT name FROM users').all()).toEqual([{ name: 'Ann' }]);
    // Other writing and accents are names. The code and the invite are still good.
    const chen = await postForm(`${server.base}/signup`, {
      name: 'Chén 陈 O’Neil',
      email: 'chen@example.com',
      password: 'correct horse battery',
      code,
    });
    expect(chen.status).toBe(303);
    await joinByInvite(server, link, 'Bob');
  });

  it('tells the dashboard where the installer is, and refuses an address a shell would read', async () => {
    const plain = await signUp(server, 'Ann');
    type Me = { server: { install: string | null } };
    expect((await app<Me>(server.base, plain.cookie, 'GET', 'me')).body.server.install).toBeNull();
    const other = await tempDir();
    const second = await cloudServer(other.path, {
      installUrl: 'https://cloud.example.com/install.sh',
    });
    try {
      const bob = await signUp(second, 'Bob');
      expect((await app<Me>(second.base, bob.cookie, 'GET', 'me')).body.server.install).toBe(
        'https://cloud.example.com/install.sh',
      );
    } finally {
      await second.close();
      await other.cleanup();
    }
    for (const installUrl of [
      'http://cloud.example.com/install.sh',
      'https://cloud.example.com/install.sh; rm -rf ~',
      'https://cloud.example.com/$(id)',
      'https://cloud.example.com/install.sh?next=1',
    ]) {
      const bad = await tempDir();
      await expect(cloudServer(bad.path, { installUrl })).rejects.toThrow(
        'cannot be the install address',
      );
      await bad.cleanup();
    }
  });

  it('the operator page is invisible to everyone else', async () => {
    const ann = await signUp(server, 'Ann');
    expect((await app(server.base, ann.cookie, 'GET', 'admin/overview')).status).toBe(404);
    server.ctx.db.prepare('UPDATE users SET operator = 1 WHERE id = ?').run(ann.id);
    const overview = await app<{ accounts: number }>(
      server.base,
      ann.cookie,
      'GET',
      'admin/overview',
    );
    expect(overview.body.accounts).toBe(1);
    const made = await app<{ code: string }>(server.base, ann.cookie, 'POST', 'admin/codes', {
      uses: 2,
    });
    expect(made.body.code).toMatch(/^MYPI-[A-Z]{4}-[A-Z]{4}$/);
    await signUp(server, 'Bob', made.body.code);
    await signInComputer(server.base, ann.cookie);
  });
});
