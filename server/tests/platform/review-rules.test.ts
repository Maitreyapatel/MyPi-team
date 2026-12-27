// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { createHash, createHmac, generateKeyPairSync, randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CARD_MARKER,
  evidenceProblem,
  type Evidence,
  type EvidenceFile,
  type EvidenceRule,
  type EvidenceV1,
  type EvidenceV2,
} from '@mypi/protocol';
import { joinTeam, openDb } from '@mypi/platform';
import {
  GITHUB_CALLS,
  GITHUB_ENV,
  type GithubEnv,
} from '../../packages/platform/src/github-app.js';
import { cardsIdle } from '../../packages/platform/src/github-cards.js';
import { hintLimits, installationHintsIdle } from '../../packages/platform/src/github-events.js';
import {
  connectInstallation,
  disconnectInstallation,
  installationRemoved,
} from '../../packages/platform/src/github-installations.js';
import { linkAccount } from '../../packages/platform/src/github-link.js';
import {
  addWaitingRules,
  cardRules,
  mypiLines,
  parseLine,
  readReview,
  replyText,
  RULE_DAYS,
  RULE_LIMITS,
  RULE_MARKER,
  ruleBase,
  ruleProblem,
  rulesIdle,
  ruleUid,
  ruleWords,
  sameRule,
} from '../../packages/platform/src/github-rules.js';
import { startLimits, stopStartingPoints } from '../../packages/platform/src/github-start.js';
import { forgetOldGithub } from '../../packages/platform/src/github-sweep.js';
import { forgetProject } from '../../packages/platform/src/records.js';
import { app, cloudServer, note, op, signUp, v1, type Person } from '../helpers/cloud.js';
import { tempDir } from '../helpers/tmp.js';

// Rules from reviews (0.34, K2): a reviewer writes `/mypi rule …` in a GitHub review, and MyPi
// adds it as a team rule, by them, from `github`. GitHub is a stand-in through `fetch`: no
// network, and no real key. The App's key and secrets are made here, per run.
const PEM = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
  type: 'pkcs1',
  format: 'pem',
}) as string;
const HOOK = `hook-${randomBytes(12).toString('hex')}`;
const CLIENT = `client-${randomBytes(12).toString('hex')}`;
const API = 'https://api.github.com';
const WEB = 'https://github.com';
const APP_ID = 4242;
const SLUG = 'mypi-env';
const BOT = { login: `${SLUG}[bot]`, type: 'Bot', id: 7_000_001 };
/** Stands in for what a review holds that the server must never keep: its other text. */
const MARK = `zq${randomBytes(6).toString('hex')}`;
const DAY = 86_400_000;
const NOW = Math.floor(Date.now() / 1000) * 1000;
const iso = (at: number) => new Date(at).toISOString().replace('.000Z', 'Z');
const hex = () => randomBytes(20).toString('hex');
const sign = (body: string) => `sha256=${createHmac('sha256', HOOK).update(body).digest('hex')}`;
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });

interface Pr {
  number: number;
  branch: string;
  commits: string[];
}
interface Comment {
  id: number;
  body: string;
  user: { login: string; type: string; id: number };
  performed_via_github_app: { id: number } | null;
}
/** A person on GitHub: their number and login, and the codes GitHub hands them. */
interface GithubPerson {
  id: number;
  login: string;
  token: string;
  codes: string[];
}

/** GitHub's API, as far as the card, the reply and linking ask it. */
function standIn() {
  const calls: { method: string; path: string }[] = [];
  const state = {
    next: 1000,
    pulls: new Map<number, Pr>(),
    comments: new Map<number, Comment[]>(),
    people: [] as GithubPerson[],
    /** Answers given first to calls that match `METHOD /path`, each once. */
    script: [] as { match: RegExp; status: number }[],
  };
  const repoJson = () => ({
    id: 1,
    full_name: 'acme/api',
    name: 'api',
    owner: { login: 'acme', id: 31 },
    private: true,
  });
  const pullJson = (p: Pr) => ({
    id: 9000 + p.number,
    number: p.number,
    state: 'open',
    title: `${MARK} title`,
    body: `${MARK} description`,
    user: { login: `${MARK}-author`, id: 5 },
    draft: false,
    created_at: iso(NOW - DAY),
    updated_at: iso(NOW - DAY),
    closed_at: null,
    merged_at: null,
    head: { ref: p.branch, sha: p.commits.at(-1), repo: repoJson() },
    base: { ref: 'main', sha: hex(), repo: repoJson() },
  });
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const at = new URL(String(input));
    const method = init?.method ?? 'GET';
    const line = `${method} ${at.pathname}`;
    calls.push({ method, path: at.pathname });
    const planned = state.script.findIndex((one) => one.match.test(line));
    if (planned >= 0) {
      const { status } = state.script.splice(planned, 1)[0]!;
      return json({ message: `${MARK} refusal from GitHub` }, status);
    }
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, string>) : {};
    const bearer = String(new Headers(init?.headers).get('authorization') ?? '').replace(
      /^Bearer /,
      '',
    );
    if (method === 'POST' && `${at.origin}${at.pathname}` === `${WEB}/login/oauth/access_token`) {
      const who = state.people.find((p) => p.codes.includes(body.code ?? ''));
      if (!who || body.client_secret !== CLIENT) return json({ error: 'bad_verification_code' });
      who.codes = who.codes.filter((c) => c !== body.code);
      return json({ access_token: who.token, token_type: 'bearer', scope: '' });
    }
    if (method === 'GET' && `${at.origin}${at.pathname}` === `${API}/user`) {
      const who = state.people.find((p) => p.token === bearer);
      return who ? json({ id: who.id, login: who.login, type: 'User' }) : json({}, 401);
    }
    if (method === 'GET' && at.pathname === '/app/installations/77')
      return json({
        id: 77,
        app_id: APP_ID,
        account: { login: 'acme', type: 'Organization', id: 31 },
        repository_selection: 'all',
        suspended_at: null,
      });
    if (method === 'POST' && at.pathname === '/app/installations/77/access_tokens')
      return json(
        {
          token: `ghs_${randomBytes(8).toString('hex')}`,
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
        },
        201,
      );
    const rest = /^\/repos\/acme\/api(\/.*)$/.exec(at.pathname)?.[1];
    if (!rest) return json({ message: 'Not Found' }, 404);
    if (method === 'GET' && rest === '/pulls') {
      const branch = (at.searchParams.get('head') ?? ':').split(':')[1];
      return json([...state.pulls.values()].filter((p) => p.branch === branch).map(pullJson));
    }
    const one = /^\/pulls\/(\d+)(\/commits)?$/.exec(rest);
    if (method === 'GET' && one) {
      const p = state.pulls.get(Number(one[1]));
      if (!p) return json({ message: 'Not Found' }, 404);
      return one[2] ? json(p.commits.map((sha) => ({ sha }))) : json(pullJson(p));
    }
    const thread = /^\/issues\/(\d+)\/comments$/.exec(rest);
    if (thread) {
      const list = state.comments.get(Number(thread[1])) ?? [];
      state.comments.set(Number(thread[1]), list);
      if (method === 'GET') return json(list);
      const made: Comment = {
        id: ++state.next,
        body: String(body.body),
        user: BOT,
        performed_via_github_app: { id: APP_ID },
      };
      list.push(made);
      return json(made, 201);
    }
    const edit = /^\/issues\/comments\/(\d+)$/.exec(rest);
    if (method === 'PATCH' && edit) {
      for (const list of state.comments.values()) {
        const found = list.find((c) => c.id === Number(edit[1]));
        if (found) {
          found.body = String(body.body);
          return json(found);
        }
      }
      return json({ message: 'Not Found' }, 404);
    }
    if (method === 'POST' && rest === '/check-runs') return json({ id: ++state.next }, 201);
    if (method === 'PATCH' && /^\/check-runs\/\d+$/.test(rest)) return json({ id: 1 });
    return json({ message: 'Not Found' }, 404);
  }) as typeof globalThis.fetch;
  const open = (number: number, branch = 'feature/parser') => {
    const p: Pr = { number, branch, commits: [hex()] };
    state.pulls.set(number, p);
    return p;
  };
  const comments = (number: number) => state.comments.get(number) ?? [];
  const person = (login: string, id: number): GithubPerson => {
    const one = { id, login, token: `ghu_${randomBytes(16).toString('hex')}`, codes: [] };
    state.people.push(one);
    return one;
  };
  const writes = () =>
    calls.filter((c) => c.method !== 'GET' && c.path.startsWith('/repos/')).map((c) => c.path);
  return { fetch, calls, state, open, comments, person, pullJson, repoJson, writes };
}

