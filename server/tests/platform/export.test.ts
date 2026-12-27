// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createInvite, exportTeam, openDb, startServer } from '@mypi/platform';
import type { PullResponse, PushResult } from '@mypi/protocol';
import {
  app,
  cloudServer,
  freePort,
  joinByInvite,
  note,
  op,
  signInComputer,
  signUp,
  v1,
  type Cloud,
  type Person,
} from '../helpers/cloud.js';
import { postForm } from '../helpers/team.js';
import { tempDir } from '../helpers/tmp.js';

// A team moves from MyPi Cloud to a server of its own: `mypi-cloud teams export`. The folder it
// writes holds that team and nothing else, and the team edition opens it.
let dir: { path: string; cleanup: () => Promise<void> };
let cloud: Cloud;
let ann: Person;
let bob: Person;
let gus: Person;
let eve: Person;
let team: { id: string; slug: string };
let robot: string;
let arm: string;
let out: string;
let moved: Awaited<ReturnType<typeof startServer>> & { base: string };
const stopped: (() => Promise<unknown>)[] = [];

beforeAll(async () => {
  dir = await tempDir();
  cloud = await cloudServer(dir.path);
  stopped.push(() => cloud.close());
  ann = await signUp(cloud, 'Ann');
  eve = await signUp(cloud, 'Eve');
  const post = <T>(who: Person, path: string, body: unknown = {}) =>
    v1<T>(cloud.base, who.token, 'POST', path, body).then((r) => r.body);
  team = await post<typeof team>(ann, 'teams', { name: 'Acme Robotics' });
  const evesTeam = await post<typeof team>(eve, 'teams', { name: 'Eve Corp' });
  bob = await joinByInvite(
    cloud,
    (await post<{ link: string }>(ann, `teams/${team.id}/invites`)).link,
    'Bob',
  );
  const project = (who: Person, name: string, where?: string) =>
    post<{ id: string }>(who, 'projects', {
      name,
      remote: `github.com/acme/${name}`,
      ...(where ? { team: where } : {}),
    }).then((p) => p.id);
  robot = await project(ann, 'robot', team.id);
  arm = await project(ann, 'arm', team.id);
  const diary = await project(ann, 'diary');
  const roadmap = await project(eve, 'roadmap', evesTeam.id);
  // Gus is a guest: invited to one project, not to the team.
  gus = await joinByInvite(
    cloud,
    (await post<{ link: string }>(ann, `projects/${arm}/invites`)).link,
    'Gus',
  );
  await post(ann, 'push', {
    ops: [
      op(robot, { kind: 'note', uid: 'n1', patch: note('Calibrate the arm before each run') }),
      op(robot, { kind: 'note', uid: 'n2', patch: note('A thought Ann took back') }),
      op(robot, {
        kind: 'run',
        uid: `${ann.id}:r1`,
        patch: { name: 'speed', goal: 'faster', report: '# Speed\nParallel workers won.' },
      }),
      op(arm, { kind: 'note', uid: 'n3', patch: note('The gripper needs 12 volts') }),
      op(diary, { kind: 'note', uid: 'n4', patch: note('private idea for a side project') }),
    ],
  });
  await post(bob, 'push', {
    ops: [op(robot, { kind: 'comment', uid: 'c1', patch: { on: 'note:n1', text: 'Still true?' } })],
  });
  await post(ann, 'push', { ops: [op(robot, { kind: 'note', uid: 'n2', deleted: true })] });
  await post(eve, 'push', {
    ops: [op(roadmap, { kind: 'note', uid: 'n5', patch: note('Eve Corp ships in March') })],
  });
  out = join(dir.path, 'acme');
});
afterAll(async () => {
  for (const stop of stopped.reverse()) await stop();
  await dir.cleanup();
});

