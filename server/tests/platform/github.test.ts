// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startServer } from '@mypi/platform';
import { app, cloudServer, pressGitHub, signUp, v1, type Cloud } from '../helpers/cloud.js';
import { standInGitHub, type GitHubStandIn } from '../helpers/github.js';
import { tempDir } from '../helpers/tmp.js';
import { invite, joinWithAccount, postForm } from '../helpers/team.js';

// "Sign in with GitHub", with GitHub itself replaced by a stand-in: no network, no real keys.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let gh: GitHubStandIn;
beforeEach(async () => {
  dir = await tempDir();
  gh = standInGitHub();
  server = await cloudServer(dir.path, { github: gh.keys, fetch: gh.fetch });
});
afterEach(async () => {
  await server.close().catch(() => {});
  await dir.cleanup();
});
const count = (table: string) =>
  Number(server.ctx.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n);
/** Ann, her team and a link into it. */
async function annsTeam() {
  const ann = await signUp(server, 'Ann');
  const { id } = (
    await v1<{ id: string }>(server.base, ann.token, 'POST', 'teams', { name: 'Acme' })
  ).body;
  const link = async () =>
    (await v1<{ link: string }>(server.base, ann.token, 'POST', `teams/${id}/invites`, {})).body
      .link;
  const people = () =>
    server.ctx.db
      .prepare(
        'SELECT u.name FROM team_members m JOIN users u ON u.id = m.user WHERE m.team = ? ORDER BY 1',
      )
      .all(id)
      .map((row) => row.name);
  return { ann, id, link, people };
}

describe('the trip to GitHub', () => {
  it('starts only with a press on a page of this server, never with a link', async () => {
    const { link, people } = await annsTeam();
    const token = (await link()).split('/i/')[1]!;
    const before = { users: count('users'), flows: count('flows') };
    // Links someone could be sent. Each leads to the page that has the button, and starts nothing.
    const links: [string, RegExp][] = [
      ['', /^\/signin\?next=%2F$/],
      ['?next=/app', /^\/signin\?next=%2Fapp$/],
      [`?invite=${token}`, new RegExp(`^/i/${token}$`)],
      ['?code=MYPI-ABCD-EFGH&next=/app', /^\/signup\?next=%2Fapp&code=MYPI-ABCD-EFGH$/],
      ['?new=1', /^\/signin\?next=%2F$/],
      // Nor does one lead anywhere else.
      ['?next=https://evil.example/', /^\/signin\?next=%2F$/],
      ['?next=//evil.example', /^\/signin\?next=%2F$/],
      ['?invite=../../app', /^\/signin\?next=%2F$/],
    ];
    for (const [query, to] of links) {
      const res = await fetch(`${server.base}/auth/github${query}`, { redirect: 'manual' });
      expect(res.status, query).toBe(303);
      expect(res.headers.get('location'), query).toMatch(to);
      expect(res.headers.getSetCookie(), query).toEqual([]);
    }
    // A form on another site: refused, and nothing starts either.
    for (const origin of ['https://evil.example', 'null', '']) {
      const res = await fetch(`${server.base}/auth/github`, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          ...(origin ? { origin } : {}),
        },
        body: new URLSearchParams({ invite: token, new: '1' }).toString(),
      });
      expect(res.status, origin).toBe(403);
      expect(res.headers.getSetCookie(), origin).toEqual([]);
    }
    expect({ users: count('users'), flows: count('flows') }).toEqual(before);
    expect(people()).toEqual(['Ann']);
    expect(gh.calls).toEqual([]);
  });

  it('asks GitHub for the email address and nothing more', async () => {
    const { to, res } = await pressGitHub(server.base, { next: '/app' });
    expect(res.status).toBe(303);
    expect(to!.origin + to!.pathname).toBe('https://github.com/login/oauth/authorize');
    expect(Object.fromEntries(to!.searchParams)).toEqual({
      client_id: gh.keys.id,
      redirect_uri: `${server.base}/auth/github/callback`,
      scope: 'user:email',
      state: expect.stringMatching(/^[\w-]{24}$/),
    });
    expect(to!.href).not.toContain(gh.keys.secret);
  });

  it('the answer must come back to the browser that asked, once', async () => {
    const octo = gh.person('octo');
    const first = await gh.trip(server.base, octo, { code: server.code(), new: '1' });
    expect(first.back.status).toBe(303);
    const back = (state: string, cookie: string, code = octo.code()) =>
      fetch(`${server.base}/auth/github/callback?${new URLSearchParams({ code, state })}`, {
        redirect: 'manual',
        headers: cookie ? { cookie } : {},
      });
    // Replaying the same answer, or sending it from another browser, does nothing.
    expect((await back(first.state, first.flow)).status).toBe(400);
    const other = await pressGitHub(server.base);
    expect((await back(other.state, '')).status).toBe(400);
    expect((await back(other.state, 'mypi_flow=something-else')).status).toBe(400);
    // GitHub does not know this code: nobody is signed in.
    const wrong = await back(other.state, other.flow, 'made-up');
    expect(wrong.status).toBe(400);
    expect(await wrong.text()).toContain('GitHub did not confirm who you are.');
    // Whoever takes longer than ten minutes begins again.
    const late = await pressGitHub(server.base);
    server.ctx.db.prepare('UPDATE flows SET expires = ? WHERE id = ?').run(Date.now(), late.state);
    expect(await (await back(late.state, late.flow)).text()).toContain('took too long');
    expect(count('users')).toBe(1);
  });

  it('says so when they press Cancel there, or GitHub is not there', async () => {
    const start = await pressGitHub(server.base);
    const cancelled = await fetch(
      `${server.base}/auth/github/callback?${new URLSearchParams({ error: 'access_denied', state: start.state })}`,
      { redirect: 'manual', headers: { cookie: start.flow } },
    );
    expect(cancelled.status).toBe(400);
    expect(await cancelled.text()).toContain('you did not allow it. Nothing changed.');
    gh.down = 'all';
    const down = await gh.trip(server.base, gh.person('octo'));
    expect(down.back.status).toBe(400);
    expect(down.text).toContain('GitHub did not confirm who you are. Try again.');
    expect(count('users')).toBe(0);
  });
});

