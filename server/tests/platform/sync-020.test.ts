// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { serverCli } from '@mypi/platform';
import type { MeResponse, PullResponse, PushResult } from '@mypi/protocol';
import {
  app,
  cloudServer,
  joinByInvite,
  note,
  op,
  signUp,
  v1,
  type Cloud,
  type Person,
} from '../helpers/cloud.js';
import { tempDir } from '../helpers/tmp.js';

// 0.20 on the server: your own `me:` project (notes about you, kept notes, session summaries) is
// yours alone and reaches 0.20 clients only; projects without a git remote; team handbooks.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
let bob: Person;
let team: { id: string; slug: string };
let me: string;
const ROOT = `gitroot:${'a'.repeat(40)}`;
const push = async (who: Person, ops: Record<string, unknown>[], api = 3) =>
  (await v1<{ results: PushResult[] }>(server.base, who.token, 'POST', 'push', { ops }, api)).body
    .results;
const pull = async (who: Person, api = 3) =>
  (await v1<PullResponse>(server.base, who.token, 'GET', 'pull?since=', undefined, api)).body;
const create = async (who: Person, body: Record<string, unknown>, api = 3) =>
  v1<{ id: string; remote: string }>(server.base, who.token, 'POST', 'projects', body, api);
beforeAll(async () => {
  dir = await tempDir();
  server = await cloudServer(dir.path);
  ann = await signUp(server, 'Ann');
  team = (
    await v1<typeof team>(server.base, ann.token, 'POST', 'teams', { name: 'Acme Robotics' }, 3)
  ).body;
  const link = (
    await v1<{ link: string }>(server.base, ann.token, 'POST', `teams/${team.id}/invites`, {})
  ).body.link;
  bob = await joinByInvite(server, link, 'Bob');
  const mine = (await v1<MeResponse>(server.base, ann.token, 'GET', 'me', undefined, 3)).body;
  me = mine.projects.find((p) => p?.remote === 'me:')!.id;
}, 60_000);
afterAll(async () => {
  await server.close();
  await dir.cleanup();
});

describe('your own project', () => {
  it('exists for 0.20 clients only, and holds notes about you and summaries', async () => {
    const old = (await v1<MeResponse>(server.base, ann.token, 'GET', 'me', undefined, 2)).body;
    expect(old.projects.map((p) => p?.remote)).not.toContain('me:');
    const results = await push(ann, [
      op(me, { kind: 'note', uid: 'p1', patch: note('Prefers short answers', { scope: '' }) }),
      op(me, {
        kind: 'summary',
        uid: 'e1',
        patch: {
          summary: 'Planned my salary review',
          decisions: [],
          openThreads: [],
          session: 's1',
          source: 'extract',
          scope: '',
        },
      }),
    ]);
    expect(results.map((r) => r.ok)).toEqual([true, true]);
    // An older computer of Ann's never receives them.
    const two = await pull(ann, 2);
    expect(two.records.some((r) => r.project === me || r.kind === 'summary')).toBe(false);
    expect((await pull(ann)).records.filter((r) => r.project === me)).toHaveLength(2);
  });

  it('refuses summaries and scoped notes anywhere else, and anyone else', async () => {
    const shared = (
      await create(ann, { name: 'robot', remote: 'github.com/acme/robot', team: team.id })
    ).body.id;
    const [summary, scoped] = await push(ann, [
      op(shared, {
        kind: 'summary',
        uid: 'e2',
        patch: {
          summary: 'x',
          decisions: [],
          openThreads: [],
          session: 's',
          source: 'extract',
          scope: '',
        },
      }),
      op(shared, { kind: 'note', uid: 'p2', patch: note('About Ann', { scope: '' }) }),
    ]);
    expect(summary).toMatchObject({ ok: false, error: expect.stringContaining('own project') });
    expect(scoped).toMatchObject({ ok: false, error: expect.stringContaining('scope') });
    // Bob, Ann's teammate, can't read, pull or write her own project.
    expect((await v1(server.base, bob.token, 'GET', `projects/${me}`, undefined, 3)).status).toBe(
      404,
    );
    expect((await app(server.base, bob.cookie, 'GET', `projects/${me}`)).status).toBe(404);
    const theirs = await pull(bob);
    expect(JSON.stringify(theirs)).not.toContain('Prefers short');
    expect(JSON.stringify(theirs)).not.toContain('salary');
    const [write] = await push(bob, [
      op(me, { kind: 'note', uid: 'p3', patch: note('hi', { scope: '' }) }),
    ]);
    expect(write!.ok).toBe(false);
    // It can't be shared, moved or deleted by hand.
    expect((await v1(server.base, ann.token, 'POST', `projects/${me}/invites`, {}, 3)).status).toBe(
      409,
    );
    expect(
      (await v1(server.base, ann.token, 'POST', `projects/${me}/move`, { team: team.id }, 3))
        .status,
    ).toBe(409);
    expect(
      (await v1(server.base, ann.token, 'DELETE', `projects/${me}`, undefined, 3)).status,
    ).toBe(409);
  });
});