describe('exporting one team', () => {
  it('refuses a private workspace, an unknown address and a folder that is in use', () => {
    const { db } = cloud.ctx;
    const personal = String(
      (
        db.prepare('SELECT slug FROM teams WHERE personal = 1 AND created_by = ?').get(ann.id) as {
          slug: string;
        }
      ).slug,
    );
    expect(() => exportTeam(db, personal, join(dir.path, 'no'))).toThrow(/private workspace/);
    expect(() => exportTeam(db, 'nobody-here', join(dir.path, 'no'))).toThrow(/No team/);
    expect(existsSync(join(dir.path, 'no'))).toBe(false);
    expect(() => exportTeam(db, team.slug, join(dir.path, 'server'))).toThrow(/already holds/);
  });

  it('writes the team and nothing else: no other team, no private notes, no passwords', () => {
    const before = JSON.stringify(
      ['records', 'members', 'team_members', 'projects', 'teams', 'users'].map((table) =>
        cloud.ctx.db.prepare(`SELECT * FROM ${table} ORDER BY 1, 2`).all(),
      ),
    );
    const done = exportTeam(cloud.ctx.db, team.slug, out);
    expect(done).toMatchObject({
      name: 'Acme Robotics',
      people: 3,
      projects: 2,
      owners: ['ann@example.com'],
    });
    // The cloud's own data is untouched, and it still works.
    expect(
      JSON.stringify(
        ['records', 'members', 'team_members', 'projects', 'teams', 'users'].map((table) =>
          cloud.ctx.db.prepare(`SELECT * FROM ${table} ORDER BY 1, 2`).all(),
        ),
      ),
    ).toBe(before);
    // Every byte of what was written, the journal next to it included.
    const bytes = ['server.sqlite', 'server.sqlite-wal']
      .filter((name) => existsSync(join(out, name)))
      .map((name) => readFileSync(join(out, name)).toString('latin1'))
      .join('');
    for (const kept of ['Calibrate the arm', 'gripper needs 12 volts', 'Parallel workers won'])
      expect(bytes).toContain(kept);
    for (const leak of [
      'private idea',
      'Eve Corp',
      'eve@example.com',
      'roadmap',
      'diary',
      'A thought Ann took back',
      'scrypt$',
    ])
      expect(bytes, leak).not.toContain(leak);
    const db = openDb(out);
    const one = (sql: string) => Object.values(db.prepare(sql).get() as object)[0];
    expect(one('SELECT COUNT(*) FROM tokens')).toBe(0);
    expect(one('SELECT COUNT(*) FROM invites')).toBe(0);
    expect(one('SELECT COUNT(*) FROM users WHERE password IS NOT NULL')).toBe(0);
    expect(one('SELECT COUNT(*) FROM teams')).toBe(1);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    // Who sees what is copied one for one: Gus stays a guest of one project. The organisation is
    // invite-only, and everyone with an account is in it, as on every dedicated server.
    expect(db.prepare('SELECT project FROM members WHERE user = ?').all(gus.id)).toEqual([
      { project: arm },
    ]);
    expect(db.prepare('SELECT role FROM team_members WHERE user = ?').all(gus.id)).toEqual([
      { role: 'member' },
    ]);
    expect(one('SELECT open FROM teams')).toBe(0);
    db.close();
  });

  it('opens as a team server: same people and ids, new passwords, sync carries on', async () => {
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    moved = { ...(await startServer({ dir: out, port, mode: 'team', url: base })), base };
    stopped.push(() => moved.close());
    const info = (await fetch(`${base}/v1/info`).then((r) => r.json())) as Record<string, unknown>;
    expect(info).toMatchObject({ name: 'Acme Robotics', mode: 'team', personal: false });
    // A computer signed in to the cloud is not signed in here, and the old password is gone.
    expect((await v1(base, ann.token, 'GET', 'me')).status).toBe(401);
    const signIn = (who: Person, password: string) =>
      postForm(`${base}/signin`, { email: who.email, password });
    expect((await signIn(ann, 'correct horse battery')).status).toBe(401);
    // An operator makes a link per person; they set a password and sign their computer in.
    const arrive = async (who: Person) => {
      const db = openDb(out);
      const link = createInvite(db, { kind: 'reset', user: who.id, by: null, days: 1 });
      db.close();
      const set = await postForm(`${base}/i/${link.token}`, { password: 'a brand new password' });
      expect(set.status).toBe(200);
      const cookie = (await signIn(who, 'a brand new password')).headers
        .getSetCookie()
        .map((c) => c.split(';')[0]!)
        .find((c) => c.startsWith('mypi_s='))!;
      const computer = await signInComputer(base, cookie);
      expect(computer.id).toBe(who.id);
      return { ...who, cookie, token: computer.token };
    };
    const annHere = await arrive(ann);
    const bobHere = await arrive(bob);
    const gusHere = await arrive(gus);
    type Me = { teams: { slug: string; role: string }[]; projects: { id: string; name: string }[] };
    const me = async (who: Person) => (await v1<Me>(base, who.token, 'GET', 'me')).body;
    expect((await me(annHere)).teams).toMatchObject([{ slug: 'org', role: 'owner', open: false }]);
    expect((await me(annHere)).projects.map((p) => p.id).sort()).toEqual([arm, robot].sort());
    expect((await me(bobHere)).projects.map((p) => p.name).sort()).toEqual(['arm', 'robot']);
    expect((await me(gusHere)).projects.map((p) => p.name)).toEqual(['arm']);
    // A project made here is invite-only: being in the organisation does not show it.
    const made = await v1<{ id: string }>(base, annHere.token, 'POST', 'projects', {
      name: 'vision',
      remote: 'github.com/acme/vision',
    });
    expect(made.status).toBe(200);
    expect((await me(bobHere)).projects.map((p) => p.name).sort()).toEqual(['arm', 'robot']);
    expect((await me(gusHere)).projects.map((p) => p.name)).toEqual(['arm']);
    // Everything arrives on a fresh pull; the deleted note arrives deleted and empty.
    const pulled = (await v1<PullResponse>(base, bobHere.token, 'GET', 'pull?since=')).body;
    const byUid = Object.fromEntries(pulled.records.map((r) => [r.uid, r]));
    expect(byUid.n1).toMatchObject({
      author: ann.id,
      data: { text: 'Calibrate the arm before each run' },
    });
    expect(byUid.c1).toMatchObject({ author: bob.id });
    expect(byUid.n2).toMatchObject({ deleted: true, data: {} });
    expect(byUid.n4).toBeUndefined();
    // A computer that was up to date on the cloud keeps its place: nothing old comes again, and a
    // new change gets a number above every number the cloud gave out.
    const cloudTop = Number(
      (cloud.ctx.db.prepare('SELECT MAX(seq) AS n FROM audit').get() as { n: number }).n,
    );
    const since = `${robot}:${cloudTop},${arm}:${cloudTop}`;
    expect(
      (await v1<PullResponse>(base, bobHere.token, 'GET', `pull?since=${since}`)).body.records,
    ).toEqual([]);
    const pushed = await v1<{ results: PushResult[] }>(base, annHere.token, 'POST', 'push', {
      ops: [op(robot, { kind: 'note', uid: 'n9', patch: note('Written on the new server') })],
    });
    expect(pushed.body.results[0]).toMatchObject({ ok: true });
    const fresh = (await v1<PullResponse>(base, bobHere.token, 'GET', `pull?since=${since}`)).body;
    expect(fresh.records.map((r) => r.uid)).toEqual(['n9']);
    expect(fresh.records[0]!.seq).toBeGreaterThan(cloudTop);
    // The dashboard's search finds the old notes (the search index was rebuilt).
    const found = await app<{ notes: { text: string }[] }>(
      base,
      annHere.cookie,
      'GET',
      'search?q=gripper',
    );
    expect(found.body.notes.map((n) => n.text)).toEqual(['The gripper needs 12 volts']);
  });
});