describe('sign in with GitHub', () => {
  it('needs a code for a new account while sign-up is not open', async () => {
    const octo = gh.person('octo', { name: 'Octo Cat' });
    // On the sign-up page it says so before they leave. Signing in, it says so when they are back.
    const none = await pressGitHub(server.base, { next: '/app', new: '1' });
    expect(none.res.status).toBe(400);
    expect(await none.res.text()).toContain('Give your code first. It goes with you to GitHub.');
    const wrong = await pressGitHub(server.base, { next: '/app', new: '1', code: 'MYPI-NO-NO' });
    expect(wrong.res.status).toBe(400);
    expect(await wrong.res.text()).toContain('That code is not valid, or it was already used.');
    const without = await gh.trip(server.base, octo, { next: '/app' });
    expect(without.back.status).toBe(403);
    expect(without.text).toContain('A new account needs a code, or an invite from a teammate.');
    expect(without.session).toBe('');
    expect(count('users')).toBe(0);
    gh.calls.length = 0;
    const withCode = await gh.trip(server.base, octo, {
      next: '/app',
      code: server.code(),
      new: '1',
    });
    expect(withCode.back.status).toBe(303);
    expect(withCode.back.headers.get('location')).toBe('/app');
    const user = server.ctx.db.prepare('SELECT name, email, password FROM users').get();
    expect(user).toEqual({ name: 'Octo Cat', email: 'octo@example.com', password: null });
    // The access token was used for two calls and is stored nowhere.
    expect(gh.calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'POST https://github.com/login/oauth/access_token',
      'GET https://api.github.com/user',
      'GET https://api.github.com/user/emails',
    ]);
    const dump = JSON.stringify(
      ['users', 'identities', 'tokens', 'flows', 'audit', 'meta'].map((t) =>
        server.ctx.db.prepare(`SELECT * FROM ${t}`).all(),
      ),
    );
    expect(gh.secrets.length).toBeGreaterThan(3);
    for (const secret of gh.secrets) expect(dump).not.toContain(secret);
    // The same person coming back is signed in without a code, and has one account. Of someone MyPi
    // knows, GitHub is not asked for the address again.
    gh.calls.length = 0;
    const again = await gh.trip(server.base, octo, { next: '/app' });
    expect(again.back.status).toBe(303);
    expect(again.session).toBeTruthy();
    expect(count('users')).toBe(1);
    expect(gh.calls.map((c) => c.url)).not.toContain('https://api.github.com/user/emails');
  });

  it('takes a name from GitHub without the characters nobody can see', async () => {
    const come = async (login: string, name: string) => {
      const who = gh.person(login, { name });
      const trip = await gh.trip(server.base, who, { code: server.code(), new: '1' });
      expect(trip.back.status, login).toBe(303);
      return server.ctx.db.prepare('SELECT name FROM users ORDER BY rowid DESC').get()!.name;
    };
    expect(await come('octo', 'Octo\u200b \u202eCat\u0007')).toBe('Octo Cat');
    expect(await come('hidden', '\u202e\u200b')).toBe('hidden');
    // Nor is anyone called as a MyPi is, which stands beside what it says (0.35).
    expect(await come('octobot', 'Ann’s MyPi')).toBe('octobot');
  });

  it('never joins GitHub to an account by email; only from that account’s own session', async () => {
    // Someone signed up with a password and an email that is also a GitHub account's.
    const octo = await signUp(server, 'Octo');
    const hub = gh.person('octo-gh', { email: 'OCTO@example.com' });
    const blocked = await gh.trip(server.base, hub, { code: server.code(), new: '1' });
    expect(blocked.back.status).toBe(409);
    expect(blocked.text).toContain('An account with this email already exists.');
    // If that account is not theirs, they can come in without the address (signup.test.ts).
    expect(blocked.text).toContain('Create an account without this address');
    // Nor from Octo's own signed-in browser without the password, which only Account → Security
    // asks for: a link is a way to sign in.
    const unasked = await gh.trip(server.base, hub, { next: '/app/account' }, octo.cookie);
    expect(unasked.back.status).toBe(409);
    expect(unasked.text).toContain('Account → Security');
    expect(server.ctx.db.prepare('SELECT user FROM identities').all()).toEqual([]);
    const asked = await fetch(`${server.base}/app/api/account/github/link`, {
      method: 'POST',
      headers: {
        cookie: octo.cookie,
        origin: server.base,
        'x-mypi-csrf': '1',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ password: 'correct horse battery' }),
    });
    const { url } = (await asked.json()) as { url: string };
    const flow = asked.headers.getSetCookie()[0]!.split(';')[0]!;
    const linked = await fetch(
      `${server.base}/auth/github/callback?code=${hub.code()}&state=${new URL(url).searchParams.get('state')}`,
      { redirect: 'manual', headers: { cookie: `${flow}; ${octo.cookie}` } },
    );
    expect(linked.status).toBe(303);
    expect(server.ctx.db.prepare('SELECT user FROM identities').get()).toEqual({ user: octo.id });
    const later = await gh.trip(server.base, hub);
    const me = await fetch(`${server.base}/app/api/me`, { headers: { cookie: later.session } });
    expect(((await me.json()) as { user: { id: string } }).user.id).toBe(octo.id);
  });

  it('a press on GitHub elsewhere does not end the trip of linking an account', async () => {
    // Someone opens a second tab, or a page in it loads a link to /auth/github: Ann's own trip, begun
    // under Account → Security, still comes home.
    const ann = await signUp(server, 'Ann');
    const hub = gh.person('ann-gh');
    const asked = await fetch(`${server.base}/app/api/account/github/link`, {
      method: 'POST',
      headers: {
        cookie: ann.cookie,
        origin: server.base,
        'x-mypi-csrf': '1',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ password: 'correct horse battery' }),
    });
    const { url } = (await asked.json()) as { url: string };
    const flow = asked.headers.getSetCookie()[0]!.split(';')[0]!;
    const nudge = await fetch(`${server.base}/auth/github?next=/app`, {
      redirect: 'manual',
      headers: { cookie: `${flow}; ${ann.cookie}` },
    });
    expect(nudge.headers.getSetCookie()).toEqual([]);
    const linked = await fetch(
      `${server.base}/auth/github/callback?code=${hub.code()}&state=${new URL(url).searchParams.get('state')}`,
      { redirect: 'manual', headers: { cookie: `${flow}; ${ann.cookie}` } },
    );
    expect(linked.status).toBe(303);
    expect(count('identities')).toBe(1);
  });

  it('someone whose account was turned off stays out', async () => {
    const octo = gh.person('octo');
    await gh.trip(server.base, octo, { code: server.code(), new: '1' });
    server.ctx.db.exec('UPDATE users SET disabled = 1');
    const back = await gh.trip(server.base, octo, { code: server.code(), new: '1' });
    expect(back.back.status).toBe(403);
    expect(back.text).toContain('This account is turned off.');
    expect(back.session).toBe('');
    expect(count('users')).toBe(1);
  });
});

