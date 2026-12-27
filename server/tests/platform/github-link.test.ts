// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDb, startServer } from '@mypi/platform';
import { LINKED_ELSEWHERE, startFlow } from '../../packages/platform/src/cloud-pages.js';
import { lastCopyBefore, SCHEMA_COMPAT, SCHEMA_VERSION } from '../../packages/platform/src/db.js';
import {
  GITHUB_CALLS,
  GITHUB_ENV,
  type GithubEnv,
} from '../../packages/platform/src/github-app.js';
import { endSignIns } from '../../packages/platform/src/auth.js';
import { ASK_PASSWORD, SET_PASSWORD_FIRST } from '../../packages/platform/src/github-link.js';
import { app, cloudServer, pressGitHub, signUp, type Person } from '../helpers/cloud.js';
import { invite, joinWithAccount, postForm } from '../helpers/team.js';
import { tempDir } from '../helpers/tmp.js';

// A person links their GitHub account through the MyPi GitHub App (0.34), on MyPi Cloud and on a
// team server. GitHub is a stand-in through `fetch`: no network, and no real key. The App's key and
// secrets, each person's code and each person's token are made here, per run.
const PEM = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
  type: 'pkcs1',
  format: 'pem',
}) as string;
const HOOK = `hook-${randomBytes(12).toString('hex')}`;
const CLIENT = `client-${randomBytes(12).toString('hex')}`;
/** "Sign in with GitHub", MyPi Cloud's own two keys: not the App's. */
const SIGN_IN = { id: 'client-id', secret: `shh-${randomBytes(6).toString('hex')}` };
const API = 'https://api.github.com';
const WEB = 'https://github.com';

/** The password of everyone who signs up in these tests (helpers/cloud.ts). */
const PASSWORD = 'correct horse battery';

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
/** A person on GitHub: their number, login, token, and the codes GitHub handed them. */
interface Hub {
  id: number;
  login: string;
  token: string;
  codes: string[];
  /** A fresh code, as GitHub hands one over on each way back. Each works once. */
  code(): string;
}
interface Sent {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}
function standIn() {
  const calls: Sent[] = [];
  const people: Hub[] = [];
  const spent = new Set<string>();
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const sent: Sent = {
      url: String(input),
      method: init?.method ?? 'GET',
      headers: Object.fromEntries(new Headers(init?.headers)),
      body: typeof init?.body === 'string' ? init.body : '',
    };
    calls.push(sent);
    const at = new URL(sent.url);
    const path = `${at.origin}${at.pathname}`;
    const bearer = (sent.headers.authorization ?? '').replace(/^Bearer /, '');
    const holder = people.find((p) => p.token === bearer);
    if (sent.method === 'POST' && path === `${WEB}/login/oauth/access_token`) {
      const body = JSON.parse(sent.body) as Record<string, string>;
      const who = people.find((p) => p.codes.includes(body.code ?? ''));
      // The App's keys, or MyPi Cloud's sign-in keys: GitHub knows both.
      const good =
        (body.client_id === 'Iv1.env' && body.client_secret === CLIENT) ||
        (body.client_id === SIGN_IN.id && body.client_secret === SIGN_IN.secret);
      if (!who || !good || spent.has(body.code!)) return json({ error: 'bad_verification_code' });
      spent.add(body.code!);
      return json({ access_token: who.token, token_type: 'bearer', scope: '' });
    }
    if (sent.method === 'GET' && path === `${API}/user`)
      return holder
        ? json({ id: holder.id, login: holder.login, name: holder.login, type: 'User' })
        : json({ message: 'Bad credentials' }, 401);
    if (sent.method === 'GET' && path === `${API}/user/emails`)
      return holder
        ? json([{ email: `${holder.login}@example.com`, primary: true, verified: true }])
        : json({ message: 'Bad credentials' }, 401);
    return json({ message: 'Not Found' }, 404);
  }) as typeof globalThis.fetch;
  const person = (login: string): Hub => {
    const hub: Hub = {
      id: 501 + people.length,
      login,
      token: `ghu_${randomBytes(16).toString('hex')}`,
      codes: [],
      code() {
        const fresh = randomBytes(10).toString('hex');
        hub.codes.push(fresh);
        return fresh;
      },
    };
    people.push(hub);
    return hub;
  };
  return { fetch, calls, people, person };
}