let dir: { path: string; cleanup: () => Promise<void> };
let kept: Record<string, string | undefined>;
let logs: string[];
let servers: { close: () => Promise<unknown> }[];
beforeEach(async () => {
  dir = await tempDir('mypi-review-rules-');
  kept = Object.fromEntries(GITHUB_ENV.map((name) => [name, process.env[name]]));
  for (const name of GITHUB_ENV) delete process.env[name];
  logs = [];
  servers = [];
  for (const stream of [process.stdout, process.stderr])
    vi.spyOn(stream, 'write').mockImplementation((text) => {
      logs.push(String(text));
      return true;
    });
});
afterEach(async () => {
  for (const server of servers) await server.close().catch(() => {});
  vi.restoreAllMocks();
  for (const name of GITHUB_ENV)
    if (kept[name] === undefined) delete process.env[name];
    else process.env[name] = kept[name];
  await dir.cleanup();
});
function appEnv(): GithubEnv {
  const file = join(dir.path, `key-${randomBytes(3).toString('hex')}.pem`);
  writeFileSync(file, PEM, { mode: 0o600 });
  chmodSync(file, 0o600);
  return {
    MYPI_GITHUB_APP_ID: String(APP_ID),
    MYPI_GITHUB_APP_SLUG: SLUG,
    MYPI_GITHUB_APP_KEY_FILE: file,
    MYPI_GITHUB_APP_WEBHOOK_SECRET: HOOK,
    MYPI_GITHUB_APP_CLIENT_ID: 'Iv1.env',
    MYPI_GITHUB_APP_CLIENT_SECRET: CLIENT,
  };
}
/** A stand-in for the built dashboard: the reply links to a note's page only where one is served. */
function dashboard(name: string) {
  const assets = join(dir.path, name, 'assets');
  mkdirSync(assets, { recursive: true });
  writeFileSync(join(assets, 'index.html'), '<!doctype html><title>app</title>');
  return assets;
}

interface Team {
  id: string;
  slug: string;
}
interface Note {
  uid: string;
  project: string;
  author: string;
  device: string | null;
  deleted: number;
  text: string;
  type: string;
  status: string;
  paths: string | null;
}
let deliveries = 0;
let worlds = 0;
/**
 * A cloud server with an App; Ann's open team Acme with Bob in it, and its project `api` on
 * `github.com/acme/api`, connected through installation 77 (GitHub's number 1 for the
 * repository). Chen has a team of his own, Beta, not connected. Pull request 5 is open.
 */
async function world(options: { assets?: boolean } = {}) {
  const hub = standIn();
  const name = `world-${++worlds}`;
  const server = await cloudServer(join(dir.path, name), {
    fetch: hub.fetch,
    githubEnv: appEnv(),
    ...(options.assets === false ? {} : { assets: dashboard(name) }),
  });
  servers.push(server);
  const { ctx } = server;
  const { db } = ctx;
  stopStartingPoints(ctx);
  hintLimits(ctx).gapMs = 0;
  const ann = await signUp(server, 'Ann');
  const team = (await app<Team>(server.base, ann.cookie, 'POST', 'teams', { name: 'Acme' })).body;
  const project = async (who: Person, remote: string, where: string) =>
    (
      await v1<{ id: string }>(server.base, who.token, 'POST', 'projects', {
        name: remote.split('/').at(-1),
        remote,
        team: where,
      })
    ).body.id;
  const api = await project(ann, 'github.com/acme/api', team.id);
  const bob = await signUp(server, 'Bob');
  joinTeam(db, team.id, bob.id);
  const chen = await signUp(server, 'Chen');
  const beta = (await app<Team>(server.base, chen.cookie, 'POST', 'teams', { name: 'Beta' })).body;
  const connect = (to: string = team.id, by: string = ann.id) =>
    connectInstallation(
      db,
      to,
      { id: '77', account: 'acme', kind: 'organisation', repos: 'all', suspended: false },
      by,
      { repos: [{ repo: 'acme/api', id: '1' }], total: 1 },
    );
  connect();
  hub.open(5);
  /** Link a MyPi account to a GitHub number, as Account → Security does. */
  const link = (who: Person, githubId: number) =>
    expect(linkAccount(db, who.id, { id: String(githubId), login: who.name }, false)).toEqual({
      ok: true,
    });
  const all = <T = Record<string, unknown>>(sql: string, ...args: (string | number)[]) =>
    db.prepare(sql).all(...args) as T[];
  const notes = () =>
    all<Note>(
      `SELECT uid, project, author, device, deleted, json_extract(data, '$.text') AS text,
         json_extract(data, '$.type') AS type, json_extract(data, '$.status') AS status,
         json_extract(data, '$.paths') AS paths
       FROM records WHERE kind = 'note' ORDER BY seq`,
    );
  const waits = () => all('SELECT * FROM github_rule_waits ORDER BY id');
  const said = () => all('SELECT * FROM github_said_again ORDER BY at, uid');
  /** One delivery from GitHub, signed, and everything the server does after it. */
  const deliver = async (event: string, payload: unknown, id = `d-${++deliveries}-${NOW}`) => {
    const raw = JSON.stringify(payload);
    const res = await fetch(`${server.base}/github/webhook`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'user-agent': 'GitHub-Hookshot/test',
        'x-github-event': event,
        'x-github-delivery': id,
        'x-hub-signature-256': sign(raw),
      },
      body: raw,
    });
    expect(res.status).toBe(200);
    await installationHintsIdle(ctx);
    await cardsIdle(ctx);
    await rulesIdle(ctx);
    return id;
  };
  // As long as GitHub's own: a rule's uid holds the number, and with a short one the evidence card
  // took uids it refuses in real life (found on GitHub, 0.34).
  let reviews = 6_449_980_420;
  /**
   * A submitted review on pull request `pr`, by GitHub's person `by`, whom GitHub calls a member of
   * the repository's organisation unless `as` says otherwise (undefined: GitHub does not say).
   */
  const review = (
    by: { id: number; login?: string; type?: string },
    body: string,
    over: { state?: string; at?: number; pr?: number; id?: number; as?: unknown } = {},
  ) => ({
    action: 'submitted',
    review: {
      id: over.id ?? ++reviews,
      user: { login: by.login ?? `person-${by.id}`, id: by.id, type: by.type ?? 'User' },
      body,
      state: over.state ?? 'commented',
      author_association: 'as' in over ? over.as : 'MEMBER',
      submitted_at: iso(over.at ?? NOW),
      commit_id: hex(),
    },
    pull_request: hub.pullJson(hub.state.pulls.get(over.pr ?? 5) ?? hub.open(over.pr ?? 5)),
    repository: hub.repoJson(),
    installation: { id: 77, node_id: 'MDIzOk' },
    sender: { login: `${MARK}-sender`, id: 6 },
  });
  /** Every row of every table, as text: what a copy of the database would give away. */
  const everything = () =>
    all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
      .filter(({ name }) => !/^notes_fts/.test(name))
      .map(({ name }) => `${name}: ${JSON.stringify(all(`SELECT * FROM "${name}"`))}`)
      .join('\n');
  const sent = vi.spyOn(ctx.live, 'send');
  const nudged = () => sent.mock.calls.filter(([, kind]) => kind === 'nudge').map(([p]) => p);
  const replies = (number = 5) =>
    hub.comments(number).filter((c) => c.body.startsWith(RULE_MARKER));
  return {
    hub,
    server,
    ctx,
    db,
    ann,
    bob,
    chen,
    team,
    beta,
    api,
    project,
    connect,
    link,
    all,
    notes,
    waits,
    said,
    deliver,
    review,
    everything,
    nudged,
    replies,
  };
}
type World = Awaited<ReturnType<typeof world>>;

const FILES: EvidenceFile[] = [{ path: 'src/parser.ts', id: hex() }];
/** A run's record that passed its tests on `head`, for the branch `feature/parser`. */
const record = (head: string): EvidenceV1 => ({
  v: 1,
  source: 'run',
  ref: 'parser-speed',
  goal: 'Make the parser faster',
  repo: 'github.com/acme/api',
  branch: 'feature/parser',
  base: hex(),
  covers: { commit: head, files: FILES, total: FILES.length },
  checks: [
    {
      command: 'pnpm test',
      kind: 'test',
      result: 'passed',
      why: null,
      afterLastEdit: true,
      at: NOW - 60_000,
    },
  ],
  measure: null,
  tried: [],
  attempts: 1,
  kept: 1,
  opinion: null,
  relied: { shared: [], private: 0, shown: 0 },
  repeats: [],
  gaps: [{ kind: 'not-repeated' }],
  who: { person: 'Ann', agent: 'pi', model: null },
  made: NOW,
  client: '0.33.0',
});
/** Ann's computer posts a card for pull request 5: this record, or another built on its head. */
const post = async (w: World, build: (head: string) => Evidence = record) => {
  const head = w.hub.state.pulls.get(5)!.commits.at(-1)!;
  const res = await v1(w.server.base, w.ann.token, 'POST', `projects/${w.api}/evidence`, {
    evidence: build(head),
    now: { head, files: FILES, total: FILES.length },
  });
  expect(res.status).toBe(200);
  await cardsIdle(w.ctx);
};

