// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { request } from 'node:http';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { serverCli, startServer } from '@mypi/platform';
import {
  createInvite,
  endSignIns,
  hashPassword,
  signIn,
} from '../../packages/platform/src/auth.js';
import { linkAccount } from '../../packages/platform/src/github-link.js';
import {
  app,
  cloudServer,
  newAccount,
  signUp,
  v1,
  type Cloud,
  type Person,
} from '../helpers/cloud.js';
import { joinWithAccount, postForm } from '../helpers/team.js';
import { tempDir } from '../helpers/tmp.js';

// The ways in, and that a closed one stays closed. A review before the source became public found that someone
// removed from a team came back by a link of their own, and that a new password left some ways open (0.35.4).
const PASSWORD = 'correct horse battery';
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
const count = (sql: string, ...args: string[]) =>
  Number((server.ctx.db.prepare(sql).get(...args) as { n: number }).n);
beforeEach(async () => {
  dir = await tempDir();
  server = await cloudServer(dir.path);
});
afterEach(async () => {
  await server.close();
  await dir.cleanup();
});
/** A team of Ann's, with Ben in it. */
async function team(role: 'admin' | 'member' | 'owner') {
  const ann = await signUp(server, 'Ann');
  const ben = await signUp(server, 'Ben');
  const made = await app<{ slug: string }>(server.base, ann.cookie, 'POST', 'teams', {
    name: 'Acme',
  });
  const slug = made.body.slug;
  const link = await linkOf(ann, slug, 'admin');
  expect((await postForm(link, { action: 'join' }, ben.cookie)).status).toBe(200);
  await setRole(ann, slug, ben, role);
  return { ann, ben, slug };
}
const linkOf = async (by: Person, slug: string, role = 'member') => {
  const made = await app<{ link: string }>(
    server.base,
    by.cookie,
    'POST',
    `teams/${slug}/invites`,
    {
      role,
    },
  );
  expect(made.status, made.text).toBe(200);
  return made.body.link;
};
const setRole = (by: Person, slug: string, who: Person, role: string) =>
  app(server.base, by.cookie, 'POST', `teams/${slug}/members/${who.id}`, { role });
const inTeam = (slug: string, who: Person) =>
  count(
    'SELECT COUNT(*) AS n FROM team_members m JOIN teams t ON t.id = m.team WHERE t.slug = ? AND m.user = ?',
    slug,
    who.id,
  ) === 1;
/** Open a link as someone new would, and say what becomes of it. */
const open = async (link: string) => {
  const page = await (await fetch(link)).text();
  return page.includes('was cancelled') ? 'cancelled' : page.includes('Join') ? 'open' : page;
};

describe('an invite lives as long as whoever made it may invite', () => {
  it('ends when they are removed, for them and for everyone', async () => {
    const { ann, ben, slug } = await team('admin');
    const link = await linkOf(ben, slug, 'admin');
    expect(await open(link)).toBe('open');
    const gone = await app(server.base, ann.cookie, 'DELETE', `teams/${slug}/members/${ben.id}`);
    expect(gone.status).toBe(200);
    expect(await open(link)).toBe('cancelled');
    await postForm(link, { action: 'join' }, ben.cookie);
    expect(inTeam(slug, ben)).toBe(false);
    const chen = await signUp(server, 'Chen');
    await postForm(link, { action: 'join' }, chen.cookie);
    expect(inTeam(slug, chen)).toBe(false);
    // A new account by it is not made either.
    await postForm(link, {
      action: 'create',
      name: 'Dara',
      email: 'dara@example.com',
      password: PASSWORD,
    });
    expect(count("SELECT COUNT(*) AS n FROM users WHERE email = 'dara@example.com'")).toBe(0);
    // Ann's own link still lets people in.
    const good = await linkOf(ann, slug);
    expect((await postForm(good, { action: 'join' }, ben.cookie)).status).toBe(200);
    expect(inTeam(slug, ben)).toBe(true);
  });

  it('ends when they lose the role, or their account is turned off', async () => {
    const { ann, ben, slug } = await team('admin');
    const one = await linkOf(ben, slug);
    await setRole(ann, slug, ben, 'member');
    expect(await open(one)).toBe('cancelled');
    await setRole(ann, slug, ben, 'admin');
    const two = await linkOf(ben, slug, 'admin');
    expect(await open(two)).toBe('open');
    await serverCli(['users', 'disable', ben.email, '--dir', join(dir.path, 'server')], {
      program: 'mypi-cloud',
    });
    expect(await open(two)).toBe('cancelled');
  });

  it('for a project: an owner’s link needs an owner, a member’s link a member', async () => {
    const { ann, ben, slug } = await team('member');
    const project = await v1<{ id: string }>(server.base, ann.token, 'POST', 'projects', {
      name: 'api',
      remote: 'github.com/acme/api',
      team: slug,
    });
    const id = project.body.id;
    const members = (who: Person, role: string) =>
      v1(server.base, ann.token, 'POST', `projects/${id}/members/${who.id}`, { role });
    await members(ben, 'owner');
    const link = async (role: string) => {
      const made = await v1<{ link: string }>(
        server.base,
        ben.token,
        'POST',
        `projects/${id}/invites`,
        {
          role,
        },
      );
      expect(made.status).toBe(200);
      return made.body.link;
    };
    const [asOwner, asMember] = [await link('owner'), await link('member')];
    expect([await open(asOwner), await open(asMember)]).toEqual(['open', 'open']);
    await members(ben, 'member');
    expect([await open(asOwner), await open(asMember)]).toEqual(['cancelled', 'open']);
    await v1(server.base, ann.token, 'DELETE', `projects/${id}/members/${ben.id}`);
    expect([await open(asOwner), await open(asMember)]).toEqual(['cancelled', 'cancelled']);
  });

  it('one made at the server’s own terminal holds until it is used', async () => {
    const { slug } = await team('member');
    const { id } = server.ctx.db.prepare('SELECT id FROM teams WHERE slug = ?').get(slug) as {
      id: string;
    };
    const made = createInvite(server.ctx.db, { team: id, by: null });
    expect(await open(`${server.base}/i/${made.token}`)).toBe('open');
  });
});