let dir: { path: string; cleanup: () => Promise<void> };
let kept: Record<string, string | undefined>;
let logs: string[];
beforeEach(async () => {
  dir = await tempDir('mypi-github-link-');
  // The settings come from what a test gives, never from the machine the tests run on.
  kept = Object.fromEntries(GITHUB_ENV.map((name) => [name, process.env[name]]));
  for (const name of GITHUB_ENV) delete process.env[name];
  logs = [];
  for (const stream of [process.stdout, process.stderr])
    vi.spyOn(stream, 'write').mockImplementation((text) => {
      logs.push(String(text));
      return true;
    });
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const name of GITHUB_ENV)
    if (kept[name] === undefined) delete process.env[name];
    else process.env[name] = kept[name];
  await dir.cleanup();
});
/** The App's settings, as an operator's environment would give them. */
function appEnv(): GithubEnv {
  const file = join(dir.path, `key-${randomBytes(3).toString('hex')}.pem`);
  writeFileSync(file, PEM, { mode: 0o600 });
  chmodSync(file, 0o600);
  return {
    MYPI_GITHUB_APP_ID: '4242',
    MYPI_GITHUB_APP_SLUG: 'mypi-env',
    MYPI_GITHUB_APP_KEY_FILE: file,
    MYPI_GITHUB_APP_WEBHOOK_SECRET: HOOK,
    MYPI_GITHUB_APP_CLIENT_ID: 'Iv1.env',
    MYPI_GITHUB_APP_CLIENT_SECRET: CLIENT,
  };
}
/** A stand-in for the built dashboard, so the way back to Account → Security shows. */
function dashboard() {
  const assets = join(dir.path, 'assets');
  mkdirSync(assets, { recursive: true });
  writeFileSync(join(assets, 'index.html'), '<!doctype html><title>app</title>');
  return assets;
}
/** Every file under a folder, as text. */
function everythingIn(folder: string): string {
  const out: string[] = [];
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const full = join(folder, entry.name);
    out.push(
      entry.isDirectory()
        ? everythingIn(full)
        : `${full}\n${readFileSync(full).toString('latin1')}`,
    );
  }
  return out.join('\n');
}
const flowOf = (headers: Headers) =>
  headers
    .getSetCookie()
    .find((c) => c.startsWith('mypi_flow='))
    ?.split(';')[0] ?? '';
const FLOW_OVER = 'mypi_flow=; HttpOnly; Path=/; Max-Age=0';
const sessionOf = (res: Response) =>
  res.headers
    .getSetCookie()
    .find((c) => c.startsWith('mypi_s='))
    ?.split(';')[0] ?? '';

interface Github {
  enabled: boolean;
  connected: boolean;
  link: boolean;
  login?: string;
}
/** Someone signed in to a browser: their cookie, and their MyPi id. */
interface Who {
  cookie: string;
  id: string;
}
/**
 * One server, the stand-in GitHub, and the ways a browser goes: the button, GitHub, and back.
 * Every answer the server gave is kept, to search for secrets.
 */
function world(base: string, server: { ctx: { db: DatabaseSync; hits: Map<string, unknown> } }) {
  const seen: string[] = [];
  const keep = async (res: Response) => {
    const text = await res.text();
    seen.push(`${res.status} ${JSON.stringify([...res.headers])}\n${text}`);
    return text;
  };
  const { db } = server.ctx;
  /**
   * Press "Link GitHub" (or "Link another", with `replace`), with the password every account here
   * has unless `body` gives another.
   */
  const start = async (who: Who, body: Record<string, unknown> = {}, minute = true) => {
    if (minute) server.ctx.hits.clear();
    const res = await fetch(`${base}/app/api/account/github/link`, {
      method: 'POST',
      headers: {
        cookie: who.cookie,
        origin: base,
        'x-mypi-csrf': '1',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ password: PASSWORD, ...body }),
    });
    const text = await keep(res);
    const parsed = (res.ok ? JSON.parse(text) : {}) as { url?: string };
    const url = parsed.url ? new URL(parsed.url) : null;
    return {
      status: res.status,
      text,
      url,
      state: url?.searchParams.get('state') ?? '',
      flow: flowOf(res.headers),
    };
  };
  /** Come back from GitHub to the App's callback. */
  const back = async (who: Who | null, flow: string, query: Record<string, string>) => {
    const res = await fetch(`${base}/github/connected?${new URLSearchParams(query).toString()}`, {
      redirect: 'manual',
      headers: { cookie: [who?.cookie, flow].filter(Boolean).join('; ') },
    });
    const text = await keep(res);
    return { status: res.status, text, headers: res.headers };
  };
  /** The whole way for one person and one GitHub account. */
  const link = async (who: Who, hub: Hub, body: Record<string, unknown> = {}) => {
    const { state, flow } = await start(who, body);
    return back(who, flow, { code: hub.code(), state });
  };
  const me = async (who: Who) => {
    const res = await fetch(`${base}/app/api/me`, { headers: { cookie: who.cookie } });
    const text = await keep(res);
    return (JSON.parse(text) as { github: Github }).github;
  };
  const unlink = async (who: Who) => {
    const res = await fetch(`${base}/app/api/account/github`, {
      method: 'DELETE',
      headers: { cookie: who.cookie, origin: base, 'x-mypi-csrf': '1' },
    });
    const text = await keep(res);
    return { status: res.status, text };
  };
  const links = () =>
    db.prepare('SELECT subject, user, login FROM identities ORDER BY subject').all() as {
      subject: string;
      user: string;
      login: string | null;
    }[];
  const audits = (action: string) =>
    db.prepare('SELECT actor, target, detail FROM audit WHERE action = ? ORDER BY seq').all(action);
  return { seen, start, back, link, me, unlink, links, audits };
}

