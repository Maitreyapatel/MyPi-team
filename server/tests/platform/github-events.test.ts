// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { createHmac, generateKeyPairSync, randomBytes } from 'node:crypto';
import { chmodSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exportTeam, joinTeam, openDb, serverCli } from '@mypi/platform';
import { GITHUB_ENV, type GithubEnv } from '../../packages/platform/src/github-app.js';
import {
  hintLimits,
  installationHintsIdle,
  WEBHOOK_MAX,
  WRONG_PER_MINUTE,
} from '../../packages/platform/src/github-events.js';
import {
  connectInstallation,
  countedThrough,
  disconnectInstallation,
  githubFor,
  installationFor,
  installationSuspended,
} from '../../packages/platform/src/github-installations.js';
import {
  onPull,
  pullByNumber,
  pullFor,
  teamPulls,
  type PullChange,
} from '../../packages/platform/src/github-pulls.js';
import {
  startingPointAgain,
  startingPointOf,
  startingPoints,
  startingPointsIdle,
  startLimits,
  stopStartingPoints,
  teamStartingPoints,
} from '../../packages/platform/src/github-start.js';
import { hmacHex, sameText } from '../../packages/platform/src/lib.js';
import { mergeProject } from '../../packages/platform/src/records.js';
import { app, cloudServer, signUp, v1, type Person } from '../helpers/cloud.js';
import { later } from '../helpers/later.js';
import { tempDir } from '../helpers/tmp.js';

// What GitHub tells the server, with GitHub itself replaced by a stand-in: no network, no real
// key. The App's key and its webhook secret are made here, per run, and every body is signed
// with that secret.
const PEM = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
  type: 'pkcs1',
  format: 'pem',
}) as string;
const HOOK = `hook-${randomBytes(12).toString('hex')}`;
const CLIENT = `client-${randomBytes(12).toString('hex')}`;
const API = 'https://api.github.com';
const WEB = 'https://github.com';
const APP_ID = 4242;
/** Stands in everything GitHub sends that the server must never keep or log. */
const MARK = `zq${randomBytes(6).toString('hex')}`;
const DAY = 86_400_000;
/** A whole second, as GitHub's times are. */
const NOW = Math.floor(Date.now() / 1000) * 1000;
const iso = (at: number) => new Date(at).toISOString().replace('.000Z', 'Z');
const sha = (n: number) => n.toString(16).padStart(40, '0');
const sign = (body: string | Buffer, secret = HOOK) =>
  `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
/** A person as GitHub's JSON names one everywhere: none of it may be kept. */
const someone = (role: string) => ({ login: `${MARK}-${role}`, id: 990_000 + role.length });
/**
 * GitHub's own number for a repository: one per name here, and 1 for `acme/api`. A test that
 * lets a name pass to another repository gives that one a number of its own.
 */
const numbers = new Map<string, number>([['acme/api', 1]]);
const numberOf = (full: string) => {
  const name = full.toLowerCase();
  if (!numbers.has(name)) numbers.set(name, 100 + numbers.size);
  return numbers.get(name)!;
};
const repository = (full = 'acme/api', id = numberOf(full)) => ({
  id,
  full_name: full,
  name: full.split('/')[1],
  private: true,
  description: `${MARK} repository description`,
  owner: { login: full.split('/')[0], id: 31 },
});
/** A pull request as GitHub sends it in an event and in a list: far more than is kept. */
function pull(number: number, over: Record<string, unknown> = {}) {
  return {
    id: 5000 + number,
    number,
    state: 'open',
    locked: false,
    title: `${MARK} title`,
    body: `${MARK} description`,
    user: someone('author'),
    labels: [{ id: 3, name: `${MARK}-label`, color: 'ff0000' }],
    milestone: { title: `${MARK} milestone` },
    assignees: [someone('assignee')],
    requested_reviewers: [someone('wanted')],
    draft: false,
    created_at: iso(NOW - DAY),
    updated_at: iso(NOW - DAY),
    closed_at: null,
    merged_at: null,
    merged_by: null,
    head: {
      ref: 'feature/parser',
      sha: sha(number),
      user: someone('head'),
      repo: repository(),
    },
    base: { ref: 'main', sha: sha(0), user: someone('base'), repo: repository() },
    ...over,
  };
}
/**
 * A pull request of another repository than `acme/api`, as GitHub lists it there. `id`: GitHub's
 * number for that repository, when a test gives it one of its own.
 */
function pullIn(
  full: string,
  number: number,
  over: Record<string, unknown> = {},
  id = numberOf(full),
) {
  const plain = pull(number);
  return pull(number, {
    head: { ...plain.head, repo: repository(full, id) },
    base: { ...plain.base, repo: repository(full, id) },
    ...over,
  });
}
const pullEvent = (
  action: string,
  pr: Record<string, unknown>,
  over: Record<string, unknown> = {},
) => ({
  action,
  number: pr.number,
  pull_request: pr,
  repository: repository(),
  installation: { id: 77, node_id: 'MDIzOk' },
  sender: someone('sender'),
  ...over,
});
const reviewEvent = (
  state: string,
  at: number,
  pr: Record<string, unknown>,
  over: Record<string, unknown> = {},
) => ({
  action: 'submitted',
  review: {
    id: 800,
    user: someone('reviewer'),
    body: `${MARK} review text`,
    state,
    submitted_at: iso(at),
    commit_id: sha(1),
  },
  pull_request: pr,
  repository: repository(),
  installation: { id: 77, node_id: 'MDIzOk' },
  sender: someone('sender'),
  ...over,
});
/** A review as GitHub lists it for a pull request: its state is in capitals there. */
const listedReview = (state: string, at: number) => ({
  id: 801,
  user: someone('reviewer'),
  body: `${MARK} review text`,
  state,
  submitted_at: iso(at),
});
const installationEvent = (
  action: string,
  id = 77,
  login = 'acme',
  over: Record<string, unknown> = {},
) => ({
  action,
  installation: {
    id,
    app_id: APP_ID,
    account: { login, type: 'Organization', id: 31 },
    repository_selection: 'all',
    suspended_at: null,
    ...over,
  },
  repositories: [{ id: 1, full_name: `${login}/api`, name: 'api' }],
  sender: someone('sender'),
});

interface Sent {
  url: string;
  method: string;
  path: string;
  /** When the call arrived. */
  at: number;
}
/** GitHub's API, as far as this item asks it. */
function standIn() {
  const calls: Sent[] = [];
  const state = {
    tokens: 0,
    /** The pull requests of a repository (`acme/api`), in any order. */
    pulls: {} as Record<string, Record<string, unknown>[]>,
    /** The reviews of a pull request, by `acme/api#7`, oldest first. */
    reviews: {} as Record<string, Record<string, unknown>[]>,
    /** Answers given first to calls whose path matches, each once. */
    script: [] as { match: RegExp; status: number }[],
    /** While set, every list of pull requests waits for it. */
    hold: null as Promise<void> | null,
    /** How long each answer takes, in ms. Zero: it comes at once, as no real network does. */
    latency: 0,
    /**
     * The installations of the App as GitHub has them now, by id: what it answers when the App
     * asks about one. One that is not here is gone (404).
     */
    installed: new Map<string, Record<string, unknown>>([
      ['77', installationEvent('').installation],
    ]),
    /** The one person who can connect: their code, token, installation and repositories. */
    person: {
      code: randomBytes(10).toString('hex'),
      token: `ghu_${randomBytes(16).toString('hex')}`,
      installation: { id: 77, login: 'acme' },
      repos: ['acme/api', 'acme/tool'],
    },
    /** Which installation each installation token was made for. */
    tokenOf: new Map<string, string>(),
    /**
     * What each installation reaches, as it lists them for itself: full names, or whole entries
     * as GitHub would send them. One not here answers 404.
     */
    reaches: new Map<string, (string | Record<string, unknown>)[]>([
      ['77', ['acme/api', 'acme/tool']],
    ]),
    /** A `total_count` other than the list's length, and a `repository_selection` other than the installation's. */
    reachTotal: null as number | null,
    reachSelection: null as string | null,
    /** What happens on the server while GitHub answers an installation's list. */
    whileListing: null as (() => void) | null,
  };
  const stub = (async (input: string | URL | Request, init?: RequestInit) => {
    const at = new URL(String(input));
    const method = init?.method ?? 'GET';
    const path = `${at.origin}${at.pathname}`;
    calls.push({ url: String(input), method, path, at: Date.now() });
    if (state.latency) await new Promise((r) => setTimeout(r, state.latency));
    const planned = state.script.findIndex((one) => one.match.test(at.pathname));
    if (planned >= 0) {
      const { status } = state.script.splice(planned, 1)[0]!;
      return json({ message: `${MARK} refusal from GitHub` }, status);
    }
    const headers = new Headers(init?.headers);
    const mine = headers.get('authorization') === `Bearer ${state.person.token}`;
    if (method === 'POST' && path === `${WEB}/login/oauth/access_token`) {
      const body = JSON.parse(String(init?.body)) as Record<string, string>;
      return body.code === state.person.code && body.client_secret === CLIENT
        ? json({ access_token: state.person.token, token_type: 'bearer', scope: '' })
        : json({ error: 'bad_verification_code' });
    }
    if (method === 'GET' && path === `${API}/user`)
      return mine ? json({ id: 501, login: 'someone' }) : json({ message: 'no' }, 401);
    if (method === 'GET' && path === `${API}/user/installations`)
      return json({
        total_count: 1,
        installations:
          at.searchParams.get('page') === '1'
            ? [
                {
                  id: state.person.installation.id,
                  app_id: APP_ID,
                  account: { login: state.person.installation.login, type: 'Organization' },
                  repository_selection: 'all',
                  suspended_at: null,
                },
              ]
            : [],
      });
    if (method === 'GET' && /^\/user\/installations\/\d+\/repositories$/.test(at.pathname))
      return json({
        total_count: state.person.repos.length,
        repositories:
          at.searchParams.get('page') === '1'
            ? state.person.repos.map((full) => ({
                ...repository(full),
                // The person can write to each: a list keeps only those (0.33).
                permissions: {
                  admin: false,
                  maintain: false,
                  push: true,
                  triage: true,
                  pull: true,
                },
              }))
            : [],
      });
    const one = /^\/app\/installations\/(\d+)$/.exec(at.pathname);
    if (method === 'GET' && one) {
      // Only the App itself may ask: a signed token of three parts, never a person's token.
      if (!/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(headers.get('authorization') ?? ''))
        return json({ message: 'no' }, 401);
      const found = state.installed.get(one[1]!);
      return found ? json(found) : json({ message: 'Not Found' }, 404);
    }
    const made = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(at.pathname);
    if (method === 'POST' && made) {
      const token = `ghs_${randomBytes(8).toString('hex')}-${++state.tokens}`;
      state.tokenOf.set(token, made[1]!);
      return json({ token, expires_at: new Date(Date.now() + 3_600_000).toISOString() }, 201);
    }
    if (method === 'GET' && path === `${API}/installation/repositories`) {
      // Only an installation's own token may ask, and it learns that installation's list.
      const id = state.tokenOf.get((headers.get('authorization') ?? '').replace(/^Bearer /, ''));
      const all = id ? state.reaches.get(id) : undefined;
      if (!id || !all) return json({ message: 'Not Found' }, 404);
      state.whileListing?.();
      const per = Number(at.searchParams.get('per_page'));
      const page = Number(at.searchParams.get('page'));
      return json({
        total_count: state.reachTotal ?? all.length,
        repository_selection:
          state.reachSelection ?? state.installed.get(id)?.repository_selection ?? 'all',
        repositories: all
          .slice((page - 1) * per, page * per)
          .map((entry) => (typeof entry === 'string' ? repository(entry) : entry)),
      });
    }
    const list = /^\/repos\/([^/]+\/[^/]+)\/pulls$/.exec(at.pathname);
    if (method === 'GET' && list) {
      if (state.hold) await state.hold;
      const all = state.pulls[list[1]!];
      if (!all) return json({ message: 'Not Found' }, 404);
      const per = Number(at.searchParams.get('per_page'));
      const page = Number(at.searchParams.get('page'));
      const sorted = [...all].sort(
        (a, b) => Date.parse(String(b.created_at)) - Date.parse(String(a.created_at)),
      );
      return json(sorted.slice((page - 1) * per, page * per));
    }
    const reviews = /^\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)\/reviews$/.exec(at.pathname);
    if (method === 'GET' && reviews) {
      const per = Number(at.searchParams.get('per_page'));
      const page = Number(at.searchParams.get('page'));
      const all = state.reviews[`${reviews[1]}#${reviews[2]}`] ?? [];
      return json(all.slice((page - 1) * per, page * per));
    }
    return json({ message: 'Not Found' }, 404);
  }) as typeof fetch;
  /** The calls made about repositories: `GET /repos/acme/api/pulls?page=1`. */
  const asked = (match: RegExp) =>
    calls
      .map((call) => {
        const at = new URL(call.url);
        const page = at.searchParams.get('page');
        return `${call.method} ${at.pathname}${page ? `?page=${page}` : ''}`;
      })
      .filter((line) => match.test(line));
  return { fetch: stub, calls, state, asked };
}

let dir: { path: string; cleanup: () => Promise<void> };
let kept: Record<string, string | undefined>;
let logs: string[];
let servers: { close: () => Promise<unknown> }[];
let unhook: (() => void)[];
beforeEach(async () => {
  dir = await tempDir('mypi-github-events-');
  // The settings come from what a test gives, never from the machine the tests run on.
  kept = Object.fromEntries(GITHUB_ENV.map((name) => [name, process.env[name]]));
  for (const name of GITHUB_ENV) delete process.env[name];
  logs = [];
  servers = [];
  unhook = [];
  for (const stream of [process.stdout, process.stderr])
    vi.spyOn(stream, 'write').mockImplementation((text) => {
      logs.push(String(text));
      return true;
    });
});
afterEach(async () => {
  for (const stop of unhook) stop();
  for (const server of servers) await server.close().catch(() => {});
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
    MYPI_GITHUB_APP_ID: String(APP_ID),
    MYPI_GITHUB_APP_SLUG: 'mypi-env',
    MYPI_GITHUB_APP_KEY_FILE: file,
    MYPI_GITHUB_APP_WEBHOOK_SECRET: HOOK,
    MYPI_GITHUB_APP_CLIENT_ID: 'Iv1.env',
    MYPI_GITHUB_APP_CLIENT_SECRET: CLIENT,
  };
}
interface Team {
  id: string;
  slug: string;
}
let deliveries = 0;
/** One delivery, as GitHub makes it. `signature: null` sends none. */
async function send(
  base: string,
  event: string | null,
  payload: unknown,
  options: {
    id?: string | null;
    signature?: string | null;
    /** The bytes to send, when they are not the payload as JSON. */
    raw?: string | Buffer;
    method?: string;
  } = {},
) {
  const raw =
    options.raw ?? (typeof payload === 'string' ? payload : JSON.stringify(payload ?? {}));
  await later();
  const id = options.id === undefined ? `delivery-${++deliveries}-${Date.now()}` : options.id;
  const signature = options.signature === undefined ? sign(raw) : options.signature;
  const res = await fetch(`${base}/github/webhook`, {
    method: options.method ?? 'POST',
    headers: {
      'content-type': 'application/json',
      'user-agent': 'GitHub-Hookshot/test',
      ...(event === null ? {} : { 'x-github-event': event }),
      ...(id === null ? {} : { 'x-github-delivery': id }),
      ...(signature === null ? {} : { 'x-hub-signature-256': signature }),
    },
    ...(options.method === 'GET' ? {} : { body: raw }),
  });
  return { status: res.status, text: await res.text(), id };
}
const OK = '{"ok":true}';
const REFUSED = '{"error":{"message":"Not accepted."}}';

/**
 * A cloud server with an App, and Ann's team Acme with two projects: `api` on GitHub, `site`
 * elsewhere. `connect()` gives the team installation 77 of the account `acme`, with `acme/api`
 * and `acme/tool` on its list. The starting point is off unless a test asks for it.
 */
async function world(options: { reading?: boolean; app?: boolean } = {}) {
  const gh = standIn();
  const server = await cloudServer(dir.path, {
    fetch: gh.fetch,
    ...(options.app === false ? {} : { githubEnv: appEnv() }),
  });
  servers.push(server);
  const { ctx } = server;
  const { db } = ctx;
  if (!options.reading) stopStartingPoints(ctx);
  else Object.assign(startLimits(ctx), { gapMs: 0, pauseMs: 2 });
  const ann = await signUp(server, 'Ann');
  const team = (await app<Team>(server.base, ann.cookie, 'POST', 'teams', { name: 'Acme' })).body;
  const project = async (who: Person, name: string, remote: string, where: string = team.id) =>
    (
      await v1<{ id: string }>(server.base, who.token, 'POST', 'projects', {
        name,
        remote,
        team: where,
      })
    ).body.id;
  const projects = {
    api: await project(ann, 'api', 'github.com/acme/api'),
    site: await project(ann, 'site', 'gitlab.com/acme/site'),
  };
  /** `repos`: names (each with its own number of GitHub's), or a name with a number given here. */
  const connect = (
    to: string = team.id,
    repos: (string | [name: string, number: number])[] = ['acme/api', 'acme/tool'],
    id = '77',
    account = 'acme',
    by: string = ann.id,
  ) =>
    connectInstallation(
      db,
      to,
      { id, account, kind: 'organisation', repos: 'all', suspended: false },
      by,
      {
        repos: repos.map((one) =>
          typeof one === 'string'
            ? { repo: one.toLowerCase(), id: String(numberOf(one)) }
            : { repo: one[0].toLowerCase(), id: String(one[1]) },
        ),
        total: repos.length,
      },
    );
  const all = <T = Record<string, unknown>>(sql: string, ...args: (string | number)[]) =>
    db.prepare(sql).all(...args) as T[];
  const pulls = () =>
    all(
      'SELECT repo, number, opened, ready, approved, merged, closed, head, branch, fork, draft, updated, "before", private FROM github_pulls ORDER BY repo, number',
    );
  const count = (table: string) =>
    Number(all<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)[0]!.n);
  // GitHub is asked about an installation at most once a minute. Here: as often as a test hints.
  hintLimits(ctx).gapMs = 0;
  /** One delivery, and whatever the server asks GitHub after it. */
  const deliver = async (
    event: string | null,
    payload: unknown,
    more: Parameters<typeof send>[3] = {},
  ) => {
    const answer = await send(server.base, event, payload, more);
    await installationHintsIdle(ctx);
    return answer;
  };
  /** What GitHub now says about an installation: gone (null), or as an event names one. */
  const onGithub = (id: number, as: Record<string, unknown> | null, login = 'acme') => {
    if (as) gh.state.installed.set(String(id), installationEvent('', id, login, as).installation);
    else gh.state.installed.delete(String(id));
  };
  /** The calls the App made to ask about installations. */
  const askedAbout = () => gh.asked(/^GET \/app\/installations\/\d+$/);
  /** Every row of every table, as text: what a copy of the database would give away. */
  const everything = () =>
    all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
      .filter(({ name }) => !/^notes_fts/.test(name))
      .map(({ name }) => `${name}: ${JSON.stringify(all(`SELECT * FROM "${name}"`))}`)
      .join('\n');
  return {
    gh,
    server,
    ctx,
    db,
    ann,
    team,
    project,
    projects,
    connect,
    all,
    pulls,
    count,
    deliver,
    onGithub,
    askedAbout,
    everything,
  };
}
type World = Awaited<ReturnType<typeof world>>;
/**
 * A day passes for the readings: a repository is read at most once in 24 hours, and a test that
 * reads one again says so with this.
 */
const aDayLater = (w: Pick<World, 'db'>) =>
  void w.db.prepare('UPDATE github_readings SET started = started - ?').run(DAY);
/** The row of pull request 7 of `acme/api`, or undefined. */
const seven = (w: World, number = 7) =>
  w.pulls().find((row) => row.repo === 'github.com/acme/api' && row.number === number);

describe('the two helpers beside safeEqual', () => {
  it('sign as GitHub does, and compare texts of any length without telling them apart early', () => {
    // GitHub's own example: this secret and this body give this signature.
    expect(hmacHex("It's a Secret to Everybody", 'Hello, World!')).toBe(
      '757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17',
    );
    expect(hmacHex('k', Buffer.from('Größe'))).toBe(hmacHex('k', 'Größe'));
    expect(hmacHex('k', Buffer.from('Größe', 'latin1'))).not.toBe(hmacHex('k', 'Größe'));
    expect(sameText('sha256=abc', 'sha256=abc')).toBe(true);
    expect(sameText('sha256=abc', 'sha256=abd')).toBe(false);
    // Another length is an ordinary "no", not an error and not a shortcut.
    expect(sameText('', 'sha256=abc')).toBe(false);
    expect(sameText('x'.repeat(100_000), 'sha256=abc')).toBe(false);
  });
});