describe('an invite, finished with GitHub', () => {
  it('counts as a code, and is used up', async () => {
    const { link, people } = await annsTeam();
    const url = await link();
    const octo = gh.person('octo', { name: 'Octo Cat' });
    const joined = await gh.trip(server.base, octo, { invite: url.split('/i/')[1]!, new: '1' });
    expect(joined.back.status).toBe(303);
    expect(people()).toEqual(['Ann', 'Octo Cat']);
    expect((await postForm(url, { action: 'join' })).status).toBe(410);
    // Used, it lets in nobody else, and no account is left behind.
    const late = await gh.trip(server.base, gh.person('late'), {
      invite: url.split('/i/')[1]!,
      new: '1',
    });
    expect(late.back.status).toBe(410);
    expect(late.text).toContain('already used');
    expect(count('users')).toBe(2);
  });

  it('works for someone GitHub has no checked address of, and says so to everybody else', async () => {
    const { link, people } = await annsTeam();
    const dara = gh.person('dara', { email: 'dara@example.com', verified: false });
    const joined = await gh.trip(server.base, dara, {
      invite: (await link()).split('/i/')[1]!,
      new: '1',
    });
    expect(joined.back.status).toBe(303);
    expect(people()).toEqual(['Ann', 'Dara']);
    // The address she typed at GitHub is not taken: nobody checked it. She has GitHub's own for her.
    expect(server.ctx.db.prepare("SELECT email FROM users WHERE name = 'Dara'").get()).toEqual({
      email: `${dara.id}+dara@users.noreply.github.com`,
    });
  });
});