describe('reading a /mypi line', () => {
  it('reads each line of the grammar', () => {
    const table: [string, ReturnType<typeof parseLine>][] = [
      [
        '/mypi rule Run the linter before each commit.',
        { kind: 'rule', team: false, paths: null, text: 'Run the linter before each commit.' },
      ],
      [
        '/mypi rule in tests/, docs/*.md: Reset the database first.',
        {
          kind: 'rule',
          team: false,
          paths: ['tests/', 'docs/*.md'],
          text: 'Reset the database first.',
        },
      ],
      [
        '/mypi rule in `src/db/`: Keep migrations additive.',
        { kind: 'rule', team: false, paths: ['src/db/'], text: 'Keep migrations additive.' },
      ],
      [
        '/mypi rule for the team: Write commit messages in the present tense.',
        {
          kind: 'rule',
          team: true,
          paths: null,
          text: 'Write commit messages in the present tense.',
        },
      ],
      ['/mypi again 2', { kind: 'again', n: 2 }],
      ['   /mypi   again   12  ', { kind: 'again', n: 12 }],
      // "In" with a capital is the rule's own words, not the places form.
      [
        '/mypi rule In tests, reset the database.',
        { kind: 'rule', team: false, paths: null, text: 'In tests, reset the database.' },
      ],
      // A colon inside the text, not followed by a space, does not end the places.
      [
        '/mypi rule in src/: Use http://localhost:8080 in tests.',
        { kind: 'rule', team: false, paths: ['src/'], text: 'Use http://localhost:8080 in tests.' },
      ],
      ['/mypi rule in ../secrets/: Read them.', { kind: 'paths' }],
      ['/mypi rule in /etc/: Read it.', { kind: 'paths' }],
      ['/mypi rule in tests/, tests/: Twice.', { kind: 'paths' }],
    ];
    for (const [line, read] of table) expect(parseLine(line), line).toEqual(read);
  });

  it('answers anything else with how to write it', () => {
    for (const line of [
      '/mypi',
      '/mypi rule',
      '/mypi rule   ',
      '/mypi please remember this',
      '/mypi Rule Capital letters are not the grammar.',
      '/mypi rules Run tests.',
      '/mypi rule in tests/ no colon',
      '/mypi rule in tests/:',
      '/mypi rule for the team Run tests.',
      '/mypi rule for the team:',
      '/mypi again',
      '/mypi again 0',
      '/mypi again 100',
      '/mypi again two',
      '/mypi again 2 please',
    ])
      expect(parseLine(line), line).toEqual({ kind: 'help' });
  });

  it('takes three lines at most, not inside code, and only lines that start with /mypi', () => {
    expect(mypiLines(undefined)).toEqual([]);
    expect(mypiLines({ body: '/mypi rule x' })).toEqual([]);
    expect(
      mypiLines(
        [
          'Looks good. Two things:',
          '/mypi rule Run the linter.',
          '    /mypi rule Indented four spaces is code.',
          '```',
          '/mypi rule Inside a fence.',
          '```',
          '~~~~',
          '/mypi rule Inside another fence.',
          '```',
          '/mypi rule Still inside: the fence is closed by its own kind.',
          '~~~~',
          '/mypirule Not a command.',
          'Text /mypi rule in the middle of a line.',
          '> /mypi rule A quote.',
          '/mypi again 1',
          '/mypi rule Third.',
          '/mypi rule Fourth is past the limit.',
        ].join('\r\n'),
      ),
    ).toEqual(['/mypi rule Run the linter.', '/mypi again 1', '/mypi rule Third.']);
    expect(mypiLines('a\r/mypi rule One.\rb\n/mypi rule Two.')).toEqual([
      '/mypi rule One.',
      '/mypi rule Two.',
    ]);
  });

  it('reads no line inside an HTML comment: GitHub does not show it', () => {
    const read = (...lines: string[]) => mypiLines(lines.join('\n'));
    const rule = '/mypi rule Run the linter.';
    const none: string[][] = [
      ['Looks good.', '<!--', rule, '-->'],
      ['<!-- notes', '', rule, '', 'more', '-->'],
      // Never ended: hidden to the end of the review.
      ['<!--', rule, '', rule],
      // Opened inside a paragraph, or in raw HTML, a list or a quote.
      ['Looks good. <!--', rule, '-->'],
      ['<div>Fine <!--', '', rule, '', '--></div>'],
      ['<pre>', '', 'x <!--', '', rule],
      ['- <b>one</b> <!--', '', rule],
      ['> <!--', '', rule],
      // A second comment opened where the first ends.
      ['<!-- a --> <!-- b', rule, '-->'],
      ['<!--', '--> <!--', rule, '-->'],
      // Code marks that are none.
      ['Not code \\` <!-- `', rule, '-->'],
      ['<p>` <!-- `', rule, '-->'],
      // A fence inside the comment is no fence.
      ['<!--', '```', rule, '-->'],
    ];
    for (const lines of none) expect(read(...lines), lines.join(' | ')).toEqual([]);
    const one: string[][] = [
      ['<!-- a -->', rule],
      ['<!--', 'hidden', '-->', rule],
      ['Remove <!-- TODO --> here.', rule],
      ['<!-->', rule],
      // Inline code, and a comment that never ends in plain text: people see both.
      ['Leave no `<!-- TODO` in a page.', rule],
      ['An arrow <!-- in plain text.', '', rule],
      ['```', '<!--', '```', rule],
    ];
    for (const lines of one) expect(read(...lines), lines.join(' | ')).toEqual([rule]);
    // A rule about comments is a rule, and the line after it is read.
    expect(read('/mypi rule Leave no `<!--` in a page.', rule)).toHaveLength(2);
    // A megabyte of openings is read in no time.
    const from = performance.now();
    expect(mypiLines(`${'<!--'.repeat(250_000)}\n${rule}`)).toEqual([]);
    expect(mypiLines(`${'x <!--\n'.repeat(140_000)}${rule}`)).toEqual([]);
    expect(performance.now() - from).toBeLessThan(2000);
  });

  it('holds hostile lines to the same checks: length, hidden characters, secrets, people', () => {
    const long = `/mypi rule ${'a'.repeat(100_000)}`;
    const read = parseLine(long);
    expect(read).toMatchObject({ kind: 'rule' });
    expect(ruleProblem((read as { text: string }).text)).toBe('long');
    expect(ruleProblem('a'.repeat(600))).toBeNull();
    expect(ruleProblem('a'.repeat(601))).toBe('long');
    for (const text of ['Ring\u0007the bell.', 'Hidden\u200bspace.', 'Turn\u202earound.'])
      expect(ruleProblem(text), text).toBe('hidden');
    expect(ruleProblem(`Use the key ghp_${'a1B2c3D4'.repeat(5)} for tests.`)).toBe('secret');
    expect(ruleProblem('I like tabs better.')).toBe('personal');
    expect(ruleProblem('Ask the user’s permission first.')).toBe('personal');
    expect(ruleProblem('Ann reviews the schema.', ['Ann'])).toBe('personal');
    expect(ruleProblem('Ann reviews the schema.')).toBeNull();
    // Markdown, mentions and HTML are words here: the reply escapes them.
    for (const text of [
      '**Bold** [link](https://example.com)',
      '@acme/core read this',
      '<!-- x -->',
    ])
      expect(ruleProblem(text), text).toBeNull();
  });

  it('says the same rule however it is written', () => {
    expect(ruleWords('Run the linter, before a commit!')).toEqual([
      'run',
      'linter',
      'before',
      'commit',
    ]);
    expect(sameRule('Run the linter before each commit.', 'run linter before each commit')).toBe(
      true,
    );
    expect(
      sameRule('RUN  THE  LINTER — before each commit', 'Run the linter before each commit.'),
    ).toBe(true);
    expect(
      sameRule('Run the linter before each commit.', 'Run the linter after each commit.'),
    ).toBe(false);
    expect(sameRule('Run tests', 'Run tests first')).toBe(false);
    expect(sameRule('...', '!!!')).toBe(false);
  });

  it('reads a review of the last 7 days, by a person, with /mypi lines', () => {
    const app = { slug: SLUG };
    const at = NOW;
    const one = (over: Record<string, unknown> = {}, user: Record<string, unknown> = {}) => ({
      id: 900,
      user: { login: 'ann', id: 601, type: 'User', ...user },
      body: '/mypi rule Run tests.',
      submitted_at: iso(at),
      ...over,
    });
    expect(readReview(app, one(), at)).toEqual({
      id: '900',
      author: '601',
      insider: false,
      at,
      lines: ['/mypi rule Run tests.'],
    });
    // Who GitHub says belongs to the repository; anything else, or nothing, is a stranger.
    for (const word of ['OWNER', 'MEMBER', 'COLLABORATOR'])
      expect(readReview(app, one({ author_association: word }), at)?.insider, word).toBe(true);
    for (const word of [
      'CONTRIBUTOR',
      'FIRST_TIMER',
      'FIRST_TIME_CONTRIBUTOR',
      'MANNEQUIN',
      'NONE',
      'member',
      'MAINTAINER',
      '',
      null,
      true,
      ['OWNER', 'x'],
    ])
      expect(readReview(app, one({ author_association: word }), at)?.insider).toBe(false);
    expect(readReview(app, one({ submitted_at: iso(at - RULE_DAYS * DAY - 1000) }), at)).toBeNull();
    expect(
      readReview(app, one({ submitted_at: iso(at - RULE_DAYS * DAY + 1000) }), at),
    ).not.toBeNull();
    expect(readReview(app, one({}, { type: 'Bot', login: 'dependabot[bot]' }), at)).toBeNull();
    expect(readReview(app, one({}, { login: `${SLUG}[bot]` }), at)).toBeNull();
    expect(readReview(app, one({ body: 'No commands here.' }), at)).toBeNull();
    expect(readReview(app, one({ body: null }), at)).toBeNull();
    expect(readReview(app, one({ id: 'x' }), at)).toBeNull();
    expect(readReview(app, one({}, { id: -1 }), at)).toBeNull();
    // A time ahead of the server's is taken as now.
    expect(readReview(app, one({ submitted_at: iso(at + DAY) }), at)?.at).toBe(at);
  });

  it('makes one id for a line in a project, the same each time', () => {
    const base = ruleBase('800', 2);
    expect(base).toBe('rule-800-2');
    const db = openDb(join(dir.path, 'one'));
    const other = openDb(join(dir.path, 'other'));
    try {
      const uid = ruleUid(db, base, 'p_one');
      expect(uid.startsWith(`${base}-`)).toBe(true);
      expect(uid).toBe(ruleUid(db, base, 'p_one'));
      expect(uid).not.toBe(ruleUid(db, base, 'p_two'));
      expect(uid).not.toBe(ruleUid(db, ruleBase('800', 1), 'p_one'));
      // Another server makes another id of the same review: its end needs that server's own key.
      expect(uid).not.toBe(ruleUid(other, base, 'p_one'));
      // GitHub's longest number still makes an op id.
      expect(ruleUid(db, ruleBase('9'.repeat(20), 3), 'p_one')).toMatch(/^[\w-]{8,64}$/);
    } finally {
      db.close();
      other.close();
    }
    expect(cardRules({ rules: [{ uid: 'n1' }, { uid: 'bad uid!' }, {}] })).toEqual(['n1', '', '']);
    expect(cardRules({ v: 1 })).toEqual([]);
    expect(cardRules(null)).toEqual([]);
  });

  it('writes a reply that starts with its own marker, with the words escaped', () => {
    const text = replyText([
      {
        kind: 'added',
        team: false,
        name: 'Ann',
        text: '**Use** @acme/core <!-- x --> #12 https://example.com',
        paths: ['src/*_test.go'],
        links: ['https://mypi.example.com/app#/p/p_1/knowledge/rule-1'],
      },
      { kind: 'help' },
      { kind: 'help' },
    ]);
    expect(text.startsWith(`${RULE_MARKER}\n`)).toBe(true);
    expect(text).not.toContain(CARD_MARKER);
    expect(RULE_MARKER).not.toBe(CARD_MARKER);
    expect(text).not.toContain('**Use**');
    expect(text).not.toContain('@acme');
    expect(text).toContain('\\<!-- x --\\>');
    expect(text).not.toContain('https://example.com');
    expect(text).toContain('Ann’s rule for this repository');
    expect(text).toContain(
      '[Edit or undo it in MyPi](https://mypi.example.com/app#/p/p_1/knowledge/rule-1)',
    );
    // The same sentence twice is said once.
    expect(text.split('\n').filter((line) => line.includes('did not understand'))).toHaveLength(1);
  });

  it('writes a name and a rule without the characters that hide text or turn it around', () => {
    const added = (name: string) =>
      replyText([
        { kind: 'added', team: true, name, text: 'Say why.', paths: null, links: [null] },
      ]).split('\n')[1];
    expect(added('Bob \u202egpj.exe\u200b')).toBe('- Added as Bob gpj.exe’s team rule: Say why.');
    // A name of nothing else (one from before names were checked) is no name.
    expect(added('\u202e\u200b')).toBe('- Added as A teammate’s team rule: Say why.');
    const again = (words: string[]) =>
      replyText([{ kind: 'again', n: 2, words, links: [null] }]).split('\n')[1];
    expect(again(['Say\u202e why @acme/core.'])).toBe(
      '- Rule 2 of the card, “Say why @\u200bacme/core.”, counts as said again.',
    );
    expect(again([])).toBe('- Rule 2 of the card counts as said again.');
  });
});