describe('POST /github/webhook', () => {
  it('takes what GitHub signed, and refuses everything else the same way', async () => {
    const w = await world();
    w.connect();
    const body = JSON.stringify(pullEvent('opened', pull(7)));
    const good = await w.deliver('pull_request', body);
    expect(good).toMatchObject({ status: 200, text: OK });
    expect(w.pulls()).toHaveLength(1);
    expect(w.all('SELECT id FROM github_deliveries')).toEqual([{ id: good.id }]);

    // Each of these is another pull request, so one that got through would leave a row.
    const next = JSON.stringify(pullEvent('opened', pull(8)));
    const right = sign(next);
    const wrong: (string | null)[] = [
      null,
      '',
      'sha256=',
      sign(next, 'another-secret'),
      // The right one for another body.
      sign(body),
      right.slice(0, -1),
      `${right}0`,
      right.replace('sha256=', ''),
      right.replace('sha256=', 'sha1='),
      right.toUpperCase(),
      `sha256=${'z'.repeat(64)}`,
      `sha256=${'0'.repeat(4000)}`,
    ];
    for (const signature of wrong) {
      w.ctx.hits.clear();
      const refused = await w.deliver('pull_request', next, { signature });
      // One answer for all of them: nothing says which part was wrong.
      expect(refused, String(signature).slice(0, 40)).toMatchObject({ status: 401, text: REFUSED });
    }
    expect(w.pulls()).toHaveLength(1);
    expect(w.count('github_deliveries')).toBe(1);
    // The same body with the signature it should have is taken.
    expect((await w.deliver('pull_request', next)).status).toBe(200);
    expect(w.pulls()).toHaveLength(2);
    // What a wrong signature looks like in the log: one plain line, with nothing that was sent.
    const said = logs.join('');
    expect(said).toContain(
      'mypi server: A call to /github/webhook was refused: its signature did not match the webhook secret.',
    );
    expect(said).not.toContain(MARK);
    expect(said).not.toContain(HOOK);
    expect(said).not.toContain('sha256=');
  });

  it('checks the signature on the bytes that arrived, not on the text they spell', async () => {
    const w = await world();
    w.connect();
    const text = JSON.stringify(pullEvent('opened', pull(7, { title: `${MARK} Größe ✓ 测试` })));
    // The same JSON with its letters written another way: equal once parsed, other bytes.
    const escaped = text.replace(
      /[^\x20-\x7e]/g,
      (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
    );
    expect(escaped).not.toBe(text);
    expect(JSON.parse(escaped)).toEqual(JSON.parse(text));
    const refused = await w.deliver('pull_request', null, { raw: escaped, signature: sign(text) });
    expect(refused).toMatchObject({ status: 401, text: REFUSED });
    // The same text in another encoding.
    for (const encoding of ['latin1', 'utf16le'] as const) {
      const other = await w.deliver('pull_request', null, {
        raw: Buffer.from(text, encoding),
        signature: sign(text),
      });
      expect(other, encoding).toMatchObject({ status: 401, text: REFUSED });
    }
    // With a byte order mark in front.
    const marked = await w.deliver('pull_request', null, {
      raw: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text)]),
      signature: sign(text),
    });
    expect(marked).toMatchObject({ status: 401, text: REFUSED });
    expect(w.pulls()).toEqual([]);
    expect(w.count('github_deliveries')).toBe(0);

    // Bytes that are no valid text still count as they are: decoding them first would change
    // them, and the signature would no longer match.
    const odd = Buffer.from(text);
    odd[odd.indexOf('Gr') + 2] = 0xff;
    expect(Buffer.from(odd.toString('utf8')).equals(odd)).toBe(false);
    const taken = await w.deliver('pull_request', null, { raw: odd, signature: sign(odd) });
    expect(taken).toMatchObject({ status: 200, text: OK });
    expect(seven(w)).toMatchObject({ number: 7, head: sha(7) });
  });

  it('refuses a body over its limit, and takes one that just fits', async () => {
    const w = await world();
    w.connect();
    const event = pullEvent('opened', pull(7));
    const padded = (size: number) => {
      const start = JSON.stringify({ ...event, pad: '' });
      return JSON.stringify({ ...event, pad: 'x'.repeat(size - Buffer.byteLength(start)) });
    };
    const over = padded(WEBHOOK_MAX + 1);
    expect(Buffer.byteLength(over)).toBe(WEBHOOK_MAX + 1);
    // Signed as it should be: it is the size that refuses it.
    const refused = await w.deliver('pull_request', null, { raw: over });
    expect(refused).toMatchObject({ status: 413, text: '{"error":{"message":"Too large."}}' });
    expect(w.pulls()).toEqual([]);
    expect(w.count('github_deliveries')).toBe(0);

    // The same when the size is not said up front: sent in pieces.
    const pieces = await new Promise<{ status: number; text: string }>((resolve, reject) => {
      const at = new URL(`${w.server.base}/github/webhook`);
      const req = request(
        {
          host: at.hostname,
          port: at.port,
          path: at.pathname,
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-github-event': 'pull_request',
            'x-github-delivery': 'in-pieces',
            'x-hub-signature-256': sign(over),
          },
        },
        (res) => {
          let text = '';
          res.on('data', (part: Buffer) => (text += part.toString()));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
        },
      );
      req.on('error', reject);
      for (let at = 0; at < over.length; at += 64 * 1024) req.write(over.slice(at, at + 64 * 1024));
      req.end();
    });
    expect(pieces).toEqual({ status: 413, text: '{"error":{"message":"Too large."}}' });
    expect(w.pulls()).toEqual([]);

    const fits = padded(WEBHOOK_MAX);
    expect(Buffer.byteLength(fits)).toBe(WEBHOOK_MAX);
    expect(await w.deliver('pull_request', null, { raw: fits })).toMatchObject({
      status: 200,
      text: OK,
    });
    expect(w.pulls()).toHaveLength(1);
    expect(logs.join('')).toContain('was refused: it was too large to read.');
    expect(logs.join('')).not.toContain(MARK);
  });

  it('answers 404 on a server without an App, and only a POST is ever an event', async () => {
    const bare = await cloudServer(join(dir.path, 'bare'), {});
    servers.push(bare);
    const none = '{"error":{"message":"Not found."}}';
    const event = pullEvent('opened', pull(7));
    expect(await send(bare.base, 'pull_request', event)).toMatchObject({ status: 404, text: none });
    // The same with no signature: nothing says whether an App might be set.
    expect(await send(bare.base, 'pull_request', event, { signature: null })).toMatchObject({
      status: 404,
      text: none,
    });
    expect(bare.ctx.db.prepare('SELECT COUNT(*) AS n FROM github_deliveries').get()).toEqual({
      n: 0,
    });

    // With an App: anything but a POST is answered like any address the server does not have.
    const w = await world();
    w.connect();
    for (const method of ['GET', 'PUT', 'DELETE']) {
      const other = await fetch(`${w.server.base}/github/nothing-here`, { method });
      const here = await fetch(`${w.server.base}/github/webhook`, {
        method,
        headers: {
          'x-github-event': 'pull_request',
          'x-github-delivery': 'd1',
          'x-hub-signature-256': sign(''),
        },
      });
      expect(here.status, method).toBe(other.status);
      expect(await here.text(), method).toBe(await other.text());
    }
    expect(w.count('github_deliveries')).toBe(0);
  });

  it('slows an address that keeps sending wrong signatures, never GitHub’s own deliveries', async () => {
    const w = await world();
    w.connect();
    // The limit counts per clock minute: start well inside one.
    const into = Date.now() % 60_000;
    if (into > 50_000) await new Promise((r) => setTimeout(r, 60_000 - into + 100));
    w.ctx.hits.clear();
    const event = pullEvent('opened', pull(7));
    const statuses: number[] = [];
    for (let i = 0; i < WRONG_PER_MINUTE + 5; i++)
      statuses.push((await w.deliver('pull_request', event, { signature: 'sha256=00' })).status);
    expect(statuses.slice(0, WRONG_PER_MINUTE).every((status) => status === 401)).toBe(true);
    expect(statuses.slice(WRONG_PER_MINUTE).every((status) => status === 429)).toBe(true);
    // A good signature from that same address is still taken: it is not counted or shut out.
    expect(await w.deliver('pull_request', event)).toMatchObject({ status: 200, text: OK });
    expect(w.pulls()).toHaveLength(1);
    // Many good ones in a row are not slowed either.
    w.ctx.hits.clear();
    for (let n = 20; n < 20 + WRONG_PER_MINUTE * 3; n++)
      expect((await w.deliver('pull_request', pullEvent('opened', pull(n)))).status).toBe(200);
    expect(w.pulls()).toHaveLength(1 + WRONG_PER_MINUTE * 3);
    // The log holds a few lines about the refusals, not one for each.
    const lines = logs
      .join('')
      .split('\n')
      .filter((line) => line.includes('was refused'));
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.length).toBeLessThanOrEqual(6);
  }, 90_000);

  it('handles a delivery once, and remembers which arrived for 14 days', async () => {
    const w = await world();
    w.connect();
    const seen: PullChange[] = [];
    unhook.push(onPull((_ctx, change) => void seen.push(change)));
    w.db
      .prepare('INSERT INTO github_deliveries(id, at) VALUES (?, ?), (?, ?)')
      .run('old', Date.now() - 15 * DAY, 'recent', Date.now() - 13 * DAY);
    const opened = pullEvent('opened', pull(7));
    const first = await w.deliver('pull_request', opened, { id: 'd-1' });
    expect(first).toMatchObject({ status: 200, text: OK });
    expect(seen).toHaveLength(1);
    // Older rows went as this one arrived.
    expect(w.all('SELECT id FROM github_deliveries ORDER BY id')).toEqual([
      { id: 'd-1' },
      { id: 'recent' },
    ]);
    // The same delivery again, even with another body: answered the same, and nothing happens.
    const later = pullEvent(
      'synchronize',
      pull(7, { updated_at: iso(NOW), head: { ...pull(7).head, sha: sha(99) } }),
    );
    const again = await w.deliver('pull_request', later, { id: 'd-1' });
    expect(again).toMatchObject({ status: 200, text: OK });
    expect(seven(w)).toMatchObject({ head: sha(7) });
    expect(seen).toHaveLength(1);
    expect(w.count('github_deliveries')).toBe(2);

    // The delivery id is not signed: the same body under a new id is handled again. Handling it
    // again changes nothing, and nothing is told a second time.
    const before = w.pulls();
    const replay = await w.deliver('pull_request', opened, { id: 'd-2' });
    expect(replay).toMatchObject({ status: 200, text: OK });
    expect(w.pulls()).toEqual(before);
    expect(seen).toHaveLength(1);
    expect(w.count('github_deliveries')).toBe(3);

    // A signed call without a usable delivery id or event name is not an event.
    for (const more of [{ id: null }, { id: 'has space' }, { id: 'x'.repeat(101) }])
      expect(await w.deliver('pull_request', later, more)).toMatchObject({
        status: 400,
        text: REFUSED,
      });
    expect(await w.deliver(null, later)).toMatchObject({ status: 400, text: REFUSED });
    expect(await w.deliver('Pull Request', later)).toMatchObject({ status: 400 });
    // Nor is a signed body that is not a JSON object (GitHub's other content type, a form).
    for (const raw of [`payload=${encodeURIComponent(JSON.stringify(later))}`, '[1]', '"x"', ''])
      expect(await w.deliver('pull_request', null, { raw })).toMatchObject({
        status: 400,
        text: REFUSED,
      });
    expect(seven(w)).toMatchObject({ head: sha(7) });
    expect(w.count('github_deliveries')).toBe(3);
    expect(logs.join('')).toContain('Set the App’s webhook content type to application/json.');
    expect(logs.join('')).not.toContain(MARK);
  });

  it('never moves a pull request backwards: an older event after a newer one changes nothing', async () => {
    const w = await world();
    w.connect();
    const seen: PullChange[] = [];
    unhook.push(onPull((_ctx, change) => void seen.push(change)));
    const t = NOW - DAY;
    const merged = pull(7, {
      state: 'closed',
      updated_at: iso(t + 3_600_000),
      closed_at: iso(t + 3_600_000),
      merged_at: iso(t + 3_600_000),
      head: { ...pull(7).head, sha: sha(3) },
    });
    await w.deliver('pull_request', pullEvent('closed', merged));
    const after = w.pulls();
    expect(after).toEqual([
      {
        repo: 'github.com/acme/api',
        number: 7,
        opened: t,
        ready: t,
        approved: null,
        merged: t + 3_600_000,
        closed: t + 3_600_000,
        head: sha(3),
        branch: 'feature/parser',
        fork: 0,
        draft: 0,
        updated: t + 3_600_000,
        before: 0,
        private: 1,
      },
    ]);
    // Late arrivals, each under a new delivery id: the push before the merge, and the opening.
    const pushed = pull(7, { updated_at: iso(t + 60_000), head: { ...pull(7).head, sha: sha(2) } });
    expect((await w.deliver('pull_request', pullEvent('synchronize', pushed))).status).toBe(200);
    expect((await w.deliver('pull_request', pullEvent('opened', pull(7)))).status).toBe(200);
    expect(w.pulls()).toEqual(after);
    // Only the one change was told.
    expect(seen).toEqual([
      {
        repoId: '1',
        repo: 'github.com/acme/api',
        number: 7,
        head: sha(3),
        branch: 'feature/parser',
        action: 'closed',
        installation: '77',
      },
    ]);
  });
});

