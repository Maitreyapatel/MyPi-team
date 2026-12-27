// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ROOM } from '../../packages/platform/src/room.js';
import { limitedCaller, network } from '../../packages/platform/src/ctx.js';
import { PER_DAY, PER_NETWORK, PER_NETWORK_TAKEN } from '../../packages/platform/src/signup.js';
import {
  app,
  cloudServer,
  joinByInvite,
  newOperator,
  openToAll,
  pressGitHub,
  signInComputer,
  signUp,
  v1,
  type Cloud,
  type Person,
} from '../helpers/cloud.js';
import { standInGitHub, type GitHubStandIn } from '../helpers/github.js';
import { postForm } from '../helpers/team.js';
import { tempDir } from '../helpers/tmp.js';

// Who may make an account on MyPi Cloud, and what a stranger can do with a door that is open (0.35.1).
// Ann runs the server. `from` stands for the network somebody comes from.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let gh: GitHubStandIn;
let ann: Person;
const from = (ip: string) => ({ 'x-from': ip });
const start = (more: Parameters<typeof cloudServer>[1] = {}) =>
  cloudServer(dir.path, { github: gh.keys, fetch: gh.fetch, ipHeader: 'x-from', ...more });
beforeEach(async () => {
  dir = await tempDir();
  gh = standInGitHub();
  server = await start();
  ann = await newOperator(server, 'Ann');
});
afterEach(async () => {
  await server.close().catch(() => {});
  await dir.cleanup();
});
let last = 0;
/** Somebody GitHub knows and MyPi does not, from a network of their own, who wants an account. */
const stranger = (ip = `192.0.2.${(++last % 250) + 1}`, fields: Record<string, string> = {}) => {
  const who = gh.person(`stranger-${++last}`);
  return gh.trip(server.base, who, { next: '/app', new: '1', ...fields }, '', from(ip));
};
const people = () => Number(server.ctx.db.prepare('SELECT COUNT(*) AS n FROM users').get()!.n);
const page = async (path: string, ip = '203.0.113.9') =>
  (await fetch(`${server.base}${path}`, { headers: from(ip) })).text();
const PASSWORD = 'correct horse battery';