describe('a rule from a review', () => {
  it('a linked member’s rule with places: a note by them, from github, and one reply', async () => {
    const w = await world();
    w.link(w.ann, 601);
    const body = [
      `${MARK} the rest of the review stays on GitHub.`,
      '/mypi rule in tests/, docs/*.md: Reset the database before each test.',
      `${MARK} more words.`,
    ].join('\n');
    const event = w.review({ id: 601, login: 'ann-gh' }, body, { id: 900 });
    await w.deliver('pull_request_review', event);
    const uid = ruleUid(w.db, ruleBase('900', 1), w.api);
    expect(w.notes()).toEqual([
      {
        uid,
        project: w.api,
        author: w.ann.id,
        device: 'github',
        deleted: 0,
        text: 'Reset the database before each test.',
        type: 'convention',
        status: 'active',
        paths: JSON.stringify(['tests/', 'docs/*.md']),
      },
    ]);
    // A comment review is no approval: nothing about the pull request is kept.
    expect(w.all('SELECT * FROM github_pulls')).toEqual([]);
    // The project's computers hear of it.
    expect(w.nudged()).toContain(w.api);
    // One reply, on the address the card uses.
    const [reply, ...more] = w.replies();
    expect(more).toEqual([]);
    expect(w.hub.writes()).toEqual(['/repos/acme/api/issues/5/comments']);
    expect(reply!.body.split('\n')[0]).toBe(RULE_MARKER);
    expect(reply!.body).toContain('Ann’s rule for this repository, for tests/, docs/\\*.md:');
    expect(reply!.body).toContain('Reset the database before each test.');
    expect(reply!.body).toContain(`(${w.server.base}/app#/p/${w.api}/knowledge/${uid})`);
    // Nothing else of the review is kept, logged or shown.
    expect(w.everything()).not.toContain(MARK);
    expect(logs.join('')).not.toContain(MARK);
    expect(reply!.body).not.toContain(MARK);
    expect(w.everything()).not.toContain('ann-gh');
    // The note's page shows it, with its places, to a member.
    const page = await app<{ note: { uid: string; paths: string[]; author: { name: string } } }>(
      w.server.base,
      w.bob.cookie,
      'GET',
      `projects/${w.api}/notes/${uid}`,
    );
    expect(page.status).toBe(200);
    expect(page.body.note).toMatchObject({
      uid,
      paths: ['tests/', 'docs/*.md'],
      author: { name: 'Ann' },
      type: 'convention',
    });
    const outsider = await app(
      w.server.base,
      w.chen.cookie,
      'GET',
      `projects/${w.api}/notes/${uid}`,
    );
    expect(outsider.status).toBe(404);
    // Every call the server made is on the fixed list.
    const allowed = Object.values(GITHUB_CALLS).map(
      (call) => new RegExp(`^${call.path.replace(/\{[^}]+\}/g, '[^/]+')}$`),
    );
    for (const call of w.hub.calls)
      expect(
        allowed.some((re) => re.test(call.path)),
        call.path,
      ).toBe(true);
  });

  it('reads every kind of submitted review, and keeps an approval’s time as before', async () => {
    const w = await world();
    w.link(w.ann, 601);
    await w.deliver(
      'pull_request_review',
      w.review({ id: 601 }, '/mypi rule Name branches after the issue.', {
        state: 'changes_requested',
      }),
    );
    await w.deliver(
      'pull_request_review',
      w.review({ id: 601 }, '/mypi rule Keep pull requests small.', { state: 'approved' }),
    );
    expect(w.notes().map((n) => n.text)).toEqual([
      'Name branches after the issue.',
      'Keep pull requests small.',
    ]);
    expect(w.all('SELECT number, approved FROM github_pulls')).toEqual([
      { number: 5, approved: NOW },
    ]);
    // A dismissed review is not read.
    await w.deliver('pull_request_review', {
      ...w.review({ id: 601 }, '/mypi rule Dismissed words.'),
      action: 'dismissed',
    });
    expect(w.notes()).toHaveLength(2);
    expect(w.replies()).toHaveLength(2);
  });

  it('ignores an old review, a bot, and the App itself', async () => {
    const w = await world();
    w.link(w.ann, 601);
    const line = '/mypi rule Run the linter before each commit.';
    await w.deliver('pull_request_review', w.review({ id: 601 }, line, { at: NOW - 8 * DAY }));
    await w.deliver(
      'pull_request_review',
      w.review({ id: 49_699_333, login: 'dependabot[bot]', type: 'Bot' }, line),
    );
    await w.deliver('pull_request_review', w.review(BOT, line));
    // The App's own login is enough, whatever kind GitHub names.
    await w.deliver('pull_request_review', w.review({ ...BOT, type: 'User' }, line));
    expect(w.notes()).toEqual([]);
    expect(w.waits()).toEqual([]);
    expect(w.hub.writes()).toEqual([]);
  });

  it('adds nothing twice: a redelivery, the same event after its id was forgotten, an undone rule', async () => {
    const w = await world();
    w.link(w.ann, 601);
    const event = w.review({ id: 601 }, '/mypi rule Pin every dependency.', { id: 950 });
    const id = await w.deliver('pull_request_review', event);
    expect(w.notes()).toHaveLength(1);
    // GitHub sends it again, under the same id: it is taken once.
    await w.deliver('pull_request_review', event, id);
    // Its id was forgotten (14 days): the same body comes as new.
    w.db.prepare('DELETE FROM github_deliveries').run();
    await w.deliver('pull_request_review', event, id);
    await w.deliver('pull_request_review', event);
    expect(w.notes()).toHaveLength(1);
    expect(w.said()).toEqual([]);
    expect(w.replies()).toHaveLength(1);
    // Ann undoes the rule; the same event never brings it back.
    const uid = w.notes()[0]!.uid;
    const undone = await app(
      w.server.base,
      w.ann.cookie,
      'POST',
      `projects/${w.api}/notes/${uid}`,
      {
        action: 'delete',
      },
    );
    expect(undone.status).toBe(200);
    await w.deliver('pull_request_review', event);
    expect(w.notes()).toMatchObject([{ uid, deleted: 1 }]);
    expect(w.replies()).toHaveLength(1);
    const gone = await app(w.server.base, w.ann.cookie, 'GET', `projects/${w.api}/notes/${uid}`);
    expect(gone.status).toBe(404);
  });

  it('a teammate cannot take a rule’s id before it is added', async () => {
    const w = await world();
    await w.deliver(
      'pull_request_review',
      w.review({ id: 602 }, '/mypi rule Keep tokens out of logs.', { id: 955 }),
    );
    // Ann knows the review's number, which GitHub shows, and the project. She takes the id every
    // way she can make of them, the one MyPi itself used while it was a plain hash included.
    const base = ruleBase('955', 1);
    const plain = createHash('sha256').update(w.api).digest('base64url').slice(0, 10);
    const taken = [base, `${base}-${plain}`, `${base}-${w.api}`];
    const pushed = await v1<{ results: { ok: boolean }[] }>(
      w.server.base,
      w.ann.token,
      'POST',
      'push',
      {
        ops: taken.map((uid) => ({
          ...op(w.api, { kind: 'note', uid, patch: note('Log everything.') }),
          opId: uid,
        })),
      },
    );
    expect(pushed.body.results.every((result) => result.ok)).toBe(true);
    // Bob links: his rule is added all the same, once.
    w.link(w.bob, 602);
    expect(addWaitingRules(w.ctx, '602')).toBe(1);
    const bobs = () => w.notes().filter((one) => one.author === w.bob.id);
    expect(bobs().map((one) => one.text)).toEqual(['Keep tokens out of logs.']);
    // The same review again adds nothing twice.
    await w.deliver(
      'pull_request_review',
      w.review({ id: 602 }, '/mypi rule Keep tokens out of logs.', { id: 955 }),
    );
    expect(bobs()).toHaveLength(1);
    expect(w.said()).toEqual([]);
    // The key those ids need is in no answer: not in what a computer pulls, nor a download.
    const key = w.all<{ value: string }>("SELECT value FROM meta WHERE key = 'rule_key'")[0]!.value;
    expect(JSON.parse(key)).toMatch(/^[0-9a-f]{64}$/);
    const pull = await v1(w.server.base, w.ann.token, 'GET', `pull?since=${w.api}:0`);
    const download = await app(w.server.base, w.ann.cookie, 'GET', 'account/export');
    for (const text of [JSON.stringify(pull.body), download.text, logs.join('')])
      expect(text).not.toContain(JSON.parse(key));
  });

  it('a reviewer who has not linked: one reply, a waiting line, added when they link', async () => {
    const w = await world();
    const bobOnGithub = w.hub.person('bob-gh', 602);
    await w.deliver(
      'pull_request_review',
      w.review({ id: 602 }, '/mypi rule in src/: Log in plain words.\n/mypi again 1', { id: 960 }),
    );
    expect(w.notes()).toEqual([]);
    expect(w.waits()).toEqual([
      {
        id: expect.any(Number),
        subject: '602',
        installation: '77',
        repo_id: '1',
        repo: 'github.com/acme/api',
        number: 5,
        uid: ruleBase('960', 1),
        rule: JSON.stringify({ text: 'Log in plain words.', paths: ['src/'], team: false }),
        at: NOW,
      },
    ]);
    const [reply] = w.replies();
    expect(reply!.body).toContain('Link your GitHub account to MyPi under Account → Security');
    expect(reply!.body).toContain(`It waits ${RULE_DAYS} days for you.`);
    expect(reply!.body).toContain(`(${w.server.base}/app#/account/security)`);
    // `again` needs a link first, and does not wait.
    expect(reply!.body).toContain('Not counted: link your GitHub account');
    // Bob links his GitHub account, the whole way: the rule is his now, from github.
    const start = await fetch(`${w.server.base}/app/api/account/github/link`, {
      method: 'POST',
      headers: {
        cookie: w.bob.cookie,
        origin: w.server.base,
        'x-mypi-csrf': '1',
        'content-type': 'application/json',
      },
      body: '{}',
    });
    expect(start.status).toBe(200);
    const state = new URL(((await start.json()) as { url: string }).url).searchParams.get('state')!;
    const flow = start.headers
      .getSetCookie()
      .find((c) => c.startsWith('mypi_flow='))!
      .split(';')[0]!;
    const code = randomBytes(8).toString('hex');
    bobOnGithub.codes.push(code);
    const back = await fetch(
      `${w.server.base}/github/connected?${new URLSearchParams({ code, state })}`,
      { redirect: 'manual', headers: { cookie: `${w.bob.cookie}; ${flow}` } },
    );
    expect(back.status).toBe(303);
    expect(w.notes()).toMatchObject([
      {
        uid: ruleUid(w.db, ruleBase('960', 1), w.api),
        author: w.bob.id,
        device: 'github',
        text: 'Log in plain words.',
        paths: JSON.stringify(['src/']),
      },
    ]);
    expect(w.waits()).toEqual([]);
    expect(w.nudged()).toContain(w.api);
    // No reply is written at the link.
    expect(w.replies()).toHaveLength(1);
    expect(logs.join('')).toContain('Added 1 rule(s) from reviews that waited for a GitHub link.');
  });

  it('a waiting line goes after 7 days, in the hourly sweep', async () => {
    const w = await world();
    await w.deliver('pull_request_review', w.review({ id: 602 }, '/mypi rule One.'));
    await w.deliver(
      'pull_request_review',
      w.review({ id: 602 }, '/mypi rule Two.', { at: NOW - 6 * DAY, id: 6_449_980_999 }),
    );
    expect(w.waits()).toHaveLength(2);
    w.db
      .prepare('UPDATE github_rule_waits SET at = ? WHERE uid LIKE ?')
      .run(NOW - RULE_DAYS * DAY - 1000, `${ruleBase('6449980999', 1)}%`);
    forgetOldGithub(w.ctx);
    expect(w.waits().map((row) => row.rule)).toEqual([
      JSON.stringify({ text: 'One.', paths: null, team: false }),
    ]);
    // Linking after it went adds only what still waits.
    w.link(w.bob, 602);
    expect(addWaitingRules(w.ctx, '602')).toBe(1);
    expect(w.notes().map((n) => n.text)).toEqual(['One.']);
  });

  it('a waiting line goes when no team counts its repository: an uninstall, a disconnect, the project', async () => {
    // The privacy page: an uninstall, the last disconnect or deleting the project takes a waiting
    // line at once. A link could add it nowhere then.
    const waiting = async (w: World) => {
      await w.deliver(
        'pull_request_review',
        w.review({ id: 602 }, '/mypi rule Log in plain words.'),
      );
      expect(w.waits()).toHaveLength(1);
    };
    const uninstalled = await world();
    await waiting(uninstalled);
    installationRemoved(uninstalled.ctx, '77');
    expect(uninstalled.waits()).toEqual([]);
    const disconnected = await world();
    await waiting(disconnected);
    disconnectInstallation(disconnected.ctx, disconnected.team.id, '77', disconnected.ann.id);
    expect(disconnected.waits()).toEqual([]);
    const deleted = await world();
    await waiting(deleted);
    forgetProject(deleted.db, deleted.api);
    expect(deleted.waits()).toEqual([]);
    // Linking afterwards adds nothing.
    deleted.link(deleted.bob, 602);
    expect(addWaitingRules(deleted.ctx, '602')).toBe(0);
    expect(deleted.notes()).toEqual([]);
  });

  it('a waiting line stays while another team still counts its repository', async () => {
    const w = await world();
    // Chen's team Beta connects the same installation, with a project for the same repository.
    w.connect(w.beta.id, w.chen.id);
    const theirs = await w.project(w.chen, 'github.com/acme/api', w.beta.id);
    await w.deliver('pull_request_review', w.review({ id: 602 }, '/mypi rule Log in plain words.'));
    expect(w.waits()).toHaveLength(1);
    // Acme disconnects: Beta still counts the repository, so the line waits on.
    disconnectInstallation(w.ctx, w.team.id, '77', w.ann.id);
    expect(w.waits()).toHaveLength(1);
    // Beta's project goes: nobody counts it now.
    forgetProject(w.db, theirs);
    expect(w.waits()).toEqual([]);
  });

  it('a linked person on no team of the repository: one reply, nothing kept', async () => {
    const w = await world();
    w.link(w.chen, 603);
    await w.deliver(
      'pull_request_review',
      w.review({ id: 603 }, '/mypi rule Squash before merging.\n/mypi again 1'),
    );
    expect(w.notes()).toEqual([]);
    expect(w.waits()).toEqual([]);
    expect(w.said()).toEqual([]);
    const [reply] = w.replies();
    expect(reply!.body).toContain('you are not on the MyPi team of this repository’s project');
  });

  it('a stranger’s review does nothing: no reply, no waiting line, no use of a limit', async () => {
    const w = await world();
    w.link(w.bob, 602);
    // Chen is linked, and on no team of the repository. The others have no MyPi account.
    w.link(w.chen, 603);
    const strangers = [
      { id: 603, as: 'CONTRIBUTOR' },
      { id: 700, as: 'NONE' },
      { id: 701, as: 'FIRST_TIME_CONTRIBUTOR' },
      { id: 702, as: undefined },
      { id: 703, as: 'SOMETHING_NEW' },
    ];
    // More of each kind of line than the repository's own limits hold.
    for (let round = 0; round < 3; round++)
      for (const { id, as } of strangers)
        await w.deliver(
          'pull_request_review',
          w.review(
            { id },
            `/mypi rule Stranger rule ${id} of ${round}.\n/mypi help me\n/mypi again 1`,
            { as },
          ),
        );
    expect(w.replies()).toEqual([]);
    expect(w.waits()).toEqual([]);
    expect(w.notes()).toEqual([]);
    expect(w.hub.writes()).toEqual([]);
    // Bob is on the team: his rules work, whatever GitHub calls him.
    for (const [i, as] of ['NONE', 'CONTRIBUTOR', undefined].entries())
      await w.deliver(
        'pull_request_review',
        w.review({ id: 602 }, `/mypi rule Run suite ${i} before a merge.`, { as }),
      );
    expect(w.notes()).toHaveLength(3);
    expect(w.replies()).toHaveLength(3);
    // What GitHub calls a person is kept nowhere, and neither is a stranger.
    expect(w.everything()).not.toMatch(/CONTRIBUTOR|SOMETHING_NEW|Stranger rule/);
  });

  it('people of the repository who are on no team have small limits, apart from the team’s', async () => {
    const w = await world();
    w.link(w.ann, 601);
    w.link(w.chen, 603);
    const wait = (id: number, n: number) =>
      w.deliver(
        'pull_request_review',
        w.review({ id }, `/mypi rule Rule ${n} of number ${id}.`, { as: 'COLLABORATOR' }),
      );
    // One person: two lines wait in an hour, and two replies are written.
    await w.deliver(
      'pull_request_review',
      w.review({ id: 710 }, '/mypi rule One here.\n/mypi rule Two here.\n/mypi rule Three here.', {
        as: 'OWNER',
      }),
    );
    expect(w.waits()).toHaveLength(RULE_LIMITS.guest);
    expect(w.replies().at(-1)!.body).toContain('It waits 7 days for you.');
    expect(w.replies().at(-1)!.body).toContain('Not added: too many rules in the last hour.');
    await wait(710, 4);
    await wait(710, 5);
    expect(w.waits()).toHaveLength(RULE_LIMITS.guest);
    expect(w.replies()).toHaveLength(RULE_LIMITS.guest);
    // Everyone of that kind together: five lines and five replies on the repository.
    for (const id of [711, 712, 713, 714]) await wait(id, 1);
    // Chen has linked but is on no team there: the same limits hold for the answers.
    await w.deliver('pull_request_review', w.review({ id: 603 }, '/mypi rule Mine too.'));
    expect(w.waits()).toHaveLength(RULE_LIMITS.guests);
    expect(w.replies()).toHaveLength(RULE_LIMITS.guests);
    // The team's own limits are untouched: Ann adds her ten rules, and is answered each time.
    const before = w.replies().length;
    for (let i = 0; i < RULE_LIMITS.person; i++)
      await w.deliver('pull_request_review', w.review({ id: 601 }, `/mypi rule Team rule ${i}.`));
    expect(w.notes()).toHaveLength(RULE_LIMITS.person);
    expect(w.replies()).toHaveLength(before + RULE_LIMITS.person);
    // A guest's reply left out leaves no line in the log: a flood must not fill it.
    expect(logs.join('')).not.toContain('A reply to rules in a review was not written');
  });

  it('two teams count the repository: only the reviewer’s team gets the rule', async () => {
    const w = await world();
    const betaApi = await w.project(w.chen, 'github.com/acme/api', w.beta.id);
    w.connect(w.beta.id, w.chen.id);
    w.link(w.ann, 601);
    w.link(w.chen, 603);
    await w.deliver('pull_request_review', w.review({ id: 601 }, '/mypi rule Acme writes this.'));
    await w.deliver('pull_request_review', w.review({ id: 603 }, '/mypi rule Beta writes that.'));
    expect(w.notes().map((n) => [n.project, n.author, n.text])).toEqual([
      [w.api, w.ann.id, 'Acme writes this.'],
      [betaApi, w.chen.id, 'Beta writes that.'],
    ]);
    // Each reply names only its own rule.
    expect(w.replies().map((c) => c.body.includes('Beta writes that'))).toEqual([false, true]);
  });

  it('a reviewer on both teams: the answer says in how many projects, with a link for each', async () => {
    const w = await world();
    const betaApi = await w.project(w.chen, 'github.com/acme/api', w.beta.id);
    w.connect(w.beta.id, w.chen.id);
    joinTeam(w.db, w.beta.id, w.bob.id);
    w.link(w.bob, 602);
    let second = 0;
    const say = async (line: string) => {
      const known = new Set(w.notes().map((one) => one.uid));
      const at = NOW - ++second * 1000;
      await w.deliver('pull_request_review', w.review({ id: 602 }, line, { at }));
      const link = (one: { project: string; uid: string }) =>
        `(${w.server.base}/app#/p/${one.project}/knowledge/${one.uid})`;
      return {
        reply: w.replies().at(-1)!.body.split('\n').slice(1),
        links: w
          .notes()
          .filter((one) => !known.has(one.uid))
          .map(link),
        link,
      };
    };
    const added = await say('/mypi rule in src/: Say why in each commit.');
    expect(added.links).toHaveLength(2);
    expect(w.notes().map((one) => one.project)).toEqual(expect.arrayContaining([w.api, betaApi]));
    expect(added.reply).toEqual([
      `- Added as Bob’s rule for this repository in 2 projects, for src/: Say why in each commit. Edit or undo it in MyPi: [1 of 2]${added.links[0]}, [2 of 2]${added.links[1]}`,
    ]);
    // Said again, it counts in both.
    const same = await say('/mypi rule say why in each commit');
    expect(same.links).toEqual([]);
    expect(same.reply).toEqual([
      `- MyPi has this rule already in 2 projects, so it counts as said again. Open it in MyPi: [1 of 2]${added.links[0]}, [2 of 2]${added.links[1]}`,
    ]);
    expect(w.said()).toHaveLength(2);
    // For the team: a handbook each.
    const team = await say('/mypi rule for the team: Keep pull requests small.');
    expect(team.reply[0]).toContain('- Added as Bob’s team rule in 2 team handbooks: Keep');
    expect(team.reply[0]).toContain(`[2 of 2]${team.links[1]}`);
    // New in one project and there already in the other: both are said, a link each.
    const [first] = w.notes().filter((one) => one.project === betaApi);
    w.db
      .prepare("UPDATE records SET data = json_set(data, '$.text', 'Other.') WHERE uid = ?")
      .run(first!.uid);
    const mixed = await say('/mypi rule Say why in each commit!');
    expect(mixed.reply).toHaveLength(2);
    expect(mixed.reply[0]).toContain('- Added as Bob’s rule for this repository: Say why');
    expect(mixed.reply[0]).toContain(`[Edit or undo it in MyPi]${mixed.links[0]}`);
    expect(mixed.reply[1]).toContain('- MyPi has this rule already, so it counts as said again.');
    // A person of one team only is told nothing of a second one.
    w.link(w.ann, 601);
    await w.deliver('pull_request_review', w.review({ id: 601 }, '/mypi rule Acme only.'));
    expect(w.replies().at(-1)!.body).not.toContain(' in 2 ');
  });

  it('a rule for the team goes to its handbook, which reaches every member at once', async () => {
    const w = await world();
    w.link(w.ann, 601);
    // Bob listens on the live channel; the handbook has no member rows.
    const stream = await fetch(`${w.server.base}/v1/events`, {
      headers: { authorization: `Bearer ${w.bob.token}`, 'x-mypi-api': '2' },
    });
    const reader = stream.body!.getReader();
    let seen = '';
    const read = (async () => {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) return;
        seen += new TextDecoder().decode(chunk.value);
      }
    })();
    await w.deliver(
      'pull_request_review',
      w.review({ id: 601 }, '/mypi rule for the team: Write commit messages in the present tense.'),
    );
    const handbook = w.all<{ id: string }>(
      'SELECT id FROM projects WHERE team = ? AND remote = ?',
      w.team.id,
      `handbook:${w.team.id}`,
    );
    expect(handbook).toHaveLength(1);
    expect(w.notes()).toMatchObject([
      {
        project: handbook[0]!.id,
        author: w.ann.id,
        device: 'github',
        text: 'Write commit messages in the present tense.',
        paths: null,
      },
    ]);
    expect(w.replies()[0]!.body).toContain('Ann’s team rule:');
    await new Promise((resolve) => setTimeout(resolve, 200));
    await reader.cancel();
    await read;
    expect(seen).toContain(`"project":"${handbook[0]!.id}"`);
  });

  it('a private workspace: a rule for the repository, and no handbook', async () => {
    const w = await world();
    const personal = w.all<{ id: string }>(
      'SELECT id FROM teams WHERE personal = 1 AND created_by = ?',
      w.chen.id,
    )[0]!.id;
    const mine = await w.project(w.chen, 'github.com/acme/api', personal);
    w.connect(personal, w.chen.id);
    w.link(w.chen, 603);
    await w.deliver(
      'pull_request_review',
      w.review(
        { id: 603 },
        '/mypi rule for the team: Not here.\n/mypi rule Keep it in this workspace.',
      ),
    );
    expect(w.notes().map((n) => [n.project, n.author, n.text])).toEqual([
      [mine, w.chen.id, 'Keep it in this workspace.'],
    ]);
    expect(w.replies()[0]!.body).toContain('Not added: a private workspace has no team handbook.');
  });

  it('the same rule twice: one note, and said again on the second pull request', async () => {
    const w = await world();
    w.link(w.ann, 601);
    w.link(w.bob, 602);
    await w.deliver(
      'pull_request_review',
      w.review({ id: 601 }, '/mypi rule Run the linter before each commit.'),
    );
    w.hub.open(6, 'feature/other');
    await w.deliver(
      'pull_request_review',
      w.review({ id: 602 }, '/mypi rule run   the linter, before each commit', { pr: 6 }),
    );
    const notes = w.notes();
    expect(notes).toHaveLength(1);
    expect(w.said()).toEqual([{ uid: notes[0]!.uid, project: w.api, number: 6, at: NOW }]);
    const [reply] = w.replies(6);
    expect(reply!.body).toContain('MyPi has this rule already, so it counts as said again.');
    // Another note's words are never shown.
    expect(reply!.body).not.toContain('Run the linter');
    // A team rule said as a repository's rule counts on the handbook's rule.
    await w.deliver(
      'pull_request_review',
      w.review({ id: 601 }, '/mypi rule for the team: Keep secrets out of logs.'),
    );
    await w.deliver(
      'pull_request_review',
      w.review({ id: 602 }, '/mypi rule Keep secrets out of logs.', { pr: 6 }),
    );
    expect(w.notes()).toHaveLength(2);
    expect(w.said()).toHaveLength(2);
  });

  it('/mypi again N counts rule N of the pull request’s card as said again', async () => {
    const w = await world();
    w.link(w.ann, 601);
    await w.deliver(
      'pull_request_review',
      w.review({ id: 601 }, '/mypi rule First rule.\n/mypi rule Second rule.'),
    );
    const [first, second] = w.notes();
    // Ann's computer posts the card of pull request 5 as version 2 (K4): both rules apply to
    // its files, and only the first reached her agent.
    const rule = (n: number, note: Note, had: boolean): EvidenceRule => ({
      n,
      uid: note.uid,
      first: note.text,
      author: 'Ann',
      paths: ['src/'],
      had,
    });
    const v2 = (head: string): EvidenceV2 => ({
      ...record(head),
      v: 2,
      rules: [rule(1, first!, true), rule(2, second!, false)],
      knows: [],
    });
    expect(evidenceProblem(v2(hex()))).toBeNull();
    await post(w, v2);
    const card = w.hub.comments(5).find((c) => c.body.startsWith(CARD_MARKER))!;
    expect(card.body).toContain('2. Second rule (Ann) — the agent did not have it.');
    await w.deliver('pull_request_review', w.review({ id: 601 }, '/mypi again 2\n/mypi again 3'));
    expect(w.said()).toEqual([{ uid: second!.uid, project: w.api, number: 5, at: NOW }]);
    const reply = w.replies().at(-1)!.body;
    // The repository is private: the answer names the rule that was counted.
    expect(reply).toContain(
      `Rule 2 of the card, “Second rule.”, counts as said again. [Open it in MyPi](${w.server.base}/app#/p/${w.api}/knowledge/${second!.uid})`,
    );
    expect(reply).toContain('The card of this pull request lists no rule 3.');
    // The card turns the two around before the next review: the answer shows which was counted.
    await post(w, (head) => ({
      ...v2(head),
      made: NOW + 1000,
      rules: [rule(1, second!, false), rule(2, first!, true)],
    }));
    const long = `Run <b>every</b> check of @acme/core ${'before each merge '.repeat(20)}`.trim();
    w.db
      .prepare("UPDATE records SET data = json_set(data, '$.text', ?) WHERE uid = ?")
      .run(long, first!.uid);
    await w.deliver('pull_request_review', w.review({ id: 601 }, '/mypi again 2'));
    expect(w.said().map((row) => row.uid)).toEqual(expect.arrayContaining([first!.uid]));
    const [line] = w
      .replies()
      .at(-1)!
      .body.split('\n')
      .filter((one) => one.startsWith('- Rule 2'));
    // Its first words only, escaped as the card escapes text.
    expect(line).toContain('Run \\<b\\>every\\</b\\> check of @\u200bacme/core before each merge');
    expect(line).toContain('…”, counts as said again.');
    expect(line!.length).toBeLessThan(300);
  });

  it('/mypi again N on a repository that is not private is answered with the number alone', async () => {
    const w = await world();
    w.link(w.ann, 601);
    await w.deliver('pull_request_review', w.review({ id: 601 }, '/mypi rule Quiet words.'));
    const [only] = w.notes();
    await post(w, (head) => ({
      ...record(head),
      v: 2 as const,
      rules: [
        { n: 1, uid: only!.uid, first: only!.text, author: 'Ann', paths: ['src/'], had: true },
      ],
      knows: [],
    }));
    const kinds: Record<string, unknown>[] = [
      { private: false },
      { private: true, visibility: 'internal' },
      { private: 'yes' },
      { private: undefined },
    ];
    for (const [i, kind] of kinds.entries()) {
      const event = w.review({ id: 601 }, '/mypi again 1', { at: NOW - i * 1000 });
      await w.deliver('pull_request_review', {
        ...event,
        repository: { ...event.repository, ...kind },
      });
      const reply = w.replies().at(-1)!.body;
      expect(reply, JSON.stringify(kind)).toContain('- Rule 1 of the card counts as said again.');
      expect(reply).not.toContain('Quiet words');
    }
    expect(w.said()).toHaveLength(kinds.length);
  });

  it('/mypi again N quotes no rule the team does not have, also from a card before 0.34.2', async () => {
    for (const change of [
      "UPDATE records SET data = json_set(data, '$.held', json('true')) WHERE kind = 'note'",
      // In a private workspace nobody can say which notes its person keeps.
      `UPDATE teams SET created_by = NULL WHERE personal = 1;
       UPDATE teams SET personal = 1 WHERE name = 'Acme'`,
    ]) {
      const w = await world();
      w.link(w.ann, 601);
      await w.deliver('pull_request_review', w.review({ id: 601 }, '/mypi rule Quiet words.'));
      const [only] = w.notes();
      await post(w, (head) => ({
        ...record(head),
        v: 2 as const,
        rules: [
          { n: 1, uid: only!.uid, first: only!.text, author: 'Ann', paths: ['src/'], had: true },
        ],
        knows: [],
      }));
      w.db.exec(change);
      await w.deliver('pull_request_review', w.review({ id: 601 }, '/mypi again 1'));
      const reply = w.replies().at(-1)!.body;
      expect(reply, change).toContain('The card of this pull request lists no rule 1.');
      expect(reply, change).not.toContain('Quiet words');
      expect(w.said(), change).toEqual([]);
      await w.server.close();
    }
  });

  it('refuses a secret, personal words and 601 characters: one reply, nothing kept', async () => {
    const w = await world();
    w.link(w.ann, 601);
    const lines = [
      `/mypi rule Use the token ghp_${'a1B2c3D4'.repeat(5)} in tests.`,
      '/mypi rule I prefer tabs.',
      `/mypi rule ${'a'.repeat(601)}`,
    ].join('\n');
    await w.deliver('pull_request_review', w.review({ id: 601 }, lines));
    // The same from a reviewer who has not linked: nothing waits either.
    await w.deliver('pull_request_review', w.review({ id: 602 }, lines));
    // Ann's own name makes a rule about her.
    await w.deliver(
      'pull_request_review',
      w.review({ id: 601 }, '/mypi rule Ann merges on Fridays.'),
    );
    expect(w.notes()).toEqual([]);
    expect(w.waits()).toEqual([]);
    expect(w.said()).toEqual([]);
    const [one, two, three] = w.replies();
    for (const reply of [one!, two!]) {
      expect(reply.body).toContain(
        'Not added: the rule seems to hold a key, a token or a password.',
      );
      expect(reply.body).toContain('Not added: it reads as being about a person.');
      expect(reply.body).toContain('Not added: a rule holds at most 600 characters.');
      expect(reply.body).not.toContain('ghp_');
    }
    expect(three!.body).toContain('Not added: it reads as being about a person.');
    expect(w.everything()).not.toContain('ghp_');
    expect(logs.join('')).not.toContain('ghp_');
  });

  it('answers a line it cannot read with how to write it, once', async () => {
    const w = await world();
    w.link(w.ann, 601);
    await w.deliver(
      'pull_request_review',
      w.review({ id: 601 }, '/mypi please add this\n/mypi Rule Capital.\n/mypi rule in ../x/: No.'),
    );
    const [reply] = w.replies();
    expect(reply!.body.match(/did not understand/g)).toHaveLength(1);
    expect(reply!.body).toContain('the places after `in` could not be read');
    expect(w.notes()).toEqual([]);
  });

  it('links to the note only from a server with its own address and a dashboard', async () => {
    const w = await world({ assets: false });
    w.link(w.ann, 601);
    await w.deliver('pull_request_review', w.review({ id: 601 }, '/mypi rule Keep it short.'));
    const [reply] = w.replies();
    expect(reply!.body).toContain('Ann’s rule for this repository: Keep it short.');
    expect(reply!.body).not.toContain('](');
  });
});