describe('what each event does', () => {
  it('pull_request: keeps the times and the newest commit through a pull request’s life', async () => {
    const w = await world();
    w.connect();
    const seen: PullChange[] = [];
    unhook.push(onPull((_ctx, change) => void seen.push(change)));
    const t = NOW - DAY;
    const head = (n: number) => ({ ...pull(7).head, sha: sha(n) });
    const at = (minutes: number) => t + minutes * 60_000;
    const step = async (action: string, minutes: number, over: Record<string, unknown> = {}) => {
      const sent = await w.deliver(
        'pull_request',
        pullEvent(action, pull(7, { updated_at: iso(at(minutes)), ...over })),
      );
      expect(sent, action).toMatchObject({ status: 200, text: OK });
      return seven(w);
    };
    // Opened as a draft: not ready yet.
    expect(await step('opened', 0, { draft: true })).toEqual({
      repo: 'github.com/acme/api',
      number: 7,
      opened: t,
      ready: null,
      approved: null,
      merged: null,
      closed: null,
      head: sha(7),
      branch: 'feature/parser',
      fork: 0,
      draft: 1,
      updated: t,
      before: 0,
      private: 1,
    });
    // A push: the newest commit.
    expect(await step('synchronize', 1, { draft: true, head: head(8) })).toMatchObject({
      head: sha(8),
      ready: null,
      updated: at(1),
    });
    // Marked ready: that moment is kept.
    expect(await step('ready_for_review', 2, { head: head(8) })).toMatchObject({
      draft: 0,
      ready: at(2),
    });
    // Its title is edited: nothing that is kept changes but the time of the last change.
    expect(
      await step('edited', 3, { head: head(8), title: `${MARK} another title` }),
    ).toMatchObject({
      ready: at(2),
      head: sha(8),
      updated: at(3),
    });
    // Back to a draft, and ready again: the later moment counts.
    expect(await step('converted_to_draft', 4, { draft: true, head: head(8) })).toMatchObject({
      draft: 1,
      ready: null,
    });
    expect(await step('ready_for_review', 5, { head: head(8) })).toMatchObject({
      draft: 0,
      ready: at(5),
    });
    // Closed without a merge, then opened again.
    expect(
      await step('closed', 6, { state: 'closed', closed_at: iso(at(6)), head: head(8) }),
    ).toMatchObject({ closed: at(6), merged: null });
    expect(await step('reopened', 7, { head: head(8) })).toMatchObject({
      closed: null,
      merged: null,
      ready: at(5),
    });
    // Merged.
    expect(
      await step('closed', 8, {
        state: 'closed',
        closed_at: iso(at(8)),
        merged_at: iso(at(8)),
        head: head(9),
      }),
    ).toEqual({
      repo: 'github.com/acme/api',
      number: 7,
      opened: t,
      ready: at(5),
      approved: null,
      merged: at(8),
      closed: at(8),
      head: sha(9),
      branch: 'feature/parser',
      fork: 0,
      draft: 0,
      updated: at(8),
      before: 0,
      private: 1,
    });
    expect(seen.map((change) => change.action)).toEqual([
      'opened',
      'synchronize',
      'ready_for_review',
      'edited',
      'converted_to_draft',
      'ready_for_review',
      'closed',
      'reopened',
      'closed',
    ]);
    expect(seen.at(-1)).toEqual({
      repoId: '1',
      repo: 'github.com/acme/api',
      number: 7,
      head: sha(9),
      branch: 'feature/parser',
      action: 'closed',
      installation: '77',
    });
    // Other things that happen to a pull request are not kept: a label, an assignment.
    const row = seven(w);
    for (const action of ['labeled', 'assigned', 'review_requested', 'locked'])
      await step(action, 9, { head: head(10) });
    expect(seven(w)).toEqual(row);
    expect(seen).toHaveLength(9);

    // A pull request from a fork: its branch is another repository's, and is marked so.
    const fork = {
      ...pull(8).head,
      ref: 'feature/parser',
      repo: repository(`${MARK}-fork/api`, 2),
    };
    await w.deliver('pull_request', pullEvent('opened', pull(8, { head: fork })));
    expect(seven(w, 8)).toMatchObject({ fork: 1, branch: 'feature/parser' });
    // One whose fork was deleted.
    await w.deliver(
      'pull_request',
      pullEvent('opened', pull(9, { head: { ...pull(9).head, repo: null } })),
    );
    expect(seven(w, 9)).toMatchObject({ fork: 1 });
    // The event that marked it ready arrives after a later one: the row stays, the moment is kept.
    await w.deliver(
      'pull_request',
      pullEvent('synchronize', pull(10, { updated_at: iso(at(30)), created_at: iso(t) })),
    );
    expect(seven(w, 10)).toMatchObject({ ready: t, updated: at(30) });
    await w.deliver(
      'pull_request',
      pullEvent('ready_for_review', pull(10, { updated_at: iso(at(20)), created_at: iso(t) })),
    );
    expect(seven(w, 10)).toMatchObject({ ready: at(20), updated: at(30) });
    // What is not a whole pull request is not kept.
    for (const broken of [
      { number: 0 },
      { number: 1.5 },
      { number: '11' },
      { created_at: 'yesterday' },
      { updated_at: null },
      { head: { ...pull(11).head, sha: 'not-a-commit' } },
      { head: { ...pull(11).head, ref: 'has space' } },
      { head: null },
    ])
      expect((await w.deliver('pull_request', pullEvent('opened', pull(11, broken)))).status).toBe(
        200,
      );
    expect(w.pulls().map((one) => one.number)).toEqual([7, 8, 9, 10]);
  });

  it('pull_request_review: keeps the first approval’s time, and nothing else of a review', async () => {
    const w = await world();
    w.connect();
    const seen: PullChange[] = [];
    unhook.push(onPull((_ctx, change) => void seen.push(change)));
    const t = NOW - DAY;
    const pr = pull(7);
    await w.deliver('pull_request', pullEvent('opened', pr));
    // A comment and a request for changes are not approvals.
    await w.deliver('pull_request_review', reviewEvent('commented', t + 1000, pr));
    await w.deliver('pull_request_review', reviewEvent('changes_requested', t + 2000, pr));
    expect(seven(w)).toMatchObject({ approved: null });
    expect(seen).toHaveLength(1);
    // The first approval.
    const approved = await w.deliver('pull_request_review', reviewEvent('approved', t + 5000, pr));
    expect(approved).toMatchObject({ status: 200, text: OK });
    expect(seven(w)).toMatchObject({ approved: t + 5000 });
    expect(seen.at(-1)).toMatchObject({ action: 'approved', number: 7, installation: '77' });
    // A later approval changes nothing, and nothing is told.
    await w.deliver('pull_request_review', reviewEvent('approved', t + 9000, pr));
    expect(seven(w)).toMatchObject({ approved: t + 5000 });
    expect(seen).toHaveLength(2);
    // That approval is dismissed: the time of the first approval stays.
    await w.deliver(
      'pull_request_review',
      reviewEvent('dismissed', t + 5000, pr, { action: 'dismissed' }),
    );
    await w.deliver(
      'pull_request_review',
      reviewEvent('approved', t + 5000, pr, { action: 'dismissed' }),
    );
    await w.deliver(
      'pull_request_review',
      reviewEvent('approved', t + 3000, pr, { action: 'edited' }),
    );
    expect(seven(w)).toMatchObject({ approved: t + 5000 });
    // An approval that was given earlier and arrives late is the first one.
    await w.deliver('pull_request_review', reviewEvent('approved', t + 4000, pr));
    expect(seven(w)).toMatchObject({ approved: t + 4000 });
    // The pull request's own times did not move.
    expect(seven(w)).toMatchObject({ opened: t, ready: t, updated: t, head: sha(7) });

    // An approval for a pull request the server has not seen yet makes its row.
    const other = pull(12, { updated_at: iso(t + 7000) });
    await w.deliver('pull_request_review', reviewEvent('approved', t + 6000, other));
    expect(seven(w, 12)).toMatchObject({ opened: t, approved: t + 6000, head: sha(12), before: 0 });
    // An approval that carries an older picture of the pull request than the row: the row's
    // commit stays, and it is the row that is told.
    const pushed = pull(20, {
      updated_at: iso(t + 9000),
      head: { ...pull(20).head, sha: sha(21) },
    });
    await w.deliver('pull_request', pullEvent('synchronize', pushed));
    await w.deliver('pull_request_review', reviewEvent('approved', t + 8000, pull(20)));
    expect(seven(w, 20)).toMatchObject({ head: sha(21), approved: t + 8000, updated: t + 9000 });
    expect(seen.at(-1)).toMatchObject({ action: 'approved', number: 20, head: sha(21) });
    // A review without a time, or of no pull request, is not kept.
    await w.deliver('pull_request_review', {
      ...reviewEvent('approved', t, pull(13)),
      review: { state: 'approved', submitted_at: null },
    });
    await w.deliver('pull_request_review', {
      ...reviewEvent('approved', t, pull(14)),
      pull_request: null,
    });
    expect(w.pulls().map((one) => one.number)).toEqual([7, 12, 20]);
  });

  it('installation: an event is a hint, and what GitHub answers is what is kept', async () => {
    const w = await world();
    w.connect();
    const row = () =>
      w.all(
        'SELECT id, account, kind, repos, suspended, removed IS NOT NULL AS removed FROM github_installations',
      );
    const base = { id: '77', account: 'acme', kind: 'organisation', repos: 'all' };
    expect(row()).toEqual([{ ...base, suspended: 0, removed: 0 }]);
    const opened = (n: number) => w.deliver('pull_request', pullEvent('opened', pull(n)));
    const ASKED = 'GET /app/installations/77';

    // Suspended on GitHub. The event says so, and GitHub says so when asked.
    w.onGithub(77, { suspended_at: iso(NOW) });
    expect((await w.deliver('installation', installationEvent('suspend'))).status).toBe(200);
    expect(w.askedAbout()).toEqual([ASKED]);
    expect(row()).toEqual([{ ...base, suspended: 1, removed: 0 }]);
    // While it is suspended nothing new is kept.
    await opened(1);
    expect(w.pulls()).toEqual([]);

    w.onGithub(77, {});
    await w.deliver('installation', installationEvent('unsuspend'));
    expect(row()).toEqual([{ ...base, suspended: 0, removed: 0 }]);
    await opened(2);
    expect(w.pulls().map((one) => one.number)).toEqual([2]);

    // New permissions accepted. The account has a new spelling and a new repository choice on
    // GitHub. What is kept is GitHub's answer; what the event's body says of them is not read.
    w.onGithub(77, { repository_selection: 'selected' }, 'Acme');
    await w.deliver(
      'installation',
      installationEvent('new_permissions_accepted', 77, `${MARK}-body`, {
        repository_selection: 'all',
        suspended_at: iso(NOW),
      }),
    );
    expect(row()).toEqual([
      { ...base, account: 'Acme', repos: 'selected', suspended: 0, removed: 0 },
    ]);
    w.onGithub(77, {});
    await w.deliver('installation', installationEvent('created', 77, `${MARK}-body`));
    expect(row()).toEqual([{ ...base, suspended: 0, removed: 0 }]);
    expect(w.everything()).not.toContain(MARK);

    // An installation no team connected is not added by an event, and GitHub is not asked about
    // it: only a team's owner connects one.
    const asked = w.askedAbout().length;
    w.onGithub(99, {}, 'other');
    for (const action of ['created', 'unsuspend', 'suspend', 'deleted', 'new_permissions_accepted'])
      expect((await w.deliver('installation', installationEvent(action, 99, 'other'))).status).toBe(
        200,
      );
    expect(row()).toEqual([{ ...base, suspended: 0, removed: 0 }]);
    // An unknown action of a known event is no hint. Nor is an event that names no installation.
    await w.deliver('installation', installationEvent('something_new'));
    await w.deliver('installation', { action: 'deleted', installation: { id: 'seventy-seven' } });
    expect(w.askedAbout().length).toBe(asked);

    // Removed on GitHub: marked, and its token dropped. A new token is asked for after it.
    const { installationToken } = await import('../../packages/platform/src/github-app.js');
    const token = await installationToken(w.ctx, 77);
    expect(await installationToken(w.ctx, 77)).toBe(token);
    expect(w.gh.state.tokens).toBe(1);
    w.onGithub(77, null);
    await w.deliver('installation', installationEvent('deleted'));
    expect(row()).toEqual([{ ...base, suspended: 0, removed: 1 }]);
    expect(await installationToken(w.ctx, 77)).not.toBe(token);
    expect(w.gh.state.tokens).toBe(2);
    // Nothing new is kept for a removed installation.
    await opened(3);
    expect(w.pulls()).toEqual([]);
    expect(row()).toEqual([{ ...base, suspended: 0, removed: 1 }]);
    expect(logs.join('')).not.toContain(token);
  });

  // The review's third finding. A signature has no time in it and the delivery id is not signed,
  // so a body captured once could be sent again later, and it suspended a working installation.
  it('installation: a body sent again later changes nothing that is not true today', async () => {
    const w = await world();
    w.connect();
    const state = () =>
      w.all('SELECT suspended, removed IS NOT NULL AS removed FROM github_installations')[0];
    const list = () => w.all('SELECT repo FROM team_github_repos').length;
    // The account's owner suspends the App, and someone keeps the bytes of each event.
    const suspend = JSON.stringify(installationEvent('suspend'));
    const gone = JSON.stringify(installationEvent('deleted'));
    w.onGithub(77, { suspended_at: iso(NOW) });
    await w.deliver('installation', null, { raw: suspend });
    expect(state()).toEqual({ suspended: 1, removed: 0 });
    // The owner lets it go on.
    w.onGithub(77, {});
    await w.deliver('installation', installationEvent('unsuspend'));
    expect(state()).toEqual({ suspended: 0, removed: 0 });
    await w.deliver('pull_request', pullEvent('opened', pull(7)));

    // The kept bytes arrive again, under ids never seen, with their good signature. Each is
    // taken, GitHub is asked, and GitHub says the installation works.
    for (const raw of [suspend, gone, suspend, gone]) {
      const again = await w.deliver('installation', null, { raw });
      expect([again.status, again.text]).toEqual([200, OK]);
      expect(state()).toEqual({ suspended: 0, removed: 0 });
    }
    expect(list()).toBe(2);
    expect(w.pulls().map((one) => one.number)).toEqual([7]);
    expect(installationFor(w.ctx, w.projects.api)).toMatchObject({ installation: '77' });
    // And the other way: an old `unsuspend` does not let a suspended installation go on.
    const unsuspend = JSON.stringify(installationEvent('unsuspend'));
    w.onGithub(77, { suspended_at: iso(NOW) });
    await w.deliver('installation', null, { raw: unsuspend });
    expect(state()).toEqual({ suspended: 1, removed: 0 });
    expect(installationFor(w.ctx, w.projects.api)).toEqual({
      installation: null,
      reason: 'suspended',
    });
  });

  it('installation: when GitHub cannot be asked nothing changes, and a later event asks again', async () => {
    const w = await world();
    w.connect();
    const state = () =>
      w.all('SELECT suspended, removed IS NOT NULL AS removed FROM github_installations')[0];
    const FAILED =
      'GitHub could not be asked about an installation after an event. Nothing changed for it. The next event for it asks again.';
    const failures = () => logs.join('').split(FAILED).length - 1;
    // GitHub has a problem, refuses, cannot be reached, or answers something that is no
    // installation of this App. Each time the event is answered and nothing changes.
    w.onGithub(77, { suspended_at: iso(NOW) });
    w.gh.state.script.push({ match: /^\/app\/installations\/77$/, status: 500 });
    await w.deliver('installation', installationEvent('suspend'));
    w.gh.state.script.push({ match: /^\/app\/installations\/77$/, status: 403 });
    await w.deliver('installation', installationEvent('deleted'));
    w.gh.state.script.push({ match: /^\/app\/installations\/77$/, status: 401 });
    await w.deliver('installation', installationEvent('deleted'));
    w.gh.state.installed.set('77', { id: 77, app_id: APP_ID + 1, account: { login: 'acme' } });
    await w.deliver('installation', installationEvent('deleted'));
    w.gh.state.installed.set('77', { id: 78, app_id: APP_ID, account: { login: 'acme' } });
    await w.deliver('installation', installationEvent('deleted'));
    expect(state()).toEqual({ suspended: 0, removed: 0 });
    expect(w.all('SELECT repo FROM team_github_repos').length).toBe(2);
    expect(failures()).toBe(5);
    expect(logs.join('')).not.toContain(MARK);
    expect(w.askedAbout().length).toBe(5);
    // The installation is suspended on GitHub all along, and the server holds it as working. The
    // next event for it of any of these kinds asks again, and then the truth is kept.
    w.onGithub(77, { suspended_at: iso(NOW) });
    await w.deliver('installation_repositories', {
      action: 'added',
      installation: installationEvent('').installation,
      repositories_added: [],
      repositories_removed: [],
    });
    expect(state()).toEqual({ suspended: 1, removed: 0 });
    // The other way: held as suspended while it works on GitHub. GitHub sends pull request
    // events only for an installation that works, so one that arrives asks again. That event
    // is not kept; the next one is.
    w.onGithub(77, {});
    w.gh.state.script.push({ match: /^\/app\/installations\/77$/, status: 502 });
    await w.deliver('installation', installationEvent('unsuspend'));
    expect(state()).toEqual({ suspended: 1, removed: 0 });
    await w.deliver('pull_request', pullEvent('opened', pull(7)));
    expect(state()).toEqual({ suspended: 0, removed: 0 });
    expect(w.pulls()).toEqual([]);
    await w.deliver('pull_request', pullEvent('synchronize', pull(7)));
    expect(w.pulls().map((one) => one.number)).toEqual([7]);
    expect(failures()).toBe(6);
  });

  it('installation: GitHub is asked about one installation once a minute at most', async () => {
    const w = await world();
    w.connect();
    w.connect(w.team.id, ['other/tool'], '88', 'other');
    w.onGithub(88, {}, 'other');
    // The wait between two questions about one installation is a minute. Here: 400 ms.
    expect(hintLimits({ db: {} as never }).gapMs).toBe(60_000);
    const GAP = 400;
    hintLimits(w.ctx).gapMs = GAP;
    const body = JSON.stringify(installationEvent('suspend'));
    const burst = (n: number, raw = body) =>
      Promise.all(
        Array.from({ length: n }, () => send(w.server.base, 'installation', null, { raw })),
      );
    const about = (id: number) =>
      w.gh.calls.filter((call) => call.path.endsWith(`/app/installations/${id}`));
    /** As many questions as the time since `from` allows: one at once, then one each wait. */
    const allowed = (from: number) => 1 + Math.floor((Date.now() - from) / GAP);
    const suspended = () => w.all('SELECT id FROM github_installations WHERE suspended = 1');
    // The same kept bytes, thirty times at once, and thirty times more: one question, however
    // many arrive, and no more than one further for each wait that passes meanwhile.
    const began = Date.now();
    for (const answer of await burst(30)) expect(answer.status).toBe(200);
    await burst(30);
    expect(about(77).length).toBeGreaterThanOrEqual(1);
    expect(about(77).length).toBeLessThanOrEqual(allowed(began));
    // Another installation has its own wait: it is asked about at once.
    const other = Date.now();
    await burst(5, JSON.stringify(installationEvent('suspend', 88, 'other')));
    expect(about(88).length).toBeGreaterThanOrEqual(1);
    expect(about(88).length).toBeLessThanOrEqual(allowed(other));
    // GitHub suspends 77 now, and the kept bytes arrive a last time. A question is left
    // waiting by them: the last hint is never lost, and that question learns it.
    w.onGithub(77, { suspended_at: iso(NOW) });
    const last = Date.now();
    await burst(3);
    await installationHintsIdle(w.ctx);
    expect(about(77).at(-1)!.at).toBeGreaterThanOrEqual(last);
    expect(suspended()).toEqual([{ id: '77' }]);
    expect(about(77).length).toBeGreaterThanOrEqual(2);
    expect(about(77).length).toBeLessThanOrEqual(allowed(began));
    expect(about(88).length).toBe(2);
    // No two questions about one installation are closer than the wait. (These are the times of arrival: one
    // that was held up on its way is closer to the next.)
    for (const id of [77, 88]) {
      const times = about(id).map((call) => call.at);
      for (let i = 1; i < times.length; i++)
        expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(GAP / 2);
    }
    // Nothing more is asked until another hint comes.
    const asked = w.askedAbout().length;
    await new Promise((done) => setTimeout(done, GAP + 50));
    expect(w.askedAbout().length).toBe(asked);
  });

  it('installation_repositories: one that was removed goes, one that was added changes nothing', async () => {
    const w = await world();
    w.connect();
    const list = () =>
      w
        .all<{ repo: string }>('SELECT repo FROM team_github_repos ORDER BY repo')
        .map((r) => r.repo);
    await w.deliver('pull_request', pullEvent('opened', pull(7)));
    expect(w.pulls()).toHaveLength(1);
    type Left = string | { id?: unknown; full_name: string };
    const event = (added: string[], removed: Left[], id = 77) => ({
      action: removed.length ? 'removed' : 'added',
      installation: {
        id,
        app_id: APP_ID,
        account: { login: 'acme', type: 'Organization' },
        repository_selection: 'selected',
      },
      repositories_added: added.map((full) => ({
        id: numberOf(full),
        full_name: full,
        name: full.split('/')[1],
      })),
      repositories_removed: removed.map((one) =>
        typeof one === 'string'
          ? { id: numberOf(one), full_name: one, name: one.split('/')[1] }
          : one,
      ),
      sender: someone('sender'),
    });
    // Added: a list holds only what a person proved they can reach, so it does not grow here.
    // The installation's repository choice is what GitHub answers, not what the body says.
    expect(
      (await w.deliver('installation_repositories', event(['acme/new', 'acme/secret'], []))).status,
    ).toBe(200);
    expect(list()).toEqual(['acme/api', 'acme/tool']);
    expect(w.all('SELECT repos FROM github_installations')).toEqual([{ repos: 'all' }]);
    w.onGithub(77, { repository_selection: 'selected' });
    await w.deliver('installation_repositories', event(['acme/more'], []));
    expect(w.all('SELECT repos FROM github_installations')).toEqual([{ repos: 'selected' }]);
    // The same event from an installation the team is not connected to removes nothing.
    await w.deliver('installation_repositories', event([], ['acme/api'], 99));
    expect(list()).toEqual(['acme/api', 'acme/tool']);
    // A repository is known by GitHub's number. Another repository that has the name now, or an
    // entry without a number, removes nothing.
    await w.deliver(
      'installation_repositories',
      event([], [{ id: 999, full_name: 'acme/api' }, { full_name: 'acme/api' }]),
    );
    await w.deliver(
      'installation_repositories',
      event([], [{ id: 'one', full_name: 'acme/tool' }, 'acme/never-listed', 'not a name']),
    );
    expect(list()).toEqual(['acme/api', 'acme/tool']);
    expect(w.pulls()).toHaveLength(1);
    // Removed: off the team's list, under whatever name it has now, and what was kept goes.
    await w.deliver('installation_repositories', event([], [{ id: 1, full_name: 'acme/renamed' }]));
    expect(list()).toEqual(['acme/tool']);
    expect(w.pulls()).toEqual([]);
    // From then on its events are not kept.
    await w.deliver('pull_request', pullEvent('opened', pull(8)));
    expect(w.pulls()).toEqual([]);
  });

  // The review's third finding, second half. A removal is taken from the body, so a body kept
  // from an earlier removal can be sent again. The most that does: it takes off a list, once
  // more, a repository that was taken off before and shown again since. An owner reads the list
  // again. It gives nothing to anyone, and takes nothing else.
  it('installation_repositories: a removal sent again takes off only what was removed before', async () => {
    const w = await world();
    w.connect(w.team.id, ['acme/api', 'acme/tool', 'acme/web']);
    const list = () =>
      w
        .all<{ repo: string }>('SELECT repo FROM team_github_repos ORDER BY repo')
        .map((r) => r.repo);
    const removal = JSON.stringify({
      action: 'removed',
      installation: installationEvent('').installation,
      repositories_added: [],
      repositories_removed: [{ id: numberOf('acme/tool'), full_name: 'acme/tool', name: 'tool' }],
      sender: someone('sender'),
    });
    await w.deliver('installation_repositories', null, { raw: removal });
    expect(list()).toEqual(['acme/api', 'acme/web']);
    // Sent again while it is off the list: nothing to take.
    await w.deliver('installation_repositories', null, { raw: removal });
    expect(list()).toEqual(['acme/api', 'acme/web']);
    // The account's owner adds it back on GitHub and Ann shows she reaches it again.
    w.connect(w.team.id, ['acme/api', 'acme/tool', 'acme/web']);
    expect(list()).toEqual(['acme/api', 'acme/tool', 'acme/web']);
    // The kept bytes once more: that one repository leaves the list again, and no other.
    await w.deliver('installation_repositories', null, { raw: removal });
    expect(list()).toEqual(['acme/api', 'acme/web']);
    // A repository made later under the removed one's name has another number: the kept bytes
    // do not touch it.
    w.connect(w.team.id, ['acme/api', ['acme/tool', 4711], 'acme/web']);
    await w.deliver('installation_repositories', null, { raw: removal });
    expect(list()).toEqual(['acme/api', 'acme/tool', 'acme/web']);
    // As the review sent it, with names and no numbers: nothing is taken at all.
    await w.deliver('installation_repositories', {
      action: 'removed',
      installation: { id: 77 },
      repositories_removed: [{ full_name: 'acme/api' }, { full_name: 'acme/web' }],
    });
    expect(list()).toEqual(['acme/api', 'acme/tool', 'acme/web']);
  });

  it('anything else GitHub sends is answered and ignored', async () => {
    const w = await world();
    w.connect();
    const before = w.everything();
    for (const [event, payload] of [
      ['ping', { zen: `${MARK} zen`, hook_id: 1 }],
      ['push', { ref: 'refs/heads/main', repository: repository(), installation: { id: 77 } }],
      [
        'issues',
        {
          action: 'opened',
          issue: { title: MARK },
          repository: repository(),
          installation: { id: 77 },
        },
      ],
      ['issue_comment', { action: 'created', comment: { body: MARK }, installation: { id: 77 } }],
      ['installation_target', { action: 'renamed', installation: { id: 77 } }],
      ['pull_request_review_comment', pullEvent('created', pull(7))],
    ] as const)
      expect(await w.deliver(event, payload), event).toMatchObject({ status: 200, text: OK });
    // Only that they arrived is kept: six delivery ids and the time of the last one.
    expect(w.count('github_deliveries')).toBe(6);
    expect(w.pulls()).toEqual([]);
    const strip = (text: string) =>
      text
        .split('\n')
        .filter((line) => !/^(github_deliveries|meta): /.test(line))
        .join('\n');
    expect(strip(w.everything())).toBe(strip(before));
    expect(w.everything()).not.toContain(MARK);
  });
});