describe('linking GitHub on MyPi Cloud', () => {
  async function cloud(options: Parameters<typeof cloudServer>[1] = {}) {
    const gh = standIn();
    const server = await cloudServer(dir.path, {
      fetch: gh.fetch,
      assets: dashboard(),
      githubEnv: appEnv(),
      github: SIGN_IN,
      ...options,
    });
    return { gh, server, w: world(server.base, server) };
  }

  it('links through the App, names the account, signs in with it, and unlinks', async () => {
    const { gh, server, w } = await cloud();
    try {
      const ann = await signUp(server, 'Ann');
      const hub = gh.person('ann-gh');
      expect(await w.me(ann)).toEqual({ enabled: true, connected: false, link: true });
      // The button: GitHub's "who are you" with the App's client id, back to the App's one address.
      const started = await w.start(ann);
      expect(started.status).toBe(200);
      expect(`${started.url!.origin}${started.url!.pathname}`).toBe(`${WEB}/login/oauth/authorize`);
      expect(started.url!.searchParams.get('client_id')).toBe('Iv1.env');
      expect(started.url!.searchParams.get('redirect_uri')).toBe(`${server.base}/github/connected`);
      expect(started.state).toMatch(/^link\./);
      expect(started.flow).toBe(`mypi_flow=${started.state}`);
      const done = await w.back(ann, started.flow, { code: hub.code(), state: started.state });
      expect(done.status).toBe(303);
      expect(done.headers.get('location')).toBe('/app#/account/security');
      expect(done.headers.getSetCookie()).toContain(FLOW_OVER);
      expect(w.links()).toEqual([{ subject: String(hub.id), user: ann.id, login: 'ann-gh' }]);
      expect(await w.me(ann)).toEqual({
        enabled: true,
        connected: true,
        link: true,
        login: 'ann-gh',
      });
      // Only the App's two calls: the code for a token, and who that is.
      expect(gh.calls.map((c) => `${c.method} ${c.url}`)).toEqual([
        `POST ${WEB}/login/oauth/access_token`,
        `GET ${API}/user`,
      ]);
      // On MyPi Cloud the link is also a way to sign in: "Sign in with GitHub" finds Ann.
      gh.calls.length = 0;
      const { state, flow } = await pressGitHub(server.base, { next: '/app' });
      const signed = await fetch(
        `${server.base}/auth/github/callback?${new URLSearchParams({ code: hub.code(), state })}`,
        { redirect: 'manual', headers: { cookie: flow } },
      );
      expect(signed.status).toBe(303);
      const session = sessionOf(signed);
      expect(session).toBeTruthy();
      const meAgain = await app<{ user: { id: string } }>(server.base, session, 'GET', 'me');
      expect(meAgain.body.user.id).toBe(ann.id);
      // Unlink: the row goes, with one audit row each way and no GitHub login in either.
      const gone = await w.unlink(ann);
      expect(gone).toMatchObject({ status: 200 });
      expect(w.links()).toEqual([]);
      expect(await w.me(ann)).toEqual({ enabled: true, connected: false, link: true });
      expect(w.audits('user.github.link')).toEqual([{ actor: ann.id, target: null, detail: null }]);
      expect(w.audits('user.github.unlink')).toEqual([
        { actor: ann.id, target: null, detail: null },
      ]);
      const audit = JSON.stringify(server.ctx.db.prepare('SELECT * FROM audit').all());
      expect(audit).not.toContain('ann-gh');
      // GitHub's number as a number of its own: a time in milliseconds may hold its digits.
      expect(audit).not.toMatch(new RegExp(`(?<!\\d)${hub.id}(?!\\d)`));
      // Nothing is left to unlink.
      expect((await w.unlink(ann)).status).toBe(404);
    } finally {
      await server.close().catch(() => {});
    }
  });

  it('refuses to unlink GitHub while it is the only way to sign in, until a password is set', async () => {
    const { gh, server, w } = await cloud();
    try {
      const octo = gh.person('octo');
      // Octo signs up with GitHub, through the sign-in keys: no password. The login is kept too.
      const { state, flow } = await pressGitHub(server.base, { code: server.code(), new: '1' });
      const signed = await fetch(
        `${server.base}/auth/github/callback?${new URLSearchParams({ code: octo.code(), state })}`,
        { redirect: 'manual', headers: { cookie: flow } },
      );
      expect(signed.status).toBe(303);
      const who = { cookie: sessionOf(signed), id: w.links()[0]!.user };
      expect(w.links()).toEqual([{ subject: String(octo.id), user: who.id, login: 'octo' }]);
      expect(await w.me(who)).toMatchObject({ connected: true, login: 'octo' });
      const refused = await w.unlink(who);
      expect(refused.status).toBe(409);
      expect(refused.text).toContain(SET_PASSWORD_FIRST);
      expect(w.links()).toHaveLength(1);
      expect(w.audits('user.github.unlink')).toEqual([]);
      // With a password set, GitHub can go.
      const set = await app(server.base, who.cookie, 'POST', 'account/password', {
        next: 'correct horse battery',
      });
      expect(set.status).toBe(200);
      expect((await w.unlink(who)).status).toBe(200);
      expect(w.links()).toEqual([]);
    } finally {
      await server.close().catch(() => {});
    }
  });

  it('asks for the password before linking, as a link is a way to sign in', async () => {
    const { gh, server, w } = await cloud();
    try {
      const ann = await signUp(server, 'Ann');
      const hub = gh.person('ann-gh');
      // Without it, or with a wrong one: no trip to GitHub begins, and nothing is linked.
      const none = await w.start(ann, { password: undefined });
      expect(none).toMatchObject({ status: 400, url: null, flow: '' });
      expect(none.text).toContain(ASK_PASSWORD);
      const wrong = await w.start(ann, { password: 'not the password' });
      expect(wrong).toMatchObject({ status: 400, url: null, flow: '' });
      expect(wrong.text).toContain('The password is wrong.');
      expect(server.ctx.db.prepare('SELECT COUNT(*) AS n FROM flows').get()).toEqual({ n: 0 });
      // Five tries a minute, counted together with changing the password. The clock stands still
      // for them: a minute that turns over in the middle would start the count again.
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
      server.ctx.hits.clear();
      const change = (current: string) =>
        app(server.base, ann.cookie, 'POST', 'account/password', { current, next: PASSWORD });
      for (let i = 0; i < 3; i++) expect((await change('not it')).status).toBe(400);
      for (let i = 0; i < 2; i++)
        expect((await w.start(ann, { password: 'not it' }, false)).status).toBe(400);
      expect((await w.start(ann, {}, false)).status).toBe(429);
      expect((await change(PASSWORD)).status).toBe(429);
      clock.mockRestore();
      // Asked without a password, nothing is counted: the page asks for it first.
      server.ctx.hits.clear();
      for (let i = 0; i < 6; i++) await w.start(ann, { password: '' }, false);
      expect((await w.link(ann, hub)).status).toBe(303);
      // Another account in its place is asked for in the same way.
      const second = gh.person('ann-work');
      expect((await w.start(ann, { replace: true, password: 'not it' })).status).toBe(400);
      expect(w.links()).toEqual([{ subject: String(hub.id), user: ann.id, login: 'ann-gh' }]);
      expect((await w.link(ann, second, { replace: true })).status).toBe(303);
      expect(w.links()).toMatchObject([{ login: 'ann-work' }]);
      // An account without a password has none to give: GitHub is how it signs in.
      server.ctx.db.prepare('UPDATE users SET password = NULL WHERE id = ?').run(ann.id);
      expect((await w.start(ann, { replace: true, password: undefined })).status).toBe(200);
      // No password is ever in an answer or the log.
      for (const text of [w.seen.join('\n'), logs.join('')]) expect(text).not.toContain(PASSWORD);
    } finally {
      await server.close().catch(() => {});
    }
  });

  it('links nothing for a browser that was signed out while GitHub answered', async () => {
    let during = () => {};
    const gh = standIn();
    const { server, w } = await cloud({
      fetch: (async (input, init) => {
        const answer = await gh.fetch(input as string, init);
        if (String(input) === `${API}/user`) during();
        return answer;
      }) as typeof globalThis.fetch,
    });
    try {
      // Someone has Ann's password and a browser of hers. She sets a new password while they link.
      const ann = await signUp(server, 'Ann');
      const hub = gh.person('somebody');
      during = () => endSignIns(server.ctx.db, ann.id);
      const done = await w.link(ann, hub);
      expect(done.status).toBe(401);
      expect(done.text).toContain('You are signed out. Nothing was linked.');
      expect(done.headers.getSetCookie()).toContain(FLOW_OVER);
      expect(w.links()).toEqual([]);
    } finally {
      await server.close();
    }
  });

  it('"Sign in with GitHub" from a signed-in browser links nothing past the password', async () => {
    const { gh, server, w } = await cloud();
    try {
      const ann = await signUp(server, 'Ann');
      const theirs = gh.person('someone');
      const { state, flow } = await pressGitHub(server.base, { next: '/app' }, ann.cookie);
      const back = await fetch(
        `${server.base}/auth/github/callback?${new URLSearchParams({ code: theirs.code(), state })}`,
        { redirect: 'manual', headers: { cookie: `${ann.cookie}; ${flow}` } },
      );
      expect(back.status).toBe(409);
      expect(await back.text()).toContain('link it under Account → Security, which asks for');
      expect(sessionOf(back)).toBe('');
      expect(w.links()).toEqual([]);
    } finally {
      await server.close().catch(() => {});
    }
  });

  it('without an App, links through "Sign in with GitHub", after the password', async () => {
    const { gh, server, w } = await cloud({ githubEnv: {} });
    try {
      const ann = await signUp(server, 'Ann');
      const hub = gh.person('ann-gh');
      expect(await w.me(ann)).toEqual({ enabled: true, connected: false, link: false });
      expect((await w.start(ann, { password: 'not it' })).status).toBe(400);
      const finish = async (who: Who | null, code: string, trip: { state: string; flow: string }) =>
        fetch(
          `${server.base}/auth/github/callback?${new URLSearchParams({ code, state: trip.state })}`,
          {
            redirect: 'manual',
            headers: { cookie: [who?.cookie, trip.flow].filter(Boolean).join('; ') },
          },
        );
      const started = await w.start(ann);
      expect(started.url!.searchParams.get('client_id')).toBe(SIGN_IN.id);
      expect(started.url!.searchParams.get('redirect_uri')).toBe(
        `${server.base}/auth/github/callback`,
      );
      expect((await finish(ann, hub.code(), started)).status).toBe(303);
      expect(w.links()).toEqual([{ subject: String(hub.id), user: ann.id, login: 'ann-gh' }]);
      expect(w.audits('user.github.link')).toEqual([{ actor: ann.id, target: null, detail: null }]);
      // One link a person: this way replaces none.
      const more = await w.start(ann, { replace: true });
      expect(more.status).toBe(409);
      expect(more.text).toContain('Unlink it first.');
      // Bob's trip links only Bob, in Bob's browser: Ann's GitHub account signs nobody in on it.
      const bob = await signUp(server, 'Bob');
      const taken = await finish(bob, hub.code(), await w.start(bob));
      expect(taken.status).toBe(409);
      expect(await taken.text()).toContain(LINKED_ELSEWHERE);
      expect(sessionOf(taken)).toBe('');
      for (const who of [ann, null]) {
        const other = await finish(who, gh.person('bob-gh').code(), await w.start(bob));
        expect(other.status).toBe(400);
        expect(sessionOf(other)).toBe('');
      }
      expect(w.links()).toHaveLength(1);
      expect((await w.unlink(ann)).status).toBe(200);
      expect(w.links()).toEqual([]);
    } finally {
      await server.close().catch(() => {});
    }
  });

  it('keeps one link a person: another replaces it only when the page asked', async () => {
    const { gh, server, w } = await cloud();
    try {
      const ann = await signUp(server, 'Ann');
      const first = gh.person('ann-gh');
      const second = gh.person('ann-work');
      expect((await w.link(ann, first)).status).toBe(303);
      // Without the person's yes, the button does not start.
      const unasked = await w.start(ann);
      expect(unasked.status).toBe(409);
      expect(unasked.flow).toBe('');
      // With it, the new account replaces the old one.
      expect((await w.link(ann, second, { replace: true })).status).toBe(303);
      expect(w.links()).toEqual([{ subject: String(second.id), user: ann.id, login: 'ann-work' }]);
      expect(w.audits('user.github.link')).toEqual([
        { actor: ann.id, target: null, detail: null },
        { actor: ann.id, target: null, detail: '{"replaced":true}' },
      ]);
      // The same account again keeps the link and takes its login as GitHub has it now.
      second.login = 'ann-renamed';
      expect((await w.link(ann, second, { replace: true })).status).toBe(303);
      expect(w.links()).toEqual([
        { subject: String(second.id), user: ann.id, login: 'ann-renamed' },
      ]);
      // A link made while a flow was out is not replaced without the person's yes.
      const out = await w.start(ann, { replace: true });
      server.ctx.db.prepare('DELETE FROM identities').run();
      const flow = await w.start(ann);
      expect(flow.status).toBe(200);
      server.ctx.db
        .prepare(
          "INSERT INTO identities(provider, subject, user, created, login) VALUES ('github', '999', ?, 1, 'other')",
        )
        .run(ann.id);
      const raced = await w.back(ann, flow.flow, { code: first.code(), state: flow.state });
      expect(raced.status).toBe(409);
      expect(raced.text).toContain('Your MyPi account is linked to another GitHub account');
      expect(w.links()).toEqual([{ subject: '999', user: ann.id, login: 'other' }]);
      // The flow that said yes still works.
      expect((await w.back(ann, out.flow, { code: first.code(), state: out.state })).status).toBe(
        303,
      );
      expect(w.links()).toEqual([{ subject: String(first.id), user: ann.id, login: 'ann-gh' }]);
    } finally {
      await server.close().catch(() => {});
    }
  });

  it('refuses a GitHub account that is linked to another MyPi account, and changes nothing', async () => {
    const { gh, server, w } = await cloud();
    try {
      const ann = await signUp(server, 'Ann');
      const bob = await signUp(server, 'Bob');
      const hub = gh.person('ann-gh');
      expect((await w.link(ann, hub)).status).toBe(303);
      const before = w.links();
      const taken = await w.link(bob, hub);
      expect(taken.status).toBe(409);
      expect(taken.text).toContain(LINKED_ELSEWHERE);
      expect(taken.headers.getSetCookie()).toContain(FLOW_OVER);
      expect(w.links()).toEqual(before);
      expect(await w.me(bob)).toEqual({ enabled: true, connected: false, link: true });
      expect(w.audits('user.github.link')).toEqual([{ actor: ann.id, target: null, detail: null }]);
      // "Sign in with GitHub" from Bob's browser does not move it either: it signs in as Ann.
      const { state, flow } = await pressGitHub(server.base, { next: '/app' }, bob.cookie);
      const back = await fetch(
        `${server.base}/auth/github/callback?${new URLSearchParams({ code: hub.code(), state })}`,
        { redirect: 'manual', headers: { cookie: `${bob.cookie}; ${flow}` } },
      );
      expect(back.status).toBe(303);
      expect(w.links()).toEqual(before);
    } finally {
      await server.close().catch(() => {});
    }
  });

  it('refuses a flow another person started, a stolen one, a stale one and a used one', async () => {
    const { gh, server, w } = await cloud();
    try {
      const ann = await signUp(server, 'Ann');
      const bob = await signUp(server, 'Bob');
      const hub = gh.person('ann-gh');
      const AGAIN = 'That took too long, or this link was used before. Nothing was linked.';
      // From another browser, without the flow's cookie: refused, and Ann's flow goes on.
      const hers = await w.start(ann);
      const stolen = await w.back(bob, '', { code: hub.code(), state: hers.state });
      expect(stolen.status).toBe(400);
      expect(stolen.text).toContain(AGAIN);
      expect(stolen.headers.getSetCookie()).not.toContain(FLOW_OVER);
      // In Ann's browser, finished by Bob: refused, and the flow is used up.
      const finishedByBob = await w.back(bob, hers.flow, { code: hub.code(), state: hers.state });
      expect(finishedByBob.status).toBe(400);
      expect(finishedByBob.text).toContain(AGAIN);
      expect((await w.back(ann, hers.flow, { code: hub.code(), state: hers.state })).status).toBe(
        400,
      );
      expect(w.links()).toEqual([]);
      // Signed out on the way back: nothing happens, and the flow waits.
      const signedOut = await w.start(ann);
      const nobody = await w.back(null, signedOut.flow, {
        code: hub.code(),
        state: signedOut.state,
      });
      expect(nobody.status).toBe(401);
      expect(nobody.text).toContain('Sign in to MyPi first.');
      // Too late: the flow lived ten minutes.
      const late = await w.start(ann);
      server.ctx.db.prepare('UPDATE flows SET expires = 1').run();
      expect((await w.back(ann, late.flow, { code: hub.code(), state: late.state })).status).toBe(
        400,
      );
      // Used: the same answer twice links once.
      const once = await w.start(ann);
      const code = hub.code();
      expect((await w.back(ann, once.flow, { code, state: once.state })).status).toBe(303);
      const twice = await w.back(ann, once.flow, { code, state: once.state });
      expect(twice.status).toBe(400);
      expect(twice.text).toContain(AGAIN);
      expect(w.links()).toEqual([{ subject: String(hub.id), user: ann.id, login: 'ann-gh' }]);
      expect(w.audits('user.github.link')).toHaveLength(1);
      // GitHub said no, or sent no code: nothing linked.
      await w.unlink(ann);
      const denied = await w.start(ann);
      const no = await w.back(ann, denied.flow, { error: 'access_denied', state: denied.state });
      expect(no.status).toBe(400);
      expect(no.text).toContain('GitHub says you did not allow it, so nothing was linked.');
      const empty = await w.start(ann);
      expect((await w.back(ann, empty.flow, { state: empty.state })).status).toBe(400);
      const wrong = await w.start(ann);
      const refused = await w.back(ann, wrong.flow, { code: 'not-a-code', state: wrong.state });
      expect(refused.status).toBe(400);
      expect(refused.text).toContain('GitHub did not accept the code.');
      expect(w.links()).toEqual([]);
    } finally {
      await server.close().catch(() => {});
    }
  });

  it('keeps the kinds of flow apart: a link is no sign-in and no team connection', async () => {
    const { gh, server, w } = await cloud();
    try {
      const ann = await signUp(server, 'Ann');
      const hub = gh.person('ann-gh');
      // A link's answer sent to "Sign in with GitHub" signs nobody in and links nothing.
      const linking = await w.start(ann);
      const signin = await fetch(
        `${server.base}/auth/github/callback?${new URLSearchParams({ code: hub.code(), state: linking.state })}`,
        { redirect: 'manual', headers: { cookie: linking.flow } },
      );
      expect(signin.status).toBe(400);
      expect(sessionOf(signin)).toBe('');
      // A link's answer posted as a team's choice of account connects nothing and links nothing.
      const choice = await w.start(ann);
      const posted = await postForm(
        `${server.base}/github/connected`,
        { state: choice.state, installation: '7001' },
        `${ann.cookie}; ${choice.flow}`,
      );
      expect(posted.status).toBe(400);
      // A flow of another kind under a link's state is not finished as a link.
      const team = (
        await app<{ id: string }>(server.base, ann.cookie, 'POST', 'teams', { name: 'Acme' })
      ).body;
      const other = startFlow(
        server.ctx,
        { kind: 'github-connect', team: team.id, user: ann.id },
        'link.',
      );
      const asLink = await w.back(ann, `mypi_flow=${other}`, { code: hub.code(), state: other });
      expect(asLink.status).toBe(400);
      expect(asLink.text).toContain('Nothing was linked.');
      expect(w.links()).toEqual([]);
      expect(server.ctx.db.prepare('SELECT COUNT(*) AS n FROM team_github').get()).toEqual({
        n: 0,
      });
    } finally {
      await server.close().catch(() => {});
    }
  });

  it('never keeps, logs or answers with the token', async () => {
    const { gh, server, w } = await cloud();
    try {
      const ann = await signUp(server, 'Ann');
      const bob = await signUp(server, 'Bob');
      const one = gh.person('ann-gh');
      const two = gh.person('ann-work');
      await w.link(ann, one);
      await w.link(bob, one);
      await w.link(ann, two, { replace: true });
      await w.me(ann);
      await w.unlink(ann);
      await w.link(ann, one, {});
      await w.me(ann);
      const exported = await fetch(`${server.base}/app/api/account/export`, {
        headers: { cookie: ann.cookie },
      });
      w.seen.push(await exported.text());
      await server.backup();
      const tables = (
        server.ctx.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
          name: string;
        }[]
      ).map((t) => t.name);
      const places: Record<string, string> = {
        responses: w.seen.join('\n'),
        logs: logs.join(''),
        files: everythingIn(join(dir.path, 'server')),
        ...Object.fromEntries(
          tables.map((table) => [
            `table ${table}`,
            JSON.stringify(server.ctx.db.prepare(`SELECT * FROM "${table}"`).all()),
          ]),
        ),
      };
      expect(places.files).toContain('backups');
      expect(places['table identities']).toContain('ann-gh');
      const secrets = [
        ...gh.people.flatMap((person) => [person.token, ...person.codes]),
        CLIENT,
        HOOK,
        SIGN_IN.secret,
        PEM.trim().split('\n')[3]!,
      ];
      // They were really used: GitHub saw each person's token.
      const sent = JSON.stringify(gh.calls);
      for (const person of gh.people) expect(sent).toContain(person.token);
      for (const [place, content] of Object.entries(places))
        for (const secret of secrets)
          expect(content.includes(secret), `${place} holds a secret`).toBe(false);
      // Every call was on the fixed list, under its own name: the code for a token, and who.
      const listed = new Set<string>(Object.values(GITHUB_CALLS).map((call) => call.path));
      for (const call of gh.calls) expect(listed.has(new URL(call.url).pathname)).toBe(true);
    } finally {
      await server.close().catch(() => {});
    }
  });

  it('deleting the account removes its link', async () => {
    const { gh, server, w } = await cloud();
    try {
      const ann = await signUp(server, 'Ann');
      await w.link(ann, gh.person('ann-gh'));
      expect(w.links()).toHaveLength(1);
      const gone = await app(server.base, ann.cookie, 'POST', 'account/delete', {
        confirm: ann.email,
      });
      expect(gone.status).toBe(200);
      expect(w.links()).toEqual([]);
    } finally {
      await server.close().catch(() => {});
    }
  });
});

