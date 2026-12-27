// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createInvite, joinTeam, startServer } from '@mypi/platform';
import { ROOM, storedBy } from '../../packages/platform/src/room.js';
import { peopleIn, QUOTA, teamById } from '../../packages/platform/src/teams.js';
import {
  app,
  cloudServer,
  joinByInvite,
  newOperator,
  note,
  op,
  signUp,
  v1,
  type Cloud,
  type Person,
} from '../helpers/cloud.js';
import { standInGitHub } from '../helpers/github.js';
import { joinWithAccount, postForm } from '../helpers/team.js';
import { newPerson } from '../helpers/threads.js';
import { tempDir } from '../helpers/tmp.js';

// A team on MyPi Cloud has up to ten people (0.35.1). Ben owns one; Ann runs the server.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
let ben: Person;
let team: string;
beforeEach(async () => {
  dir = await tempDir();
  server = await cloudServer(dir.path);
  ann = await newOperator(server, 'Ann');
  ben = await signUp(server, 'Ben');
  team = (await v1<{ id: string }>(server.base, ben.token, 'POST', 'teams', { name: 'Acme' })).body
    .id;
});
afterEach(async () => {
  await server.close().catch(() => {});
  await dir.cleanup();
});
const people = () => peopleIn(server.ctx.db, teamById(server.ctx.db, team)!).n;
/** Fill Ben's team up to this many, with people made directly. */
async function fillTo(n: number) {
  for (let i = people(); i < n; i++)
    joinTeam(server.ctx.db, team, (await newPerson(server, `P${i}`)).id);
  expect(people()).toBe(n);
}
const invite = async () =>
  v1<{ link: string; error?: { message: string; code?: string } }>(
    server.base,
    ben.token,
    'POST',
    `teams/${team}/invites`,
    {},
  );
const resize = (most: number | null, who = ann, which = team) =>
  app<{ people: number; most: number }>(server.base, who.cookie, 'POST', 'admin/team-size', {
    team: which,
    people: most,
  });
const REFUSAL = 'A team on MyPi Cloud can have up to 10 people. For more, reach out to us.';