// B5, finding F1. An owner installs the App on all of an account's repositories, a team connects,
// and the owner then narrows the App to selected ones. GitHub's event lists nothing removed. So
// after asking what the installation is, the server asks it which repositories it reaches, and
// takes the rest off every list of it. It never adds from that answer.
describe('an installation narrowed to selected repositories', () => {
  const lists = (w: World) =>
    w
      .all<{ team: string; installation: string; repo: string }>(
        'SELECT team, installation, repo FROM team_github_repos ORDER BY team, installation, repo',
      )
      .map((row) => `${row.team === w.team.id ? 'Acme' : 'Beta'} ${row.installation} ${row.repo}`)
      .sort();
  /** All repositories to selected ones, as GitHub sends it: nothing removed, nothing added. */
  const narrowed = (id = 77, login = 'acme') => ({
    action: 'removed',
    installation: installationEvent('', id, login, { repository_selection: 'selected' })
      .installation,
    repository_selection: 'selected',
    repositories_added: [],
    repositories_removed: [],
    sender: someone('sender'),
  });
  const listed = (w: World) => w.gh.asked(/^GET \/installation\/repositories/);
  const FAILED =
    'GitHub could not say which repositories an installation reaches now. No list changed. The next event for it asks again.';
  /** Acme on 77 (api, tool, web) and on 88 (other/tool); Beta on 77 (api, web). */
  async function two() {
    const w = await world();
    const beta = (await app<Team>(w.server.base, w.ann.cookie, 'POST', 'teams', { name: 'Beta' }))
      .body;
    w.connect(w.team.id, ['acme/api', 'acme/tool', 'acme/web']);
    w.connect(beta.id, ['acme/api', 'acme/web']);
    w.connect(w.team.id, ['other/tool'], '88', 'other');
    // 88 is narrowed too, and reaches nothing: its list must not be touched by 77's answer.
    w.onGithub(88, { repository_selection: 'selected' }, 'other');
    w.gh.state.reaches.set('88', []);
    return w;
  }
  const BEFORE = [
    'Acme 77 acme/api',
    'Acme 77 acme/tool',
    'Acme 77 acme/web',
    'Acme 88 other/tool',
    'Beta 77 acme/api',
    'Beta 77 acme/web',
  ];

  it('all → selected with an empty repositories_removed: what it no longer reaches leaves every list of it', async () => {
    const w = await two();
    await w.deliver('pull_request', pullEvent('opened', pull(7)));
    expect(lists(w)).toEqual(BEFORE);
    w.onGithub(77, { repository_selection: 'selected' });
    // It reaches `acme/api`, and `acme/secret` that nobody showed: that one is not added.
    w.gh.state.reaches.set('77', ['acme/api', 'acme/secret']);
    const answer = await w.deliver('installation_repositories', narrowed());
    expect([answer.status, answer.text]).toEqual([200, OK]);
    expect(w.all('SELECT id, repos FROM github_installations ORDER BY id')).toEqual([
      { id: '77', repos: 'selected' },
      { id: '88', repos: 'all' },
    ]);
    expect(lists(w)).toEqual(['Acme 77 acme/api', 'Acme 88 other/tool', 'Beta 77 acme/api']);
    expect(listed(w)).toEqual(['GET /installation/repositories?page=1']);
    // The repository it still reaches is served, and what was kept of it stays.
    expect(installationFor(w.ctx, w.projects.api)).toMatchObject({ installation: '77' });
    expect(w.pulls().map((one) => one.number)).toEqual([7]);
    expect(logs.join('')).not.toContain(FAILED);
    expect(logs.join('')).not.toContain(MARK);
    // A repository is known by GitHub's number: a name it reaches under another number does
    // not keep a list's entry.
    w.gh.state.reaches.set('77', [repository('acme/api', 4711)]);
    await w.deliver('installation', installationEvent('new_permissions_accepted'));
    expect(lists(w)).toEqual(['Acme 88 other/tool']);
    expect(w.pulls()).toEqual([]);
  });

  it('a failed call, a cut list or an unreadable entry takes nothing off; a later event asks again', async () => {
    const w = await two();
    w.onGithub(77, { repository_selection: 'selected' });
    w.gh.state.reaches.set('77', ['acme/api']);
    const failures = () => logs.join('').split(FAILED).length - 1;
    // GitHub has a problem, or refuses.
    for (const status of [500, 403, 404]) {
      w.gh.state.script.push({ match: /^\/installation\/repositories$/, status });
      await w.deliver('installation_repositories', narrowed());
      expect(lists(w)).toEqual(BEFORE);
    }
    expect(failures()).toBe(3);
    // GitHub says there are more than the list holds.
    w.gh.state.reachTotal = 5000;
    await w.deliver('installation_repositories', narrowed());
    expect(lists(w)).toEqual(BEFORE);
    w.gh.state.reachTotal = null;
    // More pages than one reading takes: 30 of a hundred, then it stops.
    const many = Array.from({ length: 3050 }, (_, i) => `acme/r${i}`);
    w.gh.state.reaches.set('77', many);
    await w.deliver('installation_repositories', narrowed());
    expect(lists(w)).toEqual(BEFORE);
    expect(listed(w).filter((line) => line.endsWith('?page=30'))).toHaveLength(1);
    expect(listed(w).filter((line) => line.endsWith('?page=31'))).toHaveLength(0);
    // An entry without GitHub's number could be any repository.
    w.gh.state.reaches.set('77', ['acme/api', { full_name: 'acme/web' }]);
    await w.deliver('installation_repositories', narrowed());
    expect(lists(w)).toEqual(BEFORE);
    expect(failures()).toBe(6);
    expect(logs.join('')).not.toContain(MARK);
    // The installation's state was still kept each time.
    expect(w.all("SELECT repos FROM github_installations WHERE id = '77'")).toEqual([
      { repos: 'selected' },
    ]);
    // The next event, with GitHub answering, takes them off.
    w.gh.state.reaches.set('77', ['acme/api']);
    await w.deliver('installation_repositories', narrowed());
    expect(lists(w)).toEqual(['Acme 77 acme/api', 'Acme 88 other/tool', 'Beta 77 acme/api']);
  });

  it('all, suspended, or an answer that says all: nothing is taken off', async () => {
    const w = await two();
    w.gh.state.reaches.set('77', ['acme/api']);
    // GitHub says the installation covers every repository: its list is not even asked for.
    w.onGithub(77, {});
    await w.deliver('installation_repositories', narrowed());
    await w.deliver('installation', installationEvent('new_permissions_accepted'));
    expect(lists(w)).toEqual(BEFORE);
    expect(listed(w)).toEqual([]);
    // Suspended: no token, no list.
    w.onGithub(77, { repository_selection: 'selected', suspended_at: iso(NOW) });
    await w.deliver('installation', installationEvent('suspend'));
    expect(lists(w)).toEqual(BEFORE);
    expect(listed(w)).toEqual([]);
    // Selected when asked, but its own list says all: it changed meanwhile.
    w.onGithub(77, { repository_selection: 'selected' });
    w.gh.state.reachSelection = 'all';
    await w.deliver('installation', installationEvent('unsuspend'));
    expect(listed(w)).toEqual(['GET /installation/repositories?page=1']);
    expect(lists(w)).toEqual(BEFORE);
    expect(logs.join('')).not.toContain(FAILED);
  });

  it('a repository an owner shows while the list is read stays on it', async () => {
    const w = await two();
    w.onGithub(77, { repository_selection: 'selected' });
    w.gh.state.reaches.set('77', ['acme/api']);
    await later();
    // Ann reads Acme's list again while GitHub answers: GitHub listed `acme/new` for her.
    w.gh.state.whileListing = () => {
      w.gh.state.whileListing = null;
      connectInstallation(
        w.db,
        w.team.id,
        { id: '77', account: 'acme', kind: 'organisation', repos: 'selected', suspended: false },
        w.ann.id,
        {
          repos: ['acme/api', 'acme/new'].map((repo) => ({ repo, id: String(numberOf(repo)) })),
          total: 2,
        },
      );
    };
    await w.deliver('installation_repositories', narrowed());
    // Her own `tool` and `web` went with her reading; Beta's `web` went with the installation's.
    expect(lists(w)).toEqual([
      'Acme 77 acme/api',
      'Acme 77 acme/new',
      'Acme 88 other/tool',
      'Beta 77 acme/api',
    ]);
  });

  it('a list that shifts between its pages takes nothing off, and a fresh token reads it', async () => {
    const w = await world();
    const names = Array.from({ length: 150 }, (_, i) => `acme/r${i}`);
    w.connect(w.team.id, names);
    w.onGithub(77, { repository_selection: 'selected' });
    const live = [...names];
    w.gh.state.reaches.set('77', live);
    let pages = 0;
    w.gh.state.whileListing = () => {
      // After page 1 was read, the owner takes `r0` off and selects `new`: `r100` moves to page 1.
      if (++pages === 2) {
        live.splice(0, 1);
        live.push('acme/new');
      }
    };
    const tokens = () => w.gh.asked(/^POST \/app\/installations\/77\/access_tokens/).length;
    const before = tokens();
    await w.deliver('installation_repositories', narrowed());
    // Page 1 is read again at the end, and differs: `r100` was never seen, so nothing goes.
    expect(listed(w)).toEqual([
      'GET /installation/repositories?page=1',
      'GET /installation/repositories?page=2',
      'GET /installation/repositories?page=1',
    ]);
    expect(lists(w).length).toBe(150);
    expect(tokens() - before).toBe(1);
    // The next reading, of a list that stays still, takes off what left.
    w.gh.state.whileListing = null;
    hintLimits(w.server.ctx).gapMs = 0;
    await w.deliver('installation_repositories', narrowed());
    expect(lists(w)).not.toContain('Acme 77 acme/r0');
    expect(lists(w).length).toBe(149);
  });
});

describe('which repositories count', () => {
  it('keeps nothing of a repository unless a team has it on a list and a project of that team names it', async () => {
    const w = await world();
    // `acme/tool` is on the list, but no project of the team has it as its key. `acme/other` is
    // the key of a project, but nobody showed it. Neither counts.
    w.connect(w.team.id, ['acme/api', 'acme/tool']);
    await w.project(w.ann, 'other', 'github.com/acme/other');
    const opened = (full: string, n: number, over: Record<string, unknown> = {}) =>
      w.deliver(
        'pull_request',
        pullEvent('opened', pull(n), { repository: repository(full), ...over }),
      );
    for (const full of ['acme/tool', 'acme/other', 'acme/unknown'])
      expect(await opened(full, 7), full).toMatchObject({ status: 200, text: OK });
    await w.deliver('pull_request_review', {
      ...reviewEvent('approved', NOW, pull(7)),
      repository: repository('acme/tool'),
    });
    expect(w.pulls()).toEqual([]);
    expect(w.count('github_starts')).toBe(0);

    // An installation the server does not know: not kept, even for a repository that counts.
    expect(await opened('acme/api', 7, { installation: { id: 99 } })).toMatchObject({
      status: 200,
    });
    expect(await opened('acme/api', 7, { installation: { id: 'x' } })).toMatchObject({
      status: 200,
    });
    expect(await opened('acme/api', 7, { installation: null })).toMatchObject({ status: 200 });
    expect(w.pulls()).toEqual([]);

    // The repository's owner must be the installation's account. Here another account's
    // repository is on a list of installation 77 and is a project's key, and still does not count.
    await w.project(w.ann, 'elsewhere', 'github.com/other/api');
    w.db
      .prepare(
        "INSERT INTO team_github_repos(team, installation, repo, repo_id, \"by\", proved) VALUES (?, '77', 'other/api', ?, ?, 1)",
      )
      .run(w.team.id, String(numberOf('other/api')), w.ann.id);
    expect(countedThrough(w.db, 'github.com/other/api', '77')).toHaveLength(1);
    expect(await opened('other/api', 7)).toMatchObject({ status: 200, text: OK });
    expect(w.pulls()).toEqual([]);

    // Another team with the same repository as a project's key, but no connection: an event
    // counts for the team that has both, and that other team sees nothing.
    const bob = await signUp(w.server, 'Bob');
    const theirs = (await app<Team>(w.server.base, bob.cookie, 'POST', 'teams', { name: 'Beta' }))
      .body;
    await w.project(bob, 'api', 'github.com/acme/api', theirs.id);
    expect(await opened('Acme/API', 7)).toMatchObject({ status: 200, text: OK });
    expect(w.pulls().map((one) => [one.repo, one.number])).toEqual([['github.com/acme/api', 7]]);
    expect(teamPulls(w.ctx, w.team.id).map((one) => one.number)).toEqual([7]);
    expect(teamPulls(w.ctx, theirs.id)).toEqual([]);
    expect(logs.join('')).not.toContain(MARK);
  });

  it('forgets a repository’s rows when no team counts it any more', async () => {
    const w = await world({ reading: true });
    w.gh.state.pulls['acme/api'] = [pull(3, { created_at: iso(NOW - 5 * DAY) })];
    const fill = async () => {
      // Each time a day after the last: a repository is read once in 24 hours.
      aDayLater(w);
      w.connect();
      startingPoints(w.ctx, w.team.id);
      await startingPointsIdle(w.ctx);
      await w.deliver('pull_request', pullEvent('opened', pull(7)));
      expect(w.pulls().map((one) => one.number)).toEqual([3, 7]);
      expect(w.count('github_starts')).toBe(1);
    };
    const gone = () => {
      expect(w.pulls()).toEqual([]);
      expect(w.count('github_starts')).toBe(0);
    };
    // The team disconnects.
    await fill();
    disconnectInstallation(w.ctx, w.team.id, '77', w.ann.id);
    gone();
    // A refresh by the person who showed the repository no longer reaches it.
    await fill();
    w.connect(w.team.id, ['acme/tool']);
    gone();
    // GitHub answers that the repository is not there for this installation any more.
    await fill();
    delete w.gh.state.pulls['acme/api'];
    aDayLater(w);
    expect(startingPointAgain(w.ctx, w.team.id, 'github.com/acme/api')).toBe(true);
    await startingPointsIdle(w.ctx);
    expect(w.all('SELECT repo FROM team_github_repos')).toEqual([{ repo: 'acme/tool' }]);
    gone();
    w.gh.state.pulls['acme/api'] = [pull(3, { created_at: iso(NOW - 5 * DAY) })];
    // The project is deleted.
    await fill();
    const deleted = await app(w.server.base, w.ann.cookie, 'DELETE', `projects/${w.projects.api}`);
    expect(deleted.status).toBe(200);
    gone();
    // Which deliveries arrived is not about a repository: that stays its 14 days.
    expect(w.count('github_deliveries')).toBe(4);
  });

  it('a private workspace counts too, and its rows go when the project moves to a team that does not', async () => {
    const w = await world({ reading: true });
    w.gh.state.pulls['acme/api'] = [pull(3, { created_at: iso(NOW - 5 * DAY) })];
    const mine = String(
      w.all('SELECT id FROM teams WHERE personal = 1 AND created_by = ?', w.ann.id)[0]!.id,
    );
    // The team's own project for that repository is in the way of the move: it goes first.
    await app(w.server.base, w.ann.cookie, 'DELETE', `projects/${w.projects.api}`);
    const made = await v1<{ id: string }>(w.server.base, w.ann.token, 'POST', 'projects', {
      name: 'api',
      remote: 'folder:aaaaaaaaaaaaaaaaaaaa',
    });
    w.connect(mine);
    expect(w.count('github_starts')).toBe(0);
    // The folder gets its git remote: the repository counts from now, and its 30 days are read.
    const keyed = await v1(w.server.base, w.ann.token, 'POST', `projects/${made.body.id}/key`, {
      key: 'github.com/Acme/API',
    });
    expect(keyed.status).toBe(200);
    await startingPointsIdle(w.ctx);
    expect(startingPointOf(w.ctx, 'github.com/acme/api', { team: mine })).toMatchObject({
      state: 'done',
      pulls: 1,
    });
    // The team has no project for it and no connection: it reads nothing of it.
    expect(startingPointOf(w.ctx, 'github.com/acme/api', { team: w.team.id })).toBeNull();
    await w.deliver('pull_request', pullEvent('opened', pull(7)));
    expect(teamPulls(w.ctx, mine).map((one) => one.number)).toEqual([7, 3]);
    // It moves into the team, which is not connected: nothing is kept for a team that cannot count it.
    const moved = await v1(w.server.base, w.ann.token, 'POST', `projects/${made.body.id}/move`, {
      team: w.team.id,
    });
    expect(moved.status).toBe(200);
    expect(w.pulls()).toEqual([]);
    expect(w.count('github_starts')).toBe(0);
    expect(teamPulls(w.ctx, mine)).toEqual([]);
    expect(teamPulls(w.ctx, w.team.id)).toEqual([]);
  });

  it('forgets them too when the project is merged away, and when an account is deleted from the command line', async () => {
    const w = await world();
    const personal = (who: Person) =>
      String(w.all('SELECT id FROM teams WHERE personal = 1 AND created_by = ?', who.id)[0]!.id);
    const own = async (who: Person, name: string, remote: string) =>
      (await v1<{ id: string }>(w.server.base, who.token, 'POST', 'projects', { name, remote }))
        .body.id;
    // Ann's private workspace counts `acme/api`. (The team's project for it goes first: a
    // repository syncs to one place for a person.)
    await app(w.server.base, w.ann.cookie, 'DELETE', `projects/${w.projects.api}`);
    const from = await own(w.ann, 'api', 'github.com/acme/api');
    const into = await own(w.ann, 'moved', 'folder:bbbbbbbbbbbbbbbbbbbb');
    w.connect(personal(w.ann));
    await w.deliver('pull_request', pullEvent('opened', pull(7)));
    expect(teamPulls(w.ctx, personal(w.ann)).map((one) => one.number)).toEqual([7]);
    // Merged into a project with another key: the old key only points there now.
    mergeProject(w.db, from, into, w.ann.id);
    expect(w.pulls()).toEqual([]);

    // Bob's private workspace counts a repository of his own account.
    const bob = await signUp(w.server, 'Bob');
    await own(bob, 'app', 'github.com/bob-dev/app');
    w.connect(personal(bob), ['bob-dev/app'], '78', 'bob-dev', bob.id);
    await w.deliver(
      'pull_request',
      pullEvent('opened', pull(1), {
        repository: repository('bob-dev/app'),
        installation: { id: 78 },
      }),
    );
    expect(w.pulls().map((one) => one.repo)).toEqual(['github.com/bob-dev/app']);
    await w.server.close();
    const live = join(dir.path, 'server');
    await serverCli(['users', 'delete', bob.email, '--dir', live], { program: 'mypi-cloud' });
    const after = openDb(live);
    try {
      for (const table of ['github_pulls', 'github_starts'])
        expect(after.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get(), table).toEqual({ n: 0 });
      // His workspace's connection went with it; Ann's stays.
      expect(after.prepare('SELECT id FROM github_installations').all()).toEqual([{ id: '77' }]);
    } finally {
      after.close();
    }
  });

  it('keeps a repository’s rows while another team still counts it, and drops them with the last team', async () => {
    const w = await world();
    w.connect();
    const bob = await signUp(w.server, 'Bob');
    const theirs = (await app<Team>(w.server.base, bob.cookie, 'POST', 'teams', { name: 'Beta' }))
      .body;
    await w.project(bob, 'api', 'github.com/acme/api', theirs.id);
    w.connect(theirs.id, ['acme/api'], '77', 'acme', bob.id);
    await w.deliver('pull_request', pullEvent('opened', pull(7)));
    expect(teamPulls(w.ctx, w.team.id)).toHaveLength(1);
    expect(teamPulls(w.ctx, theirs.id)).toHaveLength(1);
    // Ann's team is deleted: Bob's still counts the repository.
    const removed = await app(w.server.base, w.ann.cookie, 'DELETE', `teams/${w.team.id}`);
    expect(removed.status).toBe(200);
    expect(w.pulls()).toHaveLength(1);
    expect(teamPulls(w.ctx, theirs.id)).toHaveLength(1);
    // Bob deletes his account: his team goes with him, and the rows with the last team.
    const left = await app(w.server.base, bob.cookie, 'POST', 'account/delete', {
      confirm: bob.email,
    });
    expect(left.status).toBe(200);
    expect(w.pulls()).toEqual([]);
    expect(w.count('github_installations')).toBe(0);
  });
});

