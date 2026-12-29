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
import { exportTeam, joinTeam, openDb, serverCli, startServer } from '@mypi/platform';
import { endSignIns } from '../../packages/platform/src/auth.js';
import { SCHEMA_COMPAT, SCHEMA_VERSION } from '../../packages/platform/src/db.js';
import {
  GITHUB_ENV,
  GithubError,
  githubLinks,
  heldInstallationTokens,
  installationToken,
  loadGithubApp,
  type GithubEnv,
} from '../../packages/platform/src/github-app.js';
import {
  connectInstallation,
  dropForgottenTokens,
  githubFor,
  installationFor,
  installationRemoved,
  installationSeen,
  installationSuspended,
  NotAnOwner,
  reachesNothing,
  readInstallation,
  repoKey,
  repositoryGone,
  teamsCovering,
} from '../../packages/platform/src/github-installations.js';
import { hintLimits, installationHintsIdle } from '../../packages/platform/src/github-events.js';
import { stopStartingPoints } from '../../packages/platform/src/github-start.js';
import {
  app,
  cloudServer,
  joinByInvite,
  pressGitHub,
  signUp,
  v1,
  type Person,
} from '../helpers/cloud.js';
import { later } from '../helpers/later.js';
import { invite, joinWithAccount, postForm } from '../helpers/team.js';
import { tempDir } from '../helpers/tmp.js';