describe('project keys', () => {
  it('takes first commits, folders, home and unsorted where they belong', async () => {
    expect((await create(ann, { name: 'tool', remote: ROOT })).status).toBe(200);
    expect((await create(ann, { name: 'site', remote: `folder:${'b'.repeat(26)}` })).status).toBe(
      200,
    );
    expect((await create(ann, { name: 'home', remote: 'home:' })).status).toBe(200);
    // Home and unsorted stay private; `me:` and handbooks are made by the server.
    expect((await create(ann, { name: 'home', remote: 'home:', team: team.id })).status).toBe(409);
    expect((await create(ann, { name: 'x', remote: 'me:' })).status).toBe(400);
    expect((await create(ann, { name: 'x', remote: `handbook:${team.id}` })).status).toBe(400);
    expect((await create(ann, { name: 'x', remote: 'not a key' })).status).toBe(400);
  });

  it('a project that got a git remote changes its key, once', async () => {
    const id = (await create(ann, { name: 'later', remote: `gitroot:${'c'.repeat(40)}` })).body.id;
    const changed = await v1<{ remote: string }>(
      server.base,
      ann.token,
      'POST',
      `projects/${id}/key`,
      { key: 'github.com/ann/later' },
      3,
    );
    expect(changed).toMatchObject({ status: 200, body: { remote: 'github.com/ann/later' } });
    const again = await create(ann, { name: 'other', remote: `gitroot:${'d'.repeat(40)}` });
    const clash = await v1(
      server.base,
      ann.token,
      'POST',
      `projects/${again.body.id}/key`,
      { key: 'github.com/ann/later' },
      3,
    );
    expect(clash.status).toBe(409);
  });
});

describe('moving a project to a team', () => {
  it('is refused when it changed since, from an older MyPi, and for private keys', async () => {
    const id = (await create(ann, { name: 'diary', remote: 'github.com/ann/diary' })).body.id;
    await push(ann, [
      op(id, { kind: 'note', uid: 'd1', patch: note('The diary builds with make') }),
    ]);
    const move = (body: Record<string, unknown>, api = 3) =>
      v1(server.base, ann.token, 'POST', `projects/${id}/move`, { team: team.id, ...body }, api);
    expect((await move({ seen: 0 })).status).toBe(409);
    expect((await move({}, 2)).status).toBe(409);
    const top = Math.max(
      ...(await pull(ann)).records.filter((r) => r.project === id).map((r) => r.seq),
    );
    expect((await move({ seen: top })).status).toBe(200);
    const home = (await create(ann, { name: 'home', remote: 'home:' })).body.id;
    expect(
      (await v1(server.base, ann.token, 'POST', `projects/${home}/move`, { team: team.id }, 3))
        .status,
    ).toBe(409);
  });
});

describe('moving a private project into a team', () => {
  const TEXTS = { m1: 'The notes app builds with vite', m2: 'I prefer tabs in this repo' };
  const made = async (name: string) => {
    const id = (await create(ann, { name, remote: `github.com/ann/${name}` })).body.id;
    await push(ann, [
      op(id, { kind: 'note', uid: 'm1', patch: note(TEXTS.m1) }),
      op(id, { kind: 'note', uid: 'm2', patch: note(TEXTS.m2) }),
    ]);
    return id;
  };
  const live = (project: string) =>
    (
      server.ctx.db
        .prepare(
          "SELECT uid, data FROM records WHERE project = ? AND kind = 'note' AND deleted = 0",
        )
        .all(project) as { uid: string; data: string }[]
    ).map((r) => [r.uid, (JSON.parse(r.data) as { text: string }).text]);

  it('keeps notes that read as about you to your own project, in the same step', async () => {
    const id = await made('notes');
    const moved = await v1(
      server.base,
      ann.token,
      'POST',
      `projects/${id}/move`,
      { team: team.id },
      3,
    );
    expect(moved.status).toBe(200);
    expect(live(id)).toEqual([['m1', TEXTS.m1]]);
    expect(live(me)).toContainEqual(['m2.me', TEXTS.m2]);
    // Bob, now in the project with the team, never got it.
    expect(JSON.stringify(await pull(bob))).not.toContain('I prefer tabs');
  });

  it('is not done from a browser: the answer is the command for a computer', async () => {
    const id = await made('stays');
    const where = () => server.ctx.db.prepare('SELECT * FROM projects WHERE id = ?').get(id);
    const before = where();
    const { slug } = server.ctx.db.prepare('SELECT slug FROM teams WHERE id = ?').get(team.id) as {
      slug: string;
    };
    const move = (who: Person, body: unknown, project = id) =>
      app(server.base, who.cookie, 'POST', `projects/${project}/move`, body);
    for (const name of [team.id, slug])
      expect(await move(ann, { team: name })).toMatchObject({
        status: 409,
        body: {
          error: {
            message: `You may keep some of this project’s notes to yourself, and only your computers know which. In the project’s folder on one of them, run \`mypi team share --team ${slug}\`.`,
          },
        },
      });
    expect(where()).toEqual(before);
    expect(live(id)).toHaveLength(2);
    expect((await pull(bob)).records.filter((r) => r.project === id)).toEqual([]);
    // Who may not ask learns nothing new.
    expect((await move(bob, { team: team.id })).status).toBe(404);
    expect((await move(ann, { team: 'no-such-team' })).status).toBe(404);
    expect((await move(ann, { team: team.id }, me)).body).toMatchObject({
      error: { message: 'This project stays in your private workspace.' },
    });
  });
});