// The review's sixth finding: the account's owner uninstalled the App on GitHub, and the team
// still held its list and read the pull requests kept under it, for as long as it liked.
describe('uninstalling on GitHub ends a team’s hold', () => {
  const download = async (w: World) =>
    (
      await app<{ pulls: unknown[] }>(
        w.server.base,
        w.ann.cookie,
        'GET',
        `teams/${w.team.id}/export`,
      )
    ).body;
  const held = (w: World) => ({
    lists: w.count('team_github_repos'),
    pulls: w.count('github_pulls'),
    starts: w.count('github_starts'),
    connections: w.all('SELECT team, installation FROM team_github'),
    installations: w.all(
      'SELECT id, account, removed IS NOT NULL AS removed FROM github_installations',
    ),
  });

  it('when GitHub confirms the App is gone: the lists and what was kept go, the connection stays marked', async () => {
    const w = await world({ reading: true });
    w.gh.state.pulls['acme/api'] = [pull(3, { created_at: iso(NOW - 5 * DAY) })];
    w.connect();
    startingPoints(w.ctx, w.team.id);
    await startingPointsIdle(w.ctx);
    await w.deliver('pull_request', pullEvent('opened', pull(7)));
    const link = [{ team: w.team.id, installation: '77' }];
    expect(held(w)).toEqual({
      lists: 2,
      pulls: 2,
      starts: 1,
      connections: link,
      installations: [{ id: '77', account: 'acme', removed: 0 }],
    });
    expect((await download(w)).pulls).toHaveLength(2);

    // An old `deleted` body while GitHub still has the installation ends nothing.
    await w.deliver('installation', installationEvent('deleted'));
    expect(held(w).lists).toBe(2);
    expect(held(w).pulls).toBe(2);

    // The account's owner uninstalls the App. GitHub says so in an event, and when asked.
    w.onGithub(77, null);
    await w.deliver('installation', installationEvent('deleted'));
    expect(held(w)).toEqual({
      lists: 0,
      pulls: 0,
      starts: 0,
      // The connection and its installation stay, marked: the team's page says what happened.
      connections: link,
      installations: [{ id: '77', account: 'acme', removed: 1 }],
    });
    // The team reads nothing of it any more, in no way.
    expect((await download(w)).pulls).toEqual([]);
    expect(teamPulls(w.ctx, w.team.id)).toEqual([]);
    expect(teamStartingPoints(w.ctx, w.team.id)).toEqual([]);
    expect(pullByNumber(w.ctx, 'github.com/acme/api', 7, { team: w.team.id })).toBeNull();
    expect(installationFor(w.ctx, w.projects.api)).toEqual({
      installation: null,
      reason: 'not-connected',
    });
    const seen = await app<{
      connections: { installation: string; removed: boolean; covers: number }[];
    }>(w.server.base, w.ann.cookie, 'GET', `teams/${w.team.id}/github`);
    expect(seen.body.connections).toMatchObject([{ installation: '77', removed: true, covers: 0 }]);
    // Events that still name it are kept for nobody, and begin no reading.
    const calls = w.gh.asked(/\/repos\//).length;
    await w.deliver('pull_request', pullEvent('opened', pull(8)));
    await startingPointsIdle(w.ctx);
    expect(held(w).pulls).toBe(0);
    expect(w.gh.asked(/\/repos\//).length).toBe(calls);

    // The App is installed again: GitHub gives that a new number. An owner connects it, which
    // reads the list again. The connection that was marked gives way to it.
    w.onGithub(78, {});
    w.connect(w.team.id, ['acme/api'], '78');
    expect(held(w)).toMatchObject({
      lists: 1,
      connections: [{ team: w.team.id, installation: '78' }],
      installations: [{ id: '78', account: 'acme', removed: 0 }],
    });
    await w.deliver(
      'pull_request',
      pullEvent('opened', pull(9), { installation: { id: 78, node_id: 'MDIzOk' } }),
    );
    expect(w.pulls().map((one) => one.number)).toEqual([9]);
    // An event that names the old installation is still kept for nobody.
    await w.deliver('pull_request', pullEvent('opened', pull(10)));
    expect(w.pulls().map((one) => one.number)).toEqual([9]);
  });

  it('the same when a call for the installation is what learns it, and for every team that held it', async () => {
    const w = await world();
    w.connect();
    const bob = await signUp(w.server, 'Bob');
    const theirs = (await app<Team>(w.server.base, bob.cookie, 'POST', 'teams', { name: 'Beta' }))
      .body;
    await w.project(bob, 'api', 'github.com/acme/api', theirs.id);
    w.connect(theirs.id, ['acme/api'], '77', 'acme', bob.id);
    // Another account's installation, which stays.
    await w.project(w.ann, 'tool', 'github.com/other/tool');
    w.connect(w.team.id, ['other/tool'], '88', 'other');
    await w.deliver('pull_request', pullEvent('opened', pull(7)));
    await w.deliver(
      'pull_request',
      pullEvent('opened', pullIn('other/tool', 4), {
        repository: repository('other/tool'),
        installation: { id: 88 },
      }),
    );
    expect(w.pulls().map((one) => [one.repo, one.number])).toEqual([
      ['github.com/acme/api', 7],
      ['github.com/other/tool', 4],
    ]);
    // No event arrives. A call for the installation asks for its token, and GitHub answers 404.
    w.gh.state.script.push({ match: /^\/app\/installations\/77\/access_tokens$/, status: 404 });
    await expect(
      githubFor(w.ctx, '77', 'pull', { params: { owner: 'acme', repo: 'api', number: 7 } }),
    ).rejects.toThrow('404');
    expect(
      w.all('SELECT team, installation, repo FROM team_github_repos ORDER BY installation'),
    ).toEqual([{ team: w.team.id, installation: '88', repo: 'other/tool' }]);
    expect(w.pulls().map((one) => [one.repo, one.number])).toEqual([['github.com/other/tool', 4]]);
    expect(teamPulls(w.ctx, theirs.id)).toEqual([]);
    expect(
      w.all('SELECT id, removed IS NOT NULL AS removed FROM github_installations ORDER BY id'),
    ).toEqual([
      { id: '77', removed: 1 },
      { id: '88', removed: 0 },
    ]);
    // Both teams' connections stay, marked by their installation.
    expect(w.count('team_github')).toBe(3);

    // That 404 was a mistake of GitHub's: the installation is there. An event for it arrives,
    // GitHub is asked, and says so. The mark goes. The lists stay empty until an owner reads
    // them again, so nothing is kept or served for it before a person shows what they reach.
    await w.deliver('pull_request', pullEvent('opened', pull(8)));
    expect(w.askedAbout()).toEqual(['GET /app/installations/77']);
    expect(
      w.all('SELECT id, removed IS NOT NULL AS removed FROM github_installations ORDER BY id'),
    ).toEqual([
      { id: '77', removed: 0 },
      { id: '88', removed: 0 },
    ]);
    await w.deliver('pull_request', pullEvent('opened', pull(9)));
    expect(w.all("SELECT repo FROM team_github_repos WHERE installation = '77'")).toEqual([]);
    expect(w.pulls().map((one) => [one.repo, one.number])).toEqual([['github.com/other/tool', 4]]);
    expect(installationFor(w.ctx, w.projects.api)).toEqual({
      installation: null,
      reason: 'not-covered',
    });
  });
});

// The first security review's first finding: a list entry used to be a name, and a name can pass
// to another repository. These are its two attacks, and the rename that started both.
describe('a repository is known by GitHub’s number, not by its name', () => {
  /** What is kept, with the number each row is filed under. */
  const filed = (w: World) =>
    w.all('SELECT repo_id, repo, number, branch FROM github_pulls ORDER BY repo_id + 0, number');
  const lists = (w: World) =>
    w.all(
      'SELECT team, installation, repo, repo_id FROM team_github_repos ORDER BY installation, repo, team',
    );
  /** What a member's own download gives of pull requests. */
  const download = async (w: World, who: Person, team: string) =>
    (
      await app<{ pulls: { repoId: string; number: number; branch: string }[] }>(
        w.server.base,
        who.cookie,
        'GET',
        `teams/${team}/export`,
      )
    ).body.pulls.map((one) => `${one.repoId}#${one.number} ${one.branch}`);
  /** An event about a pull request of the repository that has this name and this number. */
  const opened = (
    full: string,
    id: number,
    number: number,
    branch: string,
    installation = 77,
    over: Record<string, unknown> = {},
  ) =>
    pullEvent(
      'opened',
      pullIn(
        full,
        number,
        { ...over, head: { ref: branch, sha: sha(number), repo: repository(full, id) } },
        id,
      ),
      { repository: repository(full, id), installation: { id: installation } },
    );
  const newTeam = async (w: World, name: string, teamName: string) => {
    const who = await signUp(w.server, name);
    const team = (await app<Team>(w.server.base, who.cookie, 'POST', 'teams', { name: teamName }))
      .body;
    return { who, team };
  };

  it('inside one account: a new repository under a listed name is not the one a person showed', async () => {
    const w = await world();
    // Ann could reach `acme/docs` when she connected: GitHub's repository 41. Nothing else.
    w.connect(w.team.id, [['acme/docs', 41]]);
    const docs = await w.project(w.ann, 'docs', 'github.com/acme/docs');
    expect(installationFor(w.ctx, docs)).toMatchObject({ installation: '77', repoId: '41' });
    await w.deliver('pull_request', opened('acme/docs', 41, 4, 'fix/typo'));
    expect(filed(w)).toEqual([
      { repo_id: '41', repo: 'github.com/acme/docs', number: 4, branch: 'fix/typo' },
    ]);
    expect(await download(w, w.ann, w.team.id)).toEqual(['41#4 fix/typo']);

    // The account renames that repository, and makes a new private one under the old name:
    // GitHub's repository 999. Ann cannot open it. Its events come through the same installation.
    const sent = await w.deliver('pull_request', opened('acme/docs', 999, 5, 'secret/merger'));
    expect(sent).toMatchObject({ status: 200, text: OK });
    // Nothing of it is kept, and the name is off the list: what Ann showed is another repository.
    expect(filed(w)).toEqual([]);
    expect(lists(w)).toEqual([]);
    expect(await download(w, w.ann, w.team.id)).toEqual([]);
    expect(teamPulls(w.ctx, w.team.id)).toEqual([]);
    for (const branch of ['secret/merger', 'fix/typo'])
      expect(pullFor(w.ctx, 'github.com/acme/docs', branch, { team: w.team.id })).toBeNull();
    expect(installationFor(w.ctx, docs)).toEqual({ installation: null, reason: 'not-covered' });
    expect(logs.join('')).toContain(
      'A repository’s name on a team’s GitHub list now belongs to another repository. That entry left the list.',
    );
    // Its later events, and a review, keep nothing either.
    await w.deliver('pull_request', opened('acme/docs', 999, 6, 'secret/more'));
    await w.deliver('pull_request_review', {
      ...reviewEvent('approved', NOW, pullIn('acme/docs', 5, {}, 999)),
      repository: repository('acme/docs', 999),
    });
    expect(filed(w)).toEqual([]);
    expect(w.count('github_starts')).toBe(0);

    // A team whose owner was shown the new repository counts it; Ann's team still does not.
    const { who: bob, team: theirs } = await newTeam(w, 'Bob', 'Beta');
    w.connect(theirs.id, [['acme/docs', 999]], '77', 'acme', bob.id);
    await w.project(bob, 'docs', 'github.com/acme/docs', theirs.id);
    await w.deliver('pull_request', opened('acme/docs', 999, 7, 'secret/next'));
    expect(filed(w)).toEqual([
      { repo_id: '999', repo: 'github.com/acme/docs', number: 7, branch: 'secret/next' },
    ]);
    expect(await download(w, bob, theirs.id)).toEqual(['999#7 secret/next']);
    expect(await download(w, w.ann, w.team.id)).toEqual([]);
    expect(pullByNumber(w.ctx, 'github.com/acme/docs', 7, { team: w.team.id })).toBeNull();
    // Even with the name back on Ann's list for the old number: her team reads only its number.
    w.connect(w.team.id, [['acme/docs', 41]]);
    expect(await download(w, w.ann, w.team.id)).toEqual([]);
    expect(pullByNumber(w.ctx, 'github.com/acme/docs', 7, { team: w.team.id })).toBeNull();
    expect(pullByNumber(w.ctx, 'github.com/acme/docs', 7, { team: theirs.id })?.number).toBe(7);
    expect(logs.join('')).not.toContain('acme/docs');
  });

  it('the starting point ends when GitHub shows another repository under the listed name', async () => {
    const w = await world({ reading: true });
    w.connect(w.team.id, [['acme/docs', 41]]);
    // Under the name Ann showed, GitHub now lists the pull requests of repository 999.
    w.gh.state.pulls['acme/docs'] = [
      pullIn('acme/docs', 9, { created_at: iso(NOW - 40 * DAY) }, 999),
      pullIn('acme/docs', 5, {}, 999),
    ];
    w.gh.state.reviews['acme/docs#5'] = [listedReview('APPROVED', NOW)];
    await w.project(w.ann, 'docs', 'github.com/acme/docs');
    await startingPointsIdle(w.ctx);
    // The reading stopped at the list: no review was asked for, and nothing was kept.
    expect(w.gh.asked(/\/repos\//)).toEqual(['GET /repos/acme/docs/pulls?page=1']);
    expect(filed(w)).toEqual([]);
    expect(lists(w)).toEqual([]);
    expect(logs.join('')).toContain(
      'Reading a repository’s starting point from GitHub did not finish. That name now belongs to another repository on GitHub. A team owner can read the list again in Settings.',
    );
    // The stale row went, and with it what was begun for the number nobody counts now.
    expect(w.count('github_starts')).toBe(0);
    expect(teamStartingPoints(w.ctx, w.team.id)).toEqual([]);
  });

  it('across accounts: whoever takes a name another account gave up reads and changes nothing of the old one', async () => {
    const w = await world();
    const key = 'github.com/initech/api';
    // Victor's organisation `initech` has the App (installation 500). He showed `initech/api`:
    // GitHub's repository 4000.
    const { who: victor, team: his } = await newTeam(w, 'Victor', 'Initech');
    w.connect(his.id, [['initech/api', 4000]], '500', 'initech', victor.id);
    const hisProject = await w.project(victor, 'api', key, his.id);
    await w.deliver('pull_request', opened('initech/api', 4000, 12, 'victor/plan', 500));
    expect(await download(w, victor, his.id)).toEqual(['4000#12 victor/plan']);

    // The organisation renames itself. Eve registers the free name on GitHub, makes
    // `initech/api` there (GitHub's repository 7777) and installs the App: installation 600.
    // GitHub truthfully lists that installation, and that repository, for Eve.
    const { who: eve, team: hers } = await newTeam(w, 'Eve', 'Evening');
    w.connect(hers.id, [['initech/api', 7777]], '600', 'initech', eve.id);
    const herProject = await w.project(eve, 'api', key, hers.id);
    // Her team has the same name on its list and the same key in a project. It reads nothing.
    expect(await download(w, eve, hers.id)).toEqual([]);
    expect(teamPulls(w.ctx, hers.id)).toEqual([]);
    expect(pullFor(w.ctx, key, 'victor/plan', { team: hers.id })).toBeNull();
    expect(pullByNumber(w.ctx, key, 12, { team: hers.id })).toBeNull();
    expect(startingPointOf(w.ctx, key, { team: hers.id })).toBeNull();

    // Her own repository's event, for its own pull request 12, is filed under its own number.
    // The row Victor's team reads does not change.
    await w.deliver(
      'pull_request',
      opened('initech/api', 7777, 12, 'eve/planted', 600, { updated_at: iso(NOW) }),
    );
    expect(filed(w)).toEqual([
      { repo_id: '4000', repo: key, number: 12, branch: 'victor/plan' },
      { repo_id: '7777', repo: key, number: 12, branch: 'eve/planted' },
    ]);
    expect(await download(w, victor, his.id)).toEqual(['4000#12 victor/plan']);
    expect(await download(w, eve, hers.id)).toEqual(['7777#12 eve/planted']);
    expect(pullByNumber(w.ctx, key, 12, { team: his.id })).toMatchObject({
      repoId: '4000',
      branch: 'victor/plan',
      head: sha(12),
    });
    expect(pullFor(w.ctx, key, 'eve/planted', { team: his.id })).toBeNull();
    expect(pullFor(w.ctx, key, 'eve/planted', { team: hers.id })?.repoId).toBe('7777');
    // Each project is served by its own installation, for its own repository.
    expect(installationFor(w.ctx, hisProject)).toMatchObject({
      installation: '500',
      repoId: '4000',
    });
    expect(installationFor(w.ctx, herProject)).toMatchObject({
      installation: '600',
      repoId: '7777',
    });
    // The copy of her team for a server of its own holds her repository's rows only.
    const out = join(dir.path, 'exported');
    exportTeam(w.db, hers.slug, out);
    const copy = openDb(out);
    try {
      expect(
        copy.prepare('SELECT repo_id, number, branch FROM github_pulls ORDER BY number').all(),
      ).toEqual([{ repo_id: '7777', number: 12, branch: 'eve/planted' }]);
      expect(copy.prepare('SELECT repo, repo_id FROM team_github_repos').all()).toEqual([
        { repo: 'initech/api', repo_id: '7777' },
      ]);
    } finally {
      copy.close();
    }
    // When her project goes, only what was kept for her repository goes.
    await app(w.server.base, eve.cookie, 'DELETE', `projects/${herProject}`);
    expect(filed(w)).toEqual([{ repo_id: '4000', repo: key, number: 12, branch: 'victor/plan' }]);
  });

  it('a rename leaves a list row that serves nothing, until someone reads the list again', async () => {
    const w = await world();
    w.connect(w.team.id, [['acme/docs', 41]]);
    await w.project(w.ann, 'docs', 'github.com/acme/docs');
    await w.deliver('pull_request', opened('acme/docs', 41, 4, 'fix/typo'));
    // The account renames the repository. Its events now carry the new name, with the number
    // it always had. No list holds that name, so nothing new is kept; the row stays as it is.
    await w.deliver('pull_request', opened('acme/handbook', 41, 5, 'after/rename'));
    expect(filed(w).map((row) => row.number)).toEqual([4]);
    expect(lists(w)).toEqual([
      { team: w.team.id, installation: '77', repo: 'acme/docs', repo_id: '41' },
    ]);
    // What was kept before the rename is still the team's to read.
    expect(pullByNumber(w.ctx, 'github.com/acme/docs', 4, { team: w.team.id })?.number).toBe(4);

    // Another owner reads the list again: GitHub lists the same number under the new name.
    const bob = await signUp(w.server, 'Bob');
    joinTeam(w.db, w.team.id, bob.id, 'owner');
    w.connect(w.team.id, [['acme/handbook', 41]], '77', 'acme', bob.id);
    await w.project(w.ann, 'handbook', 'github.com/acme/handbook');
    // From then on its events count again, and what was kept follows the repository to its
    // new key: the rows are filed under the number, not the name.
    await w.deliver(
      'pull_request',
      opened('acme/handbook', 41, 6, 'after/refresh', 77, { updated_at: iso(NOW) }),
    );
    expect(filed(w)).toEqual([
      { repo_id: '41', repo: 'github.com/acme/handbook', number: 4, branch: 'fix/typo' },
      { repo_id: '41', repo: 'github.com/acme/handbook', number: 6, branch: 'after/refresh' },
    ]);
    expect(teamPulls(w.ctx, w.team.id).map((one) => [one.repo, one.number])).toEqual([
      ['github.com/acme/handbook', 6],
      ['github.com/acme/handbook', 4],
    ]);
    // Ann's row under the old name still holds the number, and serves nothing: no event
    // carries that name, and nothing is filed under the old key.
    expect(lists(w).map((row) => `${row.repo} ${row.repo_id}`)).toEqual([
      'acme/docs 41',
      'acme/handbook 41',
    ]);
    expect(pullByNumber(w.ctx, 'github.com/acme/docs', 4, { team: w.team.id })).toBeNull();
    // Ann reads the list again too: the old name goes, and nothing is lost.
    w.connect(w.team.id, [['acme/handbook', 41]]);
    expect(lists(w).map((row) => `${row.repo} ${row.repo_id}`)).toEqual(['acme/handbook 41']);
    expect(filed(w)).toHaveLength(2);
  });
});

// The review's fourth finding: on a team whose projects are by invite, a member who was never
// invited to a repository's project made a second one for it, under a key that differs by a
// port, and read its pull requests. The team's Settings also told him why a guess was not served.
describe('one project for a repository in a team, and no reasons for a member', () => {
  const ALREADY = 'This repository is already a team project. Ask one of its owners for an invite.';
  const make = (w: World, who: Person, remote: string, team?: string) =>
    v1<{ id: string; error?: { message: string } }>(w.server.base, who.token, 'POST', 'projects', {
      name: remote.split('/').at(-1)!.toLowerCase(),
      remote,
      ...(team ? { team } : {}),
    });

  it('a key that differs only by git’s port is the same repository: create, move, key change, merge', async () => {
    const w = await world();
    // Projects in this team are by invite: a member sees only the ones they were invited to.
    w.db.prepare('UPDATE teams SET open = 0 WHERE id = ?').run(w.team.id);
    const carl = await signUp(w.server, 'Carl');
    joinTeam(w.db, w.team.id, carl.id, 'member');
    w.connect(w.team.id, ['acme/payroll', 'acme/api']);
    const payroll = await w.project(w.ann, 'payroll', 'github.com/acme/payroll');
    await w.deliver(
      'pull_request',
      pullEvent('opened', pullIn('acme/payroll', 9), { repository: repository('acme/payroll') }),
    );
    expect(teamPulls(w.ctx, w.team.id, { user: w.ann.id }).map((one) => one.number)).toEqual([9]);

    // Create. Carl was not invited to that project. He asks for the same repository, as it is
    // and under keys that differ by a port or by case. Each is the project that exists.
    for (const remote of [
      'github.com/acme/payroll',
      'github.com:22/acme/payroll',
      'GitHub.com:443/Acme/Payroll',
    ])
      expect(await make(w, carl, remote, w.team.id), remote).toMatchObject({
        status: 409,
        body: { error: { message: ALREADY } },
      });
    // The other way around: the project's own key names a port.
    expect((await make(w, w.ann, 'github.com:22/acme/ported', w.team.id)).status).toBe(200);
    for (const remote of ['github.com/acme/ported', 'github.com:2222/acme/ported'])
      expect((await make(w, carl, remote, w.team.id)).status, remote).toBe(409);
    // He reads no pull request of it, in no way.
    expect(teamPulls(w.ctx, w.team.id, { user: carl.id })).toEqual([]);
    const out = await app<{ pulls: unknown[] }>(
      w.server.base,
      carl.cookie,
      'GET',
      `teams/${w.team.id}/export`,
    );
    expect(out.body.pulls).toEqual([]);
    // Someone who is in the project and asks under the other spelling gets that project.
    const again = await make(w, w.ann, 'github.com:22/acme/payroll', w.team.id);
    expect(again).toMatchObject({ status: 200, body: { id: payroll } });
    const keys = () =>
      w
        .all<{ remote: string }>(
          'SELECT remote FROM projects WHERE team = ? ORDER BY remote',
          w.team.id,
        )
        .map((row) => row.remote)
        .filter((remote) => remote.includes('acme/p'));
    expect(keys()).toEqual(['github.com/acme/payroll', 'github.com:22/acme/ported']);

    // Move. He makes it in his private workspace, where it is his alone, and moves it in.
    const own = await make(w, carl, 'github.com:22/acme/payroll');
    expect(own.status).toBe(200);
    const TAKEN = 'That team already has a project for this repository.';
    expect(
      await v1(w.server.base, carl.token, 'POST', `projects/${own.body.id}/move`, {
        team: w.team.id,
      }),
    ).toMatchObject({ status: 409, body: { error: { message: TAKEN } } });

    // Key change. A folder of his gets a git remote: not one his workspace has under a port.
    const folder = await make(w, carl, 'folder:bbbbbbbbbbbbbbbbbbbb');
    expect(
      await v1(w.server.base, carl.token, 'POST', `projects/${folder.body.id}/key`, {
        key: 'github.com/acme/payroll',
      }),
    ).toMatchObject({
      status: 409,
      body: {
        error: { message: 'Your private workspace already has a project for that address.' },
      },
    });
    expect(keys()).toEqual(['github.com/acme/payroll', 'github.com:22/acme/ported']);
    expect(teamPulls(w.ctx, w.team.id, { user: carl.id })).toEqual([]);

    // Merge. A project merged away keeps its own key and nothing more: its repository can be a
    // project again under the other spelling, and the merged key still answers as merged.
    mergeProject(w.db, own.body.id, folder.body.id, carl.id);
    expect(await make(w, carl, 'github.com:22/acme/payroll')).toMatchObject({
      status: 409,
      body: {
        error: {
          message: 'This project was merged into another one. Update MyPi, then try again.',
        },
      },
    });
    const plain = await make(w, carl, 'github.com/acme/payroll');
    expect(plain.status).toBe(200);
    expect(plain.body.id).not.toBe(own.body.id);
    // With both there, each key still answers as itself: the merged one as merged, the other
    // (and any further spelling of it) as the project that is there.
    expect((await make(w, carl, 'github.com:22/acme/payroll')).status).toBe(409);
    for (const remote of ['github.com/acme/payroll', 'github.com:2222/acme/payroll'])
      expect(await make(w, carl, remote), remote).toMatchObject({
        status: 200,
        body: { id: plain.body.id },
      });
    // That one is in his private workspace, which has no connection: still nothing of the
    // team's pull requests is his to read.
    expect(teamPulls(w.ctx, w.team.id, { user: carl.id })).toEqual([]);
  });

  it('tells an owner why a project is not served, and a member one thing whatever the reason', async () => {
    const w = await world();
    const carl = await signUp(w.server, 'Carl');
    joinTeam(w.db, w.team.id, carl.id, 'member');
    w.connect(w.team.id, ['acme/api', 'acme/tool']);
    await w.project(w.ann, 'nope', 'github.com/acme/nope');
    await w.project(w.ann, 'far', 'github.com/other/far');
    const see = async (who: Person) =>
      (
        await app<{
          projects: { name: string; installation: string | null; reason: string | null }[];
        }>(w.server.base, who.cookie, 'GET', `teams/${w.team.id}/github`)
      ).body.projects.map((p) => `${p.name}: ${p.installation ?? p.reason}`);
    // The owner reads which it is: not on the list, or on an account that is not connected.
    expect(await see(w.ann)).toEqual(['api: 77', 'far: not-connected', 'nope: not-covered']);
    // A member reads that it is served, or that it is not.
    expect(await see(carl)).toEqual(['api: 77', 'far: not-served', 'nope: not-served']);

    // The review's guesses. A member makes a project for a name that is on the list and for one
    // that is not. The listed one counts and is served: an owner showed the team can reach it,
    // and any member may then work on it. For the other he learns nothing about why.
    expect((await make(w, carl, 'github.com/acme/tool', w.team.id)).status).toBe(200);
    expect((await make(w, carl, 'github.com/acme/guess', w.team.id)).status).toBe(200);
    expect(await see(carl)).toEqual([
      'api: 77',
      'far: not-served',
      'guess: not-served',
      'nope: not-served',
      'tool: 77',
    ]);
    // Suspended on GitHub: the owner reads that; the member reads the same one thing.
    installationSuspended(w.ctx, '77', true);
    expect(await see(w.ann)).toEqual([
      'api: suspended',
      'far: not-connected',
      'guess: suspended',
      'nope: suspended',
      'tool: suspended',
    ]);
    expect(new Set((await see(carl)).map((line) => line.split(': ')[1]))).toEqual(
      new Set(['not-served']),
    );
    // No connection at all.
    disconnectInstallation(w.ctx, w.team.id, '77', w.ann.id);
    expect(new Set((await see(w.ann)).map((line) => line.split(': ')[1]))).toEqual(
      new Set(['not-connected']),
    );
    expect(new Set((await see(carl)).map((line) => line.split(': ')[1]))).toEqual(
      new Set(['not-served']),
    );
  });
});

describe('whether the repository is private', () => {
  it('is kept as GitHub said it: private, public, or not said, and a newer event changes it', async () => {
    const w = await world({ reading: true });
    w.connect();
    const t = NOW - DAY;
    // The starting point reads it from each listed pull request's own `base.repo`.
    const base = (value: unknown) => ({
      ...pull(1).base,
      repo: { ...repository(), private: value },
    });
    w.gh.state.pulls['acme/api'] = [
      pull(21, { base: base(true) }),
      pull(22, { base: base(false) }),
      pull(23, { base: base(undefined) }),
      pull(24, { base: { ref: 'main', repo: { id: 1 } } }),
      // One that does not say which repository it belongs to is not kept at all.
      pull(25, { base: { ref: 'main' } }),
      pull(26, { base: { ref: 'main', repo: { id: 'one', private: true } } }),
    ];
    expect(startingPoints(w.ctx, w.team.id)).toEqual(['github.com/acme/api']);
    await startingPointsIdle(w.ctx);
    expect(
      w
        .pulls()
        .filter((one) => Number(one.number) > 20)
        .map((one) => [one.number, one.private, one.before]),
    ).toEqual([
      [21, 1, 1],
      [22, 0, 1],
      [23, null, 1],
      [24, null, 1],
    ]);

    // An event says it in its own `repository` part.
    const said = (value: unknown) => ({ repository: { ...repository(), private: value } });
    const opened = (n: number, value: unknown, over: Record<string, unknown> = {}) =>
      w.deliver('pull_request', pullEvent('opened', pull(n, over), said(value)));
    await opened(1, true);
    await opened(2, false);
    await opened(3, undefined);
    // Only a real true or false counts.
    await opened(4, 'true');
    await opened(5, 1);
    await opened(6, null);
    expect(
      w
        .pulls()
        .filter((one) => Number(one.number) < 20)
        .map((one) => [one.number, one.private]),
    ).toEqual([
      [1, 1],
      [2, 0],
      [3, null],
      [4, null],
      [5, null],
      [6, null],
    ]);
    // The three lookups give it back as true, false or null.
    expect(pullByNumber(w.ctx, 'github.com/acme/api', 1, { team: w.team.id })?.private).toBe(true);
    expect(pullByNumber(w.ctx, 'github.com/acme/api', 2, { team: w.team.id })?.private).toBe(false);
    expect(pullByNumber(w.ctx, 'github.com/acme/api', 3, { team: w.team.id })?.private).toBeNull();
    expect(
      pullFor(w.ctx, 'github.com/acme/api', 'feature/parser', { team: w.team.id })?.private,
    ).toBeNull();
    expect(
      teamPulls(w.ctx, w.team.id)
        .map((one) => one.private)
        .reverse(),
    ).toEqual([true, false, null, null, null, null, true, false, null, null]);

    // The repository is made public: the next event of a pull request says so.
    const later = pull(1, { updated_at: iso(t + 60_000) });
    await w.deliver('pull_request', pullEvent('synchronize', later, said(false)));
    expect(seven(w, 1)).toMatchObject({ private: 0, updated: t + 60_000 });
    // An older event that still said "private" arrives late: the row does not move back.
    await w.deliver(
      'pull_request',
      pullEvent('edited', pull(1, { updated_at: iso(t + 30_000) }), said(true)),
    );
    expect(seven(w, 1)).toMatchObject({ private: 0, updated: t + 60_000 });
    // And private again, said by a review this time.
    await w.deliver(
      'pull_request_review',
      reviewEvent('approved', t + 90_000, pull(1, { updated_at: iso(t + 90_000) }), said(true)),
    );
    expect(seven(w, 1)).toMatchObject({ private: 1, approved: t + 90_000 });
    // A newer event that does not say leaves it as "not said": never a guess.
    await w.deliver(
      'pull_request',
      pullEvent('edited', pull(1, { updated_at: iso(t + 120_000) }), said(undefined)),
    );
    expect(seven(w, 1)).toMatchObject({ private: null });
  });
});

describe('when a handler fails', () => {
  it('still answers 200, leaves the tables whole, and tells the operator in plain words', async () => {
    const w = await world();
    w.connect();
    w.db.prepare('UPDATE users SET operator = 1 WHERE id = ?').run(w.ann.id);
    const seen: PullChange[] = [];
    unhook.push(onPull((_ctx, change) => void seen.push(change)));
    // The approval is the second thing a review event stores: the pull request's row is first.
    w.db.exec(
      `CREATE TRIGGER boom BEFORE UPDATE OF approved ON github_pulls
       BEGIN SELECT RAISE(ABORT, '${MARK} said the trigger'); END`,
    );
    const t = NOW - DAY;
    const review = reviewEvent('approved', t + 5000, pull(7));
    const failed = await w.deliver('pull_request_review', review, { id: 'd-fails' });
    expect(failed).toMatchObject({ status: 200, text: OK });
    // Nothing of it is kept: not the row it had already written, not the delivery's id.
    expect(w.pulls()).toEqual([]);
    expect(w.count('github_deliveries')).toBe(0);
    expect(seen).toEqual([]);
    const said = logs.join('');
    expect(said).toContain(
      'mypi server: A GitHub event (pull_request_review) could not be handled (ERR_SQLITE_ERROR). Nothing of it was kept. It can be sent again from the App’s settings on GitHub.',
    );
    // Not the payload, not the error's own words, not a stack.
    expect(said).not.toContain(MARK);
    expect(said).not.toContain('trigger');
    expect(said).not.toContain('    at ');
    // The operator's page says when, and which kind of event.
    const status = await app<{ events: { last: number; failed: number; failedEvent: string } }>(
      w.server.base,
      w.ann.cookie,
      'GET',
      'admin/github',
    );
    expect(status.body.events.failedEvent).toBe('pull_request_review');
    expect(status.body.events.failed).toBeGreaterThan(Date.now() - 60_000);
    expect(status.body.events.last).toBe(status.body.events.failed);
    expect(status.text).not.toContain(MARK);

    // Other events go on being handled.
    expect(await w.deliver('pull_request', pullEvent('opened', pull(8)))).toMatchObject({
      status: 200,
      text: OK,
    });
    expect(w.pulls().map((one) => one.number)).toEqual([8]);
    // Once the cause is gone, the same delivery sent again is taken.
    w.db.exec('DROP TRIGGER boom');
    expect(await w.deliver('pull_request_review', review, { id: 'd-fails' })).toMatchObject({
      status: 200,
      text: OK,
    });
    expect(seven(w)).toMatchObject({ number: 7, approved: t + 5000 });
    expect(w.all("SELECT id FROM github_deliveries WHERE id = 'd-fails'")).toHaveLength(1);
  });

  it('a failure of what follows an event is its own: the event is kept and answered', async () => {
    const w = await world();
    w.connect();
    const told: string[] = [];
    unhook.push(
      onPull(() => {
        told.push('throws');
        throw new Error(`${MARK} thrown by a handler`);
      }),
      onPull(async () => {
        told.push('rejects');
        await Promise.resolve();
        throw new Error(`${MARK} rejected by a handler`);
      }),
      onPull((ctx, change) => {
        // The row is stored by the time a handler is told.
        expect(pullByNumber(ctx, change.repo, change.number, { team: w.team.id })?.head).toBe(
          change.head,
        );
        // It is filed under GitHub's number for the repository, which the change carries.
        expect(change.repoId).toBe('1');
        told.push('fine');
      }),
    );
    const stop = onPull(() => void told.push('stopped'));
    stop();
    expect(await w.deliver('pull_request', pullEvent('opened', pull(7)))).toMatchObject({
      status: 200,
      text: OK,
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(told).toEqual(['throws', 'rejects', 'fine']);
    expect(w.pulls()).toHaveLength(1);
    const said = logs.join('');
    expect(said).toContain(
      'mypi server: Something that follows a pull request event failed. The event itself was kept.',
    );
    expect(said).not.toContain(MARK);
  });
});

describe('finding a pull request', () => {
  it('pullFor, pullByNumber and teamPulls give back what is kept, and only for what a team counts', async () => {
    const w = await world();
    w.connect();
    const t = NOW - DAY;
    const branch = (ref: string, n: number) => ({ ...pull(n).head, ref });
    const open = (n: number, ref: string, over: Record<string, unknown> = {}) =>
      w.deliver('pull_request', pullEvent('opened', pull(n, { head: branch(ref, n), ...over })));
    await open(5, 'feature/parser', {
      state: 'closed',
      closed_at: iso(t + 1000),
      updated_at: iso(t + 1000),
      created_at: iso(t - 9 * DAY),
    });
    await open(6, 'feature/parser');
    await open(7, 'fix/typo');
    await open(8, 'Feature/Parser');
    // Someone else's fork uses the same branch name, and is newer.
    await open(9, 'feature/parser', {
      head: { ...branch('feature/parser', 9), repo: repository(`${MARK}-fork/api`, 2) },
    });
    expect(pullByNumber(w.ctx, 'github.com/acme/api', 6, { team: w.team.id })).toEqual({
      repoId: '1',
      repo: 'github.com/acme/api',
      number: 6,
      opened: t,
      ready: t,
      approved: null,
      merged: null,
      closed: null,
      head: sha(6),
      branch: 'feature/parser',
      fork: false,
      draft: false,
      updated: t,
      before: false,
      private: true,
    });
    expect(pullByNumber(w.ctx, 'github.com/acme/api', 99, { team: w.team.id })).toBeNull();
    expect(pullByNumber(w.ctx, 'github.com/acme/tool', 6, { team: w.team.id })).toBeNull();
    // A project's key in any spelling the client may hold: capitals, or the port git uses.
    expect(pullByNumber(w.ctx, 'GitHub.com/Acme/API', 6, { team: w.team.id })?.number).toBe(6);
    expect(pullByNumber(w.ctx, 'github.com:22/acme/api', 6, { team: w.team.id })?.number).toBe(6);

    // The open one of that branch, not the closed one before it, and never the fork's.
    expect(
      pullFor(w.ctx, 'github.com/acme/api', 'feature/parser', { team: w.team.id })?.number,
    ).toBe(6);
    expect(
      pullFor(w.ctx, 'github.com:22/Acme/api', 'feature/parser', { team: w.team.id })?.number,
    ).toBe(6);
    // Branch names are told apart by their capitals.
    expect(
      pullFor(w.ctx, 'github.com/acme/api', 'Feature/Parser', { team: w.team.id })?.number,
    ).toBe(8);
    expect(pullFor(w.ctx, 'github.com/acme/api', 'fix/typo', { team: w.team.id })?.number).toBe(7);
    expect(pullFor(w.ctx, 'github.com/acme/api', 'no/such', { team: w.team.id })).toBeNull();
    expect(
      pullFor(w.ctx, 'github.com/acme/tool', 'feature/parser', { team: w.team.id }),
    ).toBeNull();
    // When none is open, the newest closed one.
    await w.deliver(
      'pull_request',
      pullEvent(
        'closed',
        pull(6, {
          head: branch('feature/parser', 6),
          state: 'closed',
          closed_at: iso(t + 2000),
          updated_at: iso(t + 2000),
        }),
      ),
    );
    expect(
      pullFor(w.ctx, 'github.com/acme/api', 'feature/parser', { team: w.team.id })?.number,
    ).toBe(6);

    // A team's pull requests: newest first, from a time on, and for one person's projects.
    expect(teamPulls(w.ctx, w.team.id).map((one) => one.number)).toEqual([9, 8, 7, 6, 5]);
    expect(teamPulls(w.ctx, w.team.id, { since: t }).map((one) => one.number)).toEqual([
      9, 8, 7, 6,
    ]);
    expect(teamPulls(w.ctx, w.team.id, { since: t + 1 })).toEqual([]);
    expect(teamPulls(w.ctx, w.team.id, { user: w.ann.id })).toHaveLength(5);
    const chen = await signUp(w.server, 'Chen');
    expect(teamPulls(w.ctx, w.team.id, { user: chen.id })).toEqual([]);
    expect(teamPulls(w.ctx, 'no-such-team')).toEqual([]);
    // A team that stops counting the repository gets nothing, though the rows are still there
    // for another team that does.
    const bob = await signUp(w.server, 'Bob');
    const theirs = (await app<Team>(w.server.base, bob.cookie, 'POST', 'teams', { name: 'Beta' }))
      .body;
    await w.project(bob, 'api', 'github.com/acme/api', theirs.id);
    // Asked for a team, the two lookups answer only while that team counts the repository. Bob's
    // team has the same key in a project, but nobody there showed they can reach it.
    const key = 'github.com/acme/api';
    expect(pullFor(w.ctx, key, 'fix/typo', { team: w.team.id })?.number).toBe(7);
    expect(pullByNumber(w.ctx, key, 7, { team: w.team.id })?.number).toBe(7);
    expect(pullFor(w.ctx, key, 'fix/typo', { team: theirs.id })).toBeNull();
    expect(pullByNumber(w.ctx, key, 7, { team: theirs.id })).toBeNull();
    expect(teamPulls(w.ctx, theirs.id)).toEqual([]);
    w.connect(theirs.id, ['acme/api'], '77', 'acme', bob.id);
    expect(pullFor(w.ctx, key, 'fix/typo', { team: theirs.id })?.number).toBe(7);
    disconnectInstallation(w.ctx, w.team.id, '77', w.ann.id);
    expect(w.pulls()).toHaveLength(5);
    expect(teamPulls(w.ctx, w.team.id)).toEqual([]);
    expect(pullFor(w.ctx, key, 'fix/typo', { team: w.team.id })).toBeNull();
    expect(pullByNumber(w.ctx, key, 7, { team: w.team.id })).toBeNull();
    // A lookup always names the team it is for: one without a team does not compile.
    // @ts-expect-error a lookup without a team
    expect(() => pullByNumber(w.ctx, key, 7)).toThrow();
    // @ts-expect-error a lookup without a team
    expect(() => pullFor(w.ctx, key, 'fix/typo')).toThrow();
    expect(teamPulls(w.ctx, theirs.id)).toHaveLength(5);
  });
});

/** Wait until something holds. */
async function until(ok: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error('waited too long');
    await new Promise((r) => setTimeout(r, 5));
  }
}
/** Hold every list of pull requests until `release()`. */
function hold(w: World) {
  let release!: () => void;
  w.gh.state.hold = new Promise<void>((resolve) => (release = resolve));
  return () => {
    w.gh.state.hold = null;
    release();
  };
}
const HOUR = 3_600_000;

describe('the starting point', () => {
  it('reads the 30 days before, a page at a time, and keeps only times, the commit and the branch', async () => {
    const w = await world({ reading: true });
    w.connect();
    const seen: PullChange[] = [];
    unhook.push(onPull((_ctx, change) => void seen.push(change)));
    // 150 pull requests, one every six hours: 120 opened in the last 30 days, 30 before.
    const opened = (n: number) => NOW - ((150 - n) * 6 + 1) * HOUR;
    const made = (n: number, over: Record<string, unknown> = {}) =>
      pull(n, { created_at: iso(opened(n)), updated_at: iso(opened(n) + HOUR), ...over });
    w.gh.state.pulls['acme/api'] = Array.from({ length: 150 }, (_, i) => made(i + 1));
    const set = (n: number, over: Record<string, unknown>) =>
      (w.gh.state.pulls['acme/api']![n - 1] = made(n, over));
    set(148, {
      state: 'closed',
      closed_at: iso(opened(148) + 2 * HOUR),
      merged_at: iso(opened(148) + 2 * HOUR),
    });
    set(147, { draft: true });
    set(145, { head: { ...pull(145).head, repo: repository(`${MARK}-fork/api`, 2) } });
    const t = opened(150);
    w.gh.state.reviews['acme/api#150'] = [
      listedReview('COMMENTED', t + 1000),
      listedReview('APPROVED', t + 2000),
      listedReview('APPROVED', t + 3000),
    ];
    w.gh.state.reviews['acme/api#149'] = [
      listedReview('CHANGES_REQUESTED', t),
      listedReview('DISMISSED', t),
      listedReview('PENDING', t),
    ];
    // The first approval of this one is on the second page of its reviews.
    w.gh.state.reviews['acme/api#146'] = Array.from({ length: 130 }, (_, i) =>
      listedReview(i === 120 ? 'APPROVED' : 'COMMENTED', opened(146) + i * 1000),
    );
    // One that is older than 30 days has an approval too: it is never asked for.
    w.gh.state.reviews['acme/api#30'] = [listedReview('APPROVED', opened(30))];

    expect(startingPointOf(w.ctx, 'github.com/acme/api', { team: w.team.id })).toBeNull();
    expect(startingPoints(w.ctx, w.team.id)).toEqual(['github.com/acme/api']);
    // It runs after the call that began it: nothing has been asked of GitHub yet.
    expect(w.gh.calls).toEqual([]);
    expect(startingPointOf(w.ctx, 'github.com/acme/api', { team: w.team.id })).toMatchObject({
      state: 'reading',
      finished: null,
      failed: null,
    });
    await startingPointsIdle(w.ctx);
    const done = startingPointOf(w.ctx, 'github.com/acme/api', { team: w.team.id })!;
    expect(done).toMatchObject({
      repo: 'github.com/acme/api',
      state: 'done',
      failed: null,
      pulls: 120,
    });
    expect(done.finished).toBeGreaterThanOrEqual(done.started);

    // Two pages, newest first; the second holds the first older one, so there is no third.
    expect(w.gh.asked(/\/pulls\?/)).toEqual([
      'GET /repos/acme/api/pulls?page=1',
      'GET /repos/acme/api/pulls?page=2',
    ]);
    const listed = new URL(w.gh.calls.find((call) => call.path.endsWith('/pulls'))!.url);
    expect(Object.fromEntries(listed.searchParams)).toEqual({
      state: 'all',
      sort: 'created',
      direction: 'desc',
      per_page: '100',
      page: '1',
    });
    // One call for each kept pull request's reviews, a second page for one. None for an older one.
    const reviews = w.gh.asked(/\/reviews\?/);
    expect(reviews).toHaveLength(121);
    expect(reviews).toContain('GET /repos/acme/api/pulls/146/reviews?page=2');
    expect(reviews).not.toContain('GET /repos/acme/api/pulls/30/reviews?page=1');
    expect(reviews.filter((line) => line.includes('/pulls/150/'))).toHaveLength(1);
    // Every call was one of the two, as the installation, with one token.
    expect(w.gh.state.tokens).toBe(1);
    expect(w.gh.calls).toHaveLength(1 + 2 + 121);
    expect(w.gh.calls.every((call) => call.url.startsWith(`${API}/`))).toBe(true);

    const rows = w.pulls();
    expect(rows.map((row) => row.number)).toEqual(Array.from({ length: 120 }, (_, i) => i + 31));
    expect(rows.every((row) => row.before === 1 && row.repo === 'github.com/acme/api')).toBe(true);
    expect(seven(w, 150)).toEqual({
      repo: 'github.com/acme/api',
      number: 150,
      opened: opened(150),
      ready: opened(150),
      approved: t + 2000,
      merged: null,
      closed: null,
      head: sha(150),
      branch: 'feature/parser',
      fork: 0,
      draft: 0,
      updated: opened(150) + HOUR,
      before: 1,
      private: 1,
    });
    expect(seven(w, 149)).toMatchObject({ approved: null });
    expect(seven(w, 148)).toMatchObject({
      merged: opened(148) + 2 * HOUR,
      closed: opened(148) + 2 * HOUR,
    });
    expect(seven(w, 147)).toMatchObject({ draft: 1, ready: null });
    expect(seven(w, 146)).toMatchObject({ approved: opened(146) + 120_000 });
    expect(seven(w, 145)).toMatchObject({ fork: 1 });
    // What was read is not an event: nothing is told about it.
    expect(seen).toEqual([]);
    // A second call finds it read, and asks GitHub nothing.
    expect(startingPoints(w.ctx, w.team.id)).toEqual([]);
    expect(startingPoints(w.ctx, w.team.id, { again: true })).toEqual([]);
    await startingPointsIdle(w.ctx);
    expect(w.gh.calls).toHaveLength(124);
    expect(teamStartingPoints(w.ctx, w.team.id)).toEqual([done]);
    expect(teamStartingPoints(w.ctx, w.team.id, { user: w.ann.id })).toEqual([done]);
    // Nothing GitHub listed beyond that is in the database or the log.
    expect(w.everything()).not.toContain(MARK);
    expect(logs.join('')).not.toContain(MARK);
  });

  it('keeps at most 300 pull requests for a repository', async () => {
    const w = await world({ reading: true });
    w.connect();
    w.gh.state.pulls['acme/api'] = Array.from({ length: 420 }, (_, i) =>
      pull(i + 1, { created_at: iso(NOW - (420 - i) * 60_000) }),
    );
    startingPoints(w.ctx, w.team.id);
    await startingPointsIdle(w.ctx);
    expect(startingPointOf(w.ctx, 'github.com/acme/api', { team: w.team.id })).toMatchObject({
      state: 'done',
      pulls: 300,
    });
    expect(w.gh.asked(/\/pulls\?/)).toEqual([
      'GET /repos/acme/api/pulls?page=1',
      'GET /repos/acme/api/pulls?page=2',
      'GET /repos/acme/api/pulls?page=3',
    ]);
    // The newest 300.
    expect(w.count('github_pulls')).toBe(300);
    expect(w.all('SELECT MIN(number) AS low, MAX(number) AS high FROM github_pulls')).toEqual([
      { low: 121, high: 420 },
    ]);
    expect(w.gh.asked(/\/reviews\?/)).toHaveLength(300);
  });

  it('never overwrites what an event said later, and an event never unmarks what was read', async () => {
    const w = await world({ reading: true });
    w.connect();
    const t = NOW - 2 * DAY;
    w.gh.state.pulls['acme/api'] = [
      pull(3, { created_at: iso(t), updated_at: iso(t) }),
      pull(7, { created_at: iso(t), updated_at: iso(t) }),
    ];
    w.gh.state.reviews['acme/api#7'] = [listedReview('APPROVED', t + 9000)];
    const release = hold(w);
    startingPoints(w.ctx, w.team.id);
    await until(() => w.gh.asked(/\/pulls\?/).length === 1);
    // While GitHub is still answering the list, a push to pull request 7 arrives as an event.
    const pushed = pull(7, {
      created_at: iso(t),
      updated_at: iso(t + HOUR),
      head: { ...pull(7).head, sha: sha(70) },
    });
    await w.deliver('pull_request', pullEvent('synchronize', pushed));
    await w.deliver('pull_request_review', reviewEvent('approved', t + 5000, pushed));
    release();
    await startingPointsIdle(w.ctx);
    // The list's older picture of 7 changed nothing. Its approval was later than the event's.
    expect(seven(w, 7)).toMatchObject({
      head: sha(70),
      updated: t + HOUR,
      before: 0,
      approved: t + 5000,
    });
    expect(seven(w, 3)).toMatchObject({ head: sha(3), before: 1 });
    // A later event for one that was read: the row moves on, and stays marked as read.
    await w.deliver(
      'pull_request',
      pullEvent(
        'synchronize',
        pull(3, {
          created_at: iso(t),
          updated_at: iso(t + HOUR),
          head: { ...pull(3).head, sha: sha(30) },
        }),
      ),
    );
    expect(seven(w, 3)).toMatchObject({ head: sha(30), before: 1 });
  });

  it('waits when GitHub refuses or asks to slow down, and gives up with a reason that is kept', async () => {
    const w = await world({ reading: true });
    w.connect();
    w.db.prepare('UPDATE users SET operator = 1 WHERE id = ?').run(w.ann.id);
    w.gh.state.pulls['acme/api'] = [pull(3), pull(4)];
    const limits = startLimits(w.ctx);
    expect(limits).toMatchObject({
      days: 30,
      most: 300,
      atOnce: 2,
      pauses: 4,
      hourly: 1000,
      hourMs: HOUR,
      againMs: DAY,
    });
    // Refused twice on the list and once on a review: it waits each time and goes on.
    w.gh.state.script.push(
      { match: /\/pulls$/, status: 403 },
      { match: /\/pulls$/, status: 429 },
      { match: /\/reviews$/, status: 403 },
    );
    startingPoints(w.ctx, w.team.id);
    await startingPointsIdle(w.ctx);
    expect(startingPointOf(w.ctx, 'github.com/acme/api', { team: w.team.id })).toMatchObject({
      state: 'done',
      pulls: 2,
    });
    expect(w.gh.asked(/\/pulls\?/)).toHaveLength(3);
    expect(w.gh.asked(/\/reviews\?/)).toHaveLength(3);

    // Refused more often than it waits: it gives up, and says why in the server's own words.
    w.db.exec('DELETE FROM github_pulls; DELETE FROM github_starts');
    for (let i = 0; i < 5; i++) w.gh.state.script.push({ match: /\/pulls$/, status: 403 });
    const before = w.gh.calls.length;
    // Within 24 hours of the last start nothing is read again, whoever asks.
    expect(startingPoints(w.ctx, w.team.id)).toEqual([]);
    expect(startingPointAgain(w.ctx, w.team.id, 'github.com/acme/api')).toBe(false);
    aDayLater(w);
    startingPoints(w.ctx, w.team.id);
    await startingPointsIdle(w.ctx);
    expect(w.gh.calls.length - before).toBe(5);
    const reason = 'GitHub kept refusing, or asking to slow down. Try again later.';
    expect(startingPointOf(w.ctx, 'github.com/acme/api', { team: w.team.id })).toMatchObject({
      state: 'failed',
      failed: reason,
      finished: null,
    });
    expect(w.pulls()).toEqual([]);
    // The operator sees it in the log, without the repository's name, and on their page.
    const said = logs.join('');
    expect(said).toContain(
      `mypi server: Reading a repository’s starting point from GitHub did not finish. ${reason}`,
    );
    expect(said).not.toContain('acme/api');
    expect(said).not.toContain(MARK);
    const status = await app<{ starts: unknown }>(
      w.server.base,
      w.ann.cookie,
      'GET',
      'admin/github',
    );
    expect(status.body.starts).toEqual({ done: 0, reading: 0, failed: 1, reason });
    // The team's page gets it too.
    expect(teamStartingPoints(w.ctx, w.team.id)).toMatchObject([
      { state: 'failed', failed: reason },
    ]);
    // A failed reading is not begun again by itself. Asked for, it is: a day after it began.
    expect(startingPoints(w.ctx, w.team.id)).toEqual([]);
    expect(startingPoints(w.ctx, w.team.id, { again: true })).toEqual([]);
    expect(startingPointAgain(w.ctx, w.team.id, 'github.com/Acme/API')).toBe(false);
    aDayLater(w);
    expect(startingPoints(w.ctx, w.team.id)).toEqual([]);

    // A second try works.
    expect(startingPointAgain(w.ctx, w.team.id, 'github.com/Acme/API')).toBe(true);
    await startingPointsIdle(w.ctx);
    expect(startingPointOf(w.ctx, 'github.com/acme/api', { team: w.team.id })).toMatchObject({
      state: 'done',
      failed: null,
      pulls: 2,
    });
    expect(w.pulls().map((one) => one.number)).toEqual([3, 4]);
    expect(
      (await app<{ starts: unknown }>(w.server.base, w.ann.cookie, 'GET', 'admin/github')).body
        .starts,
    ).toEqual({
      done: 1,
      reading: 0,
      failed: 0,
      reason: null,
    });

    // Other failures give up at once, each with words this server wrote.
    for (const [script, words] of [
      [{ match: /\/reviews$/, status: 500 }, 'GitHub had a problem (500). Try again in a moment.'],
      [
        { match: /\/pulls$/, status: 401 },
        'GitHub did not accept the App’s key or the token (401).',
      ],
    ] as const) {
      w.gh.state.script.push(script, script);
      aDayLater(w);
      expect(startingPointAgain(w.ctx, w.team.id, 'github.com/acme/api')).toBe(true);
      await startingPointsIdle(w.ctx);
      expect(startingPointOf(w.ctx, 'github.com/acme/api', { team: w.team.id })).toMatchObject({
        state: 'failed',
        failed: words,
      });
      w.gh.state.script.length = 0;
    }
    // What an earlier reading kept is still there after a later one failed.
    expect(w.pulls().map((one) => one.number)).toEqual([3, 4]);
    // It cannot be tried for a repository the team does not count, or by another team.
    expect(startingPointAgain(w.ctx, w.team.id, 'github.com/acme/tool')).toBe(false);
    expect(startingPointAgain(w.ctx, w.team.id, 'gitlab.com/acme/site')).toBe(false);
    expect(startingPointAgain(w.ctx, 'no-such-team', 'github.com/acme/api')).toBe(false);
    expect(logs.join('')).not.toContain(MARK);
  });

  it('never runs twice at once for a repository, and reads one repository at a time for an installation', async () => {
    const w = await world({ reading: true });
    const names = ['api', 'one', 'two', 'three', 'four'];
    for (const name of names.slice(1)) await w.project(w.ann, name, `github.com/acme/${name}`);
    for (const name of names) w.gh.state.pulls[`acme/${name}`] = [pullIn(`acme/${name}`, 3)];
    w.connect(
      w.team.id,
      names.map((name) => `acme/${name}`),
    );
    const release = hold(w);
    expect(startingPoints(w.ctx, w.team.id).sort()).toEqual(
      names.map((name) => `github.com/acme/${name}`).sort(),
    );
    await until(() => w.gh.asked(/\/pulls\?/).length === 1);
    // Asked again while it runs or waits: nothing begins.
    expect(startingPoints(w.ctx, w.team.id)).toEqual([]);
    expect(startingPoints(w.ctx, w.team.id, { again: true })).toEqual([]);
    for (const name of names)
      expect(startingPointAgain(w.ctx, w.team.id, `github.com/acme/${name}`), name).toBe(false);
    await w.deliver('pull_request', pullEvent('opened', pull(9)));
    await new Promise((r) => setTimeout(r, 50));
    // One repository is being read; the other four wait their turn.
    expect(w.gh.asked(/\/pulls\?/)).toHaveLength(1);
    expect(w.all('SELECT COUNT(*) AS n FROM github_starts WHERE finished IS NULL')).toEqual([
      { n: 5 },
    ]);
    release();
    await startingPointsIdle(w.ctx);
    // Each was listed once.
    expect(w.gh.asked(/\/pulls\?/).sort()).toEqual(
      names.map((name) => `GET /repos/acme/${name}/pulls?page=1`).sort(),
    );
    expect(w.all('SELECT COUNT(*) AS n FROM github_starts WHERE finished IS NOT NULL')).toEqual([
      { n: 5 },
    ]);
    expect(teamStartingPoints(w.ctx, w.team.id).map((one) => one.state)).toEqual(
      names.map(() => 'done'),
    );
  });

  it('stops with the server, and a reading that was stopped begins again at the next start', async () => {
    const w = await world({ reading: true });
    w.connect();
    w.gh.state.pulls['acme/api'] = [pull(3), pull(4)];
    const release = hold(w);
    startingPoints(w.ctx, w.team.id);
    await until(() => w.gh.asked(/\/pulls\?/).length === 1);
    await w.server.close();
    release();
    await new Promise((r) => setTimeout(r, 30));
    // Nothing more was asked after the stop, and nothing failed loudly.
    expect(w.gh.asked(/\/reviews\?/)).toEqual([]);
    expect(logs.join('')).not.toContain('did not finish');

    const gh = standIn();
    gh.state.pulls['acme/api'] = [pull(3), pull(4)];
    const again = await cloudServer(dir.path, { fetch: gh.fetch, githubEnv: appEnv() });
    servers.push(again);
    Object.assign(startLimits(again.ctx), { gapMs: 0, pauseMs: 2 });
    await startingPointsIdle(again.ctx);
    expect(startingPointOf(again.ctx, 'github.com/acme/api', { team: w.team.id })).toMatchObject({
      state: 'done',
      pulls: 2,
    });
    expect(gh.asked(/\/pulls\?/)).toEqual(['GET /repos/acme/api/pulls?page=1']);
  });
});

// The review's second finding: nothing counted the calls the server makes to GitHub by itself.
// One member could make it call again and again as an installation that other teams post through.
describe('the calls the server makes by itself are held to a budget', () => {
  const listed = (w: World, name: string) =>
    w.gh.calls.find((call) => call.path.endsWith(`/repos/${name}/pulls`))!.at;

  it('reads a repository once in 24 hours, also when its project is deleted and made again', async () => {
    const w = await world({ reading: true });
    w.connect();
    w.gh.state.pulls['acme/api'] = [pull(3), pull(4)];
    // The review's loop: a member deletes the project and makes it again, over and over.
    let id = w.projects.api;
    for (let round = 0; round < 6; round++) {
      const gone = await app(w.server.base, w.ann.cookie, 'DELETE', `projects/${id}`);
      expect(gone.status).toBe(200);
      id = await w.project(w.ann, 'api', 'github.com/acme/api');
      await startingPointsIdle(w.ctx);
    }
    // One reading began, the first time. The others asked GitHub for nothing.
    expect(w.gh.asked(/\/repos\//).sort()).toEqual([
      'GET /repos/acme/api/pulls/3/reviews?page=1',
      'GET /repos/acme/api/pulls/4/reviews?page=1',
      'GET /repos/acme/api/pulls?page=1',
    ]);
    // What outlives the repository's rows: GitHub's number for it, and a time. No name.
    expect(w.count('github_starts')).toBe(0);
    expect(w.pulls()).toEqual([]);
    expect(w.all('SELECT * FROM github_readings')).toEqual([
      { repo_id: '1', started: expect.any(Number) as number },
    ]);
    // No other way in begins one either: an event, the owner's button, a list read again.
    await w.deliver('pull_request', pullEvent('opened', pull(7)));
    expect(startingPointAgain(w.ctx, w.team.id, 'github.com/acme/api')).toBe(false);
    expect(startingPoints(w.ctx, w.team.id, { again: true })).toEqual([]);
    w.connect();
    await startingPointsIdle(w.ctx);
    expect(w.gh.asked(/\/pulls\?/)).toHaveLength(1);
    // The event itself was kept: only the reading of the past waits.
    expect(w.pulls().map((one) => one.number)).toEqual([7]);
    expect(startingPointOf(w.ctx, 'github.com/acme/api', { team: w.team.id })).toBeNull();

    // A day after that start, the next event for the repository begins its reading.
    aDayLater(w);
    await w.deliver('pull_request', pullEvent('edited', pull(7, { updated_at: iso(NOW) })));
    await startingPointsIdle(w.ctx);
    expect(w.gh.asked(/\/pulls\?/)).toHaveLength(2);
    expect(startingPointOf(w.ctx, 'github.com/acme/api', { team: w.team.id })).toMatchObject({
      state: 'done',
      pulls: 2,
    });
    // The time of that start is kept for 24 hours after the rows went, and then goes too.
    await app(w.server.base, w.ann.cookie, 'DELETE', `projects/${id}`);
    expect(w.count('github_starts')).toBe(0);
    expect(w.count('github_readings')).toBe(1);
    aDayLater(w);
    await w.deliver('ping', { zen: 'Keep it logically awesome.' });
    expect(w.count('github_readings')).toBe(0);
  });

  it('gives an installation’s readings 1,000 calls an hour: once spent they wait, they do not fail', async () => {
    const w = await world({ reading: true });
    w.connect();
    const limits = startLimits(w.ctx);
    expect(limits).toMatchObject({ hourly: 1000, hourMs: HOUR });
    // Here: four calls to an "hour" of a second. One list and six reviews make seven calls.
    Object.assign(limits, { hourly: 4, hourMs: 1000 });
    w.gh.state.pulls['acme/api'] = [3, 4, 5, 6, 7, 8].map((n) => pull(n));
    const reading = () =>
      w.gh.calls.filter((call) => /\/repos\//.test(call.path) && call.url.includes('=100'));
    startingPoints(w.ctx, w.team.id);
    await until(() => reading().length === 4);
    await new Promise((r) => setTimeout(r, 120));
    // The hour's calls are spent. The reading waits: it has not failed, and asks nothing more.
    expect(reading()).toHaveLength(4);
    expect(startingPointOf(w.ctx, 'github.com/acme/api', { team: w.team.id })).toMatchObject({
      state: 'reading',
      failed: null,
    });
    // A call made to post a card is no reading's call. It goes straight through meanwhile.
    const asked = Date.now();
    await githubFor(w.ctx, '77', 'pullReviews', {
      params: { owner: 'acme', repo: 'api', number: 3 },
      query: { per_page: 1, page: 1 },
    });
    expect(Date.now() - asked).toBeLessThan(700);
    expect(reading()).toHaveLength(4);
    await startingPointsIdle(w.ctx);
    expect(startingPointOf(w.ctx, 'github.com/acme/api', { team: w.team.id })).toMatchObject({
      state: 'done',
      failed: null,
      pulls: 6,
    });
    // Seven calls, and never more than four of them within one hour.
    const times = reading().map((call) => call.at);
    expect(times).toHaveLength(7);
    for (let i = 0; i + 4 < times.length; i++)
      expect(times[i + 4]! - times[i]!, `call ${i + 4}`).toBeGreaterThanOrEqual(400 - 40);
    expect(logs.join('')).not.toContain('did not finish');
  });

  it('installations take turns, and a pause belongs to the installation GitHub refused', async () => {
    const w = await world({ reading: true });
    // One call at a time over the whole server shows the turns plainly. Each answer takes a
    // moment, as over a network.
    Object.assign(startLimits(w.ctx), { atOnce: 1, pauseMs: 300, pauses: 0 });
    w.gh.state.latency = 1;
    // Ann's team has much to read through installation 77 of `acme`.
    const names = ['api', 'one', 'two', 'three'];
    for (const name of [...names, 'four', 'five'])
      w.gh.state.pulls[`acme/${name}`] = [pullIn(`acme/${name}`, 3)];
    for (const name of names.slice(1)) await w.project(w.ann, name, `github.com/acme/${name}`);
    w.connect(
      w.team.id,
      [...names, 'four', 'five'].map((name) => `acme/${name}`),
    );
    // Bob's team reads one repository through installation 88 of `beta`.
    const bob = await signUp(w.server, 'Bob');
    const theirs = (await app<Team>(w.server.base, bob.cookie, 'POST', 'teams', { name: 'Beta' }))
      .body;
    for (const name of ['engine', 'motor'])
      w.gh.state.pulls[`beta/${name}`] = [pullIn(`beta/${name}`, 5)];
    await w.project(bob, 'engine', 'github.com/beta/engine', theirs.id);
    w.connect(theirs.id, ['beta/engine', 'beta/motor'], '88', 'beta', bob.id);
    expect(startingPoints(w.ctx, w.team.id)).toHaveLength(4);
    expect(startingPoints(w.ctx, theirs.id)).toEqual(['github.com/beta/engine']);
    await startingPointsIdle(w.ctx);
    // Installation 88 was not held behind the four of installation 77: it had the second call.
    const order = w.gh.asked(/\/repos\//);
    expect(order).toHaveLength(10);
    expect(order[0]).toMatch(/^GET \/repos\/acme\/\w+\/pulls\?page=1$/);
    expect(order[1]).toBe('GET /repos/beta/engine/pulls?page=1');
    expect(w.count('github_starts')).toBe(5);
    expect(w.all('SELECT 1 FROM github_starts WHERE finished IS NULL')).toEqual([]);

    // GitHub refuses installation 77. The reading it refused gives up (here at the first
    // refusal), and the installation pauses. Its next reading waits that pause out. The other
    // installation's reading does not wait at all.
    w.gh.state.script.push({ match: /^\/repos\/acme\/four\/pulls$/, status: 403 });
    await w.project(w.ann, 'four', 'github.com/acme/four');
    await until(() => w.all('SELECT 1 FROM github_starts WHERE failed IS NOT NULL').length === 1);
    await w.project(w.ann, 'five', 'github.com/acme/five');
    await w.project(bob, 'motor', 'github.com/beta/motor', theirs.id);
    await startingPointsIdle(w.ctx);
    const refused = listed(w, 'acme/four');
    expect(listed(w, 'acme/five') - refused).toBeGreaterThanOrEqual(300 - 30);
    expect(listed(w, 'beta/motor') - refused).toBeLessThan(200);
    expect(startingPointOf(w.ctx, 'github.com/acme/four', { team: w.team.id })).toMatchObject({
      state: 'failed',
      failed: 'GitHub kept refusing, or asking to slow down. Try again later.',
    });
    expect(startingPointOf(w.ctx, 'github.com/acme/five', { team: w.team.id })).toMatchObject({
      state: 'done',
      pulls: 1,
    });
    expect(startingPointOf(w.ctx, 'github.com/beta/motor', { team: theirs.id })).toMatchObject({
      state: 'done',
      pulls: 1,
    });
  });
});

describe('where a starting point begins', () => {
  /** "Connect GitHub" or "Refresh repositories", all the way: the button, GitHub, and back. */
  async function press(w: World, who: Person, installation?: string) {
    w.ctx.hits.clear();
    const begun = await fetch(`${w.server.base}/app/api/teams/${w.team.id}/github/connect`, {
      method: 'POST',
      headers: {
        cookie: who.cookie,
        origin: w.server.base,
        'x-mypi-csrf': '1',
        'content-type': 'application/json',
      },
      body: JSON.stringify(installation ? { installation } : {}),
    });
    const { url } = (await begun.json()) as { url: string };
    const flow = begun.headers
      .getSetCookie()
      .find((c) => c.startsWith('mypi_flow='))!
      .split(';')[0]!;
    w.gh.state.person.code = randomBytes(10).toString('hex');
    const back = new URLSearchParams({
      code: w.gh.state.person.code,
      state: new URL(url).searchParams.get('state')!,
    });
    const came = await fetch(`${w.server.base}/github/connected?${back.toString()}`, {
      redirect: 'manual',
      headers: { cookie: `${who.cookie}; ${flow}` },
    });
    return { status: came.status, text: await came.text() };
  }

  it('when a team connects GitHub, after the answer; and when a refresh newly covers a repository', async () => {
    const gh = standIn();
    const server = await cloudServer(dir.path, { fetch: gh.fetch, githubEnv: appEnv() });
    servers.push(server);
    Object.assign(startLimits(server.ctx), { gapMs: 0, pauseMs: 2 });
    const ann = await signUp(server, 'Ann');
    const team = (await app<Team>(server.base, ann.cookie, 'POST', 'teams', { name: 'Acme' })).body;
    const project = async (name: string, remote: string) =>
      (
        await v1<{ id: string }>(server.base, ann.token, 'POST', 'projects', {
          name,
          remote,
          team: team.id,
        })
      ).body.id;
    await project('api', 'github.com/acme/api');
    await project('later', 'github.com/acme/later');
    await project('site', 'gitlab.com/acme/site');
    const w = { gh, server, ctx: server.ctx, team } as unknown as World;
    gh.state.pulls['acme/api'] = [pull(3)];
    gh.state.pulls['acme/later'] = [pullIn('acme/later', 5)];
    gh.state.pulls['acme/tool'] = [pullIn('acme/tool', 9)];
    const release = hold(w);
    const connected = await press(w, ann);
    expect(connected.status).toBe(200);
    expect(connected.text).toContain('GitHub is connected: acme.');
    // The answer came first: the reading had not got its list yet.
    expect(startingPointOf(server.ctx, 'github.com/acme/api', { team: team.id })).toMatchObject({
      state: 'reading',
    });
    release();
    await startingPointsIdle(server.ctx);
    // Only the repository that counts was read: on the list, and a project's key. `acme/tool`
    // is on the list with no project; `acme/later` is a project not on the list.
    expect(gh.asked(/\/pulls\?/)).toEqual(['GET /repos/acme/api/pulls?page=1']);
    const starts = () =>
      server.ctx.db.prepare('SELECT repo, pulls FROM github_starts ORDER BY repo').all();
    expect(starts()).toEqual([{ repo: 'github.com/acme/api', pulls: 1 }]);

    // "Refresh repositories" when the person can now reach one more: that one is read, once.
    gh.state.person.repos = ['acme/api', 'acme/tool', 'acme/later'];
    const refreshed = await press(w, ann, '77');
    expect(refreshed.status).toBe(200);
    await startingPointsIdle(server.ctx);
    expect(gh.asked(/\/pulls\?/)).toEqual([
      'GET /repos/acme/api/pulls?page=1',
      'GET /repos/acme/later/pulls?page=1',
    ]);
    expect(starts()).toEqual([
      { repo: 'github.com/acme/api', pulls: 1 },
      { repo: 'github.com/acme/later', pulls: 1 },
    ]);
    // A refresh also tries a reading that failed again, once a day has passed since it began.
    server.ctx.db
      .prepare("UPDATE github_starts SET failed = 'Some reason.', finished = NULL WHERE repo = ?")
      .run('github.com/acme/later');
    await press(w, ann, '77');
    await startingPointsIdle(server.ctx);
    expect(gh.asked(/later\/pulls\?/)).toHaveLength(1);
    aDayLater({ db: server.ctx.db });
    await press(w, ann, '77');
    await startingPointsIdle(server.ctx);
    expect(startingPointOf(server.ctx, 'github.com/acme/later', { team: team.id })).toMatchObject({
      state: 'done',
    });
    expect(gh.asked(/later\/pulls\?/)).toHaveLength(2);
    expect(gh.asked(/api\/pulls\?/)).toHaveLength(1);
  });

  it('when a project with a GitHub key joins a connected team, and at the first event otherwise', async () => {
    const w = await world({ reading: true });
    w.connect(w.team.id, ['acme/api', 'acme/tool', 'acme/docs']);
    for (const name of ['api', 'tool', 'docs'])
      w.gh.state.pulls[`acme/${name}`] = [pullIn(`acme/${name}`, 3)];
    // The team was connected by hand above, so nothing was read for `api` yet. A new project
    // for a repository on the list is read as it is made.
    expect(w.count('github_starts')).toBe(0);
    await w.project(w.ann, 'tool', 'github.com/acme/tool');
    await startingPointsIdle(w.ctx);
    expect(w.gh.asked(/\/pulls\?/)).toEqual(['GET /repos/acme/tool/pulls?page=1']);
    expect(startingPointOf(w.ctx, 'github.com/acme/tool', { team: w.team.id })).toMatchObject({
      state: 'done',
      pulls: 1,
    });
    // One that is not on the list, or not on GitHub, is not.
    await w.project(w.ann, 'nope', 'github.com/acme/nope');
    await w.project(w.ann, 'lab', 'gitlab.com/acme/tool');
    await startingPointsIdle(w.ctx);
    expect(w.count('github_starts')).toBe(1);

    // A project moves from a private workspace into the team (a computer's way).
    const made = await v1<{ id: string }>(w.server.base, w.ann.token, 'POST', 'projects', {
      name: 'docs',
      remote: 'github.com/acme/docs',
    });
    await startingPointsIdle(w.ctx);
    expect(w.count('github_starts')).toBe(1);
    const moved = await v1(w.server.base, w.ann.token, 'POST', `projects/${made.body.id}/move`, {
      team: w.team.id,
    });
    expect(moved.status).toBe(200);
    await startingPointsIdle(w.ctx);
    expect(startingPointOf(w.ctx, 'github.com/acme/docs', { team: w.team.id })).toMatchObject({
      state: 'done',
      pulls: 1,
    });

    // `api` counted all along without a starting point: its first event begins the reading.
    expect(startingPointOf(w.ctx, 'github.com/acme/api', { team: w.team.id })).toBeNull();
    await w.deliver('pull_request', pullEvent('opened', pull(7)));
    await startingPointsIdle(w.ctx);
    expect(startingPointOf(w.ctx, 'github.com/acme/api', { team: w.team.id })).toMatchObject({
      state: 'done',
      pulls: 1,
    });
    expect(
      w
        .pulls()
        .filter((one) => one.repo === 'github.com/acme/api')
        .map((one) => [one.number, one.before]),
    ).toEqual([
      [3, 1],
      [7, 0],
    ]);
    // An event for a repository that does not count begins nothing.
    await w.deliver(
      'pull_request',
      pullEvent('opened', pull(7), { repository: repository('acme/nope') }),
    );
    await startingPointsIdle(w.ctx);
    expect(w.count('github_starts')).toBe(3);
  });
});

describe('what is stored, and where it goes', () => {
  it('holds no title, description, review text, label or person, anywhere', async () => {
    const w = await world({ reading: true });
    w.connect();
    w.db.prepare('UPDATE users SET operator = 1 WHERE id = ?').run(w.ann.id);
    // Everything GitHub sends about a pull request, in a list and in events, carries the marker
    // wherever a title, a text, a label or a person's name is.
    w.gh.state.pulls['acme/api'] = [pull(3), pull(4, { state: 'closed', closed_at: iso(NOW) })];
    w.gh.state.reviews['acme/api#3'] = [listedReview('APPROVED', NOW)];
    startingPoints(w.ctx, w.team.id);
    await startingPointsIdle(w.ctx);
    const pr = pull(7);
    await w.deliver('pull_request', pullEvent('opened', pr));
    await w.deliver(
      'pull_request',
      pullEvent('edited', pull(7, { updated_at: iso(NOW) }), {
        changes: { title: { from: `${MARK} old title` } },
      }),
    );
    await w.deliver('pull_request', pullEvent('labeled', pr, { label: { name: `${MARK}-label` } }));
    await w.deliver('pull_request_review', reviewEvent('approved', NOW, pr));
    await w.deliver('pull_request_review', reviewEvent('commented', NOW, pr));
    await w.deliver(
      'installation',
      installationEvent('new_permissions_accepted', 77, 'acme', {
        requester: someone('requester'),
      }),
    );
    await w.deliver('installation_repositories', {
      action: 'added',
      installation: installationEvent('created').installation,
      repositories_added: [repository('acme/new')],
      repositories_removed: [],
      requester: someone('requester'),
      sender: someone('sender'),
    });
    await w.deliver('issue_comment', {
      comment: { body: `${MARK} comment` },
      installation: { id: 77 },
    });
    await w.deliver('pull_request', pullEvent('opened', pull(8)), { signature: 'sha256=00' });
    await w.deliver('pull_request', `{"broken": "${MARK}`);
    expect(w.pulls().map((one) => one.number)).toEqual([3, 4, 7]);

    // The tables hold exactly these columns: there is nowhere for a text or a person to go.
    const columns = (table: string) =>
      w.all<{ name: string }>(`PRAGMA table_info(${table})`).map((column) => column.name);
    expect(columns('github_pulls')).toEqual([
      'repo_id',
      'number',
      'repo',
      'opened',
      'ready',
      'approved',
      'merged',
      'closed',
      'head',
      'branch',
      'fork',
      'draft',
      'updated',
      'before',
      'private',
    ]);
    expect(columns('github_deliveries')).toEqual(['id', 'at']);
    expect(columns('github_starts')).toEqual([
      'repo_id',
      'repo',
      'started',
      'finished',
      'failed',
      'pulls',
    ]);
    // Every table of the database, the log, and every answer that shows any of it.
    expect(w.everything()).not.toContain(MARK);
    expect(logs.join('')).not.toContain(MARK);
    const download = await app<{ pulls: unknown[]; startingPoints: unknown[] }>(
      w.server.base,
      w.ann.cookie,
      'GET',
      `teams/${w.team.id}/export`,
    );
    expect(download.status).toBe(200);
    expect(download.body.pulls).toHaveLength(3);
    expect(download.body.startingPoints).toMatchObject([
      { repo: 'github.com/acme/api', state: 'done' },
    ]);
    expect(download.text).not.toContain(MARK);
    const status = await app(w.server.base, w.ann.cookie, 'GET', 'admin/github');
    expect(status.text).not.toContain(MARK);
    // The database's own files, as bytes.
    w.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const folder = join(dir.path, 'server');
    for (const name of readdirSync(folder).filter((file) => file.startsWith('server.sqlite')))
      expect(readFileSync(join(folder, name)).includes(MARK), name).toBe(false);
    // The meta value holds two times and a kind of event.
    expect(w.all("SELECT value FROM meta WHERE key = 'github_events'")).toMatchObject([
      { value: expect.stringMatching(/^\{"last":\d+,"failed":null,"failedEvent":null\}$/) },
    ]);
  });

  it('logs nothing of an event: not its repository, branch, commit or delivery', async () => {
    const w = await world();
    w.connect();
    logs.length = 0;
    const pr = pull(7, { head: { ...pull(7).head, ref: `branch-${MARK}` } });
    const sent = await w.deliver('pull_request', pullEvent('opened', pr));
    await w.deliver('pull_request', pullEvent('opened', pr), { id: sent.id });
    await w.deliver('pull_request_review', reviewEvent('approved', NOW, pr));
    await w.deliver('installation', installationEvent('suspend'));
    await w.deliver('installation', installationEvent('unsuspend'));
    await w.deliver('installation_repositories', {
      action: 'removed',
      installation: installationEvent('created').installation,
      repositories_removed: [repository('acme/tool')],
    });
    await w.deliver('ping', { zen: MARK });
    await w.deliver(
      'pull_request',
      pullEvent('opened', pull(8), { repository: repository('acme/unknown') }),
    );
    await w.deliver('installation', installationEvent('deleted'));
    // Events that are handled leave no line at all.
    expect(logs.join('')).toBe('');
    // The ones that are refused leave a plain line each, and nothing that was sent.
    await w.deliver('pull_request', pullEvent('opened', pr), { signature: sign('x') });
    await w.deliver('pull_request', `{"broken": "${MARK}`);
    await w.deliver('pull_request', pullEvent('opened', pr), { raw: 'x'.repeat(WEBHOOK_MAX + 1) });
    const said = logs.join('');
    expect(said.split('\n').filter(Boolean)).toHaveLength(3);
    const pieces = [MARK, 'acme', 'feature', sha(7), String(sent.id), 'sha256', HOOK, '127.0.0.1'];
    for (const piece of pieces) expect(said, piece).not.toContain(piece);
  });

  it('the operator’s page says when GitHub was last heard from', async () => {
    const w = await world();
    w.connect();
    w.db.prepare('UPDATE users SET operator = 1 WHERE id = ?').run(w.ann.id);
    const status = () =>
      app<{ events: unknown; starts: unknown }>(w.server.base, w.ann.cookie, 'GET', 'admin/github');
    expect((await status()).body).toMatchObject({
      set: true,
      events: { last: null, failed: null, failedEvent: null },
      starts: { done: 0, reading: 0, failed: 0, reason: null },
    });
    // A wrong signature is not GitHub: it does not count as heard from.
    await w.deliver('ping', { zen: 'x' }, { signature: 'sha256=00' });
    expect((await status()).body.events).toMatchObject({ last: null });
    const from = Date.now();
    await w.deliver('ping', { zen: 'x' });
    const { last } = (await status()).body.events as { last: number };
    expect(last).toBeGreaterThanOrEqual(from);
    expect(last).toBeLessThanOrEqual(Date.now());
    // A failure from long ago is no longer shown.
    w.db
      .prepare("UPDATE meta SET value = ? WHERE key = 'github_events'")
      .run(JSON.stringify({ last, failed: Date.now() - 15 * DAY, failedEvent: 'pull_request' }));
    expect((await status()).body.events).toEqual({ last, failed: null, failedEvent: null });
    // Only an operator sees any of it.
    const bob = await signUp(w.server, 'Bob');
    expect((await app(w.server.base, bob.cookie, 'GET', 'admin/github')).status).toBe(404);
  });

  it('goes with a team’s export for the repositories it counts, and with nothing else', async () => {
    const w = await world({ reading: true });
    w.connect();
    w.gh.state.pulls['acme/api'] = [pull(3)];
    startingPoints(w.ctx, w.team.id);
    await startingPointsIdle(w.ctx);
    await w.deliver('pull_request', pullEvent('opened', pull(7)));
    // Another team counts another repository of another account.
    const bob = await signUp(w.server, 'Bob');
    const theirs = (await app<Team>(w.server.base, bob.cookie, 'POST', 'teams', { name: 'Beta' }))
      .body;
    await w.project(bob, 'engine', 'github.com/beta/engine', theirs.id);
    w.gh.state.pulls['beta/engine'] = [];
    w.connect(theirs.id, ['beta/engine'], '88', 'beta', bob.id);
    await w.deliver(
      'pull_request',
      pullEvent('opened', pull(1), {
        repository: repository('beta/engine'),
        installation: { id: 88 },
      }),
    );
    expect(w.pulls().map((one) => [one.repo, one.number])).toEqual([
      ['github.com/acme/api', 3],
      ['github.com/acme/api', 7],
      ['github.com/beta/engine', 1],
    ]);
    const out = join(dir.path, 'exported');
    exportTeam(w.db, w.team.slug, out);
    const copy = openDb(out);
    try {
      const rows = (sql: string) => copy.prepare(sql).all();
      expect(
        rows(
          'SELECT repo, number, opened, ready, approved, merged, closed, head, branch, fork, draft, updated, "before", private FROM github_pulls ORDER BY number',
        ),
      ).toEqual(w.pulls().filter((one) => one.repo === 'github.com/acme/api'));
      expect(rows('SELECT repo, pulls, failed FROM github_starts')).toEqual([
        { repo: 'github.com/acme/api', pulls: 1, failed: null },
      ]);
      // Which deliveries arrived, and when GitHub was last heard from, stay on the old server.
      expect(rows('SELECT * FROM github_deliveries')).toEqual([]);
      expect(rows("SELECT * FROM meta WHERE key = 'github_events'")).toEqual([]);
      expect(rows('PRAGMA foreign_key_check')).toEqual([]);
    } finally {
      copy.close();
    }
    // The member's own download: the same rows, for the projects they are in.
    const mine = await app<{ pulls: { number: number }[] }>(
      w.server.base,
      w.ann.cookie,
      'GET',
      `teams/${w.team.id}/export`,
    );
    expect(mine.body.pulls.map((one) => one.number)).toEqual([7, 3]);
    expect(mine.text).not.toContain('beta/engine');
  });
});