// A team connects GitHub, with GitHub itself replaced by a stand-in: no network, no real key.
// The App's key and secrets, each person's code and each person's token are made here, per run.
const PEM = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
  type: 'pkcs1',
  format: 'pem',
}) as string;
const HOOK = `hook-${randomBytes(12).toString('hex')}`;
const CLIENT = `client-${randomBytes(12).toString('hex')}`;
const API = 'https://api.github.com';
const WEB = 'https://github.com';
const APP_ID = 4242;

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
/** GitHub's number for a repository: one per name here, whoever lists it and in whatever case. */
const numbers = new Map<string, number>();
const repoNumber = (full: string) => {
  const name = full.toLowerCase();
  if (!numbers.has(name)) numbers.set(name, 9001 + numbers.size);
  return numbers.get(name)!;
};
const repoId = (full: string) => String(repoNumber(full));
interface Sent {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}
/** One installation as GitHub lists it for a person. */
const installed = (id: number, login: string, extra: Record<string, unknown> = {}) => ({
  id,
  app_id: APP_ID,
  account: { login, type: 'Organization' },
  repository_selection: 'all',
  suspended_at: null,
  ...extra,
});
/** A person on GitHub: the installations they can reach, their token, and the codes they got. */
interface Hub {
  /** Their account's number on GitHub. */
  id: number;
  token: string;
  installations: Record<string, unknown>[];
  /**
   * The repositories of an installation they can reach, by its id: full names, or whole entries
   * as GitHub would send them. Not set: `api` and `tool` of the installation's account.
   */
  repos: Record<string, (string | Record<string, unknown> | null)[]>;
  /** A fresh code, as GitHub hands one over on each way back. Each works once. */
  code(): string;
  codes: string[];
}
function standIn() {
  const calls: Sent[] = [];
  const people: Hub[] = [];
  const spent = new Set<string>();
  /** Installations GitHub no longer knows, and what a repository call answers. */
  const gone = new Set<string>();
  const state = {
    pulls: 200,
    tokens: 0,
    /** The list of repositories: a page that fails, and a total other than the list's length. */
    reach: { fail: null as { page: number; status: number } | null, total: null as unknown },
    /** What happens on the server while GitHub answers a person's list of installations. */
    during: null as (() => void) | null,
    /** Which installation each installation token was made for. */
    tokenOf: new Map<string, string>(),
    /** What an installation reaches, as it lists them for itself, by its id. Not set: 404. */
    reaches: {} as Record<string, string[]>,
  };
  const stub = (async (input: string | URL | Request, init?: RequestInit) => {
    const sent: Sent = {
      url: String(input),
      method: init?.method ?? 'GET',
      headers: Object.fromEntries(new Headers(init?.headers)),
      body: typeof init?.body === 'string' ? init.body : '',
    };
    calls.push(sent);
    const at = new URL(sent.url);
    const path = `${at.origin}${at.pathname}`;
    if (sent.method === 'POST' && path === `${WEB}/login/oauth/access_token`) {
      const body = JSON.parse(sent.body) as Record<string, string>;
      const who = people.find((p) => p.codes.includes(body.code ?? ''));
      const good = body.client_id === 'Iv1.env' && body.client_secret === CLIENT;
      if (!who || !good || spent.has(body.code!)) return json({ error: 'bad_verification_code' });
      spent.add(body.code!);
      return json({ access_token: who.token, token_type: 'bearer', scope: '' });
    }
    if (sent.method === 'GET' && path === `${API}/user`) {
      const who = people.find((p) => sent.headers.authorization === `Bearer ${p.token}`);
      return who ? json({ id: who.id, login: 'someone' }) : json({ message: 'no' }, 401);
    }
    if (sent.method === 'GET' && path === `${API}/user/installations`) {
      const who = people.find((p) => sent.headers.authorization === `Bearer ${p.token}`);
      if (!who) return json({ message: 'Bad credentials' }, 401);
      state.during?.();
      const per = Number(at.searchParams.get('per_page'));
      const page = Number(at.searchParams.get('page'));
      return json({
        total_count: who.installations.length,
        installations: who.installations.slice((page - 1) * per, page * per),
      });
    }
    const reach = /^\/user\/installations\/(\d+)\/repositories$/.exec(at.pathname);
    if (sent.method === 'GET' && reach) {
      const who = people.find((p) => sent.headers.authorization === `Bearer ${p.token}`);
      if (!who) return json({ message: 'Bad credentials' }, 401);
      const listed = who.installations.find((one) => String(one.id) === reach[1]) as
        | { account?: { login?: string } }
        | undefined;
      if (!listed) return json({ message: 'Not Found' }, 404);
      const per = Number(at.searchParams.get('per_page'));
      const page = Number(at.searchParams.get('page'));
      if (state.reach.fail?.page === page)
        return json({ message: `no ${who.token}` }, state.reach.fail.status);
      const all =
        who.repos[reach[1]!] ?? ['api', 'tool'].map((name) => `${listed.account?.login}/${name}`);
      return json({
        total_count: state.reach.total ?? all.length,
        repository_selection: 'all',
        repositories: all.slice((page - 1) * per, page * per).map((entry) =>
          typeof entry === 'string'
            ? // As GitHub sends one: far more than a name and a number, none of which is kept.
              {
                id: repoNumber(entry),
                full_name: entry,
                name: entry.split('/')[1],
                private: true,
                description: 'Secret plans',
                permissions: { admin: false, push: true, pull: true },
              }
            : entry,
        ),
      });
    }
    const token = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(at.pathname);
    if (sent.method === 'POST' && token) {
      if (gone.has(token[1]!)) return json({ message: 'Not Found' }, 404);
      const made = `ghs_${randomBytes(8).toString('hex')}-${++state.tokens}`;
      state.tokenOf.set(made, token[1]!);
      return json({ token: made, expires_at: new Date(Date.now() + 3_600_000).toISOString() }, 201);
    }
    if (sent.method === 'GET' && path === `${API}/installation/repositories`) {
      const id = state.tokenOf.get((sent.headers.authorization ?? '').replace(/^Bearer /, ''));
      const all = id ? state.reaches[id] : undefined;
      if (!all) return json({ message: 'Not Found' }, 404);
      return json({
        total_count: all.length,
        repository_selection: 'selected',
        repositories: all.map((full) => ({
          id: repoNumber(full),
          full_name: full,
          name: full.split('/')[1],
          private: true,
          description: 'Secret plans',
        })),
      });
    }
    if (sent.method === 'GET' && path === `${API}/repos/acme/api/pulls/7`)
      return state.pulls === 200 ? json({ number: 7 }) : json({ message: 'no' }, state.pulls);
    return json({ message: 'Not Found' }, 404);
  }) as typeof fetch;
  const person = (...installations: Record<string, unknown>[]): Hub => {
    const hub: Hub = {
      id: 500 + people.length,
      token: `ghu_${randomBytes(16).toString('hex')}`,
      installations,
      repos: {},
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
  return { fetch: stub, calls, person, people, gone, state };
}

let dir: { path: string; cleanup: () => Promise<void> };
let kept: Record<string, string | undefined>;
let logs: string[];
beforeEach(async () => {
  dir = await tempDir('mypi-github-connect-');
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
function appEnv(extra: GithubEnv = {}): GithubEnv {
  const file = join(dir.path, `key-${randomBytes(3).toString('hex')}.pem`);
  writeFileSync(file, PEM, { mode: 0o600 });
  chmodSync(file, 0o600);
  return {
    MYPI_GITHUB_APP_ID: String(APP_ID),
    MYPI_GITHUB_APP_SLUG: 'mypi-env',
    MYPI_GITHUB_APP_KEY_FILE: file,
    MYPI_GITHUB_APP_WEBHOOK_SECRET: HOOK,
    MYPI_GITHUB_APP_CLIENT_ID: 'Iv1.env',
    MYPI_GITHUB_APP_CLIENT_SECRET: CLIENT,
    ...extra,
  };
}
/** A stand-in for the built dashboard, so the way back to a team's Settings shows. */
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
interface Answer {
  status: number;
  text: string;
  body: Record<string, unknown>;
  headers: Headers;
}
/** Calls to a test server as a browser makes them, with everything that came back kept. */
function browser(base: string) {
  const seen: string[] = [];
  const ask = async (
    method: string,
    path: string,
    options: {
      cookie?: string;
      body?: unknown;
      /** A form post from one of the server's own pages. */
      form?: Record<string, string>;
      /** Null: no Origin header, as from another site's script. */
      origin?: string | null;
    } = {},
  ): Promise<Answer> => {
    const headers: Record<string, string> = {};
    if (options.cookie) headers.cookie = options.cookie;
    let body: string | undefined;
    if (method !== 'GET') {
      if (options.origin !== null) headers.origin = options.origin ?? base;
      if (options.form) {
        headers['content-type'] = 'application/x-www-form-urlencoded';
        body = new URLSearchParams(options.form).toString();
      } else {
        headers['content-type'] = 'application/json';
        headers['x-mypi-csrf'] = '1';
        body = JSON.stringify(options.body ?? {});
      }
    }
    const res = await fetch(`${base}${path}`, {
      method,
      redirect: 'manual',
      headers,
      ...(body === undefined ? {} : { body }),
    });
    const text = await res.text();
    seen.push(`${res.status} ${JSON.stringify([...res.headers])}\n${text}`);
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      /* a page */
    }
    return { status: res.status, text, body: parsed, headers: res.headers };
  };
  return { seen, ask };
}
const flowOf = (headers: Headers) =>
  headers
    .getSetCookie()
    .find((c) => c.startsWith('mypi_flow='))
    ?.split(';')[0] ?? '';
const FLOW_OVER = 'mypi_flow=; HttpOnly; Path=/; Max-Age=0';

interface Team {
  id: string;
  slug: string;
}
/** A cloud server with an App, Ann's team Acme with Bob in it, and three of its projects. */
async function world(options: Parameters<typeof cloudServer>[1] = {}) {
  const gh = standIn();
  const server = await cloudServer(dir.path, {
    fetch: gh.fetch,
    assets: dashboard(),
    githubEnv: appEnv(),
    // "Sign in with GitHub" is on too: its flows must not mix with this one.
    github: { id: 'client-id', secret: 'shh' },
    ...options,
  });
  // Connecting also begins reading each repository's last 30 days from GitHub. That has its own
  // tests (github-events.test.ts); here it is off, so the calls counted are the connection's own.
  stopStartingPoints(server.ctx);
  const ann = await signUp(server, 'Ann');
  const team = (await app<Team>(server.base, ann.cookie, 'POST', 'teams', { name: 'Acme' })).body;
  const invited = await app<{ link: string }>(
    server.base,
    ann.cookie,
    'POST',
    `teams/${team.id}/invites`,
    {},
  );
  const bob = await joinByInvite(server, invited.body.link, 'Bob');
  const project = async (who: Person, name: string, remote: string, where?: string) =>
    (
      await v1<{ id: string }>(server.base, who.token, 'POST', 'projects', {
        name,
        remote,
        ...(where ? { team: where } : {}),
      })
    ).body.id;
  const projects = {
    api: await project(ann, 'api', 'github.com/acme/api', team.id),
    tool: await project(ann, 'tool', 'github.com/other/tool', team.id),
    site: await project(ann, 'site', 'gitlab.com/acme/site', team.id),
  };
  const web = browser(server.base);
  const { db } = server.ctx;
  const all = (sql: string, ...args: string[]) => db.prepare(sql).all(...args);
  /**
   * Press "Connect GitHub", or "Refresh repositories" on one connection: the address on GitHub,
   * its state, and the flow's cookie.
   */
  const start = async (who: Person = ann, key: string = team.id, installation?: unknown) => {
    server.ctx.hits.clear();
    const res = await web.ask('POST', `/app/api/teams/${key}/github/connect`, {
      cookie: who.cookie,
      ...(installation === undefined ? {} : { body: { installation } }),
    });
    const url = res.status === 200 ? new URL(String(res.body.url)) : null;
    return { res, url, state: url?.searchParams.get('state') ?? '', flow: flowOf(res.headers) };
  };
  /** Come back from GitHub. */
  const back = (who: Person, flow: string, query: Record<string, string>) =>
    web.ask('GET', `/github/connected?${new URLSearchParams(query).toString()}`, {
      cookie: [who.cookie, flow].filter(Boolean).join('; '),
    });
  /** The whole way for one person: the button, GitHub, and back. */
  const connect = async (
    who: Person,
    hub: Hub,
    key: string = team.id,
    extra: Record<string, string> = {},
  ) => {
    const { state, flow } = await start(who, key);
    return back(who, flow, { code: hub.code(), state, ...extra });
  };
  /** "Refresh repositories" on one connection, all the way. */
  const refresh = async (who: Person, hub: Hub, installation: string, key: string = team.id) => {
    const { state, flow } = await start(who, key, installation);
    return back(who, flow, { code: hub.code(), state });
  };
  /** Press one account on the page of choices: a form of the server's own page. */
  const choose = (
    who: Person,
    flow: string,
    form: Record<string, string>,
    origin?: string | null,
  ) =>
    web.ask('POST', '/github/connected', {
      cookie: [who.cookie, flow].filter(Boolean).join('; '),
      form,
      ...(origin === undefined ? {} : { origin }),
    });
  /** The page of choices, then one account, then GitHub once more and back. */
  const pick = async (who: Person, hub: Hub, installation: string, key: string = team.id) => {
    const page = await connect(who, hub, key);
    const chosen = await choose(who, flowOf(page.headers), {
      state: /name="state" value="([\w-]+)"/.exec(page.text)?.[1] ?? '',
      installation,
    });
    const to = new URL(chosen.headers.get('location') ?? 'http://none');
    return back(who, flowOf(chosen.headers), {
      code: hub.code(),
      state: to.searchParams.get('state') ?? '',
    });
  };
  return {
    gh,
    server,
    ann,
    bob,
    team,
    projects,
    project,
    web,
    start,
    back,
    connect,
    refresh,
    choose,
    pick,
    /** Each team's list: which repositories a connection covers, and who showed each. */
    covered: () =>
      all(
        'SELECT team, installation, repo, "by" FROM team_github_repos ORDER BY team, installation, repo',
      ),
    links: () =>
      all('SELECT team, installation, "by" FROM team_github ORDER BY team, installation'),
    installations: () =>
      all(
        'SELECT id, account, kind, repos, suspended, removed FROM github_installations ORDER BY id',
      ),
    audits: () =>
      all(
        "SELECT actor, project, action, target, detail FROM audit WHERE action LIKE 'github.%' ORDER BY seq",
      ),
    flows: () =>
      (all('SELECT data FROM flows') as { data: string }[]).map(
        (row) => JSON.parse(row.data) as Record<string, string>,
      ),
    see: (who: Person, key: string = team.id) =>
      web.ask('GET', `/app/api/teams/${key}/github`, { cookie: who.cookie }),
    disconnect: (who: Person, installation: unknown, key: string = team.id) =>
      web.ask('POST', `/app/api/teams/${key}/github/disconnect`, {
        cookie: who.cookie,
        body: { installation },
      }),
  };
}
type World = Awaited<ReturnType<typeof world>>;
const settingsOf = (team: Team) => `/app#/t/${team.slug}/settings`;
const connection = (id: string, account: string, extra: Record<string, unknown> = {}) => ({
  installation: id,
  account,
  kind: 'organisation',
  repos: 'all',
  since: expect.any(Number) as number,
  by: 'Ann',
  suspended: false,
  removed: false,
  // What the stand-in lets a person reach unless a test says otherwise: `api` and `tool`.
  covers: 2,
  refreshed: expect.any(Number) as number,
  total: 2,
  partial: false,
  manage: `${WEB}/organizations/${account}/settings/installations/${id}`,
  ...extra,
});

describe('connecting a team to GitHub', () => {
  let w: World;
  beforeEach(async () => {
    w = await world();
  });
  afterEach(async () => {
    await w.server.close().catch(() => {});
  });

  it('goes to GitHub and back: one installation, connected, with an audit row', async () => {
    const { gh, server, ann, bob, team } = w;
    const hub = gh.person(installed(7001, 'acme'));
    // Before: an App, nothing connected, and the team's GitHub projects are not served. An
    // owner is told why; every other member is told only that they are not.
    const before = (reason: string) => ({
      app: true,
      host: 'github.com',
      limit: 3000,
      connections: [],
      projects: [
        {
          id: w.projects.api,
          name: 'api',
          remote: 'github.com/acme/api',
          installation: null,
          reason,
        },
        {
          id: w.projects.tool,
          name: 'tool',
          remote: 'github.com/other/tool',
          installation: null,
          reason,
        },
      ],
    });
    expect((await w.see(ann)).body).toEqual(before('not-connected'));
    expect((await w.see(bob)).body).toEqual(before('not-served'));
    const { res, url, state, flow } = await w.start();
    expect(res.status).toBe(200);
    expect(`${url!.origin}${url!.pathname}`).toBe(`${WEB}/login/oauth/authorize`);
    expect(Object.fromEntries(url!.searchParams)).toEqual({
      client_id: 'Iv1.env',
      state,
      redirect_uri: `${server.base}/github/connected`,
    });
    expect(state).toMatch(/^[\w-]{24}$/);
    expect(flow).toBe(`mypi_flow=${state}`);
    expect(res.headers.getSetCookie().join()).toMatch(
      /HttpOnly; SameSite=Lax; Path=\/; Max-Age=600/,
    );
    // The flow's row: its kind, the team and the person. Ten minutes, and no more.
    expect(w.flows()).toEqual([{ kind: 'github-connect', team: team.id, user: ann.id }]);
    const { expires } = server.ctx.db.prepare('SELECT expires FROM flows').get() as {
      expires: number;
    };
    expect(expires - Date.now()).toBeLessThanOrEqual(600_000);
    expect(expires - Date.now()).toBeGreaterThan(590_000);
    expect(gh.calls).toEqual([]);

    const code = hub.code();
    const came = await w.back(ann, flow, { code, state });
    expect(came.status).toBe(303);
    expect(came.headers.get('location')).toBe(settingsOf(team));
    expect(came.headers.getSetCookie().join()).toContain(FLOW_OVER);
    // Three calls: the code for the person's token, that person's installations, and the
    // repositories of the one being connected that they can reach.
    expect(gh.calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `POST ${WEB}/login/oauth/access_token`,
      `GET ${API}/user/installations?per_page=100&page=1`,
      `GET ${API}/user/installations/7001/repositories?per_page=100&page=1`,
    ]);
    expect(JSON.parse(gh.calls[0]!.body)).toEqual({
      code,
      redirect_uri: `${server.base}/github/connected`,
      client_id: 'Iv1.env',
      client_secret: CLIENT,
    });
    expect(gh.calls[0]!.headers.authorization).toBeUndefined();
    expect(gh.calls[1]!.headers.authorization).toBe(`Bearer ${hub.token}`);
    expect(gh.calls[2]!.headers.authorization).toBe(`Bearer ${hub.token}`);
    expect(w.installations()).toEqual([
      {
        id: '7001',
        account: 'acme',
        kind: 'organisation',
        repos: 'all',
        suspended: 0,
        removed: null,
      },
    ]);
    expect(w.links()).toEqual([{ team: team.id, installation: '7001', by: ann.id }]);
    // The team's list: what Ann can reach of `acme`, shown by her. A name and GitHub's number.
    expect(w.covered()).toEqual([
      { team: team.id, installation: '7001', repo: 'acme/api', by: ann.id },
      { team: team.id, installation: '7001', repo: 'acme/tool', by: ann.id },
    ]);
    expect(server.ctx.db.prepare('SELECT * FROM team_github_repos LIMIT 1').get()).toEqual({
      team: team.id,
      installation: '7001',
      repo: 'acme/api',
      // GitHub's own number for it: the name can pass to another repository, the number cannot.
      repo_id: repoId('acme/api'),
      by: ann.id,
      proved: expect.any(Number) as number,
    });
    expect(w.audits()).toEqual([
      {
        actor: ann.id,
        project: null,
        action: 'github.connect',
        target: team.id,
        detail: '{"installation":"7001","account":"acme","repositories":2}',
      },
    ]);
    expect(w.flows()).toEqual([]);

    // A member sees the connection and which projects it serves. GitHub is not asked. Why a
    // project is not served is told to the owner alone.
    const asked = gh.calls.length;
    for (const [who, reason] of [
      [ann, 'not-connected'],
      [bob, 'not-served'],
    ] as const) {
      const seen = await w.see(who);
      expect(seen.status).toBe(200);
      expect(seen.body).toEqual({
        app: true,
        host: 'github.com',
        limit: 3000,
        connections: [connection('7001', 'acme')],
        projects: [
          {
            id: w.projects.api,
            name: 'api',
            remote: 'github.com/acme/api',
            installation: '7001',
            reason: null,
          },
          {
            id: w.projects.tool,
            name: 'tool',
            remote: 'github.com/other/tool',
            installation: null,
            reason,
          },
        ],
      });
    }
    expect(gh.calls.length).toBe(asked);
    // The same way back a second time does nothing: the state was single use.
    const replay = await w.back(ann, flow, { code: hub.code(), state });
    expect(replay.status).toBe(400);
    expect(replay.text).toContain('That took too long, or this link was used before.');
    expect(replay.text).toContain('href="/app#/teams"');
    expect(gh.calls.length).toBe(asked);
    expect(w.links().length).toBe(1);
    expect(w.audits().length).toBe(1);
    // Connecting what is connected is no error: its list is read again, and the audit says so
    // in numbers.
    const again = await w.connect(ann, hub, team.id, { installation_id: '7001' });
    expect(again.status).toBe(303);
    expect(w.links().length).toBe(1);
    expect(w.covered().length).toBe(2);
    expect(w.audits().map((a) => [a.action, a.detail])).toEqual([
      ['github.connect', '{"installation":"7001","account":"acme","repositories":2}'],
      ['github.refresh', '{"installation":"7001","added":0,"removed":0}'],
    ]);
  });

  it('with the App not installed yet: one button to install it, then the same flow goes on', async () => {
    const { gh, ann, team } = w;
    const hub = gh.person();
    const none = await w.connect(ann, hub);
    expect(none.status).toBe(200);
    expect(none.text).toContain('MyPi is not installed on a GitHub account of yours yet.');
    expect(none.text).toContain('never a repository’s files');
    const install = /<a class="button" href="([^"]+)">Install MyPi on GitHub<\/a>/.exec(none.text);
    expect(none.text.match(/class="button"/g)).toHaveLength(1);
    const to = new URL(install![1]!.replaceAll('&amp;', '&'));
    expect(`${to.origin}${to.pathname}`).toBe(`${WEB}/apps/mypi-env/installations/new`);
    const state = to.searchParams.get('state')!;
    expect([...to.searchParams.keys()]).toEqual(['state']);
    // A new flow, for the same team and person, in this browser.
    const flow = flowOf(none.headers);
    expect(flow).toBe(`mypi_flow=${state}`);
    expect(w.flows()).toEqual([{ kind: 'github-connect', team: team.id, user: ann.id }]);
    expect(w.links()).toEqual([]);
    expect(w.installations()).toEqual([]);
    expect(w.audits()).toEqual([]);
    // The person installs it; GitHub sends them back with a code, the state and the new id.
    hub.installations.push(
      installed(7002, 'ann-dev', {
        account: { login: 'ann-dev', type: 'User', id: hub.id },
        repository_selection: 'selected',
      }),
    );
    const came = await w.back(ann, flow, {
      code: hub.code(),
      state,
      installation_id: '7002',
      setup_action: 'install',
    });
    expect(came.status).toBe(303);
    expect(came.headers.get('location')).toBe(settingsOf(team));
    expect(w.installations()).toEqual([
      {
        id: '7002',
        account: 'ann-dev',
        kind: 'user',
        repos: 'selected',
        suspended: 0,
        removed: null,
      },
    ]);
    expect(w.links()).toEqual([{ team: team.id, installation: '7002', by: ann.id }]);
    expect((await w.see(ann)).body.connections).toEqual([
      connection('7002', 'ann-dev', {
        kind: 'user',
        repos: 'selected',
        manage: `${WEB}/settings/installations/7002`,
      }),
    ]);
    // An account whose owner must approve first: nothing is connected, and the page says so.
    const waits = await w.start();
    const asked = await w.back(ann, waits.flow, {
      code: hub.code(),
      state: waits.state,
      setup_action: 'request',
    });
    expect(asked.status).toBe(200);
    expect(asked.text).toContain('GitHub asked the account’s owner to approve MyPi.');
    expect(w.links().length).toBe(1);
  });

  it('with several installations: the person chooses, and GitHub confirms it on a second trip', async () => {
    const { gh, ann, bob, team, server } = w;
    const hub = gh.person(
      installed(7001, 'acme'),
      installed(7002, 'other'),
      installed(7003, '<b>odd', { account: { login: 'x"><script>', type: 'User' } }),
      installed(7004, 'paused', { suspended_at: '2026-12-01T00:00:00Z' }),
    );
    /** The page of choices. */
    const offer = async () => {
      const chosen = await w.connect(ann, hub);
      expect(chosen.status).toBe(200);
      const state = /name="state" value="([\w-]+)"/.exec(chosen.text)![1]!;
      return { chosen, state, flow: flowOf(chosen.headers) };
    };
    const stateOf = (res: { headers: Headers }) =>
      new URL(res.headers.get('location')!).searchParams.get('state')!;
    const { chosen, state, flow } = await offer();
    expect(chosen.text).toContain('Choose the GitHub account to connect.');
    expect(chosen.text).toContain('<form class="card" method="post" action="/github/connected">');
    // One button for each account GitHub listed; a name that is no GitHub name is left out.
    expect(
      [...chosen.text.matchAll(/name="installation" value="(\d+)">([^<]+)</g)].map((m) => [
        m[1],
        m[2],
      ]),
    ).toEqual([
      ['7001', 'acme'],
      ['7002', 'other'],
      ['7004', 'paused'],
    ]);
    expect(chosen.text).not.toContain('<script>');
    expect(flow).toBe(`mypi_flow=${state}`);
    // The form is this server's own, and its answer sends the browser on to GitHub: the page's
    // policy names that one place.
    expect(chosen.headers.get('content-security-policy')).toContain(`form-action 'self' ${WEB} `);
    // A choice's flow holds its kind, the team and the person: no list and no name.
    expect(w.flows()).toEqual([{ kind: 'github-choice', team: team.id, user: ann.id }]);
    expect(w.links()).toEqual([]);
    // From another site, or with no origin at all: refused before anything is read.
    for (const origin of ['https://evil.example', null])
      expect((await w.choose(ann, flow, { state, installation: '7002' }, origin)).status).toBe(403);
    expect(w.flows().length).toBe(1);
    // Something that is no installation's number: refused, and the flow is spent.
    const junk = await w.choose(ann, flow, { state, installation: '7002 OR 1=1' });
    expect(junk.status).toBe(400);
    expect(junk.text).toContain('That is not an account GitHub listed for you.');
    expect(junk.headers.getSetCookie().join()).toContain(FLOW_OVER);
    expect((await w.choose(ann, flow, { state, installation: '7002' })).status).toBe(400);
    // Another signed-in person with Ann's state and cookie: refused.
    const second = await offer();
    const others = await w.choose(bob, second.flow, { state: second.state, installation: '7002' });
    expect(others.status).toBe(400);
    // A choice's state is no state for the way back from GitHub, and the other way round.
    const third = await offer();
    const asBack = await w.back(ann, third.flow, { code: hub.code(), state: third.state });
    expect(asBack.status).toBe(400);
    const begun = await w.start();
    const asChoice = await w.choose(ann, begun.flow, { state: begun.state, installation: '7002' });
    expect(asChoice.status).toBe(400);
    expect(w.links()).toEqual([]);
    expect(w.installations()).toEqual([]);
    expect(w.audits()).toEqual([]);

    // The real choice connects nothing by itself: the person's token is gone by now. It starts
    // a new flow that names the installation, and sends the person through GitHub once more.
    const fourth = await offer();
    const calls = gh.calls.length;
    const sent = await w.choose(ann, fourth.flow, { state: fourth.state, installation: '7002' });
    expect(sent.status).toBe(303);
    const to = new URL(sent.headers.get('location')!);
    const next = to.searchParams.get('state')!;
    expect(`${to.origin}${to.pathname}`).toBe(`${WEB}/login/oauth/authorize`);
    expect(Object.fromEntries(to.searchParams)).toEqual({
      client_id: 'Iv1.env',
      state: next,
      redirect_uri: `${server.base}/github/connected`,
    });
    expect(next).not.toBe(fourth.state);
    expect(flowOf(sent.headers)).toBe(`mypi_flow=${next}`);
    expect(gh.calls.length).toBe(calls);
    expect(w.links()).toEqual([]);
    expect(w.covered()).toEqual([]);
    expect(w.flows()).toEqual([
      { kind: 'github-connect', team: team.id, user: ann.id, installation: '7002' },
    ]);
    // Back from GitHub: it is asked again, and the named installation is connected with the
    // repositories this person can reach of it.
    const done = await w.back(ann, flowOf(sent.headers), { code: hub.code(), state: next });
    expect(done.status).toBe(303);
    expect(done.headers.get('location')).toBe(settingsOf(team));
    expect(done.headers.getSetCookie().join()).toContain(FLOW_OVER);
    expect(gh.calls.slice(calls).map((c) => `${c.method} ${c.url}`)).toEqual([
      `POST ${WEB}/login/oauth/access_token`,
      `GET ${API}/user/installations?per_page=100&page=1`,
      `GET ${API}/user/installations/7002/repositories?per_page=100&page=1`,
    ]);
    expect(w.links()).toEqual([{ team: team.id, installation: '7002', by: ann.id }]);
    expect(w.installations()).toEqual([
      {
        id: '7002',
        account: 'other',
        kind: 'organisation',
        repos: 'all',
        suspended: 0,
        removed: null,
      },
    ]);
    expect(w.covered().map((row) => row.repo)).toEqual(['other/api', 'other/tool']);
    expect(w.audits().map((a) => a.detail)).toEqual([
      '{"installation":"7002","account":"other","repositories":2}',
    ]);
    expect(w.flows()).toEqual([]);

    // An installation the browser made up: the choice is taken as said, GitHub is asked, and
    // it is not on this person's list. Nothing is connected. The same for one that is real but
    // another person's, and a number in the address does not stand in for the one chosen.
    gh.person(installed(7009, 'chens-org'));
    for (const [made, extra] of [
      ['9999', {}],
      ['7009', {}],
      ['9999', { installation_id: '7001' }],
    ] as [string, Record<string, string>][]) {
      const fifth = await offer();
      const forged = await w.choose(ann, fifth.flow, { state: fifth.state, installation: made });
      expect(forged.status).toBe(303);
      const tried = await w.back(ann, flowOf(forged.headers), {
        code: hub.code(),
        state: stateOf(forged),
        ...extra,
      });
      expect(tried.status).toBe(403);
      expect(tried.text).toContain(
        'GitHub does not list that account for you. Nothing was connected or changed.',
      );
      expect(tried.text).toContain('Start again from your team’s Settings.');
      expect(tried.headers.getSetCookie().join()).toContain(FLOW_OVER);
    }
    expect(w.links().length).toBe(1);
    expect(w.installations().length).toBe(1);
    expect(w.covered().length).toBe(2);
    expect(w.audits().length).toBe(1);

    // A second account: the choice now offers the ones not connected yet. A suspended one can be
    // connected, and shows as suspended.
    const more = await offer();
    expect(more.chosen.text).not.toContain('value="7002"');
    expect((await w.pick(ann, hub, '7004')).status).toBe(303);
    expect(w.links().map((l) => l.installation)).toEqual(['7002', '7004']);
    expect((await w.see(ann)).body.connections).toEqual([
      connection('7002', 'other'),
      connection('7004', 'paused', { suspended: true }),
    ]);
    // With one account left, it is connected without a question.
    expect((await w.connect(ann, hub)).status).toBe(303);
    expect(w.links().map((l) => l.installation)).toEqual(['7001', '7002', '7004']);
    // With none left, the page offers to install the App on another account.
    const full = await w.connect(ann, hub);
    expect(full.status).toBe(200);
    expect(full.text).toContain('MyPi is already connected to every GitHub account');
    expect(full.text).toContain('Install MyPi on GitHub');
    expect(server.ctx.db.prepare('SELECT COUNT(*) AS n FROM team_github').get()).toEqual({ n: 3 });
  });

  it('treats an installation_id in the address as a hint: only a listed installation is connected', async () => {
    const { gh, ann, team } = w;
    // Someone else's installation, named in the address by a person with none of their own.
    const none = gh.person();
    const first = await w.connect(ann, none, team.id, {
      installation_id: '9001',
      setup_action: 'install',
    });
    expect(first.status).toBe(200);
    expect(first.text).toContain('GitHub does not list that installation among yours yet.');
    expect(first.text).toContain('Install MyPi on GitHub');
    expect(w.links()).toEqual([]);
    expect(w.installations()).toEqual([]);
    // The same with one installation of their own: nothing is connected without their choice,
    // and the id from the address is nowhere.
    const one = gh.person(installed(7001, 'acme'));
    const second = await w.connect(ann, one, team.id, { installation_id: '9001' });
    expect(second.status).toBe(200);
    expect(second.text).toContain('GitHub does not list that installation among yours yet.');
    expect(second.text).toContain('Choose the GitHub account to connect.');
    expect(second.text).not.toContain('9001');
    expect(w.links()).toEqual([]);
    expect(w.installations()).toEqual([]);
    expect(w.audits()).toEqual([]);
    // What GitHub lists for another App, or without an account, is not theirs either.
    const mixed = gh.person(
      installed(9002, 'elsewhere', { app_id: 1 }),
      installed(9003, 'no-app-id', { app_id: undefined }),
      { id: 9004, app_id: APP_ID, account: null },
      { id: 'x', app_id: APP_ID, account: { login: 'bad-id', type: 'User' } },
      installed(7005, 'mine'),
    );
    for (const hint of ['9002', '9003', '9004']) {
      const tried = await w.connect(ann, mixed, team.id, { installation_id: hint });
      expect(tried.status).toBe(200);
      expect(tried.text).not.toContain('elsewhere');
      expect(w.links()).toEqual([]);
    }
    // A hint that is listed chooses among several.
    const several = gh.person(installed(7001, 'acme'), installed(7002, 'other'));
    const hinted = await w.connect(ann, several, team.id, { installation_id: '7002' });
    expect(hinted.status).toBe(303);
    expect(w.links()).toEqual([{ team: team.id, installation: '7002', by: ann.id }]);
    // Shapes that are no id at all are no hint.
    for (const hint of ['7001 OR 1=1', '-1', '7001.0', '']) {
      const tried = await w.connect(ann, several, team.id, { installation_id: hint });
      expect(tried.status, hint).toBe(200);
      expect(tried.text, hint).toContain('Choose the GitHub account to connect.');
    }
    expect(w.links().length).toBe(1);
  });

  it('counts a personal account’s installation only for that account’s owner', async () => {
    const { gh, ann, team } = w;
    // Chen owns the account `chen-dev` and installed the App there. He gave Ann one repository
    // of it, so GitHub lists his installation for her too. It is not hers to connect.
    const chens = (owner: number) =>
      installed(7002, 'chen-dev', { account: { login: 'chen-dev', type: 'User', id: owner } });
    const guest = gh.person();
    guest.installations.push(chens(guest.id + 1000));
    for (const extra of [
      {},
      { installation_id: '7002' },
      { installation_id: '7002', setup_action: 'install' },
    ]) {
      const tried = await w.connect(ann, guest, team.id, extra);
      expect(tried.status).toBe(200);
      expect(tried.text).toContain('Install MyPi on GitHub');
      expect(tried.text).not.toContain('chen-dev');
    }
    // Asked who she is, with her own token, and nothing else of her.
    const asked = gh.calls.filter((c) => c.url === `${API}/user`);
    expect(asked.length).toBe(3);
    expect(asked[0]!.headers.authorization).toBe(`Bearer ${guest.token}`);
    // An account without a number, or GitHub not saying who she is: not hers either.
    const odd = gh.person();
    odd.installations.push(
      installed(7003, 'no-number', { account: { login: 'no-number', type: 'User' } }),
      installed(7004, 'not-a-number', {
        account: { login: 'not-a-number', type: 'User', id: 'x' },
      }),
    );
    expect((await w.connect(ann, odd)).text).toContain('Install MyPi on GitHub');
    const quiet = gh.person();
    quiet.installations.push(chens(quiet.id));
    quiet.id = 0;
    expect((await w.connect(ann, quiet)).text).toContain('Install MyPi on GitHub');
    expect(w.links()).toEqual([]);
    expect(w.installations()).toEqual([]);
    expect(w.audits()).toEqual([]);
    // Among an organisation's installation and someone else's account, only the first is offered.
    const mixed = gh.person(installed(7001, 'acme'));
    mixed.installations.push(chens(mixed.id + 1000));
    expect((await w.connect(ann, mixed)).status).toBe(303);
    expect(w.links()).toEqual([{ team: team.id, installation: '7001', by: ann.id }]);
    // The owner of the account connects it.
    const owner = gh.person();
    owner.installations.push(chens(owner.id));
    expect((await w.connect(ann, owner)).status).toBe(303);
    expect(w.links().map((l) => l.installation)).toEqual(['7001', '7002']);
    expect(w.installations()[1]).toMatchObject({ id: '7002', account: 'chen-dev', kind: 'user' });
    // The activity log outlives the connection: for a personal account it keeps the kind and
    // GitHub's number, never the login. An organisation's name stays.
    expect((await w.disconnect(ann, '7002')).status).toBe(200);
    expect(w.audits().map((a) => [a.action, a.detail])).toEqual([
      ['github.connect', '{"installation":"7001","account":"acme","repositories":2}'],
      ['github.connect', '{"installation":"7002","kind":"user","repositories":2}'],
      ['github.disconnect', '{"installation":"7002","kind":"user"}'],
    ]);
    expect(JSON.stringify(w.audits())).not.toContain('chen-dev');
  });

  it('needs the state, the browser and the person that started the flow', async () => {
    const { gh, server, ann, bob, team } = w;
    const hub = gh.person(installed(7001, 'acme'));
    const { state, flow } = await w.start();
    // A wrong state, the right one without the flow's cookie, or with another flow's cookie.
    for (const [tried, cookie] of [
      ['wrong', flow],
      [state, ''],
      [state, 'mypi_flow=other'],
    ] as const) {
      const refused = await w.back(ann, cookie, { code: hub.code(), state: tried });
      expect(refused.status).toBe(400);
      expect(refused.text).toContain(
        'Nothing was connected. Start again from your team’s Settings.',
      );
      // A link from elsewhere does not end the flow that is under way in this browser.
      expect(refused.headers.getSetCookie()).toEqual([]);
    }
    expect(w.flows().length).toBe(1);
    // No state at all: the person installed the App from GitHub's own pages. Nothing is
    // connected; the page sends them to MyPi.
    for (const query of [
      { code: hub.code() },
      { code: hub.code(), installation_id: '7001', setup_action: 'install' },
      {},
    ] as Record<string, string>[]) {
      const lost = await w.back(ann, flow, query);
      expect(lost.status).toBe(200);
      expect(lost.text).toContain(
        'Nothing is connected yet. Open your team’s Settings in MyPi and press Connect GitHub.',
      );
      expect(lost.text).toContain('href="/app#/teams"');
    }
    // Not signed in: nothing happens, and the state is not spent by a stranger.
    const stranger = await w.back({ ...ann, cookie: '' }, flow, { code: hub.code(), state });
    expect(stranger.status).toBe(401);
    expect(stranger.text).toContain('Sign in to MyPi first.');
    expect(gh.calls).toEqual([]);
    // Bob, signed in, with Ann's state and cookie: refused, and the state is spent.
    expect((await w.back(bob, flow, { code: hub.code(), state })).status).toBe(400);
    expect((await w.back(ann, flow, { code: hub.code(), state })).status).toBe(400);
    // A sign-in flow's state is no state for connecting, and the other way round.
    const mine = await w.start();
    const asSignIn = await fetch(
      `${server.base}/auth/github/callback?code=${hub.code()}&state=${mine.state}`,
      { redirect: 'manual', headers: { cookie: mine.flow } },
    );
    expect(asSignIn.status).toBe(400);
    expect(asSignIn.headers.getSetCookie().join()).not.toContain('mypi_s=');
    const signIn = await pressGitHub(server.base);
    expect(signIn.state).toBeTruthy();
    const crossed = await w.back(ann, signIn.flow, { code: hub.code(), state: signIn.state });
    expect(crossed.status).toBe(400);
    // An owner who stopped being one while on GitHub connects nothing.
    const late = await w.start();
    server.ctx.db
      .prepare("UPDATE team_members SET role = 'admin' WHERE team = ? AND user = ?")
      .run(team.id, ann.id);
    const demoted = await w.back(ann, late.flow, { code: hub.code(), state: late.state });
    expect(demoted.status).toBe(403);
    expect(demoted.text).toContain('Only a team owner can connect GitHub.');
    // In all of this GitHub was never asked, and nothing was written.
    expect(gh.calls).toEqual([]);
    expect(w.links()).toEqual([]);
    expect(w.installations()).toEqual([]);
    expect(w.audits()).toEqual([]);
  });

  it('lets only an owner connect and disconnect; a member reads', async () => {
    const { gh, server, ann, bob, team } = w;
    const hub = gh.person(installed(7001, 'acme'));
    expect((await w.connect(ann, hub)).status).toBe(303);
    // Bob is a member; an admin is not an owner either.
    for (const role of ['member', 'admin']) {
      server.ctx.db
        .prepare('UPDATE team_members SET role = ? WHERE team = ? AND user = ?')
        .run(role, team.id, bob.id);
      const begun = await w.start(bob);
      expect(begun.res.status).toBe(403);
      expect(begun.res.text).toContain('Only a team owner can do this.');
      expect(begun.flow).toBe('');
      const cut = await w.disconnect(bob, '7001');
      expect(cut.status).toBe(403);
      expect((await w.see(bob)).status).toBe(200);
    }
    expect(w.flows()).toEqual([]);
    expect(w.links().length).toBe(1);
    // Without the dashboard's header, or from another site, nothing changes.
    const bare = await fetch(`${server.base}/app/api/teams/${team.id}/github/disconnect`, {
      method: 'POST',
      headers: { cookie: ann.cookie, 'content-type': 'application/json', origin: server.base },
      body: JSON.stringify({ installation: '7001' }),
    });
    expect(bare.status).toBe(403);
    const foreign = await w.web.ask('POST', `/app/api/teams/${team.id}/github/connect`, {
      cookie: ann.cookie,
      origin: 'https://evil.example',
    });
    expect(foreign.status).toBe(403);
    expect(w.links().length).toBe(1);
    // Ten tries a minute for one person, at the button and on the way back.
    server.ctx.hits.clear();
    const press = () =>
      w.web.ask('POST', `/app/api/teams/${team.id}/github/connect`, { cookie: ann.cookie });
    let last = await press();
    for (let i = 0; i < 9; i++) last = await press();
    expect(last.status).toBe(200);
    expect((await press()).status).toBe(429);
    const slowed = await w.back(ann, flowOf(last.headers), {
      code: hub.code(),
      state: new URL(String(last.body.url)).searchParams.get('state')!,
    });
    expect(slowed.status).toBe(429);
    expect(slowed.text).toContain('Too many tries. Wait a minute.');
  });

  it('writes nothing when GitHub does not confirm, and says what to do next', async () => {
    const { gh, server, ann, team } = w;
    const hub = gh.person(installed(7001, 'acme'));
    const tries: [Record<string, string>, typeof fetch | null, number, string][] = [
      [{ code: 'not-a-code-github-knows' }, null, 400, 'GitHub did not accept the code.'],
      [{ code: 'a/b' }, null, 400, 'GitHub sent no code.'],
      [{}, null, 400, 'GitHub sent no code.'],
      [{ error: 'access_denied' }, null, 400, 'GitHub says you did not allow it'],
      [
        { code: hub.code() },
        (() => Promise.reject(new Error(`socket ${hub.token}`))) as typeof fetch,
        502,
        'GitHub could not be reached.',
      ],
      [
        { code: hub.code() },
        (async (input: string | URL | Request, init?: RequestInit) =>
          String(input).includes('/user/installations')
            ? json({ message: `no ${hub.token}` }, 500)
            : gh.fetch(input, init)) as typeof fetch,
        502,
        'GitHub had a problem (500).',
      ],
      [
        { code: hub.code() },
        (async (input: string | URL | Request, init?: RequestInit) =>
          String(input).includes('/login/oauth/')
            ? json({ access_token: 'two words' })
            : gh.fetch(input, init)) as typeof fetch,
        400,
        'GitHub did not accept the code.',
      ],
    ];
    for (const [query, stub, status, words] of tries) {
      server.ctx.fetch = stub ?? gh.fetch;
      const { state, flow } = await w.start();
      const came = await w.back(ann, flow, { ...query, state });
      expect(came.status, words).toBe(status);
      expect(came.text).toContain(words);
      // One sentence on what to do next, and the way there.
      expect(came.text).toContain('Start again from your team’s Settings.');
      expect(came.text).toContain(`href="${settingsOf(team)}"`);
      expect(came.headers.getSetCookie().join()).toContain(FLOW_OVER);
      // The state is spent either way.
      expect((await w.back(ann, flow, { code: hub.code(), state })).status).toBe(400);
    }
    expect(w.links()).toEqual([]);
    expect(w.installations()).toEqual([]);
    expect(w.audits()).toEqual([]);
    expect(w.flows()).toEqual([]);
    for (const text of [w.web.seen.join('\n'), logs.join('')])
      expect(text).not.toContain(hub.token);
  });

  it('lets a second team connect the same installation, and disconnect leaves the other team’s', async () => {
    const { gh, server, ann, team } = w;
    const chen = await signUp(server, 'Chen');
    const theirs = (await app<Team>(server.base, chen.cookie, 'POST', 'teams', { name: 'Beta' }))
      .body;
    const annHub = gh.person(installed(7001, 'acme'));
    const chenHub = gh.person(installed(7001, 'acme'));
    expect((await w.connect(ann, annHub)).status).toBe(303);
    const came = await w.connect(chen, chenHub, theirs.slug);
    expect(came.status).toBe(303);
    expect(came.headers.get('location')).toBe(settingsOf(theirs));
    expect(w.installations().length).toBe(1);
    expect(w.links()).toEqual(
      [
        { team: team.id, installation: '7001', by: ann.id },
        { team: theirs.id, installation: '7001', by: chen.id },
      ].sort((a, b) => (a.team < b.team ? -1 : 1)),
    );
    // Chen cannot touch Ann's team, with its id or its connection.
    expect((await w.disconnect(chen, '7001', team.id)).status).toBe(404);
    expect((await w.see(chen, team.id)).status).toBe(404);
    expect((await w.start(chen, team.id)).res.status).toBe(404);
    // An id this team does not have, or no id at all.
    for (const id of ['7002', '7001; DROP TABLE teams', '', null, 7001.5, { id: 7001 }]) {
      const none = await w.disconnect(ann, id);
      expect(none.status).toBe(404);
      expect(none.text).toContain('This team has no such GitHub connection.');
    }
    // The server asked an installation token at some point: it goes when no team is left.
    const token = await installationToken(server.ctx, '7001');
    const cut = await w.disconnect(ann, 7001);
    expect(cut.status).toBe(200);
    // The answer says where the App itself is removed: disconnecting does not uninstall it.
    expect(cut.body).toEqual({
      ok: true,
      account: 'acme',
      uninstall: `${WEB}/organizations/acme/settings/installations/7001`,
    });
    expect(w.links()).toEqual([{ team: theirs.id, installation: '7001', by: chen.id }]);
    expect(w.installations().length).toBe(1);
    expect(await installationToken(server.ctx, '7001')).toBe(token);
    expect(w.audits().map((a) => [a.actor, a.action, a.target, a.detail])).toEqual([
      [
        ann.id,
        'github.connect',
        team.id,
        '{"installation":"7001","account":"acme","repositories":2}',
      ],
      [
        chen.id,
        'github.connect',
        theirs.id,
        '{"installation":"7001","account":"acme","repositories":2}',
      ],
      [ann.id, 'github.disconnect', team.id, '{"installation":"7001","account":"acme"}'],
    ]);
    expect((await w.see(ann)).body.connections).toEqual([]);
    expect((await w.see(chen, theirs.id)).body.connections).toEqual([
      connection('7001', 'acme', { by: 'Chen' }),
    ]);
    expect((await w.disconnect(ann, '7001')).status).toBe(404);
    // The last team lets go: the installation's row and its token go too.
    const calls = gh.calls.length;
    expect((await w.disconnect(chen, '7001', theirs.id)).status).toBe(200);
    expect(w.links()).toEqual([]);
    expect(w.installations()).toEqual([]);
    expect(await installationToken(server.ctx, '7001')).not.toBe(token);
    // Disconnecting never calls GitHub (the token above is this test's own question).
    expect(gh.calls.length).toBe(calls + 1);
  });

  it('keeps the person’s token and the code out of every table, log line, audit row and response', async () => {
    const { gh, server, ann, bob, team } = w;
    const one = gh.person(installed(7001, 'acme'));
    const many = gh.person(installed(7002, 'other'), installed(7003, 'third'));
    const none = gh.person();
    await w.connect(ann, one);
    await w.connect(ann, none);
    const chosen = await w.connect(ann, many);
    // While a choice waits, its flow row is there to be read: it holds no code and no token.
    const waiting = JSON.stringify(server.ctx.db.prepare('SELECT * FROM flows').all());
    expect(waiting).toContain('github-choice');
    const sentOn = await w.choose(ann, flowOf(chosen.headers), {
      state: /name="state" value="([\w-]+)"/.exec(chosen.text)![1]!,
      installation: '7003',
    });
    // The same for the flow that names the chosen installation, on its second trip.
    const named = JSON.stringify(server.ctx.db.prepare('SELECT * FROM flows').all());
    expect(named).toContain('"installation\\":\\"7003\\"');
    await w.back(ann, flowOf(sentOn.headers), {
      code: many.code(),
      state: new URL(sentOn.headers.get('location')!).searchParams.get('state')!,
    });
    expect(w.links().map((l) => l.installation)).toEqual(['7001', '7003']);
    // A list read again, and one that GitHub refuses with words of its own (the stand-in puts
    // the person's token in them).
    await w.refresh(ann, one, '7001');
    gh.state.reach.fail = { page: 1, status: 403 };
    expect((await w.refresh(ann, one, '7001')).status).toBe(502);
    gh.state.reach.fail = null;
    await w.back(bob, '', { code: one.code(), state: 'x' });
    await w.see(ann);
    await w.see(bob);
    await w.disconnect(ann, '7003');
    await w.web.ask('GET', `/app/api/teams/${team.id}/export`, { cookie: ann.cookie });
    await w.web.ask('GET', '/app/api/account/export', { cookie: ann.cookie });
    await w.web.ask('GET', `/app/api/teams/${team.id}`, { cookie: ann.cookie });
    await w.web.ask('GET', '/app/api/me', { cookie: ann.cookie });
    await server.backup();
    const tables = (
      server.ctx.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
        name: string;
      }[]
    ).map((t) => t.name);
    expect(tables).toEqual(expect.arrayContaining(['audit', 'flows', 'team_github']));
    const places: Record<string, string> = {
      responses: w.web.seen.join('\n'),
      logs: logs.join(''),
      files: everythingIn(join(dir.path, 'server')),
      'a waiting choice': waiting,
      'a waiting second trip': named,
      ...Object.fromEntries(
        tables.map((table) => [
          `table ${table}`,
          JSON.stringify(server.ctx.db.prepare(`SELECT * FROM "${table}"`).all()),
        ]),
      ),
    };
    expect(places.files).toContain('backups');
    expect(places['table audit']).toContain('github.connect');
    const secrets = [
      ...gh.people.flatMap((person) => [person.token, ...person.codes]),
      CLIENT,
      HOOK,
      PEM.trim().split('\n')[3]!,
    ];
    expect(secrets.length).toBeGreaterThan(8);
    // They were really used: GitHub saw each of them.
    const sent = JSON.stringify(gh.calls);
    for (const person of [one, many, none]) expect(sent).toContain(person.token);
    expect(sent).toContain('/user/installations/7003/repositories');
    for (const [place, content] of Object.entries(places))
      for (const secret of secrets)
        expect(content.includes(secret), `${place} holds a secret`).toBe(false);
    // Of a repository, only its name is kept: nothing else GitHub said about it is anywhere.
    expect(places['table team_github_repos']).toContain('acme/api');
    for (const [place, content] of Object.entries(places))
      expect(content.includes('Secret plans'), `${place} holds more than a name`).toBe(false);
    // And no GitHub account is linked to a MyPi account by any of this.
    expect(server.ctx.db.prepare('SELECT COUNT(*) AS n FROM identities').get()).toEqual({ n: 0 });
  });
});