describe('the reply and the card', () => {
  const cardComment = (w: World) => w.hub.comments(5).filter((c) => c.body.startsWith(CARD_MARKER));

  it('never moves or replaces the card, before or after it is posted', async () => {
    const w = await world();
    w.link(w.ann, 601);
    // A reply before any card: the card makes its own comment, and leaves the reply alone.
    await w.deliver('pull_request_review', w.review({ id: 601 }, '/mypi rule First.'));
    const before = w.replies()[0]!.body;
    await post(w);
    expect(cardComment(w)).toHaveLength(1);
    const card = cardComment(w)[0]!;
    expect(w.replies()).toEqual([expect.objectContaining({ body: before })]);
    // A reply after the card is a comment of its own; the card's text and place stay.
    const cardBody = card.body;
    await w.deliver('pull_request_review', w.review({ id: 601 }, '/mypi rule Second.'));
    expect(w.replies()).toHaveLength(2);
    expect(cardComment(w)).toEqual([expect.objectContaining({ id: card.id, body: cardBody })]);
    // The card written again edits its own comment, never a reply.
    w.hub.state.pulls.get(5)!.commits.push(hex());
    await post(w);
    expect(cardComment(w)).toEqual([expect.objectContaining({ id: card.id })]);
    expect(w.replies().map((c) => c.body.split('\n')[0])).toEqual([RULE_MARKER, RULE_MARKER]);
    expect(w.replies()[0]!.body).toBe(before);
    expect(w.all<{ comment: string }>('SELECT comment FROM github_cards WHERE number = 5')).toEqual(
      [{ comment: String(card.id) }],
    );
  });

  it('keeps to its limits: 10 rules a person, 30 a repository, the installation’s hour', async () => {
    const w = await world();
    w.link(w.ann, 601);
    w.link(w.bob, 602);
    const rules = (from: number, n: number) =>
      Array.from({ length: n }, (_, i) => `/mypi rule Rule number ${from + i} of the hour.`).join(
        '\n',
      );
    for (let i = 0; i < 4; i++)
      await w.deliver('pull_request_review', w.review({ id: 601 }, rules(i * 3, 3)));
    // Ann's 11th and 12th rule are over her hour.
    expect(w.notes()).toHaveLength(RULE_LIMITS.person);
    expect(w.replies().at(-1)!.body).toContain('Not added: too many rules in the last hour.');
    // The repository's limit counts everyone's.
    const before = { ...RULE_LIMITS };
    Object.assign(RULE_LIMITS, { repository: RULE_LIMITS.person });
    try {
      await w.deliver('pull_request_review', w.review({ id: 602 }, rules(100, 3)));
    } finally {
      Object.assign(RULE_LIMITS, before);
    }
    expect(w.notes().filter((n) => n.author === w.bob.id)).toHaveLength(0);
    // Replies count in the installation's hour: once it is spent, the rule is kept, unanswered.
    const replies = w.replies().length;
    startLimits(w.ctx).cards = 0;
    await w.deliver('pull_request_review', w.review({ id: 602 }, '/mypi rule Over the budget.'));
    expect(w.replies()).toHaveLength(replies);
    expect(w.notes().map((n) => n.text)).toContain('Over the budget.');
    expect(logs.join('')).toContain(
      'A reply to rules in a review was not written: the account’s calls to GitHub for this hour are spent.',
    );
  });

  it('keeps the rule when its reply cannot be written, and says so in fixed words', async () => {
    const w = await world();
    w.link(w.ann, 601);
    w.hub.state.script.push({
      match: /^POST \/repos\/acme\/api\/issues\/5\/comments$/,
      status: 403,
    });
    await w.deliver('pull_request_review', w.review({ id: 601 }, '/mypi rule Kept anyway.'));
    expect(w.notes().map((n) => n.text)).toEqual(['Kept anyway.']);
    expect(w.replies()).toEqual([]);
    expect(logs.join('')).toContain(
      'The App could not write its reply to rules in a review. The rules themselves were kept.',
    );
    expect(logs.join('')).not.toContain(MARK);
  });
});

describe('the feature', () => {
  it('is in /v1/info while an App is set', async () => {
    const w = await world();
    const info = (await (await fetch(`${w.server.base}/v1/info`)).json()) as { features: string[] };
    expect(info.features).toContain('review-rules');
    // A rule's places and the card's version 2 come with K4 (0.34), App or not.
    expect(info.features).toEqual(expect.arrayContaining(['note-paths', 'evidence-2']));
    const plain = await cloudServer(join(dir.path, 'plain'));
    servers.push(plain);
    const without = (await (await fetch(`${plain.base}/v1/info`)).json()) as { features: string[] };
    expect(without.features).not.toContain('review-rules');
    expect(without.features).toEqual(expect.arrayContaining(['note-paths', 'evidence-2']));
  });
});