describe('linking GitHub on a team server', () => {
  async function team(withApp: boolean) {
    const gh = standIn();
    const data = join(dir.path, 'team');
    const server = await startServer({
      dir: join(data, 'server'),
      port: 0,
      name: 'Acme',
      fetch: gh.fetch,
      assets: dashboard(),
      // The sign-in keys are given too: a team server has no "Sign in with GitHub" all the same.
      github: SIGN_IN,
      ...(withApp ? { githubEnv: appEnv() } : {}),
    });
    const base = `http://127.0.0.1:${server.port}`;
    const join_ = async (name: string): Promise<Person> => {
      const joined = await joinWithAccount(invite(data, base), {
        name,
        email: `${name.toLowerCase()}@example.com`,
      });
      const me = await app<{ user: { id: string } }>(base, joined.cookie, 'GET', 'me');
      return { name, email: `${name.toLowerCase()}@example.com`, ...joined, id: me.body.user.id };
    };
    return { gh, server, base, w: world(base, server), join: join_ };
  }

  it('links through the App, names the account and unlinks, with no sign-in', async () => {
    const { gh, server, base, w, join: joinAs } = await team(true);
    try {
      const ann = await joinAs('Ann');
      const hub = gh.person('ann-gh');
      expect(await w.me(ann)).toEqual({ enabled: false, connected: false, link: true });
      // GitHub is no way to sign in here, so no password is asked for.
      expect((await w.start(ann, { password: undefined })).status).toBe(200);
      const done = await w.link(ann, hub, { password: undefined });
      expect(done.status).toBe(303);
      expect(done.headers.get('location')).toBe('/app#/account/security');
      expect(await w.me(ann)).toEqual({
        enabled: false,
        connected: true,
        link: true,
        login: 'ann-gh',
      });
      expect(w.links()).toEqual([{ subject: String(hub.id), user: ann.id, login: 'ann-gh' }]);
      // A link here is no way to sign in: there is no "Sign in with GitHub" on a team server.
      for (const path of ['/auth/github', '/auth/github/callback'])
        expect((await fetch(`${base}${path}`, { redirect: 'manual' })).status, path).toBe(404);
      expect((await pressGitHub(base, { next: '/app' })).res.status).toBe(404);
      // A second person cannot take the same GitHub account.
      const bob = await joinAs('Bob');
      const taken = await w.link(bob, hub);
      expect(taken.status).toBe(409);
      expect(taken.text).toContain(LINKED_ELSEWHERE);
      // Unlink works here with a password or without: GitHub is no way to sign in.
      expect((await w.unlink(ann)).status).toBe(200);
      expect(w.links()).toEqual([]);
      expect(w.audits('user.github.unlink')).toEqual([
        { actor: ann.id, target: null, detail: null },
      ]);
    } finally {
      await server.close().catch(() => {});
    }
  });

  it('without an App: no way to link, and a link made before is seen and taken away', async () => {
    const { gh, server, base, w, join: joinAs } = await team(false);
    try {
      const ann = await joinAs('Ann');
      expect(await w.me(ann)).toEqual({ enabled: false, connected: false, link: false });
      const started = await w.start(ann);
      expect(started.status).toBe(404);
      expect(started.flow).toBe('');
      expect((await w.unlink(ann)).status).toBe(404);
      // A way back that claims to be a link finds no App, and starts nothing.
      const back = await w.back(ann, '', { code: 'abc', state: 'link.abc' });
      expect(back.status).toBe(404);
      expect(back.text).toContain('This server has no GitHub App yet.');
      // One made while the server had an App: Ann sees which account it is, and unlinks it.
      server.ctx.db
        .prepare(
          "INSERT INTO identities(provider, subject, user, created, login) VALUES ('github', '42', ?, 1, 'ann-gh')",
        )
        .run(ann.id);
      expect(await w.me(ann)).toEqual({
        enabled: false,
        connected: true,
        link: false,
        login: 'ann-gh',
      });
      const bob = await joinAs('Bob');
      expect((await w.unlink(bob)).status).toBe(404);
      expect((await w.unlink(ann)).status).toBe(200);
      expect(w.links()).toEqual([]);
      expect(gh.calls).toEqual([]);
      expect(base).toMatch(/^http:/);
    } finally {
      await server.close().catch(() => {});
    }
  });
});