describe('a connection covers only what its connecting person could reach', () => {
  let w: World;
  beforeEach(async () => {
    w = await world();
  });
  afterEach(async () => {
    await w.server.close().catch(() => {});
  });
  const owner = (who: Person) =>
    w.server.ctx.db
      .prepare("UPDATE team_members SET role = 'owner' WHERE team = ? AND user = ?")
      .run(w.team.id, who.id);
  const reads = (id: string) =>
    w.gh.calls.filter((c) => c.url.startsWith(`${API}/user/installations/${id}/repositories`));

  it('one repository for a person who reaches one, and every one for a person who reaches all', async () => {
    const { gh, server, ann, bob, team, projects } = w;
    const { ctx } = server;
    const web = await w.project(ann, 'web', 'github.com/acme/web', team.id);
    owner(bob);
    // Bob is a contractor on GitHub with one repository of `acme`. GitHub lists acme's whole
    // installation for him all the same.
    const contractor = gh.person(installed(7001, 'AcMe'));
    contractor.repos['7001'] = ['AcMe/Web'];
    expect((await w.connect(bob, contractor)).status).toBe(303);
    expect(w.covered()).toEqual([
      { team: team.id, installation: '7001', repo: 'acme/web', by: bob.id },
    ]);
    // His one repository is served. Another repository of the same account is not.
    expect(installationFor(ctx, web)).toEqual({
      installation: '7001',
      account: 'AcMe',
      owner: 'acme',
      repo: 'web',
      // The number GitHub listed for Bob under that name: what the team was shown to reach.
      repoId: repoId('acme/web'),
      reason: null,
    });
    expect(installationFor(ctx, projects.api)).toEqual({
      installation: null,
      reason: 'not-covered',
    });
    const seen = await w.see(ann);
    expect(seen.body).toMatchObject({
      connections: [{ installation: '7001', by: 'Bob', covers: 1, total: 1, partial: false }],
      projects: [
        { name: 'api', installation: null, reason: 'not-covered' },
        { name: 'tool', installation: null, reason: 'not-connected' },
        { name: 'web', installation: '7001', reason: null },
      ],
    });
    // The reasons come in their order: a suspended account says so before anything about lists.
    installationSuspended(ctx, 7001, true);
    expect(installationFor(ctx, projects.api).reason).toBe('suspended');
    expect(installationFor(ctx, web).reason).toBe('suspended');
    installationSuspended(ctx, 7001, false);
    expect(installationFor(ctx, projects.tool).reason).toBe('not-connected');
    // An owner of `acme`, who reaches everything, reads the list: all of it is covered now.
    const whole = gh.person(installed(7001, 'AcMe'));
    whole.repos['7001'] = ['AcMe/api', 'AcMe/web', 'AcMe/tool', 'AcMe/infra'];
    expect((await w.refresh(ann, whole, '7001')).status).toBe(303);
    expect(w.covered().map((row) => [row.repo, row.by])).toEqual([
      ['acme/api', ann.id],
      ['acme/infra', ann.id],
      ['acme/tool', ann.id],
      ['acme/web', ann.id],
    ]);
    expect(installationFor(ctx, projects.api)).toMatchObject({ installation: '7001' });
    expect((await w.see(bob)).body).toMatchObject({
      connections: [{ covers: 4, total: 4 }],
      projects: [{ name: 'api', installation: '7001' }, { name: 'tool' }, { name: 'web' }],
    });
    // The page gives how many a connection covers, and no name but the person's own projects.
    expect((await w.see(bob)).text).not.toContain('infra');
    expect(w.audits().map((a) => [a.actor, a.action, a.detail])).toEqual([
      [bob.id, 'github.connect', '{"installation":"7001","account":"AcMe","repositories":1}'],
      [ann.id, 'github.refresh', '{"installation":"7001","added":3,"removed":0}'],
    ]);
  });

  it('reads a list again: adds, takes off only what the same person showed, keeps another owner’s', async () => {
    const { gh, server, ann, bob, team } = w;
    owner(bob);
    const anns = gh.person(installed(7001, 'acme'));
    const bobs = gh.person(installed(7001, 'acme'));
    bobs.repos['7001'] = ['acme/web', 'acme/api'];
    expect((await w.connect(ann, anns)).status).toBe(303);
    const read = () =>
      server.ctx.db.prepare('SELECT refreshed, total FROM team_github').get() as {
        refreshed: number;
        total: number;
      };
    const first = read();
    expect(first.total).toBe(2);
    // Bob reads it again: what he reaches is added, shown by him. Ann's `tool` stays hers.
    const begun = await w.start(bob, team.id, '7001');
    expect(begun.res.status).toBe(200);
    expect(w.flows()).toEqual([
      { kind: 'github-connect', team: team.id, user: bob.id, installation: '7001' },
    ]);
    const came = await w.back(bob, begun.flow, { code: bobs.code(), state: begun.state });
    expect(came.status).toBe(303);
    expect(came.headers.get('location')).toBe(settingsOf(team));
    expect(w.covered().map((row) => [row.repo, row.by])).toEqual([
      ['acme/api', bob.id],
      ['acme/tool', ann.id],
      ['acme/web', bob.id],
    ]);
    expect(read().refreshed).toBeGreaterThanOrEqual(first.refreshed);
    // Ann can no longer reach `tool`, and reaches `docs` now. Her `tool` goes; Bob's stay.
    anns.repos['7001'] = ['acme/docs'];
    expect((await w.refresh(ann, anns, '7001')).status).toBe(303);
    expect(w.covered().map((row) => [row.repo, row.by])).toEqual([
      ['acme/api', bob.id],
      ['acme/docs', ann.id],
      ['acme/web', bob.id],
    ]);
    expect(read().total).toBe(1);
    // Still one connection, made by Ann: reading again connects nothing twice.
    expect(w.links()).toEqual([{ team: team.id, installation: '7001', by: ann.id }]);
    // The audit has the installation and two counts, and no repository's name.
    expect(w.audits().map((a) => [a.actor, a.action, a.target, a.detail])).toEqual([
      [
        ann.id,
        'github.connect',
        team.id,
        '{"installation":"7001","account":"acme","repositories":2}',
      ],
      [bob.id, 'github.refresh', team.id, '{"installation":"7001","added":1,"removed":0}'],
      [ann.id, 'github.refresh', team.id, '{"installation":"7001","added":1,"removed":1}'],
    ]);
    // GitHub stops listing the installation for Bob: he reaches nothing of it. Reading again
    // takes off what he showed, and leaves Ann's.
    const lost = gh.person();
    const none = await w.refresh(bob, lost, '7001');
    expect(none.status).toBe(403);
    expect(none.text).toContain('GitHub does not list that account for you any more.');
    expect(none.text).toContain('left this team’s list: 2 repositories.');
    expect(w.covered().map((row) => [row.repo, row.by])).toEqual([['acme/docs', ann.id]]);
    expect(w.audits().at(-1)).toMatchObject({
      actor: bob.id,
      action: 'github.refresh',
      detail: '{"installation":"7001","added":0,"removed":2}',
    });
    const audits = w.audits().length;
    const again = await w.refresh(bob, lost, '7001');
    expect(again.status).toBe(403);
    expect(again.text).toContain(
      'GitHub does not list that account for you. Nothing was connected or changed.',
    );
    expect(w.audits().length).toBe(audits);
    expect(w.covered().length).toBe(1);
    expect(w.links().length).toBe(1);
    // Only an owner reads a list again, and only of a connection the team has.
    server.ctx.db
      .prepare("UPDATE team_members SET role = 'member' WHERE team = ? AND user = ?")
      .run(team.id, bob.id);
    expect((await w.start(bob, team.id, '7001')).res.status).toBe(403);
    for (const id of ['7002', '7001 OR 1=1', '', null, 7001.5, { id: 7001 }]) {
      const refused = await w.start(ann, team.id, id);
      expect(refused.res.status).toBe(404);
      expect(refused.res.text).toContain('This team has no such GitHub connection.');
      expect(refused.flow).toBe('');
    }
    expect(w.flows()).toEqual([]);
  });

  // B5, finding F1: the App was narrowed from all repositories to selected ones. A reading of a
  // list then also asks the installation what it reaches, and what it does not reach goes from
  // every list of it, another owner's rows included. Nothing is added from that answer.
  it('reads a list again after the App was narrowed to selected repositories: what it no longer reaches goes', async () => {
    const { gh, server, ann, bob } = w;
    // The list is read after the page answers, once a minute at most; here at once.
    hintLimits(server.ctx).gapMs = 0;
    owner(bob);
    const anns = gh.person(installed(7001, 'acme'));
    const bobs = gh.person(installed(7001, 'acme'));
    bobs.repos['7001'] = ['acme/web', 'acme/api'];
    expect((await w.connect(ann, anns)).status).toBe(303);
    expect((await w.refresh(bob, bobs, '7001')).status).toBe(303);
    expect(w.covered().map((row) => [row.repo, row.by])).toEqual([
      ['acme/api', bob.id],
      ['acme/tool', ann.id],
      ['acme/web', bob.id],
    ]);
    // Never asked while the App covers all of the account.
    const listed = () => gh.calls.filter((c) => c.url.startsWith(`${API}/installation/`));
    expect(listed()).toEqual([]);
    // The account's owner narrows the App to `api` and `infra`. Ann reads the list again.
    for (const one of [anns, bobs])
      one.installations = [installed(7001, 'acme', { repository_selection: 'selected' })];
    anns.repos['7001'] = ['acme/api'];
    gh.state.reaches['7001'] = ['acme/api', 'acme/infra'];
    await later();
    expect((await w.refresh(ann, anns, '7001')).status).toBe(303);
    await installationHintsIdle(server.ctx);
    // Her `tool` went with her reading, Bob's `web` with the installation's. `infra` is not added.
    expect(w.covered().map((row) => [row.repo, row.by])).toEqual([['acme/api', ann.id]]);
    expect(listed().map((c) => c.url)).toEqual([
      `${API}/installation/repositories?per_page=100&page=1`,
    ]);
    expect(w.installations()).toMatchObject([{ id: '7001', repos: 'selected' }]);
    // When the installation cannot be asked, the reading still works, and nothing else goes.
    bobs.repos['7001'] = ['acme/api'];
    delete gh.state.reaches['7001'];
    await later();
    expect((await w.refresh(bob, bobs, '7001')).status).toBe(303);
    await installationHintsIdle(server.ctx);
    expect(w.covered().map((row) => [row.repo, row.by])).toEqual([['acme/api', bob.id]]);
    expect(server.ctx.db.prepare('SELECT COUNT(*) AS n FROM team_github').get()).toEqual({
      n: 1,
    });
  });

  it('reads which repositories a selected App reaches once a minute at most, however often Refresh is pressed', async () => {
    const { gh, server, ann, team } = w;
    const anns = gh.person(installed(7001, 'acme', { repository_selection: 'selected' }));
    gh.state.reaches['7001'] = ['acme/api', 'acme/tool'];
    expect((await w.connect(ann, anns, team.id)).status).toBe(303);
    await installationHintsIdle(server.ctx);
    const listed = () => gh.calls.filter((c) => c.url.startsWith(`${API}/installation/`)).length;
    expect(listed()).toBe(1);
    // Dan reads one of Acme's repositories, writes to none, and connects a team of his own.
    const dan = await signUp(server, 'Dan');
    const mine = (await app<Team>(server.base, dan.cookie, 'POST', 'teams', { name: 'Mine' })).body;
    const dans = gh.person(installed(7001, 'acme', { repository_selection: 'selected' }));
    dans.repos['7001'] = [];
    expect((await w.connect(dan, dans, mine.id)).status).toBe(303);
    for (let i = 0; i < 4; i++)
      expect((await w.refresh(dan, dans, '7001', mine.id)).status).toBe(303);
    // The installation's list is not read again within the minute: one reading waits its turn.
    expect(listed()).toBe(1);
  });

  it('reads a long list page by page, stops at thirty pages, and keeps nothing of one that fails', async () => {
    const { gh, ann, team } = w;
    const names = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `acme/r${from + i}`);
    const hub = gh.person(installed(7001, 'acme'), installed(7002, 'other'));
    hub.repos['7001'] = names(250);
    expect((await w.connect(ann, hub, team.id, { installation_id: '7001' })).status).toBe(303);
    // Three pages of a hundred, each asked with the person's token.
    expect(reads('7001').map((c) => new URL(c.url).search)).toEqual([
      '?per_page=100&page=1',
      '?per_page=100&page=2',
      '?per_page=100&page=3',
    ]);
    for (const call of reads('7001'))
      expect(call.headers.authorization).toBe(`Bearer ${hub.token}`);
    expect(w.covered().length).toBe(250);
    expect((await w.see(ann)).body.connections).toEqual([
      connection('7001', 'acme', { covers: 250, total: 250 }),
    ]);
    // A list that fails on its second page changes nothing: the earlier list stays as it was.
    const before = JSON.stringify([w.covered(), w.links(), w.installations()]);
    const stamp = () => JSON.stringify(w.server.ctx.db.prepare('SELECT * FROM team_github').all());
    const read = stamp();
    hub.repos['7001'] = names(250, 1000);
    gh.state.reach.fail = { page: 2, status: 500 };
    const failed = await w.refresh(ann, hub, '7001');
    expect(failed.status).toBe(502);
    expect(failed.text).toContain(
      'GitHub did not say which repositories you can reach there (500). Nothing was connected or changed.',
    );
    expect(failed.text).toContain('Start again from your team’s Settings.');
    expect(failed.headers.getSetCookie().join()).toContain(FLOW_OVER);
    expect(JSON.stringify([w.covered(), w.links(), w.installations()])).toBe(before);
    expect(stamp()).toBe(read);
    // And a new connection whose list fails is not made: on its second page, or refused outright.
    hub.repos['7002'] = names(150).map((name) => name.replace('acme/', 'other/'));
    for (const [page, status] of [
      [2, 500],
      [1, 403],
      [1, 404],
    ] as const) {
      gh.state.reach.fail = { page, status };
      const refused = await w.connect(ann, hub, team.id, { installation_id: '7002' });
      expect(refused.status, String(status)).toBe(502);
      expect(refused.text).toContain(
        `GitHub did not say which repositories you can reach there (${status}). Nothing was connected or changed.`,
      );
      // The stand-in's own words (they hold the person's token) are not passed on.
      expect(refused.text).not.toContain(hub.token);
    }
    expect(JSON.stringify([w.covered(), w.links(), w.installations()])).toBe(before);
    expect(w.audits().length).toBe(1);
    // GitHub not reached at all while the list is read: the same.
    const real = w.server.ctx.fetch;
    w.server.ctx.fetch = ((input: string | URL | Request, init?: RequestInit) =>
      String(input).includes('/repositories')
        ? Promise.reject(new Error(`socket ${hub.token}`))
        : real(input, init)) as typeof fetch;
    const down = await w.refresh(ann, hub, '7001');
    expect(down.status).toBe(502);
    expect(down.text).toContain('GitHub could not be reached.');
    expect(down.text).toContain('Nothing was connected or changed.');
    w.server.ctx.fetch = real;
    expect(JSON.stringify([w.covered(), w.links(), w.installations()])).toBe(before);

    // More than thirty pages: the first 3,000 are kept, and GitHub's total is remembered.
    gh.state.reach.fail = null;
    hub.repos['7001'] = names(3500);
    const asked = reads('7001').length;
    expect((await w.refresh(ann, hub, '7001')).status).toBe(303);
    expect(reads('7001').length - asked).toBe(30);
    expect(new URL(reads('7001').at(-1)!.url).search).toBe('?per_page=100&page=30');
    expect(w.covered().length).toBe(3000);
    const seen = await w.see(ann);
    expect(seen.body).toMatchObject({
      limit: 3000,
      connections: [{ installation: '7001', covers: 3000, total: 3500, partial: true }],
    });
    expect(w.audits().at(-1)!.detail).toBe('{"installation":"7001","added":2750,"removed":0}');
    // A total GitHub gives too small does not stop the reading early by more than it says.
    hub.repos['7001'] = names(120);
    gh.state.reach.total = 100;
    const pages = reads('7001').length;
    expect((await w.refresh(ann, hub, '7001')).status).toBe(303);
    expect(reads('7001').length - pages).toBe(1);
    expect(w.covered().length).toBe(100);
  }, 60_000);

  it('keeps a name only when it is a repository of the installation’s own account', async () => {
    const { gh, server, ann, team } = w;
    const hub = gh.person(installed(7001, 'Acme'));
    hub.repos['7001'] = [
      'Acme/API',
      'acme/api',
      'other/tool',
      'acme-evil/api',
      'xacme/api',
      'acme/a b',
      'acme/x/y',
      'acme/..',
      'acme/',
      '/api',
      'acme',
      '',
      { id: 1, full_name: 7 },
      { id: 2, name: 'no-full-name', owner: { login: 'acme' } },
      { id: 3, full_name: ['acme/list'] },
      null,
      // An entry without one of GitHub's numbers is not kept: a name alone proves nothing.
      { full_name: 'acme/no-number' },
      { id: 'nine', full_name: 'acme/bad-number' },
      { id: 0, full_name: 'acme/zero' },
      { id: 1.5, full_name: 'acme/half' },
      { id: -3, full_name: 'acme/minus' },
      { id: 1e21, full_name: 'acme/huge' },
      // Only the full name, the number and the permissions are read: what else an entry says
      // changes nothing.
      {
        id: 4,
        full_name: 'ACME/Mixed.Case_1',
        owner: { login: 'other' },
        private: false,
        permissions: { push: true },
      },
    ];
    // A total that is no number is not believed; the entries seen are counted instead.
    gh.state.reach.total = 'many';
    expect((await w.connect(ann, hub)).status).toBe(303);
    expect(w.covered()).toEqual([
      { team: team.id, installation: '7001', repo: 'acme/api', by: ann.id },
      { team: team.id, installation: '7001', repo: 'acme/mixed.case_1', by: ann.id },
    ]);
    expect(
      server.ctx.db.prepare('SELECT repo, repo_id FROM team_github_repos ORDER BY repo').all(),
    ).toEqual([
      { repo: 'acme/api', repo_id: repoId('acme/api') },
      { repo: 'acme/mixed.case_1', repo_id: '4' },
    ]);
    expect((await w.see(ann)).body.connections).toEqual([
      connection('7001', 'Acme', { covers: 2, total: 23 }),
    ]);
    expect(w.audits().map((a) => a.detail)).toEqual([
      '{"installation":"7001","account":"Acme","repositories":2}',
    ]);
    // Totals GitHub could not mean are not believed either.
    for (const total of [-1, 2.5, 1e12, null, '3']) {
      gh.state.reach.total = total;
      expect((await w.refresh(ann, hub, '7001')).status).toBe(303);
      expect(
        server.ctx.db.prepare('SELECT total FROM team_github').get(),
        JSON.stringify(total),
      ).toEqual({ total: 23 });
    }
    // Someone who reaches nothing that counts is connected to nothing that serves.
    const empty = gh.person(installed(7002, 'other'));
    empty.repos['7002'] = ['elsewhere/tool'];
    gh.state.reach.total = null;
    expect((await w.connect(ann, empty)).status).toBe(303);
    expect(w.covered().filter((row) => row.installation === '7002')).toEqual([]);
    expect(installationFor(server.ctx, w.projects.tool)).toEqual({
      installation: null,
      reason: 'not-covered',
    });
  });

  it('keeps only the repositories the person can write to: push, maintain or admin', async () => {
    // The second security review, finding 1: with read access enough, a read-only collaborator's
    // own team could post App-signed "complete" cards and checks on another team's pull requests.
    const { gh, server, ann, team, projects } = w;
    const entry = (name: string, permissions: unknown) => ({
      id: repoNumber(name),
      full_name: name,
      private: true,
      permissions,
    });
    const hub = gh.person(installed(7001, 'acme'));
    hub.repos['7001'] = [
      entry('acme/api', { admin: false, maintain: false, push: true, triage: true, pull: true }),
      entry('acme/infra', { admin: false, maintain: true, push: false, triage: true, pull: true }),
      entry('acme/ops', { admin: true, push: false, pull: true }),
      // Read only: an outside collaborator, or a member whose base role is read.
      entry('acme/web', { admin: false, maintain: false, push: false, triage: false, pull: true }),
      entry('acme/triage', { admin: false, push: false, triage: true, pull: true }),
      // Only GitHub's own true counts.
      entry('acme/said', { push: 'true', admin: 1, maintain: 'yes' }),
      entry('acme/none', null),
      entry('acme/list', [true, true]),
      { id: repoNumber('acme/bare'), full_name: 'acme/bare' },
    ];
    expect((await w.connect(ann, hub)).status).toBe(303);
    expect(w.covered().map((row) => row.repo)).toEqual(['acme/api', 'acme/infra', 'acme/ops']);
    const web = await w.project(ann, 'web', 'github.com/acme/web', team.id);
    expect(installationFor(server.ctx, web)).toEqual({ installation: null, reason: 'not-covered' });
    expect(installationFor(server.ctx, projects.api)).toMatchObject({ installation: '7001' });
    // GitHub's own count stays what it said: it counts what the person can see.
    expect((await w.see(ann)).body.connections).toEqual([
      connection('7001', 'acme', { covers: 3, total: 9 }),
    ]);
    // Ann may only read `api` now: reading the list again takes it off.
    hub.repos['7001'] = [
      entry('acme/api', { admin: false, maintain: false, push: false, pull: true }),
      entry('acme/infra', { maintain: true }),
      entry('acme/ops', { admin: true }),
    ];
    expect((await w.refresh(ann, hub, '7001')).status).toBe(303);
    expect(w.covered().map((row) => row.repo)).toEqual(['acme/infra', 'acme/ops']);
    expect(installationFor(server.ctx, projects.api)).toEqual({
      installation: null,
      reason: 'not-covered',
    });
  });

  it('tells which teams an event counts for, and forgets a repository that left', async () => {
    const { gh, server, ann, team, projects } = w;
    const { ctx } = server;
    const chen = await signUp(server, 'Chen');
    const beta = (await app<Team>(server.base, chen.cookie, 'POST', 'teams', { name: 'Beta' }))
      .body;
    const narrow = gh.person(installed(7001, 'acme'));
    narrow.repos['7001'] = ['acme/api'];
    await w.connect(ann, gh.person(installed(7001, 'acme'), installed(7002, 'other')), team.id, {
      installation_id: '7001',
    });
    await w.connect(chen, narrow, beta.id);
    const both = [team.id, beta.id].sort();
    // Whatever the case of the name, as GitHub's events spell it.
    expect(teamsCovering(ctx, 7001, 'Acme/API', repoId('Acme/API'))).toEqual(both);
    expect(teamsCovering(ctx, '7001', 'acme/api', repoId('acme/api'))).toEqual(both);
    expect(teamsCovering(ctx, 7001, 'acme/tool', repoId('acme/tool'))).toEqual([team.id]);
    // Another repository, another installation, or something that is no repository's name.
    expect(teamsCovering(ctx, 7001, 'acme/web', repoId('acme/web'))).toEqual([]);
    expect(teamsCovering(ctx, 7002, 'acme/api', repoId('acme/api'))).toEqual([]);
    for (const junk of ['', 'acme', 'acme/api/x', 'acme/a b', '%/%', 'acme/%'])
      expect(teamsCovering(ctx, 7001, junk, repoId('acme/api')), junk).toEqual([]);
    expect(teamsCovering(ctx, 'seven', 'acme/api', repoId('acme/api'))).toEqual([]);
    expect(repoKey('Acme/API')).toBe('acme/api');
    expect(repoKey('acme/..')).toBeNull();
    expect(repoKey(7)).toBeNull();
    // GitHub says `acme/api` left the installation: it goes from both teams' lists.
    expect(repositoryGone(ctx, 7002, 'acme/api')).toBe(0);
    expect(repositoryGone(ctx, 7001, 'acme/%')).toBe(0);
    expect(repositoryGone(ctx, 7001, 'ACME/Api')).toBe(2);
    expect(repositoryGone(ctx, 7001, 'acme/api')).toBe(0);
    expect(teamsCovering(ctx, 7001, 'acme/api', repoId('acme/api'))).toEqual([]);
    expect(teamsCovering(ctx, 7001, 'acme/tool', repoId('acme/tool'))).toEqual([team.id]);
    expect(installationFor(ctx, projects.api)).toEqual({
      installation: null,
      reason: 'not-covered',
    });
    // The connections stay; an owner who can reach it reads the list again and it is back.
    expect(w.links().length).toBe(2);
    expect((await w.refresh(chen, narrow, '7001', beta.id)).status).toBe(303);
    expect(teamsCovering(ctx, 7001, 'acme/api', repoId('acme/api'))).toEqual([beta.id]);
    // A disconnected team is no longer among them.
    expect((await w.disconnect(chen, '7001', beta.id)).status).toBe(200);
    expect(teamsCovering(ctx, 7001, 'acme/api', repoId('acme/api'))).toEqual([]);
    expect(w.covered().map((row) => row.repo)).toEqual(['acme/tool']);
  });
  it('connects nothing for a browser that was signed out while GitHub answered', async () => {
    const { gh, server, ann } = w;
    const anns = gh.person(installed(7001, 'acme'));
    gh.state.during = () => endSignIns(server.ctx.db, ann.id);
    const refused = await w.connect(ann, anns);
    expect(refused.status).toBe(401);
    expect(refused.text).toContain('You are signed out. Nothing was connected.');
    expect(refused.headers.getSetCookie()).toContain(FLOW_OVER);
    expect(w.links()).toEqual([]);
    expect(w.installations()).toEqual([]);
    expect(w.covered()).toEqual([]);
  });

  // The review's fifth finding: GitHub takes a while to answer, and the check that the person
  // owns the team was made only before. Someone removed as an owner meanwhile still connected.
  it('checks again that the person is an owner once GitHub has answered, and writes nothing otherwise', async () => {
    const { gh, server, ann, bob, team } = w;
    const { db } = server.ctx;
    const NO_LONGER =
      'You are no longer an owner of this team, so nothing was connected or changed.';
    owner(bob);
    const role = (who: Person, to: string) =>
      db
        .prepare('UPDATE team_members SET role = ? WHERE team = ? AND user = ?')
        .run(to, team.id, who.id);
    const everything = () =>
      JSON.stringify([
        w.links(),
        w.installations(),
        w.covered(),
        w.audits(),
        db.prepare('SELECT * FROM team_github').all(),
      ]);
    const anns = gh.person(installed(7001, 'acme'));

    // Connect. Ann is an owner when she comes back from GitHub, and is made a member while
    // GitHub answers. Nothing is written, and the page says why in one sentence.
    const empty = everything();
    gh.state.during = () => role(ann, 'member');
    const refused = await w.connect(ann, anns);
    expect(gh.calls.some((c) => c.url.includes('/user/installations/7001/repositories'))).toBe(
      true,
    );
    expect(refused.status).toBe(403);
    expect(refused.text).toContain(NO_LONGER);
    expect(refused.text.split(NO_LONGER)[1]).not.toMatch(/connected|GitHub/);
    expect(everything()).toBe(empty);
    expect(w.links()).toEqual([]);
    expect(w.installations()).toEqual([]);
    expect(w.covered()).toEqual([]);
    // Her flow is over, and the same answer cannot be used again.
    expect(refused.headers.getSetCookie()).toContain(FLOW_OVER);
    expect(w.flows()).toEqual([]);

    // Read a list again. Ann is an owner, connects, and can then reach one more repository.
    gh.state.during = null;
    role(ann, 'owner');
    expect((await w.connect(ann, anns)).status).toBe(303);
    expect(w.covered().map((row) => row.repo)).toEqual(['acme/api', 'acme/tool']);
    anns.repos['7001'] = ['acme/api', 'acme/tool', 'acme/web'];
    const before = everything();
    gh.state.during = () => role(ann, 'member');
    const again = await w.refresh(ann, anns, '7001');
    expect(again.status).toBe(403);
    expect(again.text).toContain(NO_LONGER);
    expect(everything()).toBe(before);

    // GitHub no longer lists the installation for her: what she showed would leave the list.
    // She is made a member while GitHub answers, so her rows stay as they were.
    role(ann, 'owner');
    const lost = gh.person();
    const none = await w.refresh(ann, lost, '7001');
    expect(none.status).toBe(403);
    expect(none.text).toContain(NO_LONGER);
    expect(everything()).toBe(before);
    // The team itself going away meanwhile writes nothing either.
    role(ann, 'owner');
    gh.state.during = () => {
      db.prepare('DELETE FROM team_members WHERE team = ? AND user = ?').run(team.id, ann.id);
    };
    const left = await w.refresh(ann, anns, '7001');
    expect(left.status).toBe(403);
    expect(left.text).toContain(NO_LONGER);
    expect(everything()).toBe(before);
    // Without the change in between, the same refresh works: the check refuses nothing else.
    db.prepare("INSERT INTO team_members(team, user, role, joined) VALUES (?, ?, 'owner', ?)").run(
      team.id,
      ann.id,
      Date.now(),
    );
    gh.state.during = null;
    expect((await w.refresh(ann, anns, '7001')).status).toBe(303);
    expect(w.covered().map((row) => row.repo)).toEqual(['acme/api', 'acme/tool', 'acme/web']);
    // The functions refuse by themselves, whoever calls them.
    expect(() =>
      connectInstallation(db, team.id, readInstallation(installed(7005, 'other'))!, 'u_nobody', {
        repos: [],
        total: 0,
      }),
    ).toThrow(NotAnOwner);
    role(bob, 'member');
    expect(() => reachesNothing(db, team.id, '7001', bob.id)).toThrow(NotAnOwner);
    expect(w.installations().map((one) => one.id)).toEqual(['7001']);
  });
});