describe('a stranger, while anyone may sign up', () => {
  beforeEach(() => openToAll(server, ann));

  it('comes in with GitHub, and gets a private workspace', async () => {
    const trip = await stranger();
    expect(trip.back.status).toBe(303);
    expect(trip.back.headers.get('location')).toBe('/app');
    const me = await app<{ user: { name: string }; teams?: unknown }>(
      server.base,
      trip.session,
      'GET',
      'me',
    );
    expect(me.body.user.name).toMatch(/^Stranger/);
    expect(await signInComputer(server.base, trip.session)).toMatchObject({
      token: expect.any(String),
    });
  });

  it('cannot take an address that nobody checked, typed here or at GitHub', async () => {
    // Typed here, without a code: no account, for whoever's address it is.
    const typed = { name: 'Ben', email: 'ben@example.com', password: PASSWORD };
    for (const fields of [typed, { ...typed, code: '' }, { ...typed, code: 'MYPI-NO-NO' }]) {
      const res = await postForm(`${server.base}/signup`, fields);
      expect(res.status).toBe(400);
      expect(await res.text()).toMatch(/Continue with GitHub, or give your code|not valid/);
    }
    // Typed at GitHub and not confirmed there; and an address GitHub does not tell.
    const unsure = gh.person('unsure', { email: 'ben@example.com', verified: false });
    const trip = await gh.trip(server.base, unsure, { new: '1' });
    expect(trip.back.status).toBe(403);
    expect(trip.text).toContain('GitHub has not checked your email address yet.');
    gh.down = 'emails';
    const silent = await stranger();
    expect(silent.back.status).toBe(403);
    expect(silent.text).toContain('GitHub did not say your email address. Try again in a moment.');
    expect(people()).toBe(1);
  });

  it('cannot get into an account by having its address at GitHub', async () => {
    const ben = await signUp(server, 'Ben');
    const same = gh.person('same', { email: 'Ben@Example.com' });
    const trip = await gh.trip(server.base, same, { new: '1' });
    expect(trip.back.status).toBe(409);
    expect(trip.session).toBe('');
    expect(server.ctx.db.prepare('SELECT * FROM identities').all()).toEqual([]);
    // Ben comes in as always.
    const again = await postForm(`${server.base}/signin`, { email: ben.email, password: PASSWORD });
    expect(again.status).toBe(303);
  });

  it('is asked before an account is made, when they only meant to sign in', async () => {
    const who = gh.person('forgot');
    const asked = await gh.trip(server.base, who, { next: '/app/x' });
    expect(asked.back.status).toBe(403);
    expect(asked.session).toBe('');
    expect(asked.text).toContain('Your GitHub account forgot has no account here.');
    expect(asked.text).toContain('Create an account');
    expect(people()).toBe(1);
    // The button on that page is a yes.
    const fields = Object.fromEntries(
      [...asked.text.matchAll(/type="hidden" name="(\w+)" value="([^"]*)"/g)].map((m) => [
        m[1]!,
        m[2]!,
      ]),
    );
    expect(fields).toEqual({ next: '/app/x', new: '1' });
    expect((await gh.trip(server.base, who, fields)).back.status).toBe(303);
    expect(people()).toBe(2);
  });

  it('gets one account for one GitHub account, also when two answers come at once', async () => {
    const who = gh.person('twice');
    const trips = await Promise.all([1, 2, 3].map(() => pressGitHub(server.base, { new: '1' })));
    const done = await Promise.all(
      trips.map(({ state, flow }) =>
        fetch(
          `${server.base}/auth/github/callback?${new URLSearchParams({ code: who.code(), state })}`,
          { redirect: 'manual', headers: { cookie: flow } },
        ),
      ),
    );
    // Whoever came second is signed in to the account of the first, or told that it is there now.
    expect(done.filter((res) => res.status === 303).length).toBeGreaterThan(0);
    for (const res of done) expect([303, 409]).toContain(res.status);
    expect(people()).toBe(2);
    expect(server.ctx.db.prepare('SELECT COUNT(*) AS n FROM identities').get()).toEqual({ n: 1 });
  });

  it('cannot make many accounts from one network, with whatever addresses it has', async () => {
    // One home or one rented server has a whole /64 of IPv6.
    for (const [first, next] of [
      ['198.51.100.7', () => '198.51.100.7'],
      ['2001:db8:1:2::1', (n: number) => `2001:db8:1:2:${n.toString(16)}::${n + 7}`],
    ] as const) {
      const before = people();
      for (let i = 0; i < PER_NETWORK.alone; i++) {
        server.ctx.hits.clear();
        expect((await stranger(next(i))).back.status, `${first} ${i}`).toBe(303);
      }
      server.ctx.hits.clear();
      const more = await stranger(next(99));
      expect(more.back.status).toBe(429);
      expect(more.text).toContain('Many new accounts came from your network today.');
      expect(people()).toBe(before + PER_NETWORK.alone);
      // The page says it before they leave for GitHub, and offers what still works: a code.
      const shown = await page('/signup', next(3));
      expect(shown).toContain('Many new accounts came from your network today.');
      expect(shown).not.toContain(
        '>Continue with GitHub</button></form><p class="muted">MyPi gets',
      );
      // With it GitHub works too: here the button is beside the code.
      expect(shown).toContain('I have an invite code');
      expect(shown).toContain('formaction="/auth/github"');
    }
    // Everyone else comes in, also from the network beside.
    expect((await stranger('2001:db8:1:3::1')).back.status).toBe(303);
    expect((await stranger('198.51.100.8')).back.status).toBe(303);
  });

  it('cannot let in crowds with invites of their own', async () => {
    const first = await stranger('192.0.2.200');
    const invites = async () => {
      server.ctx.hits.clear();
      const made = await app<{ link: string }>(server.base, first.session, 'POST', 'invites', {});
      if (made.status === 200) return made.body.link;
      // Their ten are used: a team's invites, of which there are fifty.
      const { teams } = (
        await app<{ teams: { id: string; personal: boolean }[] }>(
          server.base,
          first.session,
          'GET',
          'me',
        )
      ).body;
      const team =
        teams.find((one) => !one.personal)?.id ??
        (await app<{ id: string }>(server.base, first.session, 'POST', 'teams', { name: 'Many' }))
          .body.id;
      await app(server.base, ann.cookie, 'POST', 'admin/team-size', { team, people: 100 });
      return (
        await app<{ link: string }>(server.base, first.session, 'POST', `teams/${team}/invites`, {})
      ).body.link;
    };
    const join = async (n: number, ip = '192.0.2.200') => {
      const link = await invites();
      server.ctx.hits.clear();
      const fields = {
        action: 'create',
        name: `Crowd ${n}`,
        email: `crowd${n}@example.com`,
        password: PASSWORD,
      };
      return postForm(link, fields, '', from(ip));
    };
    let came = 1;
    for (let i = 0; i < PER_NETWORK.invited + 5; i++) if ((await join(i)).status === 200) came++;
    expect(came).toBe(PER_NETWORK.invited);
    const refused = await join(99);
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain('Many new accounts came from your network today.');
    // Nor with GitHub, each with an account there.
    const more = gh.person('more');
    const byGitHub = (await invites()).split('/i/')[1]!;
    const away = await gh.trip(
      server.base,
      more,
      { invite: byGitHub, new: '1' },
      '',
      from('192.0.2.200'),
    );
    expect(away.back.status).toBe(429);
    expect(server.ctx.days.of('signup:192.0.2.202')).toBe(0);
    const elsewhere = from('192.0.2.202');
    const came2 = await gh.trip(server.base, more, { invite: byGitHub, new: '1' }, '', elsewhere);
    expect(came2.back.status).toBe(303);
    expect(server.ctx.days.of('signup:192.0.2.202')).toBe(1);
    // An operator's code still lets someone in from there, and an invite does from anywhere else.
    const coded = await postForm(
      `${server.base}/signup`,
      { name: 'Class', email: 'class@example.com', password: PASSWORD, code: server.code() },
      '',
      from('192.0.2.200'),
    );
    expect(coded.status).toBe(303);
    expect((await join(100, '192.0.2.201')).status).toBe(200);
  });

  it('cannot keep someone out by typing their address first', async () => {
    // Eve has an account. Through an invite of her own she types Dara's address, and GitHub's for Eli.
    const eve = await stranger('192.0.2.210');
    const link = async () =>
      (await app<{ link: string }>(server.base, eve.session, 'POST', 'invites', {})).body.link;
    const type = async (email: string) =>
      postForm(await link(), { action: 'create', name: 'Dara', email, password: PASSWORD });
    expect((await type('dara@example.com')).status).toBe(200);
    const github = await type('4711+eli@users.noreply.github.com');
    expect(github.status).toBe(400);
    expect(await github.text()).toContain('Give an address where you get mail.');
    // Dara comes with GitHub, which says that the address is hers. Eve's account is not touched, in
    // case it is Dara's own. She can come in without the address.
    const dara = gh.person('dara', { email: 'dara@example.com' });
    const told = await gh.trip(server.base, dara, { new: '1', next: '/app' });
    expect(told.back.status).toBe(409);
    expect(told.session).toBe('');
    expect(told.text).toContain('An account with this email already exists.');
    expect(told.text).toContain('Create an account without this address');
    const fields = Object.fromEntries(
      [...told.text.matchAll(/type="hidden" name="(\w+)" value="([^"]*)"/g)].map((m) => [
        m[1]!,
        m[2]!,
      ]),
    );
    expect(fields).toEqual({ next: '/app', new: '1', apart: '1' });
    const came = await gh.trip(server.base, dara, fields);
    expect(came.back.status).toBe(303);
    const emails = server.ctx.db
      .prepare(
        "SELECT email, password IS NULL AS github FROM users WHERE name = 'Dara' ORDER BY rowid",
      )
      .all();
    expect(emails).toEqual([
      { email: 'dara@example.com', github: 0 },
      { email: `${dara.id}+dara@users.noreply.github.com`, github: 1 },
    ]);
    // From now on her GitHub account signs her in, and the button makes no third one.
    expect((await gh.trip(server.base, dara, fields)).back.status).toBe(303);
    expect((await gh.trip(server.base, dara)).back.status).toBe(303);
    expect(people()).toBe(4);
    // For someone whose address is free, the field changes nothing.
    const fay = gh.person('fay');
    await gh.trip(server.base, fay, { new: '1', apart: '1' });
    expect(server.ctx.db.prepare("SELECT email FROM users WHERE name = 'Fay'").get()).toEqual({
      email: 'fay@example.com',
    });
  });

  it('cannot find out who has an account by trying addresses', async () => {
    const eve = await stranger('192.0.2.220');
    const link = (await app<{ link: string }>(server.base, eve.session, 'POST', 'invites', {})).body
      .link;
    const ask = async (email: string, where = link) => {
      server.ctx.hits.clear();
      const fields = { action: 'create', name: 'Eve', email, password: PASSWORD };
      const code = where === link ? {} : { code: server.code() };
      const res = await postForm(where, { ...fields, ...code }, '', from('192.0.2.220'));
      return (/<p class="error" role="alert">([^<]*)/.exec(await res.text()) ?? [])[1];
    };
    for (let i = 0; i < PER_NETWORK_TAKEN; i++)
      expect(await ask(ann.email)).toContain('There is already an account with this email.');
    // Past that, the same words for one that has an account and one that has none, on both forms.
    const words = 'Too many tries from your network today. Come back tomorrow.';
    for (const where of [link, `${server.base}/signup`])
      for (const email of [ann.email, 'nobody@example.com'])
        expect(await ask(email, where), email).toBe(words);
    expect(people()).toBe(2);
    // Ann signs in from there all the same.
    const signin = await postForm(
      `${server.base}/signin`,
      { email: ann.email, password: PASSWORD },
      '',
      from('192.0.2.220'),
    );
    expect(signin.status).toBe(303);
  });

  it('cannot shut out whoever is signed in, or signs in, with a flood of networks', async () => {
    const { ctx } = server;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    // One customer has 65,536 networks. Together they have ten times the limit of one.
    ctx.hits.clear();
    let taken = 0;
    for (let i = 0; i < 1_000; i++) {
      const ip = `2001:db8:77:${i.toString(16)}::1`;
      const caller = { near: network(ip), wide: network(ip, 3) };
      if (!limitedCaller(ctx, 'page', caller, 30)) taken++;
    }
    expect(taken).toBe(300);
    expect(ctx.hits.size).toBe(301);
    // Many customers fill the table. New strangers wait; Ann does not.
    for (let i = 0; i < 20_000; i++) ctx.hits.set(`page:x${i}`, { at: 0, n: 1 });
    const minute = Math.floor(Date.now() / 60_000);
    for (const hit of ctx.hits.values()) hit.at = minute;
    const typed = { name: 'Eve', email: 'eve@example.com', password: PASSWORD, code: 'x' };
    const late = await postForm(`${server.base}/signup`, typed, '', from('198.51.100.1'));
    expect(late.status).toBe(429);
    expect((await v1(server.base, ann.token, 'GET', 'me')).status).toBe(200);
    expect((await app(server.base, ann.cookie, 'GET', 'me')).status).toBe(200);
    const signin = await postForm(
      `${server.base}/signin`,
      { email: ann.email, password: PASSWORD },
      '',
      from('198.51.100.2'),
    );
    expect(signin.status).toBe(303);
    expect((await signInComputer(server.base, ann.cookie, 'a desk')).id).toBe(ann.id);
    // The next minute it is cleared.
    clock.mockReturnValue(Date.now() + 60_000);
    await postForm(`${server.base}/signup`, typed, '', from('198.51.100.1'));
    expect(ctx.hits.size).toBeLessThan(10);
    clock.mockRestore();
  });

  it('cannot use up the day for whoever has an account, a code or an invite', async () => {
    const ben = await signUp(server, 'Ben');
    const team = (
      await v1<{ id: string }>(server.base, ben.token, 'POST', 'teams', { name: 'Acme' })
    ).body.id;
    const link = async () =>
      (await v1<{ link: string }>(server.base, ben.token, 'POST', `teams/${team}/invites`, {})).body
        .link;
    // Linked to GitHub, as Account → Security does it.
    const hub = gh.person('ben-gh');
    server.ctx.db
      .prepare(
        "INSERT INTO identities(provider, subject, user, created) VALUES ('github', ?, ?, 1)",
      )
      .run(String(hub.id), ben.id);
    // Ann and Ben are two of today's. Four may come.
    await openToAll(server, ann, 4);
    expect((await stranger()).back.status).toBe(303);
    const gone = await stranger();
    expect(gone.back.status).toBe(303);
    // An account that is made and deleted again counts all the same.
    const { email } = server.ctx.db.prepare('SELECT email FROM users ORDER BY rowid DESC').get()!;
    const deleted = await app(server.base, gone.session, 'POST', 'account/delete', {
      confirm: email,
    });
    expect(deleted.status).toBe(200);
    expect((await app(server.base, gone.session, 'GET', 'me')).status).toBe(401);
    const more = await stranger();
    expect(more.back.status).toBe(429);
    expect(more.text).toContain('took in as many new people today as it can. Come back tomorrow.');
    expect(await page('/')).toContain('took in as many new people today as it can.');
    // Ben notices nothing: by password, by GitHub, on another computer.
    const again = await postForm(`${server.base}/signin`, { email: ben.email, password: PASSWORD });
    expect(again.status).toBe(303);
    const cookie = again.headers.getSetCookie()[0]!.split(';')[0]!;
    expect((await signInComputer(server.base, cookie, 'a desk')).id).toBe(ben.id);
    expect((await gh.trip(server.base, hub)).back.status).toBe(303);
    // Nor do the people he brings, or someone with a code: up to twice the number.
    await joinByInvite(server, await link(), 'Chen');
    await signUp(server, 'Dara');
    const byGitHub = gh.person('eli');
    const invited = await gh.trip(server.base, byGitHub, {
      invite: (await link()).split('/i/')[1]!,
      new: '1',
    });
    expect(invited.back.status).toBe(303);
    const coded = await gh.trip(server.base, gh.person('fay'), { code: server.code(), new: '1' });
    expect(coded.back.status).toBe(303);
    // That is eight in a day. There is an end for them too, as a stranger's account can invite.
    const url = await link();
    const late = await postForm(url, {
      action: 'create',
      name: 'Gus',
      email: 'gus@example.com',
      password: PASSWORD,
    });
    expect(late.status).toBe(400);
    expect(await late.text()).toContain('took in as many new people today as it can.');
    // The invite is as it was, and somebody who has an account can use it.
    const joined = await postForm(url, { action: 'signin', email: ann.email, password: PASSWORD });
    expect(joined.status).toBe(200);
    // Tomorrow the door is open again.
    server.ctx.db.exec('UPDATE users SET created = created - 86400001');
    expect((await stranger()).back.status).toBe(303);
  });

  it('is turned away while the disk is short, and nobody else is', async () => {
    const hub = gh.person('ann-gh');
    server.ctx.db
      .prepare(
        "INSERT INTO identities(provider, subject, user, created) VALUES ('github', ?, ?, 1)",
      )
      .run(String(hub.id), ann.id);
    server.ctx.free = () => ROOM.freeForNew - 1;
    const trip = await stranger();
    expect(trip.back.status).toBe(503);
    expect(trip.text).toContain('MyPi Cloud has no room for new accounts right now.');
    expect((await gh.trip(server.base, hub)).back.status).toBe(303);
    const byPassword = { email: ann.email, password: PASSWORD };
    expect((await postForm(`${server.base}/signin`, byPassword)).status).toBe(303);
    server.ctx.free = () => 0;
    expect((await postForm(`${server.base}/signin`, byPassword)).status).toBe(303);
  });

  it('cannot fill the server’s memory with addresses they type', async () => {
    const long = `${'a'.repeat(50_000)}@example.com`;
    for (let i = 0; i < 6; i++)
      await postForm(`${server.base}/signin`, { email: long + i, password: 'x' });
    const keys = [...server.ctx.tries.keys()];
    // One for this address from this network, and one for it from anywhere (auth.ts).
    expect(keys.length).toBe(2);
    for (const key of keys) expect(key.length).toBeLessThan(300);
    // Past 20,000 the ones that lock nobody out are dropped. Who is locked out stays so.
    const locked = keys.find((key) => !key.startsWith('* '))!;
    expect(server.ctx.tries.get(locked)!.until).toBeGreaterThan(Date.now());
    for (let i = 0; i <= 20_000; i++)
      server.ctx.tries.set(`p${i}@example.com x`, { n: 1, until: 0 });
    server.ctx.hits.clear();
    await postForm(`${server.base}/signin`, { email: 'one@example.com', password: 'x' });
    expect(server.ctx.tries.size).toBe(3);
    expect(server.ctx.tries.has(locked)).toBe(true);
  });
});