describe('data made by 0.33.0', () => {
  const fixture = fileURLToPath(new URL('../fixtures/server-0.33.0.sqlite', import.meta.url));
  it('gains the login column, empty, and a link made before fills it', async () => {
    const data = join(dir.path, 'server');
    mkdirSync(data, { recursive: true });
    copyFileSync(fixture, join(data, 'server.sqlite'));
    // A link made by the old "Sign in with GitHub", as 0.33.0 wrote one: no login.
    const before = new DatabaseSync(join(data, 'server.sqlite'));
    expect(before.prepare('PRAGMA user_version').get()).toEqual({ user_version: 10 });
    const bobId = String(
      (
        before.prepare("SELECT id FROM users WHERE email = 'bob@example.com'").get() as {
          id: string;
        }
      ).id,
    );
    before
      .prepare(
        "INSERT OR IGNORE INTO identities(provider, subject, user, created) VALUES ('github', '601', ?, ?)",
      )
      .run(bobId, Date.now());
    before.close();
    const db = openDb(data);
    try {
      expect(SCHEMA_VERSION).toBe(15);
      expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 15 });
      // Additive: the release before still runs on this data.
      expect(SCHEMA_COMPAT).toBe(2);
      expect(
        (db.prepare('PRAGMA table_info(identities)').all() as { name: string }[]).map(
          (c) => c.name,
        ),
      ).toEqual(['provider', 'subject', 'user', 'created', 'login']);
      expect(db.prepare('SELECT subject, user, login FROM identities').all()).toEqual([
        { subject: '601', user: bobId, login: null },
      ]);
      expect(db.prepare('SELECT COUNT(*) AS n FROM records').get()).toEqual({ n: 4 });
    } finally {
      db.close();
    }
    expect(lastCopyBefore(data)).toMatch(/server-before-v10-/);
    // The server runs on it. Bob signs in with his password, and sees a link with no name yet.
    const gh = standIn();
    const server = await cloudServer(dir.path, {
      fetch: gh.fetch,
      githubEnv: appEnv(),
      github: SIGN_IN,
    });
    try {
      const w = world(server.base, server);
      const signin = await postForm(`${server.base}/signin`, {
        email: 'bob@example.com',
        password: 'fixture-password-1234',
      });
      expect(signin.status).toBe(303);
      const bob = { cookie: sessionOf(signin), id: bobId };
      expect(await w.me(bob)).toEqual({ enabled: true, connected: true, link: true });
      // Linking the same GitHub account again names it, and replaces nothing.
      const hub = gh.person('bob-gh');
      hub.id = 601;
      const again = { replace: true, password: 'fixture-password-1234' };
      expect((await w.link(bob, hub, again)).status).toBe(200);
      expect(w.links()).toEqual([{ subject: '601', user: bobId, login: 'bob-gh' }]);
      expect(await w.me(bob)).toMatchObject({ connected: true, login: 'bob-gh' });
      expect(w.audits('user.github.link')).toEqual([{ actor: bobId, target: null, detail: null }]);
    } finally {
      await server.close().catch(() => {});
    }
  });
});
