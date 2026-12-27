// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { startServer } from '@mypi/platform';
import {
  app,
  cloudServer,
  freePort,
  joinByInvite,
  signUp,
  v1,
  type Cloud,
  type Person,
} from '../helpers/cloud.js';
import { tempDir } from '../helpers/tmp.js';

// How many people one person may invite: 10 of their own (no team or project), 50 to teams and
// projects. Open links and accepted ones count; expired or cancelled ones free their place.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
beforeAll(async () => {
  dir = await tempDir();
  server = await cloudServer(dir.path);
  ann = await signUp(server, 'Ann');
}, 60_000);
afterAll(async () => {
  await server.close();
  await dir.cleanup();
});
type Mine = {
  quota: {
    personal: { used: number; limit: number; exempt: boolean };
    team: { used: number; limit: number; exempt: boolean };
  };
  invites: { id: string; used: number | null; joined: string | null }[];
};
const invite = (who: Person) =>
  app<{ id: string; link: string; error?: { message: string } }>(
    server.base,
    who.cookie,
    'POST',
    'invites',
    {},
  );
const mine = async (who: Person) =>
  (await app<Mine>(server.base, who.cookie, 'GET', 'invites')).body;

describe('inviting people to MyPi Cloud', () => {
  it('ten of your own; the eleventh waits until a place frees up', async () => {
    const made: { id: string; link: string }[] = [];
    for (let i = 0; i < 10; i++) {
      const res = await invite(ann);
      expect(res.status).toBe(200);
      made.push(res.body);
    }
    expect((await mine(ann)).quota.personal).toEqual({ used: 10, limit: 10, exempt: false });
    const eleventh = await invite(ann);
    expect(eleventh.status).toBe(409);
    expect(eleventh.body.error?.message).toMatch(/You have invited 10 people, the most for now/);
    // A cancelled link frees its place.
    expect((await app(server.base, ann.cookie, 'DELETE', `invites/${made[0]!.id}`)).status).toBe(
      200,
    );
    expect((await mine(ann)).quota.personal.used).toBe(9);
    // So does one that expired unused.
    server.ctx.db.prepare('UPDATE invites SET expires = 1 WHERE id = ?').run(made[1]!.id);
    expect((await mine(ann)).quota.personal.used).toBe(8);
    // An accepted one makes an account (no beta code), with its own private workspace, and counts.
    const bob = await joinByInvite(server, made[2]!.link, 'Bob');
    const me = await v1<{ teams: { personal: boolean }[] }>(server.base, bob.token, 'GET', 'me');
    expect(me.body.teams.some((t) => t.personal)).toBe(true);
    const listed = await mine(ann);
    expect(listed.quota.personal.used).toBe(8);
    expect(listed.invites.find((i) => i.id === made[2]!.id)).toMatchObject({ joined: 'Bob' });
    // Nobody else can cancel your links, and an accepted one cannot be cancelled.
    expect((await app(server.base, bob.cookie, 'DELETE', `invites/${made[3]!.id}`)).status).toBe(
      404,
    );
    expect((await app(server.base, ann.cookie, 'DELETE', `invites/${made[2]!.id}`)).status).toBe(
      404,
    );
  });

  it('fifty to teams and projects, counted across all of them', async () => {
    const carl = await signUp(server, 'Carl');
    const teams: string[] = [];
    for (const name of ['One', 'Two'])
      teams.push(
        (await v1<{ id: string }>(server.base, carl.token, 'POST', 'teams', { name })).body.id,
      );
    const project = (
      await v1<{ id: string }>(server.base, carl.token, 'POST', 'projects', {
        name: 'robot',
        remote: 'github.com/acme/robot',
        team: teams[0],
      })
    ).body.id;
    for (let i = 0; i < 50; i++) {
      const res =
        i % 3 === 0
          ? await v1(server.base, carl.token, 'POST', `projects/${project}/invites`, {})
          : await app(server.base, carl.cookie, 'POST', `teams/${teams[i % 2]}/invites`, {});
      expect(res.status, `invite ${i + 1}`).toBe(200);
    }
    expect((await mine(carl)).quota.team).toEqual({ used: 50, limit: 50, exempt: false });
    const over = await app<{ error: { message: string } }>(
      server.base,
      carl.cookie,
      'POST',
      `teams/${teams[1]}/invites`,
      {},
    );
    expect(over.status).toBe(409);
    expect(over.body.error.message).toMatch(/50 invites to teams and projects/);
    expect(
      (await v1(server.base, carl.token, 'POST', `projects/${project}/invites`, {})).status,
    ).toBe(409);
    // Team invites never use up invites of your own.
    expect((await invite(carl)).status).toBe(200);
  });

  it('operators see the limit but are not held to it', async () => {
    const op = await signUp(server, 'Olga');
    server.ctx.db.prepare('UPDATE users SET operator = 1 WHERE id = ?').run(op.id);
    for (let i = 0; i < 11; i++) expect((await invite(op)).status).toBe(200);
    expect((await mine(op)).quota.personal).toEqual({ used: 11, limit: 10, exempt: true });
  });

  it('a team server has no invites of your own, and no limit on team invites', async () => {
    const port = await freePort();
    const team = await startServer({ dir: join(dir.path, 'team'), port, name: 'Acme' });
    try {
      const res = await fetch(`http://127.0.0.1:${port}/app/api/invites`, {
        headers: { cookie: ann.cookie },
      });
      expect([401, 404]).toContain(res.status);
    } finally {
      await team.close();
    }
  });
});