describe('with "Closed"', () => {
  it('nobody new comes in, by any door, and everyone who has an account does', async () => {
    const ben = await signUp(server, 'Ben');
    const team = (
      await v1<{ id: string }>(server.base, ben.token, 'POST', 'teams', { name: 'Acme' })
    ).body.id;
    const link = (
      await v1<{ link: string }>(server.base, ben.token, 'POST', `teams/${team}/invites`, {})
    ).body.link;
    const hub = gh.person('ben-gh');
    server.ctx.db
      .prepare(
        "INSERT INTO identities(provider, subject, user, created) VALUES ('github', ?, ?, 1)",
      )
      .run(String(hub.id), ben.id);
    const code = server.code();
    const closed = await app(server.base, ann.cookie, 'POST', 'admin/signup', { who: 'closed' });
    expect(closed.body).toMatchObject({ who: 'closed', now: 'closed' });
    const token = link.split('/i/')[1]!;
    const CLOSED = 'New accounts are closed';
    const typed = { name: 'Chen', email: 'chen@example.com', password: PASSWORD };
    // With a code, with an invite, with GitHub, and with GitHub and either.
    const tries = [
      await postForm(`${server.base}/signup`, { ...typed, code }),
      await postForm(link, { ...typed, action: 'create' }),
      (await gh.trip(server.base, gh.person('c1'), { new: '1' })).back,
      (await gh.trip(server.base, gh.person('c2'), { new: '1', code })).back,
      (await gh.trip(server.base, gh.person('c3'), { new: '1', invite: token })).back,
      (await gh.trip(server.base, gh.person('c4'), {})).back,
    ];
    for (const res of tries) expect([400, 403]).toContain(res.status);
    expect(people()).toBe(2);
    // The code and the invite are as they were, for later.
    expect(server.ctx.db.prepare('SELECT uses FROM codes ORDER BY rowid DESC').get()).toMatchObject(
      {
        uses: expect.any(Number),
      },
    );
    for (const path of ['/', '/signup']) {
      const text = await page(path);
      expect(text, path).toContain(CLOSED);
      expect(text, path).toContain('href="/signin');
      expect(text, path).not.toContain('name="password"');
    }
    expect(await page('/signin')).not.toContain('Create an account');
    const invited = await page(new URL(link).pathname);
    expect(invited).toContain(CLOSED);
    expect(invited).not.toContain('Create account and join');
    // Ann and Ben sign in, and Ann joins Ben's team by the same link.
    for (const who of [ann, ben])
      expect(
        (await postForm(`${server.base}/signin`, { email: who.email, password: PASSWORD })).status,
      ).toBe(303);
    expect((await gh.trip(server.base, hub)).back.status).toBe(303);
    expect((await signInComputer(server.base, ben.cookie, 'a desk')).id).toBe(ben.id);
    expect((await postForm(link, { action: 'join' }, ann.cookie)).status).toBe(200);
    // Back to codes, the code still works.
    await app(server.base, ann.cookie, 'POST', 'admin/signup', { who: 'code' });
    expect((await postForm(`${server.base}/signup`, { ...typed, code })).status).toBe(303);
  });
});