describe('which installation serves a project', () => {
  let w: World;
  beforeEach(async () => {
    w = await world();
  });
  afterEach(async () => {
    await w.server.close().catch(() => {});
  });

  it('is found by the account in the project’s key, whatever its case, or says why not', async () => {
    const { gh, server, ann, team, projects } = w;
    const { ctx } = server;
    // GitHub spells the account its own way; a project's key is lower case.
    const hub = gh.person(installed(7001, 'AcMe'));
    // Chen is not in the team: the same repository is a project of his private workspace.
    const chen = await signUp(server, 'Chen');
    const mine = await w.project(chen, 'api', 'github.com/acme/api');
    const folder = await w.project(ann, 'notes', 'folder:abcdef0123456789');
    const deep = await w.project(ann, 'deep', 'github.com/acme/api/sub', team.id);
    const not = (reason: string) => ({ installation: null, reason });
    expect(installationFor(ctx, projects.api)).toEqual(not('not-connected'));
    expect((await w.connect(ann, hub)).status).toBe(303);
    expect(installationFor(ctx, projects.api)).toEqual({
      installation: '7001',
      account: 'AcMe',
      owner: 'acme',
      repo: 'api',
      repoId: repoId('acme/api'),
      reason: null,
    });
    // Another account of the same GitHub, another code host, a folder, a longer path, no project.
    expect(installationFor(ctx, projects.tool)).toEqual(not('not-connected'));
    expect(installationFor(ctx, projects.site)).toEqual(not('not-github'));
    expect(installationFor(ctx, folder)).toEqual(not('not-github'));
    expect(installationFor(ctx, deep)).toEqual(not('not-github'));
    expect(installationFor(ctx, 'p_nothing')).toEqual(not('not-github'));
    // The same repository in someone's private workspace is not this team's project: not served.
    expect(installationFor(ctx, mine)).toEqual(not('not-connected'));
    // Suspended by the account's owner, and going on again.
    expect(installationSuspended(ctx, 7001, true)).toBe(true);
    expect(installationSuspended(ctx, '7001', true)).toBe(false);
    expect(installationFor(ctx, projects.api)).toEqual(not('suspended'));
    expect((await w.see(ann)).body).toMatchObject({
      connections: [{ installation: '7001', suspended: true, removed: false }],
      projects: [
        { name: 'api', installation: null, reason: 'suspended' },
        { name: 'tool', installation: null, reason: 'not-connected' },
      ],
    });
    expect(installationSuspended(ctx, 7001, false)).toBe(true);
    expect(installationFor(ctx, projects.api)).toMatchObject({ installation: '7001' });
    // Removed on GitHub: it serves nothing any more, and the team's page says so.
    expect(installationRemoved(ctx, 7001)).toBe(true);
    expect(installationRemoved(ctx, 7001)).toBe(false);
    expect(installationFor(ctx, projects.api)).toEqual(not('not-connected'));
    expect((await w.see(ann)).body).toMatchObject({
      connections: [{ installation: '7001', account: 'AcMe', removed: true }],
      projects: [{ name: 'api', installation: null, reason: 'not-connected' }, { name: 'tool' }],
    });
    // No App on the server: nothing is served, whatever is connected.
    expect(installationFor({ db: ctx.db, githubApp: null }, projects.api)).toEqual(not('no-app'));
    // A company's own GitHub serves its own addresses, and github.com's are not its.
    const own = loadGithubApp(
      null,
      appEnv({
        MYPI_GITHUB_WEB: 'https://github.example.com',
        MYPI_GITHUB_API: 'https://github.example.com/api/v3',
      }),
    ).app!;
    expect(installationFor({ db: ctx.db, githubApp: own }, projects.api)).toEqual(
      not('not-github'),
    );
    expect(githubLinks(own).authorize('s', 'https://mypi.example/github/connected')).toBe(
      'https://github.example.com/login/oauth/authorize?client_id=Iv1.env&state=s&redirect_uri=https%3A%2F%2Fmypi.example%2Fgithub%2Fconnected',
    );
  });

  it('follows what GitHub says later: removed, suspended, renamed', async () => {
    const { gh, server, ann, team, projects } = w;
    const { ctx } = server;
    const hub = gh.person(installed(7001, 'acme'));
    await w.connect(ann, hub);
    const asked = () => gh.calls.filter((c) => c.url.endsWith('/access_tokens')).length;
    // An account is renamed, and its owner narrows the App to some repositories.
    const event = {
      action: 'renamed',
      installation: {
        id: 7001,
        account: { login: 'acme-inc', type: 'Organization' },
        repository_selection: 'selected',
        suspended_at: null,
      },
    };
    expect(installationSeen(ctx, event)).toBe(true);
    expect(installationSeen(ctx, event)).toBe(false);
    expect(w.installations()).toEqual([
      {
        id: '7001',
        account: 'acme-inc',
        kind: 'organisation',
        repos: 'selected',
        suspended: 0,
        removed: null,
      },
    ]);
    // The project's key still says `acme`: it is served again once the name matches.
    expect(installationFor(ctx, projects.api).reason).toBe('not-connected');
    // The `installation` part of an event works by itself too.
    const again = { ...event.installation, account: { login: 'Acme', type: 'Organization' } };
    expect(installationSeen(ctx, again)).toBe(true);
    expect(installationFor(ctx, projects.api)).toMatchObject({
      installation: '7001',
      account: 'Acme',
    });
    // An installation nobody connected is not added, and a payload without an account changes nothing.
    expect(installationSeen(ctx, { installation: installed(7999, 'stranger') })).toBe(false);
    expect(installationSeen(ctx, { installation: { id: 7001, node_id: 'x' } })).toBe(false);
    for (const junk of [
      null,
      undefined,
      'text',
      7,
      [],
      { installation: null },
      { installation: 'x' },
    ])
      expect(installationSeen(ctx, junk)).toBe(false);
    expect(readInstallation({ id: 2 ** 60, account: { login: 'big' } })).toBeNull();
    expect(readInstallation({ id: 0, account: { login: 'zero' } })).toBeNull();
    expect(w.installations().length).toBe(1);
    expect(installationSuspended(ctx, 7999, true)).toBe(false);
    expect(installationRemoved(ctx, 7999)).toBe(false);
    expect(installationRemoved(ctx, 'seven')).toBe(false);
    // Suspending and removing drop the installation's token.
    const first = await installationToken(ctx, 7001);
    expect(await installationToken(ctx, 7001)).toBe(first);
    expect(asked()).toBe(1);
    installationSuspended(ctx, 7001, true);
    const second = await installationToken(ctx, 7001);
    expect(second).not.toBe(first);
    installationSuspended(ctx, 7001, false);
    expect(await installationToken(ctx, 7001)).toBe(second);
    installationRemoved(ctx, 7001);
    expect(await installationToken(ctx, 7001)).not.toBe(second);
    expect(asked()).toBe(3);
    const removed = w.installations()[0] as { removed: number };
    expect(Date.now() - removed.removed).toBeLessThan(60_000);
    // The team's link stays until its owner disconnects or connects again.
    expect(w.links()).toEqual([{ team: team.id, installation: '7001', by: ann.id }]);
    // Connecting again after a reinstall (a new id on GitHub): the removed one gives way.
    hub.installations.splice(0, 1, installed(7010, 'ACME'));
    expect((await w.connect(ann, hub)).status).toBe(303);
    expect(w.links()).toEqual([{ team: team.id, installation: '7010', by: ann.id }]);
    expect(w.installations()).toEqual([
      {
        id: '7010',
        account: 'ACME',
        kind: 'organisation',
        repos: 'all',
        suspended: 0,
        removed: null,
      },
    ]);
    expect(installationFor(ctx, projects.api)).toMatchObject({ installation: '7010' });
    // One that GitHub lists again was not removed after all.
    installationRemoved(ctx, 7010);
    expect((await w.connect(ann, hub, team.id, { installation_id: '7010' })).status).toBe(303);
    expect(w.installations()).toMatchObject([{ id: '7010', removed: null }]);
  });

  it('marks an installation removed when GitHub says it is gone while the server uses it', async () => {
    const { gh, server, ann, projects } = w;
    const { ctx } = server;
    const hub = gh.person(installed(7001, 'acme'), installed(7002, 'other'));
    await w.connect(ann, hub, w.team.id, { installation_id: '7001' });
    await w.connect(ann, hub, w.team.id, { installation_id: '7002' });
    const pull = { params: { owner: 'acme', repo: 'api', number: 7 } };
    const asked = () => gh.calls.filter((c) => c.url.endsWith('/access_tokens')).length;
    // It works, through the one door.
    expect((await githubFor(ctx, '7001', 'pull', pull)).data).toEqual({ number: 7 });
    expect(asked()).toBe(1);
    // GitHub's own trouble, or a repository the installation does not cover, removes nothing.
    for (const status of [404, 403, 500]) {
      gh.state.pulls = status;
      const error = await githubFor(ctx, 7001, 'pull', pull).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(GithubError);
      expect((error as GithubError).status).toBe(status);
    }
    expect(w.installations().map((i) => i.removed)).toEqual([null, null]);
    expect(asked()).toBe(1);
    // A token GitHub stopped accepting is asked for again, once.
    gh.state.pulls = 401;
    await expect(githubFor(ctx, 7001, 'pull', pull)).rejects.toThrow('(401)');
    expect(asked()).toBe(2);
    expect(w.installations().map((i) => i.removed)).toEqual([null, null]);
    // The App was removed from the account: the token is refused as not found.
    gh.gone.add('7001');
    await expect(githubFor(ctx, 7001, 'pull', pull)).rejects.toThrow('(404)');
    const [first, second] = w.installations() as { id: string; removed: number | null }[];
    expect(first).toMatchObject({ id: '7001' });
    expect(first!.removed).toEqual(expect.any(Number));
    expect(second).toMatchObject({ id: '7002', removed: null });
    expect(installationFor(ctx, projects.api).reason).toBe('not-connected');
    expect(installationFor(ctx, projects.tool)).toMatchObject({ installation: '7002' });
    // The person's own calls are not this door's: it signs as an installation only.
    gh.state.pulls = 200;
    await expect(
      githubFor(ctx, 7002, 'userInstallations', { query: { per_page: 1 } }),
    ).rejects.toThrow(GithubError);
  });
});