describe('the "Continue with GitHub" button', () => {
  const BUTTON = /Continue with GitHub|\/auth\/github/;
  const page = async (base: string, path: string) => (await fetch(`${base}${path}`)).text();

  it('shows on MyPi Cloud, where its routes are', async () => {
    const { ann, link } = await annsTeam();
    for (const path of ['/', '/signin', '/signup', new URL(await link()).pathname]) {
      const text = await page(server.base, path);
      expect(text, path).toContain('Continue with GitHub');
      // A form, so no link does what it does.
      expect(text, path).not.toContain('href="/auth/github');
    }
    const me = await app<{ github: { enabled: boolean } }>(server.base, ann.cookie, 'GET', 'me');
    expect(me.body.github.enabled).toBe(true);
  });

  it('never shows on a team server, where they are not, even with the settings given', async () => {
    const data = join(dir.path, 'team');
    const team = await startServer({
      dir: join(data, 'server'),
      port: 0,
      name: 'Acme',
      github: gh.keys,
      fetch: gh.fetch,
    });
    try {
      const base = `http://127.0.0.1:${team.port}`;
      expect(team.ctx.github?.id).toBe(gh.keys.id);
      const link = invite(data, base);
      for (const path of ['/signin', '/signin?next=%2Fapp', new URL(link).pathname, '/']) {
        const text = await page(base, path);
        expect(text, path).not.toMatch(BUTTON);
        // The page itself is there, with its own way in.
        expect(text, path).toMatch(/Sign in|Join/);
      }
      // A wrong password draws the sign-in page again: still no button.
      const wrong = await postForm(`${base}/signin`, { email: 'a@example.com', password: 'x' });
      expect(await wrong.text()).not.toMatch(BUTTON);
      // GitHub sign-in stays off here: its routes do not exist.
      for (const path of ['/auth/github', '/auth/github?next=%2Fapp', '/auth/github/callback'])
        expect((await fetch(`${base}${path}`, { redirect: 'manual' })).status, path).toBe(404);
      expect((await pressGitHub(base)).res.status).toBe(404);
      // The dashboard's Account page offers no "Connect GitHub" either.
      const ann = await joinWithAccount(link, { name: 'Ann', email: 'ann@example.com' });
      const me = await app<{ github: unknown }>(base, ann.cookie, 'GET', 'me');
      expect(me.body.github).toEqual({ enabled: false, connected: false, link: false });
      expect(gh.calls).toEqual([]);
    } finally {
      await team.close().catch(() => {});
    }
  });
});