describe('who may sign up, on the Operator page', () => {
  const status = async () =>
    (
      await app<{ signup: Record<string, unknown> }>(
        server.base,
        ann.cookie,
        'GET',
        'admin/overview',
      )
    ).body.signup;
  const choose = (body: unknown, cookie = ann.cookie) =>
    app<{ error?: string }>(server.base, cookie, 'POST', 'admin/signup', body);

  it('is an operator’s alone', async () => {
    const ben = await signUp(server, 'Ben');
    await v1(server.base, ben.token, 'POST', 'teams', { name: 'Acme' });
    const before = await status();
    // Ben owns a team, and is no operator: for him there is no such address.
    for (const path of ['admin/signup', 'admin/who-runs', 'admin/team-size', 'admin/github-signin'])
      expect(
        (await app(server.base, ben.cookie, 'POST', path, { who: 'closed' })).status,
        path,
      ).toBe(404);
    expect((await app(server.base, '', 'POST', 'admin/signup', { who: 'closed' })).status).toBe(
      401,
    );
    // Nor from another site, or by a computer's sign-in.
    const elsewhere = await app(
      server.base,
      ann.cookie,
      'POST',
      'admin/signup',
      { who: 'closed' },
      {
        origin: 'https://evil.example',
        'x-mypi-csrf': '1',
      },
    );
    expect(elsewhere.status).toBe(403);
    expect(
      (await v1(server.base, ann.token, 'POST', 'admin/signup', { who: 'closed' })).status,
    ).toBe(404);
    expect(await status()).toEqual(before);
  });

  it('opens only with GitHub sign-in and a name, and says which is missing', async () => {
    expect(await status()).toEqual({
      who: 'code',
      now: 'code',
      perDay: PER_DAY,
      missing: ['name'],
      today: 1,
      seesCallers: true,
    });
    // Behind a tunnel that does not say where people are, the limits for a network would hold everyone.
    const { ctx } = server;
    const usual = { url: ctx.url, ipHeader: ctx.ipHeader };
    Object.assign(ctx, { url: 'https://cloud.example', ipHeader: null });
    expect(await status()).toMatchObject({ seesCallers: false });
    ctx.ipHeader = 'cf-connecting-ip';
    expect(await status()).toMatchObject({ seesCallers: true });
    Object.assign(ctx, usual);
    const nameless = await choose({ who: 'open' });
    expect(nameless.status).toBe(409);
    expect(nameless.text).toContain('Say who runs this server first.');
    await app(server.base, ann.cookie, 'POST', 'admin/who-runs', { name: 'Acme Hosting' });
    server.ctx.github = null;
    const without = await choose({ who: 'open' });
    expect(without.status).toBe(409);
    expect(without.text).toContain('Set up “Sign in with GitHub” first.');
    expect(await status()).toMatchObject({ who: 'code', missing: ['github'] });
    // The page of a server that is not open asks for a code, and has no button for everyone.
    expect(await page('/')).toContain('For now you need a code, or an invite from a teammate.');
  });

  it('is kept over a restart, and in the log; the flag is only what a new server starts with', async () => {
    await openToAll(server, ann, 50);
    await choose({ who: 'closed' });
    const log = server.ctx.db
      .prepare("SELECT actor, detail FROM audit WHERE action = 'signup.change' ORDER BY seq")
      .all()
      .map((row) => ({ actor: row.actor, detail: JSON.parse(String(row.detail)) as unknown }));
    expect(log).toEqual([
      {
        actor: ann.id,
        detail: { who: 'open', perDay: 50, was: { who: 'code', perDay: PER_DAY } },
      },
      {
        actor: ann.id,
        detail: { who: 'closed', perDay: 50, was: { who: 'open', perDay: 50 } },
      },
    ]);
    // Saying the same again is no change.
    await choose({ who: 'closed' });
    expect(
      server.ctx.db.prepare("SELECT COUNT(*) AS n FROM audit WHERE action = 'signup.change'").get(),
    ).toEqual({ n: 2 });
    await server.close();
    // `--open-signup` on a server that is there already opens nothing.
    server = await start({ signup: 'open' });
    expect(await status()).toMatchObject({ who: 'closed', now: 'closed', perDay: 50 });
  });

  it('a new server started with the flag still asks for codes until all is set', async () => {
    await server.close();
    await dir.cleanup();
    dir = await tempDir();
    server = await start({ signup: 'open' });
    expect(await page('/')).toContain('For now you need a code, or an invite from a teammate.');
    expect((await stranger()).back.status).toBe(400);
    ann = await newOperator(server, 'Ann');
    expect(await status()).toMatchObject({ who: 'open', now: 'code', missing: ['name'] });
    await app(server.base, ann.cookie, 'POST', 'admin/who-runs', { name: 'Acme Hosting' });
    expect(await status()).toMatchObject({ who: 'open', now: 'open', missing: [] });
    expect((await stranger()).back.status).toBe(303);
  });

  it('takes only what it offers', async () => {
    for (const body of [
      { who: 'everyone' },
      { who: 'closed', perDay: 0 },
      { perDay: -1 },
      { perDay: 1.5 },
      { perDay: 10_001 },
      { perDay: 'many' },
      { perDay: null, who: 'x' },
    ])
      expect((await choose(body)).status, JSON.stringify(body)).toBe(400);
    expect(await status()).toMatchObject({ who: 'code', perDay: PER_DAY });
    expect((await choose({ perDay: 20 })).body).toMatchObject({ who: 'code', perDay: 20 });
  });

  it('while anyone may sign up, the name stays', async () => {
    await openToAll(server, ann);
    const cleared = await app(server.base, ann.cookie, 'POST', 'admin/who-runs', { name: ' ' });
    expect(cleared.status).toBe(409);
    expect(cleared.text).toContain('Sign-up is open, so the name stays.');
    expect(await page('/privacy')).toContain('Acme Hosting runs MyPi Cloud.');
    await choose({ who: 'code' });
    expect(
      (await app(server.base, ann.cookie, 'POST', 'admin/who-runs', { name: '' })).status,
    ).toBe(200);
    expect(await page('/privacy')).not.toContain('Acme Hosting');
  });
});