describe('a team’s GitHub connections, when things are deleted or moved', () => {
  let w: World;
  beforeEach(async () => {
    w = await world();
  });
  afterEach(async () => {
    await w.server.close().catch(() => {});
  });
  const tablesOf = (db: DatabaseSync) => ({
    installations: db.prepare('SELECT id, account FROM github_installations ORDER BY id').all(),
    links: db
      .prepare('SELECT team, installation, "by" FROM team_github ORDER BY installation, team')
      .all(),
    repos: db
      .prepare(
        'SELECT team, installation, repo, "by" FROM team_github_repos ORDER BY installation, team, repo',
      )
      .all(),
  });
  /** The two rows the stand-in lets a person reach of an installation. */
  const two = (team: string, installation: string, account: string, by: string | null) =>
    ['api', 'tool'].map((name) => ({ team, installation, repo: `${account}/${name}`, by }));

  it('really cascade in this database', () => {
    const { db } = w.server.ctx;
    expect(db.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 });
    expect(db.prepare('PRAGMA foreign_key_list(team_github)').all()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ table: 'teams', from: 'team', on_delete: 'CASCADE' }),
        expect.objectContaining({
          table: 'github_installations',
          from: 'installation',
          on_delete: 'CASCADE',
        }),
        expect.objectContaining({ table: 'users', from: 'by', on_delete: 'SET NULL' }),
      ]),
    );
    // A team's list goes with its connection, and forgets a deleted person's name.
    expect(db.prepare('PRAGMA foreign_key_list(team_github_repos)').all()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ table: 'team_github', from: 'team', on_delete: 'CASCADE' }),
        expect.objectContaining({
          table: 'team_github',
          from: 'installation',
          on_delete: 'CASCADE',
        }),
        expect.objectContaining({ table: 'users', from: 'by', on_delete: 'SET NULL' }),
      ]),
    );
  });

  it('are in the team’s export, and in its download', async () => {
    const { gh, server, ann, bob, team } = w;
    const { db } = server.ctx;
    await w.connect(ann, gh.person(installed(7001, 'acme')));
    // Bob connects a second account, then leaves the team; a third team shares the first one.
    db.prepare("UPDATE team_members SET role = 'owner' WHERE team = ? AND user = ?").run(
      team.id,
      bob.id,
    );
    await w.connect(bob, gh.person(installed(7002, 'other')));
    const chen = await signUp(server, 'Chen');
    const beta = (await app<Team>(server.base, chen.cookie, 'POST', 'teams', { name: 'Beta' }))
      .body;
    await w.connect(
      chen,
      gh.person(installed(7001, 'acme'), installed(7003, 'beta-only')),
      beta.id,
      {
        installation_id: '7003',
      },
    );
    await w.connect(chen, gh.person(installed(7001, 'acme')), beta.id);
    installationSuspended(server.ctx, 7002, true);
    expect(
      (await app(server.base, bob.cookie, 'DELETE', `teams/${team.id}/members/me`)).status,
    ).toBe(200);
    const out = join(dir.path, 'acme-export');
    const before = JSON.stringify(tablesOf(db));
    exportTeam(db, team.slug, out);
    expect(JSON.stringify(tablesOf(db))).toBe(before);
    const copy = new DatabaseSync(join(out, 'server.sqlite'));
    try {
      // This team's connections only, on the new server's one organisation. Bob left, so his
      // connection names nobody, and what he showed left its list (0.33).
      expect(tablesOf(copy)).toEqual({
        installations: [
          { id: '7001', account: 'acme' },
          { id: '7002', account: 'other' },
        ],
        links: [
          { team: 't_org', installation: '7001', by: ann.id },
          { team: 't_org', installation: '7002', by: null },
        ],
        // Each connection's list comes along: what it covers, and who showed it.
        repos: two('t_org', '7001', 'acme', ann.id),
      });
      expect(copy.prepare('SELECT suspended FROM github_installations ORDER BY id').all()).toEqual([
        { suspended: 0 },
        { suspended: 1 },
      ]);
      expect(
        copy
          .prepare('SELECT refreshed > 0 AS read, total FROM team_github ORDER BY installation')
          .all(),
      ).toEqual([
        { read: 1, total: 2 },
        { read: 1, total: 2 },
      ]);
      expect(copy.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(copy.prepare('PRAGMA user_version').get()).toEqual({ user_version: SCHEMA_VERSION });
    } finally {
      copy.close();
    }
    // The dashboard's download of the team holds them too, as its Settings show them.
    const download = await w.web.ask('GET', `/app/api/teams/${team.id}/export`, {
      cookie: ann.cookie,
    });
    expect(download.body.github).toEqual([
      {
        installation: '7001',
        account: 'acme',
        kind: 'organisation',
        repos: 'all',
        since: expect.any(Number),
        by: 'Ann',
        suspended: false,
        removed: false,
        covers: 2,
        refreshed: expect.any(Number),
        total: 2,
        partial: false,
      },
      {
        installation: '7002',
        account: 'other',
        kind: 'organisation',
        repos: 'all',
        since: expect.any(Number),
        by: 'Bob',
        suspended: true,
        removed: false,
        covers: 0,
        refreshed: expect.any(Number),
        total: 2,
        partial: false,
      },
    ]);
    // How many a connection covers, never their names: `acme/tool` is no project of this team.
    expect(download.text).toContain('github.com/acme/api');
    expect(download.text).not.toContain('acme/tool');
  });

  it('go with a deleted team, and leave no stray row', async () => {
    const { gh, server, ann, team } = w;
    const { db } = server.ctx;
    const chen = await signUp(server, 'Chen');
    const beta = (await app<Team>(server.base, chen.cookie, 'POST', 'teams', { name: 'Beta' }))
      .body;
    const hub = gh.person(installed(7001, 'acme'), installed(7002, 'other'));
    await w.connect(ann, hub, team.id, { installation_id: '7001' });
    await w.connect(ann, hub, team.id, { installation_id: '7002' });
    await w.connect(chen, gh.person(installed(7001, 'acme')), beta.id);
    expect(tablesOf(db).links.length).toBe(3);
    expect(tablesOf(db).repos.length).toBe(6);
    const calls = gh.calls.length;
    expect((await app(server.base, ann.cookie, 'DELETE', `teams/${team.id}`)).status).toBe(200);
    // Ann's team is gone with its two connections. The installation Beta also uses stays.
    expect(tablesOf(db)).toEqual({
      installations: [{ id: '7001', account: 'acme' }],
      links: [{ team: beta.id, installation: '7001', by: chen.id }],
      repos: two(beta.id, '7001', 'acme', chen.id),
    });
    expect((await app(server.base, chen.cookie, 'DELETE', `teams/${beta.id}`)).status).toBe(200);
    expect(tablesOf(db)).toEqual({ installations: [], links: [], repos: [] });
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    // Deleting a team asks GitHub nothing: the App stays installed there.
    expect(gh.calls.length).toBe(calls);
  });

  it('go with a deleted account’s own workspaces; a team that stays keeps its, naming nobody', async () => {
    const { gh, server, ann, bob, team } = w;
    const { db } = server.ctx;
    const own = (id: string) =>
      String(
        (
          db.prepare('SELECT id FROM teams WHERE personal = 1 AND created_by = ?').get(id) as {
            id: string;
          }
        ).id,
      );
    db.prepare("UPDATE team_members SET role = 'owner' WHERE team = ? AND user = ?").run(
      team.id,
      bob.id,
    );
    // Bob connects one account to the team, another to his private workspace, and has a team
    // of his own with a third.
    const hub = gh.person(
      installed(7001, 'acme'),
      installed(7002, 'bob-dev'),
      installed(7003, 'solo'),
    );
    const solo = (await app<Team>(server.base, bob.cookie, 'POST', 'teams', { name: 'Solo' })).body;
    await w.connect(bob, hub, team.id, { installation_id: '7001' });
    await w.connect(bob, hub, own(bob.id), { installation_id: '7002' });
    await w.connect(bob, hub, solo.id, { installation_id: '7003' });
    expect(tablesOf(db).links.length).toBe(3);
    expect(tablesOf(db).repos.length).toBe(6);
    const gone = await app(server.base, bob.cookie, 'POST', 'account/delete', {
      confirm: bob.email,
    });
    expect(gone.status).toBe(200);
    // The team keeps its connection. Nothing names the person who is gone, and what they showed
    // left its list (0.33): an owner who can write to it shows it again.
    expect(tablesOf(db)).toEqual({
      installations: [{ id: '7001', account: 'acme' }],
      links: [{ team: team.id, installation: '7001', by: null }],
      repos: [],
    });
    expect((await w.see(ann)).body.connections).toEqual([
      connection('7001', 'acme', { by: null, covers: 0 }),
    ]);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    // The audit row still says that it happened, and names no GitHub login of a person.
    expect(w.audits().length).toBe(3);
  });

  it('go from every team when they are the deleted person’s own GitHub account', async () => {
    const { gh, server, ann, bob, team } = w;
    const { ctx } = server;
    const { db } = ctx;
    db.prepare("UPDATE team_members SET role = 'owner' WHERE team = ? AND user = ?").run(
      team.id,
      bob.id,
    );
    // Bob's own GitHub account `bob-dev`, connected to the team and to Chen's. Ann connects
    // `acme`; Bob connects it to Chen's team too.
    const hub = gh.person(installed(7001, 'acme'));
    hub.installations.push(
      installed(7002, 'bob-dev', { account: { login: 'bob-dev', type: 'User', id: hub.id } }),
    );
    const chen = await signUp(server, 'Chen');
    const beta = (await app<Team>(server.base, chen.cookie, 'POST', 'teams', { name: 'Beta' }))
      .body;
    joinTeam(db, beta.id, bob.id, 'owner');
    await w.connect(ann, gh.person(installed(7001, 'acme')), team.id);
    await w.connect(bob, hub, team.id, { installation_id: '7002' });
    await w.connect(bob, hub, beta.id, { installation_id: '7002' });
    await w.connect(bob, hub, beta.id, { installation_id: '7001' });
    await installationToken(ctx, 7002);
    expect(heldInstallationTokens(ctx)).toEqual(['7002']);
    const gone = await app(server.base, bob.cookie, 'POST', 'account/delete', {
      confirm: bob.email,
    });
    expect(gone.status).toBe(200);
    // Its connections went from both teams, with their lists and its token, as a disconnect
    // takes them. `acme` stays where Ann connected it, and where Bob did, naming nobody.
    expect(tablesOf(db)).toEqual({
      installations: [{ id: '7001', account: 'acme' }],
      // In the order of the teams' ids, which are random.
      links: [
        { team: team.id, installation: '7001', by: ann.id },
        { team: beta.id, installation: '7001', by: null },
      ].sort((a, b) => (a.team < b.team ? -1 : 1)),
      repos: two(team.id, '7001', 'acme', ann.id),
    });
    expect(heldInstallationTokens(ctx)).toEqual([]);
    // The log says it went, and no login of a person is kept.
    const cut = w.audits().filter((a) => a.action === 'github.disconnect');
    expect(cut.map((a) => String(a.target)).sort()).toEqual([team.id, beta.id].sort());
    expect(cut.map((a) => [a.actor, a.detail])).toEqual([
      [null, '{"installation":"7002","kind":"user"}'],
      [null, '{"installation":"7002","kind":"user"}'],
    ]);
    expect(JSON.stringify(db.prepare('SELECT * FROM audit').all())).not.toContain('bob-dev');
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  it('`users delete` does the same from the command line', async () => {
    const { gh, server, ann, bob, team } = w;
    const { db } = server.ctx;
    db.prepare("UPDATE team_members SET role = 'owner' WHERE team = ? AND user = ?").run(
      team.id,
      bob.id,
    );
    const mine = String(
      (
        db.prepare('SELECT id FROM teams WHERE personal = 1 AND created_by = ?').get(bob.id) as {
          id: string;
        }
      ).id,
    );
    const hub = gh.person(installed(7001, 'acme'), installed(7002, 'bob-dev'));
    hub.installations.push(
      installed(7003, 'bob-own', { account: { login: 'bob-own', type: 'User', id: hub.id } }),
    );
    await w.connect(bob, hub, team.id, { installation_id: '7001' });
    await w.connect(bob, hub, mine, { installation_id: '7002' });
    await w.connect(bob, hub, team.id, { installation_id: '7003' });
    await w.connect(ann, gh.person(installed(7005, 'third')));
    expect(w.links().length).toBe(4);
    await server.close();
    const live = join(dir.path, 'server');
    await serverCli(['users', 'delete', bob.email, '--dir', live], { program: 'mypi-cloud' });
    const after = openDb(live);
    try {
      expect(tablesOf(after)).toEqual({
        installations: [
          { id: '7001', account: 'acme' },
          { id: '7005', account: 'third' },
        ],
        links: [
          { team: team.id, installation: '7001', by: null },
          { team: team.id, installation: '7005', by: ann.id },
        ],
        repos: two(team.id, '7005', 'third', ann.id),
      });
      // Bob's own account `bob-own` went from the team, and the log keeps no login of his.
      expect(JSON.stringify(after.prepare('SELECT * FROM audit').all())).not.toContain('bob-own');
      expect(after.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally {
      after.close();
    }
  });

  it('`users unadmin` takes what the person showed off the organisation’s lists', async () => {
    const { gh, server, ann, bob } = w;
    // The organisation's team, as a server for one organisation has it: `admin` makes its owners.
    const team = { id: 't_org' };
    server.ctx.db
      .prepare(
        "INSERT INTO teams(id, slug, name, personal, open, created) VALUES (?, 'org', 'Org', 0, 0, 1)",
      )
      .run(team.id);
    for (const who of [ann, bob]) joinTeam(server.ctx.db, team.id, who.id, 'owner');
    await w.connect(bob, gh.person(installed(7001, 'acme')), team.id);
    await w.connect(ann, gh.person(installed(7005, 'third')), team.id);
    await server.close();
    const live = join(dir.path, 'server');
    await serverCli(['users', 'unadmin', bob.email, '--dir', live], { program: 'mypi-cloud' });
    const after = openDb(live);
    try {
      // The connection stays; what Bob showed of it is no longer on the list.
      expect(tablesOf(after)).toEqual({
        installations: [
          { id: '7001', account: 'acme' },
          { id: '7005', account: 'third' },
        ],
        links: [
          { team: team.id, installation: '7001', by: bob.id },
          { team: team.id, installation: '7005', by: ann.id },
        ],
        repos: two(team.id, '7005', 'third', ann.id),
      });
    } finally {
      after.close();
    }
  });

  // The review's seventh finding: an installation that was forgotten left its token in the
  // server's memory, usable until GitHub ended it.
  it('drop the token held in memory for every installation that is forgotten', async () => {
    const { gh, server, ann, bob, team } = w;
    const { ctx } = server;
    const { db } = ctx;
    const held = () => heldInstallationTokens(ctx).sort();
    const tokens = async (...ids: number[]) => {
      for (const id of ids) await installationToken(ctx, id);
    };
    const own = (id: string) =>
      String(
        (
          db.prepare('SELECT id FROM teams WHERE personal = 1 AND created_by = ?').get(id) as {
            id: string;
          }
        ).id,
      );
    db.prepare("UPDATE team_members SET role = 'owner' WHERE team = ? AND user = ?").run(
      team.id,
      bob.id,
    );
    const chen = await signUp(server, 'Chen');
    const make = async (who: Person, name: string) =>
      (await app<Team>(server.base, who.cookie, 'POST', 'teams', { name })).body;
    const beta = await make(chen, 'Beta');
    const gamma = await make(chen, 'Gamma');
    const hub = gh.person(
      installed(7001, 'acme'),
      installed(7002, 'beta'),
      installed(7003, 'gamma'),
      installed(7004, 'bob-dev'),
      installed(7005, 'chen-dev'),
    );
    const also = gh.person(...hub.installations);
    const third = gh.person(...hub.installations);
    await w.connect(ann, hub, team.id, { installation_id: '7001' });
    await w.connect(chen, also, beta.id, { installation_id: '7002' });
    await w.connect(chen, also, gamma.id, { installation_id: '7003' });
    await w.connect(bob, third, own(bob.id), { installation_id: '7004' });
    await w.connect(chen, also, own(chen.id), { installation_id: '7005' });
    await tokens(7001, 7002, 7003, 7004, 7005);
    expect(held()).toEqual(['7001', '7002', '7003', '7004', '7005']);

    // A team is deleted in the dashboard, and another from a computer.
    expect((await app(server.base, chen.cookie, 'DELETE', `teams/${beta.id}`)).status).toBe(200);
    expect(held()).toEqual(['7001', '7003', '7004', '7005']);
    expect((await v1(server.base, chen.token, 'DELETE', `teams/${gamma.id}`)).status).toBe(200);
    expect(held()).toEqual(['7001', '7004', '7005']);
    // An account is deleted: its private workspace's installation is forgotten.
    const gone = await app(server.base, bob.cookie, 'POST', 'account/delete', {
      confirm: bob.email,
    });
    expect(gone.status).toBe(200);
    expect(held()).toEqual(['7001', '7005']);

    // `mypi-cloud users delete` is another program: it changes the database, and this server's
    // memory is not its to reach. The door for calls is shut for that installation at once:
    // no call is made with the token, and the token goes. The hourly sweep drops it too.
    await serverCli(['users', 'delete', chen.email, '--dir', join(dir.path, 'server')], {
      program: 'mypi-cloud',
    });
    expect(w.installations().map((one) => one.id)).toEqual(['7001']);
    expect(held()).toEqual(['7001', '7005']);
    const calls = gh.calls.length;
    await expect(
      githubFor(ctx, 7005, 'pull', { params: { owner: 'chen-dev', repo: 'api', number: 7 } }),
    ).rejects.toThrow('No team is connected to that installation on GitHub.');
    expect(gh.calls.length).toBe(calls);
    expect(held()).toEqual(['7001']);
    await tokens(7005, 7009);
    expect(dropForgottenTokens(ctx)).toBe(2);
    expect(held()).toEqual(['7001']);
    expect(dropForgottenTokens(ctx)).toBe(0);

    // GitHub says the App is gone from `acme`. Ann installs it again and connects: the marked
    // installation gives way to the new one, and is forgotten. A token asked for meanwhile goes.
    installationRemoved(ctx, 7001);
    expect(held()).toEqual([]);
    await tokens(7001);
    hub.installations = [installed(7011, 'acme')];
    expect((await w.connect(ann, hub)).status).toBe(303);
    expect(w.installations().map((one) => one.id)).toEqual(['7011']);
    expect(held()).toEqual([]);
    // Disconnecting forgets the last one.
    await tokens(7011);
    expect(held()).toEqual(['7011']);
    expect((await w.disconnect(ann, '7011')).status).toBe(200);
    expect(held()).toEqual([]);
    // A call for an installation nobody connected is refused the same way, with no call made.
    for (const id of [7011, 7999, 'seven', 0])
      await expect(
        githubFor(ctx, id, 'pull', { params: { owner: 'acme', repo: 'api', number: 7 } }),
      ).rejects.toThrow('No team is connected to that installation on GitHub.');
    expect(gh.calls.filter((c) => c.url.includes('/repos/')).length).toBe(0);
  });
});

describe('connecting GitHub on a team server', () => {
  it('works the same, for the organisation, on the address the server is reached at', async () => {
    const gh = standIn();
    const server = await startServer({
      dir: join(dir.path, 'server'),
      port: 0,
      name: 'Acme',
      fetch: gh.fetch,
      githubEnv: appEnv(),
    });
    try {
      const base = `http://127.0.0.1:${server.port}`;
      const web = browser(base);
      const ann = await joinWithAccount(invite(dir.path, base), {
        name: 'Ann',
        email: 'ann@example.com',
      });
      const bob = await joinWithAccount(invite(dir.path, base, false), {
        name: 'Bob',
        email: 'bob@example.com',
      });
      const hub = gh.person(installed(7001, 'acme'));
      // A member of the organisation who is not its admin cannot connect.
      const refused = await web.ask('POST', '/app/api/teams/org/github/connect', {
        cookie: bob.cookie,
      });
      expect(refused.status).toBe(403);
      const begun = await web.ask('POST', '/app/api/teams/org/github/connect', {
        cookie: ann.cookie,
      });
      expect(begun.status).toBe(200);
      const to = new URL(String(begun.body.url));
      expect(to.searchParams.get('redirect_uri')).toBe(`${base}/github/connected`);
      const flow = flowOf(begun.headers);
      const state = to.searchParams.get('state')!;
      // A wrong state on a team server: a plain page, and nothing connected.
      const wrong = await web.ask('GET', `/github/connected?code=${hub.code()}&state=nope`, {
        cookie: `${ann.cookie}; ${flow}`,
      });
      expect(wrong.status).toBe(400);
      expect(wrong.text).toContain('Back to this server');
      const came = await web.ask('GET', `/github/connected?code=${hub.code()}&state=${state}`, {
        cookie: `${ann.cookie}; ${flow}`,
      });
      // No dashboard is served here, so the answer is a plain page.
      expect(came.status).toBe(200);
      expect(came.text).toContain('GitHub is connected: acme.');
      expect(came.headers.getSetCookie().join()).toContain(FLOW_OVER);
      const seen = await web.ask('GET', '/app/api/teams/org/github', { cookie: bob.cookie });
      expect(seen.body).toMatchObject({
        app: true,
        connections: [{ installation: '7001', account: 'acme', by: 'Ann' }],
      });
      expect(server.ctx.db.prepare('SELECT team, installation FROM team_github').all()).toEqual([
        { team: 't_org', installation: '7001' },
      ]);
      const cut = await web.ask('POST', '/app/api/teams/org/github/disconnect', {
        cookie: ann.cookie,
        body: { installation: '7001' },
      });
      expect(cut.status).toBe(200);
      expect(server.ctx.db.prepare('SELECT COUNT(*) AS n FROM github_installations').get()).toEqual(
        {
          n: 0,
        },
      );
      for (const person of gh.people)
        for (const secret of [person.token, ...person.codes])
          expect(web.seen.join('\n')).not.toContain(secret);
    } finally {
      await server.close().catch(() => {});
    }
  });
});

describe('a server with no GitHub App', () => {
  it('answers every route plainly, and never calls GitHub', async () => {
    const w = await world({ githubEnv: {} });
    try {
      const { gh, server, ann, bob, team, projects } = w;
      expect(server.ctx.githubApp).toBeNull();
      // The owner is told why nothing is served; the member only that nothing is.
      for (const [who, reason] of [
        [ann, 'no-app'],
        [bob, 'not-served'],
      ] as const)
        expect((await w.see(who)).body).toEqual({
          app: false,
          host: 'github.com',
          limit: 3000,
          connections: [],
          projects: [
            {
              id: projects.api,
              name: 'api',
              remote: 'github.com/acme/api',
              installation: null,
              reason,
            },
            {
              id: projects.tool,
              name: 'tool',
              remote: 'github.com/other/tool',
              installation: null,
              reason,
            },
          ],
        });
      const begun = await w.start();
      expect(begun.res.status).toBe(409);
      expect(begun.res.text).toContain(
        'This server has no GitHub App yet. Its operator can set one up.',
      );
      expect(begun.flow).toBe('');
      expect((await w.start(ann, team.id, '7001')).res.status).toBe(409);
      expect((await w.start(bob)).res.status).toBe(403);
      expect((await w.disconnect(ann, '7001')).status).toBe(404);
      const page = await w.back(ann, '', { code: 'abc', state: 'abc', installation_id: '7001' });
      expect(page.status).toBe(404);
      expect(page.text).toContain('This server has no GitHub App yet.');
      expect((await w.back({ ...ann, cookie: '' }, '', { code: 'abc' })).status).toBe(401);
      const posted = await w.web.ask('POST', '/github/connected', {
        cookie: ann.cookie,
        form: { state: 'abc', installation: '7001' },
      });
      expect(posted.status).toBe(404);
      for (const method of ['PUT', 'DELETE'])
        expect(
          (
            await fetch(`${server.base}/github/connected`, {
              method,
              headers: { origin: server.base },
            })
          ).status,
        ).toBe(404);
      expect(installationFor(server.ctx, projects.api)).toEqual({
        installation: null,
        reason: 'no-app',
      });
      // A connection made while there was an App still shows as what it is, and can be let go.
      server.ctx.db
        .prepare(
          "INSERT INTO github_installations(id, account, kind, repos, created) VALUES ('7001', 'acme', 'organisation', 'all', 1)",
        )
        .run();
      server.ctx.db
        .prepare('INSERT INTO team_github(team, installation, "by", created) VALUES (?, ?, ?, 1)')
        .run(team.id, '7001', ann.id);
      expect((await w.see(ann)).body.connections).toEqual([
        connection('7001', 'acme', {
          manage: null,
          since: 1,
          covers: 0,
          refreshed: null,
          total: null,
        }),
      ]);
      expect((await w.disconnect(ann, '7001')).body).toEqual({
        ok: true,
        account: 'acme',
        uninstall: null,
      });
      expect(gh.calls).toEqual([]);
      expect(w.flows()).toEqual([]);
    } finally {
      await w.server.close().catch(() => {});
    }
  });
});

describe('data made by 0.32.1', () => {
  const fixture = fileURLToPath(new URL('../fixtures/server-0.32.1.sqlite', import.meta.url));
  it('gains the GitHub tables, empty, and its team can connect GitHub', async () => {
    const data = join(dir.path, 'server');
    mkdirSync(data, { recursive: true });
    copyFileSync(fixture, join(data, 'server.sqlite'));
    const before = new DatabaseSync(join(data, 'server.sqlite'), { readOnly: true });
    expect(before.prepare('PRAGMA user_version').get()).toEqual({ user_version: 7 });
    expect(
      before.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE '%github%'").get(),
    ).toEqual({ n: 0 });
    before.close();
    const db = openDb(data);
    try {
      expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: SCHEMA_VERSION });
      // Additive: the release before still runs on this data.
      expect(SCHEMA_COMPAT).toBe(2);
      expect(
        JSON.parse(
          String(
            (db.prepare("SELECT value FROM meta WHERE key = 'compat'").get() as { value: string })
              .value,
          ),
        ),
      ).toBe(2);
      expect(
        db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type IN ('table', 'index') AND name LIKE '%github%' AND name NOT LIKE 'sqlite_%' ORDER BY name",
          )
          .all(),
      ).toEqual([
        { name: 'github_cards' },
        { name: 'github_cards_pull' },
        { name: 'github_cards_repo' },
        { name: 'github_cards_waiting' },
        { name: 'github_deliveries' },
        { name: 'github_deliveries_at' },
        { name: 'github_installations' },
        { name: 'github_pulls' },
        { name: 'github_pulls_branch' },
        { name: 'github_pulls_repo' },
        { name: 'github_readings' },
        { name: 'github_rule_waits' },
        { name: 'github_rule_waits_at' },
        { name: 'github_said_again' },
        { name: 'github_said_again_project' },
        { name: 'github_starts' },
        { name: 'github_starts_repo' },
        { name: 'team_github' },
        { name: 'team_github_installation' },
        { name: 'team_github_repos' },
        { name: 'team_github_repos_id' },
        { name: 'team_github_repos_repo' },
      ]);
      expect(
        (db.prepare('PRAGMA table_info(github_installations)').all() as { name: string }[]).map(
          (c) => c.name,
        ),
      ).toEqual(['id', 'account', 'kind', 'repos', 'suspended', 'created', 'removed']);
      expect(
        (db.prepare('PRAGMA table_info(team_github)').all() as { name: string }[]).map(
          (c) => c.name,
        ),
      ).toEqual(['team', 'installation', 'by', 'created', 'refreshed', 'total']);
      expect(
        (db.prepare('PRAGMA table_info(team_github_repos)').all() as { name: string }[]).map(
          (c) => c.name,
        ),
      ).toEqual(['team', 'installation', 'repo', 'repo_id', 'by', 'proved']);
      // Step 9: what GitHub tells the server. Times, a commit, a branch name and two flags.
      const columns = (table: string) =>
        (
          db.prepare(`PRAGMA table_info(${table})`).all() as { name: string; notnull: number }[]
        ).map((c) => `${c.name}${c.notnull ? '' : '?'}`);
      expect(columns('github_deliveries')).toEqual(['id?', 'at']);
      // A repository is known by GitHub's number (`repo_id`); `repo` is its key, for reading.
      expect(columns('team_github_repos')).toContain('repo_id');
      expect(columns('github_pulls')).toEqual([
        'repo_id',
        'number',
        'repo',
        'opened',
        'ready?',
        'approved?',
        'merged?',
        'closed?',
        'head',
        'branch',
        'fork',
        'draft',
        'updated',
        'before',
        'private?',
      ]);
      expect(columns('github_starts')).toEqual([
        'repo_id?',
        'repo',
        'started',
        'finished?',
        'failed?',
        'pulls',
      ]);
      // When a repository was last read, by its number alone: no name, no team.
      expect(columns('github_readings')).toEqual(['repo_id?', 'started']);
      // Step 10: the evidence cards. No title, no token: ids GitHub gave, and the record.
      expect(columns('github_cards')).toEqual([
        'id?',
        'project',
        'repo',
        'repo_id',
        'number?',
        'branch',
        'author',
        'device?',
        'evidence',
        'now',
        'head?',
        'status?',
        'why',
        'marked',
        'notes?',
        'comment?',
        'check_run?',
        'check_head?',
        'created',
        'changed',
        'posts',
      ]);
      for (const table of [
        'github_cards',
        'github_installations',
        'team_github',
        'team_github_repos',
        'github_deliveries',
        'github_pulls',
        'github_starts',
        'github_readings',
      ])
        expect(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get(), table).toEqual({ n: 0 });
      // What was there is still there.
      expect(db.prepare('SELECT COUNT(*) AS n FROM records').get()).toEqual({ n: 4 });
      expect(db.prepare('SELECT COUNT(*) AS n FROM users').get()).toEqual({ n: 2 });
      expect(db.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(readdirSync(join(data, 'backups')).join()).toMatch(/server-before-v7-/);
    } finally {
      db.close();
    }
    // The fixture's team, Acme, connects: its project `github.com/acme/api` is then served.
    const gh = standIn();
    const server = await cloudServer(dir.path, { fetch: gh.fetch, githubEnv: appEnv() });
    stopStartingPoints(server.ctx);
    try {
      const signedIn = await postForm(`${server.base}/signin`, {
        email: 'ann@example.com',
        password: 'fixture-password-1234',
      });
      const cookie = signedIn.headers
        .getSetCookie()
        .find((c) => c.startsWith('mypi_s='))!
        .split(';')[0]!;
      const web = browser(server.base);
      const begun = await web.ask('POST', '/app/api/teams/acme/github/connect', { cookie });
      const state = new URL(String(begun.body.url)).searchParams.get('state')!;
      const hub = gh.person(installed(7001, 'acme'));
      const came = await web.ask('GET', `/github/connected?code=${hub.code()}&state=${state}`, {
        cookie: `${cookie}; ${flowOf(begun.headers)}`,
      });
      expect(came.status).toBe(200);
      expect(came.text).toContain('GitHub is connected: acme.');
      const seen = await web.ask('GET', '/app/api/teams/acme/github', { cookie });
      expect(seen.body).toMatchObject({
        connections: [{ installation: '7001', account: 'acme', by: 'Ann', covers: 2 }],
        projects: [{ name: 'api', remote: 'github.com/acme/api', installation: '7001' }],
      });
      expect(
        server.ctx.db.prepare('SELECT repo FROM team_github_repos ORDER BY repo').all(),
      ).toEqual([{ repo: 'acme/api' }, { repo: 'acme/tool' }]);
    } finally {
      await server.close();
    }
  });
});