describe('a new password', () => {
  const reset = async (who: Person) =>
    `${server.base}/i/${createInvite(server.ctx.db, { kind: 'reset', user: who.id, by: null, days: 1 }).token}`;
  /** A computer that waits to be let in, and that `who` has said yes to. */
  async function waiting(who: Person) {
    const started = (await (
      await fetch(`${server.base}/v1/auth/device`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-mypi-api': '2' },
        body: JSON.stringify({ label: 'another laptop' }),
      })
    ).json()) as { deviceCode: string; userCode: string };
    const said = await postForm(
      `${server.base}/device?code=${started.userCode}`,
      { code: started.userCode, action: 'approve' },
      who.cookie,
    );
    expect(said.status).toBe(200);
    return async () => {
      const res = await fetch(`${server.base}/v1/auth/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-mypi-api': '2' },
        body: JSON.stringify({ grant: 'device', deviceCode: started.deviceCode }),
      });
      return ((await res.json()) as { token?: string }).token;
    };
  }

  it('ends what else was open: a waiting computer, and a linked GitHub account', async () => {
    const ann = await signUp(server, 'Ann');
    expect(await (await waiting(ann))()).toBeTruthy();
    const comeIn = await waiting(ann);
    linkAccount(server.ctx.db, ann.id, { id: '4711', login: 'somebody' }, false);
    const done = await postForm(await reset(ann), { password: 'a brand new password' });
    const page = await done.text();
    expect(page).toContain(
      'Your password is changed, and every browser and computer is signed out.',
    );
    expect(page).toContain('GitHub is no longer linked.');
    expect(await comeIn()).toBeUndefined();
    expect(count('SELECT COUNT(*) AS n FROM identities WHERE user = ?', ann.id)).toBe(0);
    expect((await v1(server.base, ann.token, 'GET', 'me')).status).toBe(401);
  });

  it('has one link at a time: a new one ends the one before', async () => {
    const ann = await signUp(server, 'Ann');
    const [first, second] = [await reset(ann), await reset(ann)];
    expect(await open(first)).toBe('cancelled');
    const taken = await postForm(first, { password: 'someone else’s password' });
    expect(taken.status).toBe(410);
    expect((await postForm(second, { password: 'a brand new password' })).status).toBe(200);
    expect(typeof (await signIn(server.ctx, ann.email, 'a brand new password', '10.0.0.1'))).toBe(
      'object',
    );
  });

  it('from the dashboard and “sign out everywhere” end a waiting computer too', async () => {
    const ann = await signUp(server, 'Ann');
    const first = await waiting(ann);
    const changed = await app(server.base, ann.cookie, 'POST', 'account/password', {
      current: PASSWORD,
      next: 'a brand new password',
    });
    expect(changed.status, changed.text).toBe(200);
    expect(await first()).toBeUndefined();
    const second = await waiting(ann);
    expect((await v1(server.base, ann.token, 'POST', 'auth/revoke', { all: true })).status).toBe(
      200,
    );
    expect(await second()).toBeUndefined();
  });
});

describe('something that began before the reset and ends after it', () => {
  /** A form whose last bytes come later: `rest()` sends them, and gives the status of the answer. */
  function held(url: string, fields: Record<string, string>, cookie: string) {
    const body = new URLSearchParams(fields).toString();
    const sent = request(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'content-length': Buffer.byteLength(body),
        origin: server.base,
        cookie,
      },
    });
    const status = new Promise<number>((resolve, reject) => {
      sent.on('response', (res) => (res.resume(), resolve(res.statusCode ?? 0)));
      sent.on('error', reject);
    });
    sent.write(body.slice(0, 5));
    return () => (sent.end(body.slice(5)), status);
  }
  const deviceOf = async () =>
    (await (
      await fetch(`${server.base}/v1/auth/device`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-mypi-api': '2' },
        body: JSON.stringify({ label: 'another laptop' }),
      })
    ).json()) as { deviceCode: string; userCode: string };

  it('a yes to a computer does not count once its browser is signed out', async () => {
    const ann = await signUp(server, 'Ann');
    const device = await deviceOf();
    const yes = held(
      `${server.base}/device?code=${device.userCode}`,
      { code: device.userCode, action: 'approve' },
      ann.cookie,
    );
    // The server has read who asks, and waits for the rest of the form.
    await new Promise((done) => setTimeout(done, 150));
    endSignIns(server.ctx.db, ann.id);
    expect(await yes()).toBe(303);
    expect(count("SELECT COUNT(*) AS n FROM devices WHERE state = 'approved'")).toBe(0);
  });

  it('the old password does not sign in while a new one is set', async () => {
    const ann = await signUp(server, 'Ann');
    const fresh = await hashPassword('a brand new password');
    const old = signIn(server.ctx, ann.email, PASSWORD, '10.0.0.1');
    // Checking the old one takes a moment. In it, the new one is set.
    server.ctx.db.prepare('UPDATE users SET password = ? WHERE id = ?').run(fresh, ann.id);
    expect(await old).toBe('Wrong email or password.');
    // The same for an account that is turned off meanwhile.
    const off = signIn(server.ctx, ann.email, 'a brand new password', '10.0.0.2');
    server.ctx.db.prepare('UPDATE users SET disabled = 1 WHERE id = ?').run(ann.id);
    expect(await off).toBe('Wrong email or password.');
  });

  it('a change of the password in a stolen browser does not undo the reset', async () => {
    const ann = await signUp(server, 'Ann');
    const mine = await hashPassword('a brand new password');
    const thief = app(server.base, ann.cookie, 'POST', 'account/password', {
      current: PASSWORD,
      next: 'a password of the thief',
    });
    // The server counts the try right before it checks the old password.
    while (!server.ctx.hits.has(`password:${ann.id}`))
      await new Promise((next) => setImmediate(next));
    server.ctx.db.prepare('UPDATE users SET password = ? WHERE id = ?').run(mine, ann.id);
    expect((await thief).status).toBe(409);
    expect(
      (
        server.ctx.db.prepare('SELECT password FROM users WHERE id = ?').get(ann.id) as {
          password: string;
        }
      ).password,
    ).toBe(mine);
  });
});

describe('who may put out whom', () => {
  it('an admin removes members and admins, and never an owner', async () => {
    const { ann, ben, slug } = await team('admin');
    const chen = await signUp(server, 'Chen');
    await postForm(await linkOf(ann, slug), { action: 'join' }, chen.cookie);
    await setRole(ann, slug, chen, 'owner');
    for (const owner of [ann, chen]) {
      const web = await app(server.base, ben.cookie, 'DELETE', `teams/${slug}/members/${owner.id}`);
      const cli = await v1(server.base, ben.token, 'DELETE', `teams/${slug}/members/${owner.id}`);
      expect([web.status, cli.status]).toEqual([403, 403]);
      expect(web.text).toContain('Only an owner can remove an owner.');
      expect(inTeam(slug, owner)).toBe(true);
    }
    // An owner may, and anyone may leave.
    expect(
      (await app(server.base, ann.cookie, 'DELETE', `teams/${slug}/members/${chen.id}`)).status,
    ).toBe(200);
    expect((await app(server.base, ben.cookie, 'DELETE', `teams/${slug}/members/me`)).status).toBe(
      200,
    );
  });
});

describe('guessing a password', () => {
  it('locks the account also when the tries come at the same moment', async () => {
    const ann = await newAccount(server, 'Ann');
    const guess = (n: number) => signIn(server.ctx, ann.email, `wrong ${n}`, `10.0.${n}.1`);
    // Three rounds from other networks each, as many at once as the server takes.
    for (let round = 0; round < 3; round++)
      await Promise.all(Array.from({ length: 20 }, (_, i) => guess(round * 20 + i)));
    expect(count('SELECT locked_until > 0 AS n FROM users WHERE email = ?', ann.email)).toBe(1);
    expect(await signIn(server.ctx, ann.email, PASSWORD, '10.1.1.1')).toMatch(
      /Too many wrong tries/,
    );
    expect(count("SELECT COUNT(*) AS n FROM audit WHERE action = 'user.locked'")).toBe(1);
  }, 60_000);
});

describe('one person and the table of limits', () => {
  it('takes few places in it, however many links they name', async () => {
    const ann = await signUp(server, 'Ann');
    const before = server.ctx.hits.size;
    for (let i = 0; i < 120; i++)
      await app(server.base, ann.cookie, 'GET', `links/l_${i}x${i * 7}/state`);
    for (let i = 0; i < 120; i++)
      await v1(server.base, ann.token, 'POST', `links/l_${i}y${i * 3}/results`, {});
    expect(server.ctx.hits.size - before).toBeLessThan(50);
  });
});

describe('the address of a private workspace', () => {
  it('does not say whose it is', async () => {
    const zoe = await signUp(server, 'Zoe');
    const { slug } = server.ctx.db
      .prepare('SELECT slug FROM teams WHERE created_by = ? AND personal = 1')
      .get(zoe.id) as { slug: string };
    expect(slug).toMatch(/^private-/);
    expect(slug).not.toMatch(/zoe/i);
    const ann = await signUp(server, 'Ann');
    const made = await app<{ slug: string }>(server.base, ann.cookie, 'POST', 'teams', {
      name: 'Zoe private',
    });
    expect(made.body.slug).toBe('zoe-private');
  });
});

describe('a server for one organisation', () => {
  it('does not take back whoever was removed, until an invite does', async () => {
    const own = await startServer({ dir: join(dir.path, 'own'), port: 0, name: 'Acme' });
    const base = `http://127.0.0.1:${own.port}`;
    try {
      const linkFor = (admin: boolean) =>
        `${base}/i/${createInvite(own.ctx.db, { admin, by: null }).token}`;
      await joinWithAccount(linkFor(true), { name: 'Ann', email: 'ann@example.com' });
      await joinWithAccount(linkFor(false), { name: 'Mal', email: 'mal@example.com' });
      const id = (email: string) =>
        String(
          (own.ctx.db.prepare('SELECT id FROM users WHERE email = ?').get(email) as { id: string })
            .id,
        );
      const here = () =>
        Number(
          (
            own.ctx.db
              .prepare('SELECT COUNT(*) AS n FROM team_members WHERE user = ?')
              .get(id('mal@example.com')) as { n: number }
          ).n,
        );
      const come = async (email: string) =>
        (await postForm(`${base}/signin`, { email, password: PASSWORD })).headers
          .getSetCookie()
          .map((c) => c.split(';')[0]!)
          .find((c) => c.startsWith('mypi_s='))!;
      expect(here()).toBe(1);
      const ann = await come('ann@example.com');
      const out = await app(base, ann, 'DELETE', `teams/org/members/${id('mal@example.com')}`);
      expect(out.status, out.text).toBe(200);
      const mal = await come('mal@example.com');
      expect(here()).toBe(0);
      // Nor does a link for a new password.
      const reset = createInvite(own.ctx.db, {
        kind: 'reset',
        user: id('mal@example.com'),
        by: null,
      });
      const again = await postForm(`${base}/i/${reset.token}`, { password: PASSWORD });
      expect(again.status).toBe(200);
      expect(here()).toBe(0);
      const back = await come('mal@example.com');
      expect(mal).toBeTruthy();
      expect((await postForm(linkFor(false), { action: 'join' }, back)).status).toBe(200);
      expect(here()).toBe(1);
    } finally {
      await own.close();
    }
  });
});