describe('the team handbook', () => {
  it('everyone in an open team reads it; in an invite-only team, those in a project', async () => {
    const book = (
      await v1<{ id: string; remote: string }>(
        server.base,
        bob.token,
        'POST',
        `teams/${team.id}/handbook`,
        {},
        3,
      )
    ).body;
    expect(book.remote).toBe(`handbook:${team.id}`);
    // Older clients can't make one, and never see one.
    expect(
      (await v1(server.base, bob.token, 'POST', `teams/${team.id}/handbook`, {}, 2)).status,
    ).toBe(409);
    expect((await pull(bob, 2)).projects.map((p) => p?.remote)).not.toContain(book.remote);
    const [added] = await push(bob, [
      op(book.id, { kind: 'note', uid: 'h1', patch: note('We squash-merge') }),
    ]);
    expect(added!.ok).toBe(true);
    expect((await pull(ann)).records.some((r) => r.data.text === 'We squash-merge')).toBe(true);
    // Ann owns the team: she removes Bob's note. Bob can't remove hers.
    await push(ann, [op(book.id, { kind: 'note', uid: 'h2', patch: note('Deploy on Tuesdays') })]);
    const [bobs] = await push(bob, [op(book.id, { kind: 'note', uid: 'h2', deleted: true })]);
    expect(bobs!.ok).toBe(false);
    const [anns] = await push(ann, [op(book.id, { kind: 'note', uid: 'h1', deleted: true })]);
    expect(anns!.ok).toBe(true);
    // Not by invite, never deleted by hand.
    expect(
      (await v1(server.base, ann.token, 'POST', `projects/${book.id}/invites`, {}, 3)).status,
    ).toBe(409);
    expect(
      (await v1(server.base, ann.token, 'DELETE', `projects/${book.id}`, undefined, 3)).status,
    ).toBe(409);
    // A guest invited to one project of the team reads it too: it is recalled in that project.
    const one = (
      await create(ann, { name: 'guests', remote: 'github.com/acme/guests', team: team.id })
    ).body.id;
    const guestLink = (
      await v1<{ link: string }>(server.base, ann.token, 'POST', `projects/${one}/invites`, {})
    ).body.link;
    const carol = await joinByInvite(server, guestLink, 'Carol');
    const carols = await pull(carol);
    expect(carols.projects.map((p) => p?.remote)).toContain(book.remote);
    const [guestNote] = await push(carol, [
      op(book.id, { kind: 'note', uid: 'h3', patch: note('Carol adds one too') }),
    ]);
    expect(guestNote!.ok).toBe(true);
    // An invite-only team: Bob is in no project of it, so he does not read the handbook.
    server.ctx.db.prepare('UPDATE teams SET open = 0 WHERE id = ?').run(team.id);
    server.ctx.db
      .prepare(
        'DELETE FROM members WHERE user = ? AND project IN (SELECT id FROM projects WHERE team = ?)',
      )
      .run(bob.id, team.id);
    expect((await pull(bob)).projects.map((p) => p?.remote)).not.toContain(book.remote);
    expect(
      (await v1(server.base, bob.token, 'GET', `projects/${book.id}`, undefined, 3)).status,
    ).toBe(404);
  });
});

describe('deleting an account', () => {
  it('takes its private workspace with it, notes about the person included', async () => {
    const dave = await signUp(server, 'Dave');
    const mine = (await v1<MeResponse>(server.base, dave.token, 'GET', 'me', undefined, 3)).body;
    const own = mine.projects.find((p) => p?.remote === 'me:')!.id;
    await push(dave, [
      op(own, { kind: 'note', uid: 'dv1', patch: note('Dave prefers mornings', { scope: '' }) }),
    ]);
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      await serverCli(['users', 'delete', dave.email, '--dir', join(dir.path, 'server'), '--yes'], {
        program: 'mypi-cloud',
      });
    } finally {
      write.mockRestore();
    }
    const n = (sql: string, ...args: string[]) =>
      Number((server.ctx.db.prepare(sql).get(...args) as { n: number }).n);
    expect(n("SELECT count(*) AS n FROM records WHERE data LIKE '%Dave prefers%'")).toBe(0);
    expect(n('SELECT count(*) AS n FROM projects WHERE id = ?', own)).toBe(0);
  });
});