describe('a team on MyPi Cloud', () => {
  it('has up to ten people; the eleventh is told where to reach out, and loses nothing', async () => {
    expect(QUOTA.membersPerTeam).toBe(10);
    const spare = [
      (await invite()).body.link,
      (await invite()).body.link,
      (await invite()).body.link,
    ];
    await fillTo(9);
    await joinByInvite(server, spare[0]!, 'Chen');
    expect(people()).toBe(10);
    // Someone new: no account is made, and the link is as it was.
    const before = server.ctx.db.prepare('SELECT COUNT(*) AS n FROM users').get()!.n;
    const refused = await postForm(spare[1]!, {
      action: 'create',
      name: 'Dara',
      email: 'dara@example.com',
      password: 'correct horse battery',
    });
    expect(refused.status).toBe(400);
    const page = await refused.text();
    expect(page).toContain(
      REFUSAL.replace('reach out to us', '<a href="/contact">reach out to us</a>'),
    );
    expect(server.ctx.db.prepare('SELECT COUNT(*) AS n FROM users').get()!.n).toBe(before);
    // Someone with an account, signed in or not: told the same, and still in their account.
    for (const [fields, cookie] of [
      [{ action: 'join' }, ann.cookie],
      [{ action: 'signin', email: ann.email, password: 'correct horse battery' }, ''],
    ] as const) {
      const res = await postForm(spare[1]!, fields, cookie);
      expect(res.status).toBe(400);
      expect(await res.text()).toContain('can have up to 10 people');
    }
    expect((await app(server.base, ann.cookie, 'GET', 'me')).status).toBe(200);
    expect(people()).toBe(10);
    // Once somebody leaves, the same link lets the next one in.
    const last = server.ctx.db
      .prepare("SELECT user FROM team_members WHERE team = ? AND role != 'owner' LIMIT 1")
      .get(team)!;
    await v1(server.base, ben.token, 'DELETE', `teams/${team}/members/${String(last.user)}`);
    await joinByInvite(server, spare[1]!, 'Dara');
    expect(people()).toBe(10);
  });

  it('says so where people are invited, before anyone runs into it', async () => {
    const detail = async () =>
      (
        await app<{ size: { n: number; most: number; full: string | null } }>(
          server.base,
          ben.cookie,
          'GET',
          `teams/${team}`,
        )
      ).body.size;
    await fillTo(9);
    expect(await detail()).toEqual({ n: 9, most: 10, full: null });
    expect((await invite()).status).toBe(200);
    await fillTo(10);
    expect(await detail()).toEqual({ n: 10, most: 10, full: REFUSAL });
    // A link into a full team would let nobody in, so none is made. A terminal shows an address.
    const refused = await invite();
    expect(refused.status).toBe(409);
    expect(refused.body.error).toEqual({
      message: `A team on MyPi Cloud can have up to 10 people. For more, reach out to us: ${server.base}/contact`,
      code: 'team-full',
    });
    const byBrowser = await app(server.base, ben.cookie, 'POST', `teams/${team}/invites`, {});
    expect(byBrowser.status).toBe(409);
    // A private workspace has no such number.
    const own = (
      await app<{ teams: { id: string; personal: boolean }[] }>(
        server.base,
        ben.cookie,
        'GET',
        'me',
      )
    ).body.teams.find((one) => one.personal)!;
    const mine = await app<{ size?: unknown }>(server.base, ben.cookie, 'GET', `teams/${own.id}`);
    expect(mine.body.size).toBeUndefined();
  });

  it('with GitHub: who has an account is signed in and told, who has none gets none', async () => {
    const gh = standInGitHub();
    await server.close();
    server = await cloudServer(dir.path, { github: gh.keys, fetch: gh.fetch });
    const token = (await invite()).body.link.split('/i/')[1]!;
    const hub = gh.person('ann-gh');
    server.ctx.db
      .prepare(
        "INSERT INTO identities(provider, subject, user, created) VALUES ('github', ?, ?, 1)",
      )
      .run(String(hub.id), ann.id);
    await fillTo(10);
    const known = await gh.trip(server.base, hub, { invite: token, new: '1', next: '/app' });
    expect(known.back.status).toBe(409);
    expect(known.session).toBeTruthy();
    expect(known.text).toContain('You are signed in');
    expect(known.text).toContain('can have up to 10 people. For more, <a href="/contact">');
    expect((await app(server.base, known.session, 'GET', 'me')).status).toBe(200);
    const users = server.ctx.db.prepare('SELECT COUNT(*) AS n FROM users').get()!.n;
    const fresh = await gh.trip(server.base, gh.person('new'), { invite: token, new: '1' });
    expect(fresh.back.status).toBe(409);
    expect(fresh.session).toBe('');
    expect(fresh.text).toContain('can have up to 10 people.');
    expect(server.ctx.db.prepare('SELECT COUNT(*) AS n FROM users').get()!.n).toBe(users);
    expect(server.ctx.db.prepare('SELECT COUNT(*) AS n FROM identities').get()!.n).toBe(1);
    expect(people()).toBe(10);
  });

  it('that is larger already keeps its people, and everything they do goes on', async () => {
    // As a team was made while fifty could be in one.
    server.ctx.db.prepare('UPDATE teams SET people_max = 50 WHERE id = ?').run(team);
    await fillTo(14);
    server.ctx.db.prepare('UPDATE teams SET people_max = NULL WHERE id = ?').run(team);
    await server.close();
    server = await cloudServer(dir.path);
    expect(people()).toBe(14);
    const project = await v1<{ id: string }>(server.base, ben.token, 'POST', 'projects', {
      name: 'api',
      remote: 'github.com/acme/api',
      team,
    });
    const sent = await v1<{ results: { ok: boolean }[] }>(server.base, ben.token, 'POST', 'push', {
      ops: [op(project.body.id, { kind: 'note', uid: 'n1', patch: note('We are fourteen') })],
    });
    expect(sent.body.results).toMatchObject([{ ok: true }]);
    // One leaves: nobody takes the place, until there are fewer than ten.
    const member = server.ctx.db
      .prepare("SELECT user FROM team_members WHERE team = ? AND role != 'owner' LIMIT 1")
      .get(team)!;
    await v1(server.base, ben.token, 'DELETE', `teams/${team}/members/${String(member.user)}`);
    expect(people()).toBe(13);
    expect((await invite()).status).toBe(409);
  });
});

describe('an operator gives one team another number', () => {
  it('and only an operator, with a line in the log', async () => {
    await fillTo(10);
    expect((await resize(25, ben)).status).toBe(404);
    const slug = String(teamById(server.ctx.db, team)!.slug);
    const raised = await resize(25, ann, slug);
    expect(raised.body).toEqual({ slug, name: 'Acme', people: 10, most: 25 });
    expect((await invite()).status).toBe(200);
    await fillTo(25);
    const full = await invite();
    expect(full.body.error!.message).toBe(
      `This team can have up to 25 people. For more, reach out to us: ${server.base}/contact`,
    );
    const { body } = await app<{ teamSizes: unknown[] }>(
      server.base,
      ann.cookie,
      'GET',
      'admin/overview',
    );
    expect(body.teamSizes).toEqual([{ slug, name: 'Acme', people: 25, most: 25 }]);
    // Back to as many as any team: the people stay.
    expect((await resize(null)).body).toMatchObject({ people: 25, most: 10 });
    expect(people()).toBe(25);
    const log = server.ctx.db
      .prepare("SELECT actor, target, detail FROM audit WHERE action = 'team.size' ORDER BY seq")
      .all();
    expect(log).toEqual([
      { actor: ann.id, target: team, detail: '{"most":25,"was":null}' },
      { actor: ann.id, target: team, detail: '{"most":null,"was":25}' },
    ]);
  });

  it('a team that is there, and a whole number', async () => {
    for (const most of [0, -1, 1.5, 1001, 'many', undefined])
      expect((await resize(most as number)).status, String(most)).toBe(400);
    for (const which of ['nothing-like-it', '', ben.id])
      expect((await resize(20, ann, which)).status, which).toBe(404);
    // Someone's private workspace is no team.
    const own = server.ctx.db
      .prepare(
        'SELECT t.id FROM teams t JOIN team_members m ON m.team = t.id WHERE t.personal = 1 AND m.user = ?',
      )
      .get(ben.id)!;
    expect((await resize(20, ann, String(own.id))).status).toBe(404);
  });
});

describe('an account that is nearly full', () => {
  it('is on its person’s Today, with where to go', async () => {
    const usual = ROOM.account;
    try {
      const own = await v1<{ id: string }>(server.base, ben.token, 'POST', 'projects', {
        name: 'api',
        remote: 'github.com/acme/api',
      });
      const report = 'word '.repeat(5_000);
      await v1(server.base, ben.token, 'POST', 'push', {
        ops: [op(own.body.id, { kind: 'run', uid: `${ben.id}:r1`, patch: { name: 'x', report } })],
      });
      const today = async (who: Person) =>
        (
          await app<{ needs: { id: string; title: string; href: string; detail: string }[] }>(
            server.base,
            who.cookie,
            'GET',
            'today',
          )
        ).body.needs.filter((item) => item.id === 'room');
      expect(await today(ben)).toEqual([]);
      const { bytes } = { bytes: storedBy(server.ctx.db, ben.id) };
      ROOM.account = Math.round(bytes / 0.96);
      expect(await today(ben)).toMatchObject([
        { title: 'Your account is almost full', href: '#/account/data' },
      ]);
      ROOM.account = bytes;
      expect(await today(ben)).toMatchObject([
        {
          title: 'Your account is full',
          detail: expect.stringContaining('What does not fit waits on your computers.') as string,
        },
      ]);
      // Nobody who runs the server is held to it.
      expect(await today(ann)).toEqual([]);
    } finally {
      ROOM.account = usual;
    }
  });
});

describe('a server for one organisation', () => {
  it('has room for a thousand people, and says nothing of MyPi Cloud', async () => {
    const own = await startServer({ dir: join(dir.path, 'own'), port: 0, name: 'Acme' });
    try {
      const base = `http://127.0.0.1:${own.port}`;
      const { token } = createInvite(own.ctx.db, { admin: true, by: null });
      const first = await joinWithAccount(`${base}/i/${token}`, {
        name: 'Ben',
        email: 'ben@example.com',
      });
      const org = teamById(own.ctx.db, 'org') ?? own.ctx.db.prepare('SELECT * FROM teams').get()!;
      expect(peopleIn(own.ctx.db, org)).toEqual({ n: 1, most: 1_000 });
      const detail = await app<{ size?: unknown }>(
        base,
        first.cookie,
        'GET',
        `teams/${String(org.id)}`,
      );
      expect(detail.status).toBe(200);
      expect(detail.body.size).toBeUndefined();
      expect((await app(base, first.cookie, 'POST', 'admin/team-size', {})).status).toBe(404);
      expect((await app(base, first.cookie, 'POST', 'admin/signup', {})).status).toBe(404);
      expect((await app(base, first.cookie, 'GET', 'admin/github-signin')).status).toBe(404);
      expect((await app(base, first.cookie, 'GET', 'admin/contacts')).status).toBe(404);
    } finally {
      await own.close();
    }
  });
});
