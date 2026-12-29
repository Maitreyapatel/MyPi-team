// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { createHmac, generateKeyPairSync, randomBytes } from 'node:crypto';
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CARD_MARKER,
  cardSummary,
  cardText,
  evidenceProblem,
  evidenceV1,
  readCard,
  renderCard,
  type CardNow,
  type CardView,
  type Evidence,
  type EvidenceFile,
  type EvidenceV1,
  type EvidenceV2,
} from '@mypi/protocol';
import { ensurePersonal, exportTeam, joinTeam, openDb } from '@mypi/platform';
import { CLEAN_LIMITS, findCardsToClean } from '../../packages/platform/src/card-clean.js';
import {
  GITHUB_CALLS,
  GITHUB_ENV,
  type GithubEnv,
} from '../../packages/platform/src/github-app.js';
import {
  CARD_LIMITS,
  cardsIdle,
  NOT_SERVED_MEMBER,
  NOT_SERVED_WORDS,
} from '../../packages/platform/src/github-cards.js';
import { hintLimits, installationHintsIdle } from '../../packages/platform/src/github-events.js';
import {
  connectInstallation,
  disconnectInstallation,
} from '../../packages/platform/src/github-installations.js';
import {
  callsThisHour,
  startLimits,
  stopStartingPoints,
} from '../../packages/platform/src/github-start.js';
import { mergeProject } from '../../packages/platform/src/records.js';
import type { TeamResults } from '../../packages/platform/src/results.js';
import {
  app,
  cloudServer,
  note,
  op,
  signInComputer,
  signUp,
  v1,
  type Person,
} from '../helpers/cloud.js';
import { tempDir } from '../helpers/tmp.js';

// The evidence card (0.33, K3): a member's computer sends a record, and the server writes the
// card on the pull request as the App. GitHub is a stand-in through `fetch`: no network, no real
// key. The App's key and its webhook secret are made here, per run.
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
/** Stands in for what GitHub sends that the server must never keep: a title, a description. */
const MARK = `zq${randomBytes(6).toString('hex')}`;
/** A word the card shows as it is (a run of hex digits gets a break, as GitHub would link it). */
const WORD = 'quokkalantern';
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

/** Every call any stand-in in this file was asked: each must be on the fixed list. */
const everyCall: { method: string; url: string }[] = [];

interface Pr {
  number: number;
  full: string;
  branch: string;
  commits: string[];
  state: 'open' | 'closed';
  title: string;
  fork: boolean;
  /** GitHub's number for the repository it belongs to, when not the repository's own. */
  baseId: number | null;
  /** Closed by a merge. */
  merged?: boolean;
  updated: number;
}
interface Comment {
  id: number;
  body: string;
  user: { login: string; type: string; id: number };
  performed_via_github_app: { id: number } | null;
}
interface Check {
  id: number;
  repo: string;
  head_sha: string;
  name: string;
  status: string;
  conclusion: string;
  details_url: string;
  output: { title: string; summary: string };
}

/** GitHub's API, as far as the card asks it. */
function standIn() {
  const calls: { method: string; path: string; url: string }[] = [];
  const state = {
    tokens: 0,
    next: 1000,
    installed: new Map<string, Record<string, unknown>>([
      [
        '77',
        {
          id: 77,
          app_id: APP_ID,
          account: { login: 'acme', type: 'Organization', id: 31 },
          repository_selection: 'all',
          suspended_at: null,
        },
      ],
    ]),
    /**
     * Repositories: GitHub's number, whether GitHub says they are private (undefined: not said),
     * and their `visibility` when GitHub says it.
     */
    repos: new Map<string, { id: number; private: boolean | undefined; visibility?: string }>([
      ['acme/api', { id: 1, private: true }],
    ]),
    pulls: new Map<string, Pr>(),
    comments: new Map<string, Comment[]>(),
    checks: [] as Check[],
    /** Answers given first to calls that match `METHOD /path`, each once. */
    script: [] as { match: RegExp; status: number }[],
    /** Run once before a matching call is answered. */
    before: [] as { match: RegExp; run: () => void }[],
  };
  const repoJson = (full: string, id?: number) => {
    const known = state.repos.get(full) ?? { id: 999, private: true };
    return {
      id: id ?? known.id,
      full_name: full,
      name: full.split('/')[1],
      owner: { login: full.split('/')[0], id: 31 },
      description: `${MARK} repository description`,
      ...(known.private === undefined ? {} : { private: known.private }),
      ...(known.visibility === undefined ? {} : { visibility: known.visibility }),
    };
  };
  const pullJson = (p: Pr) => ({
    id: 9000 + p.number,
    number: p.number,
    state: p.state,
    title: p.title,
    body: `${MARK} description`,
    user: { login: `${MARK}-author`, id: 5 },
    draft: false,
    created_at: iso(NOW - DAY),
    updated_at: iso(p.updated),
    closed_at: p.state === 'closed' ? iso(p.updated) : null,
    merged_at: p.merged ? iso(p.updated) : null,
    head: {
      ref: p.branch,
      sha: p.commits.at(-1),
      repo: p.fork ? repoJson('mallory/api', 666) : repoJson(p.full),
    },
    base: { ref: 'main', sha: hex(), repo: repoJson(p.full, p.baseId ?? undefined) },
  });
  const page = (list: unknown[], at: URL) => {
    const per = Number(at.searchParams.get('per_page') ?? 30);
    const n = Number(at.searchParams.get('page') ?? 1);
    return list.slice((n - 1) * per, n * per);
  };
  const stub = (async (input: string | URL | Request, init?: RequestInit) => {
    const at = new URL(String(input));
    const method = init?.method ?? 'GET';
    const line = `${method} ${at.pathname}`;
    calls.push({ method, path: at.pathname, url: String(input) });
    everyCall.push({ method, url: `${at.origin}${at.pathname}` });
    const hook = state.before.findIndex((one) => one.match.test(line));
    if (hook >= 0) state.before.splice(hook, 1)[0]!.run();
    const planned = state.script.findIndex((one) => one.match.test(line));
    if (planned >= 0) {
      const { status } = state.script.splice(planned, 1)[0]!;
      return json({ message: `${MARK} refusal from GitHub` }, status);
    }
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    const one = /^\/app\/installations\/(\d+)$/.exec(at.pathname);
    if (method === 'GET' && one) {
      const found = state.installed.get(one[1]!);
      return found ? json(found) : json({ message: 'Not Found' }, 404);
    }
    if (method === 'POST' && /^\/app\/installations\/\d+\/access_tokens$/.test(at.pathname))
      return json(
        {
          token: `ghs_${randomBytes(8).toString('hex')}-${++state.tokens}`,
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
        },
        201,
      );
    const repo = /^\/repos\/([^/]+\/[^/]+)(\/.*)$/.exec(at.pathname);
    if (!repo || !state.repos.has(repo[1]!)) return json({ message: 'Not Found' }, 404);
    const full = repo[1]!;
    const rest = repo[2]!;
    if (method === 'GET' && rest === '/pulls') {
      const [owner, branch] = (at.searchParams.get('head') ?? ':').split(/:(.*)/s);
      const open = at.searchParams.get('state') === 'open';
      return json(
        page(
          [...state.pulls.values()]
            .filter(
              (p) =>
                p.full === full &&
                (!branch || (p.branch === branch && !p.fork && owner === full.split('/')[0])) &&
                (!open || p.state === 'open'),
            )
            .map(pullJson),
          at,
        ),
      );
    }
    const number = /^\/pulls\/(\d+)(\/commits)?$/.exec(rest);
    if (method === 'GET' && number) {
      const p = state.pulls.get(`${full}#${number[1]}`);
      if (!p) return json({ message: 'Not Found' }, 404);
      return number[2]
        ? json(
            page(
              p.commits.map((sha) => ({ sha, commit: { message: `${MARK} message` } })),
              at,
            ),
          )
        : json(pullJson(p));
    }
    const thread = /^\/issues\/(\d+)\/comments$/.exec(rest);
    if (thread) {
      const key = `${full}#${thread[1]}`;
      if (!state.pulls.has(key)) return json({ message: 'Not Found' }, 404);
      const list = state.comments.get(key) ?? [];
      state.comments.set(key, list);
      if (method === 'GET') return json(page(list, at));
      if (method === 'POST') {
        const made: Comment = {
          id: ++state.next,
          body: String(body.body),
          user: BOT,
          performed_via_github_app: { id: APP_ID },
        };
        list.push(made);
        return json(made, 201);
      }
    }
    const edit = /^\/issues\/comments\/(\d+)$/.exec(rest);
    if (method === 'PATCH' && edit) {
      for (const [key, list] of state.comments) {
        const found = key.startsWith(`${full}#`) && list.find((c) => c.id === Number(edit[1]));
        if (found) {
          found.body = String(body.body);
          return json(found);
        }
      }
      return json({ message: 'Not Found' }, 404);
    }
    if (method === 'DELETE' && edit) {
      for (const [key, list] of state.comments) {
        const at = key.startsWith(`${full}#`)
          ? list.findIndex((c) => c.id === Number(edit[1]))
          : -1;
        if (at >= 0) {
          list.splice(at, 1);
          return new Response(null, { status: 204 });
        }
      }
      return json({ message: 'Not Found' }, 404);
    }
    if (method === 'POST' && rest === '/check-runs') {
      const made = { ...(body as unknown as Check), id: ++state.next, repo: full };
      state.checks.push(made);
      return json(made, 201);
    }
    const check = /^\/check-runs\/(\d+)$/.exec(rest);
    if (method === 'PATCH' && check) {
      const found = state.checks.find((c) => c.id === Number(check[1]) && c.repo === full);
      if (!found) return json({ message: 'Not Found' }, 404);
      Object.assign(found, body);
      return json(found);
    }
    return json({ message: 'Not Found' }, 404);
  }) as typeof fetch;
  /** Open a pull request on GitHub (no event is sent). */
  const open = (number: number, over: Partial<Pr> = {}) => {
    const p: Pr = {
      number,
      full: 'acme/api',
      branch: 'feature/parser',
      commits: [hex()],
      state: 'open',
      title: `${MARK} title`,
      fork: false,
      baseId: null,
      updated: NOW - DAY,
      ...over,
    };
    state.pulls.set(`${p.full}#${number}`, p);
    return p;
  };
  const pr = (number: number, full = 'acme/api') => state.pulls.get(`${full}#${number}`)!;
  /** A push: a new commit on the branch, a second later. */
  const push = (number: number, sha = hex()) => {
    const p = pr(number);
    p.commits.push(sha);
    p.updated += 1000;
    return sha;
  };
  /** A forced push: the commits are these now. */
  const force = (number: number, commits: string[]) => {
    const p = pr(number);
    p.commits = commits;
    p.updated += 1000;
  };
  const comments = (number: number, full = 'acme/api') =>
    state.comments.get(`${full}#${number}`) ?? [];
  /** The calls that wrote something on GitHub. */
  const writes = () =>
    calls
      .filter((c) => c.method !== 'GET' && !c.path.startsWith('/app/'))
      .map((c) => `${c.method} ${c.path}`);
  return { fetch: stub, calls, state, open, pr, push, force, comments, writes, pullJson, repoJson };
}

let dir: { path: string; cleanup: () => Promise<void> };
let kept: Record<string, string | undefined>;
let logs: string[];
let servers: { close: () => Promise<unknown> }[];
beforeEach(async () => {
  dir = await tempDir('mypi-evidence-');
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

const FILES: EvidenceFile[] = [
  { path: 'src/parser.ts', id: hex() },
  { path: 'test/parser.test.ts', id: hex() },
];
/** A run's record that passed its tests on `head`, for the branch `feature/parser`. */
function record(head: string, over: Partial<EvidenceV1> = {}): EvidenceV1 {
  return {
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
    ...over,
  };
}
/** No check ran: the card says none. */
const unchecked = (head: string, over: Partial<EvidenceV1> = {}) =>
  record(head, { checks: [], gaps: [], ...over });
/** The code on the computer: `head` checked out, the same files as the record covers. */
const code = (head: string, files = FILES) => ({ head, files, total: files.length });
const computer = (head: string, files = FILES): CardNow => ({
  by: 'computer',
  ...code(head, files),
});
/** The view a comment is rendered with: on pull request 5 unless a test says otherwise. */
const view = (now: CardNow, over: Partial<CardView> = {}): CardView => ({
  now,
  title: null,
  pr: 5,
  notes: 'lines',
  ...over,
});

interface Team {
  id: string;
  slug: string;
}
let deliveries = 0;
let worlds = 0;
/**
 * A cloud server with an App; Ann's open team Acme with Bob in it, and two projects: `api` on
 * GitHub and `site` elsewhere. `connect()` gives Acme installation 77 with `acme/api` (GitHub's
 * number 1) on its list.
 */
async function world(options: { app?: boolean } = {}) {
  const hub = standIn();
  const folder = join(dir.path, `world-${++worlds}`);
  const settings = {
    fetch: hub.fetch,
    ...(options.app === false ? {} : { githubEnv: appEnv() }),
  };
  const server = await cloudServer(folder, settings);
  servers.push(server);
  /** Stop the server and start it again on its data, as an update does. */
  const startAgain = async (from: { close: () => Promise<unknown> } = server) => {
    await from.close();
    const next = await cloudServer(folder, settings);
    servers.push(next);
    return next;
  };
  const { ctx } = server;
  const { db } = ctx;
  stopStartingPoints(ctx);
  hintLimits(ctx).gapMs = 0;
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
  const bob = await signUp(server, 'Bob');
  joinTeam(db, team.id, bob.id);
  const connect = (
    to: string = team.id,
    repos: [name: string, number: number][] = [['acme/api', 1]],
    by: string = ann.id,
    suspended = false,
  ) =>
    connectInstallation(
      db,
      to,
      { id: '77', account: 'acme', kind: 'organisation', repos: 'all', suspended },
      by,
      { repos: repos.map(([repo, id]) => ({ repo, id: String(id) })), total: repos.length },
    );
  const post = (who: { token: string }, body: unknown, where = projects.api) =>
    v1<Record<string, unknown>>(server.base, who.token, 'POST', `projects/${where}/evidence`, body);
  const ask = (who: { token: string }, query: string, where = projects.api) =>
    v1<Record<string, unknown>>(
      server.base,
      who.token,
      'GET',
      `projects/${where}/evidence?${query}`,
    );
  const repeat = (who: { token: string }, body: unknown, where = projects.api) =>
    v1<Record<string, unknown>>(
      server.base,
      who.token,
      'POST',
      `projects/${where}/evidence/repeat`,
      body,
    );
  /** The team has the notes a record names: a card shows only those (0.34.2). */
  const has = async <E extends Evidence>(e: E, where = projects.api) => {
    const lines = e.relied.shared.map(({ text }, i) => ({
      uid: `n_${worlds}_${i}`,
      patch: note(text),
    }));
    const rules = (e.v === 2 ? e.rules : []).map(({ uid, first, paths }) => ({
      uid,
      patch: note(first, { type: 'convention', paths }),
    }));
    const ops = [...lines, ...rules].map((one) => op(where, { kind: 'note', ...one }));
    const sent = await v1<{ results: { ok: boolean }[] }>(
      server.base,
      ann.token,
      'POST',
      'push',
      { ops },
      3,
    );
    expect(sent.body.results.every((result) => result.ok)).toBe(true);
    return e;
  };
  const all = <T = Record<string, unknown>>(sql: string, ...args: (string | number)[]) =>
    db.prepare(sql).all(...args) as T[];
  const cards = () => all('SELECT * FROM github_cards ORDER BY id');
  const audits = () =>
    all<{ action: string; actor: string | null; project: string; target: string }>(
      "SELECT action, actor, project, target FROM audit WHERE action LIKE 'evidence.%' ORDER BY seq",
    );
  /** One delivery from GitHub, signed, and everything the server does after it. */
  const deliver = async (event: string, payload: unknown) => {
    const raw = JSON.stringify(payload);
    const res = await fetch(`${server.base}/github/webhook`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'user-agent': 'GitHub-Hookshot/test',
        'x-github-event': event,
        'x-github-delivery': `delivery-${++deliveries}-${Date.now()}`,
        'x-hub-signature-256': sign(raw),
      },
      body: raw,
    });
    expect(res.status).toBe(200);
    await installationHintsIdle(ctx);
    await cardsIdle(ctx);
  };
  /** A pull request event, as GitHub sends it for what the stand-in holds now. */
  const pullEvent = (action: string, number: number, over: Record<string, unknown> = {}) => ({
    action,
    number,
    pull_request: hub.pullJson(hub.pr(number)),
    repository: hub.repoJson('acme/api'),
    installation: { id: 77, node_id: 'MDIzOk' },
    sender: { login: `${MARK}-sender`, id: 6 },
    ...over,
  });
  /** Every row of every table, as text: what a copy of the database would give away. */
  const everything = () =>
    all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
      .filter(({ name }) => !/^notes_fts/.test(name))
      .map(({ name }) => `${name}: ${JSON.stringify(all(`SELECT * FROM "${name}"`))}`)
      .join('\n');
  const events = vi.spyOn(ctx.live, 'send');
  const told = () =>
    events.mock.calls
      .filter(([, kind]) => kind === 'evidence')
      .map(([where, , data]) => ({
        project: where,
        ...(data as Record<string, unknown>),
      }));
  return {
    hub,
    server,
    startAgain,
    ctx,
    db,
    ann,
    bob,
    team,
    project,
    projects,
    connect,
    has,
    post,
    ask,
    repeat,
    all,
    cards,
    audits,
    deliver,
    pullEvent,
    everything,
    told,
  };
}
type World = Awaited<ReturnType<typeof world>>;
/** Ann's card on pull request 5 of `acme/api`, posted from her laptop: the start of many tests. */
async function posted(w: World, over: Partial<EvidenceV1> = {}) {
  w.connect();
  const p = w.hub.open(5);
  const head = p.commits.at(-1)!;
  const e = record(head, over);
  const res = await w.post(w.ann, { evidence: e, now: code(head) });
  expect(res.status).toBe(200);
  return { p, head, e, res };
}
const commentUrl = (number: number, id: number) =>
  `${WEB}/acme/api/pull/${number}#issuecomment-${id}`;
/** A text from GitHub or a record, outside its code spans: what GitHub would render as markdown. */
const rendered = (text: string) => text.replace(/``.*?``/gs, '').replace(/`[^`\n]*`/g, '');

describe('POST /v1/projects/:id/evidence', () => {
  it('posts a run’s card as the App: the renderer’s text, a success check, and the answer', async () => {
    const w = await world();
    const { head, e, res } = await posted(w);
    const [comment] = w.hub.comments(5);
    expect(w.hub.comments(5)).toHaveLength(1);
    expect(res.body).toEqual({
      state: 'posted',
      status: 'complete',
      pr: 5,
      url: commentUrl(5, comment!.id),
    });
    // The server rendered it: the comment is exactly the card for this record and this code.
    expect(comment!.body).toBe(renderCard(e, view(computer(head))));
    expect(comment!.body.startsWith(CARD_MARKER)).toBe(true);
    // Not repeated yet: the card says how, with this pull request's number.
    expect(comment!.body).toContain('To repeat it: `mypi evidence repeat 5`');
    expect(w.hub.state.checks).toEqual([
      expect.objectContaining({
        name: 'MyPi evidence',
        head_sha: head,
        status: 'completed',
        conclusion: 'success',
        details_url: commentUrl(5, comment!.id),
      }),
    ]);
    const check = w.hub.state.checks[0]!;
    // The check run's summary is the card's without the repeat line.
    const lines = cardSummary(e, view(computer(head), { pr: null }));
    expect(check.output.title).toBe('MyPi evidence: complete');
    expect(check.output.title).toBe(lines[0]);
    expect(check.output.summary).toBe(
      [...lines.slice(1), '', `[The card on the pull request](${commentUrl(5, comment!.id)})`].join(
        '\n',
      ),
    );
    expect(check.output.summary).not.toContain('mypi evidence repeat');
    expect(check.output.summary).toContain(`(${commentUrl(5, comment!.id)})`);
    expect(check.output.summary.length).toBeLessThan(2000);
    // What the computer reads back, and what it was told.
    expect((await w.ask(w.ann, 'branch=feature/parser')).body).toEqual({
      state: 'posted',
      status: 'complete',
      why: [],
      pr: 5,
      url: commentUrl(5, comment!.id),
      head,
      marked: false,
    });
    expect(w.told()).toEqual([
      {
        project: w.projects.api,
        author: w.ann.id,
        branch: 'feature/parser',
        state: 'posted',
        status: 'complete',
        pr: 5,
        url: commentUrl(5, comment!.id),
        head,
        marked: false,
      },
    ]);
    // One row, as the brief lists it, and the first post's audit row.
    expect(w.cards()).toEqual([
      expect.objectContaining({
        project: w.projects.api,
        repo: 'github.com/acme/api',
        repo_id: '1',
        number: 5,
        branch: 'feature/parser',
        author: w.ann.id,
        head,
        status: 'complete',
        why: '[]',
        marked: 0,
        notes: 'lines',
        comment: String(comment!.id),
        check_run: String(w.hub.state.checks[0]!.id),
        check_head: head,
        posts: 1,
      }),
    ]);
    expect(JSON.parse(String(w.cards()[0]!.evidence))).toEqual(e);
    expect(w.audits()).toEqual([
      { action: 'evidence.post', actor: w.ann.id, project: w.projects.api, target: '5' },
    ]);
    // GitHub's own text (titles, descriptions, names) is kept nowhere, nor is a token logged.
    expect(w.everything()).not.toContain(MARK);
    expect(logs.join('')).not.toMatch(/ghs_|BEGIN RSA/);
    expect(logs.join('')).not.toContain(MARK);
  });

  it('sends the same card again without writing GitHub, and edits the comment for a newer one', async () => {
    const w = await world();
    const { head, e } = await posted(w);
    const first = w.hub.comments(5)[0]!;
    const writes = w.hub.writes().length;
    // The same record, made later: nothing on the card changes, so GitHub is not written.
    const again = await w.post(w.ann, { evidence: { ...e, made: NOW + 1 }, now: code(head) });
    expect(again.body).toMatchObject({ state: 'posted', status: 'complete', pr: 5 });
    expect(w.hub.writes()).toHaveLength(writes);
    expect(w.cards()[0]!.posts).toBe(1);
    // A newer record with another check: the stored comment is edited, the same commit's check too.
    const newer = {
      ...e,
      made: NOW + 2,
      checks: [...e.checks, { ...e.checks[0]!, command: 'pnpm lint', kind: 'lint' as const }],
    };
    await w.post(w.ann, { evidence: newer, now: code(head) });
    expect(w.hub.comments(5)).toHaveLength(1);
    expect(w.hub.comments(5)[0]!.body).toBe(renderCard(newer, view(computer(head))));
    expect(w.hub.writes().slice(writes)).toEqual([
      `PATCH /repos/acme/api/issues/comments/${first.id}`,
      `PATCH /repos/acme/api/check-runs/${w.hub.state.checks[0]!.id}`,
    ]);
    expect(w.hub.state.checks).toHaveLength(1);
    expect(w.cards()[0]!.posts).toBe(2);
  });

  it('a session’s card shows the pull request’s title, which is kept in no table', async () => {
    const w = await world();
    w.connect();
    const title = `${WORD} ${MARK} @octocat #12 [link](https://evil.example/x) <img src=x>`;
    const p = w.hub.open(5, { title });
    const head = p.commits.at(-1)!;
    const e = record(head, { source: 'session', ref: 'session-1', goal: null });
    const res = await w.post(w.ann, { evidence: e, now: code(head) });
    expect(res.body).toMatchObject({ state: 'posted', status: 'complete' });
    const body = w.hub.comments(5)[0]!.body;
    expect(body).toBe(renderCard(e, view(computer(head), { title })));
    expect(body).toContain(`**Pull request:** ${WORD}`);
    // Escaped by the renderer: no mention, reference, link or HTML from GitHub's text.
    const shown = rendered(cardText(body));
    expect(shown).not.toMatch(/@octocat|#\d|(?<!\\)\]\(|(?<!\\)<img|https:\/\/evil/);
    // The title is used, and kept nowhere: not in the card's row, nor in any other table.
    expect(w.everything()).not.toContain(MARK);
    expect(w.everything()).not.toContain(WORD);
  });

  it('posts no mention, link, image or HTML from a hostile string in any text field', async () => {
    const w = await world();
    w.connect();
    const H =
      '@octocat #12 acme/api#3 [link](https://evil.example/x) ![img](https://evil.example/i.png) <img src=x onerror=1> <b>bold</b> <!-- c --> https://evil.example/raw `tick` | cell |';
    const name = H.slice(0, 120);
    const p = w.hub.open(5, { branch: 'feature/@octocat', title: H });
    const head = p.commits[0]!;
    const files = [{ path: 'src/@octocat/<img src=x>.ts', id: hex() }];
    const e = record(head, {
      ref: H.slice(0, 200),
      goal: H,
      branch: 'feature/@octocat',
      covers: { commit: head, files, total: 1 },
      checks: [
        { command: H, kind: 'test', result: 'passed', why: null, afterLastEdit: true, at: NOW },
      ],
      measure: {
        metric: name,
        direction: 'minimize',
        baseline: 2,
        best: 1,
        pairs: 3,
        noise: 0.1,
        verdict: 'confirmed',
        line: H,
      },
      tried: [{ change: H.slice(0, 200), expected: 1, measured: 1, result: 'kept' }],
      opinion: { model: name, verdict: 'pass', reasons: [H], commit: head },
      relied: { shared: [{ text: H.slice(0, 200), author: name, at: NOW }], private: 1, shown: 2 },
      repeats: [{ by: name, at: NOW, base: 1, head: 1, noise: 0, verdict: 'confirmed' }],
      gaps: [{ kind: 'check-not-run', check: 'lint', command: H }],
      who: { person: name, agent: name, model: name },
      client: '<img src=x>@octocat',
    });
    // The person's name and a repeat's come from this server's accounts: hostile there too.
    w.db.prepare('UPDATE users SET name = ? WHERE id IN (?, ?)').run(name, w.ann.id, w.bob.id);
    const res = await w.post(w.ann, { evidence: e, now: code(head, files) });
    expect(res.body).toMatchObject({ state: 'posted', status: 'complete' });
    const repeat = { base: 1, head: 1, noise: 0, verdict: 'confirmed', at: NOW };
    expect((await w.repeat(w.bob, { pr: 5, head, repeat })).status).toBe(200);
    const kept = JSON.parse(String(w.cards()[0]!.evidence)) as EvidenceV1;
    expect(kept.who.person).toBe(name);
    expect(kept.repeats.map((r) => r.by)).toEqual([name]);
    const body = w.hub.comments(5)[0]!.body;
    expect(body).toBe(renderCard(kept, view(computer(head, files))));
    // The card's own HTML aside (its marker, `<details>`, `<b>`), none of the record's.
    const bad = /@octocat|#\d|(?<!\\)\]\(|(?<!\\)<(img|b>bold|!-- c)|https:\/\/evil/;
    expect(rendered(cardText(body))).not.toMatch(bad);
    const check = w.hub.state.checks[0]!;
    expect(check.output.title).toBe('MyPi evidence: complete');
    const summary = check.output.summary.split('\n').slice(0, -1).join('\n');
    expect(rendered(summary)).not.toMatch(bad);
    expect(check.output.summary.split('\n').at(-1)).toBe(
      `[The card on the pull request](${commentUrl(5, w.hub.comments(5)[0]!.id)})`,
    );
  });

  it('judges partial and none as neutral checks, never failure', async () => {
    const w = await world();
    w.connect();
    const p = w.hub.open(5);
    const head = p.commits.at(-1)!;
    // A file changed after the check: partial.
    const changed = [{ path: 'src/parser.ts', id: hex() }, FILES[1]!];
    const partial = record(head, { made: NOW + 1 });
    const one = await w.post(w.ann, { evidence: partial, now: code(head, changed) });
    expect(one.body).toMatchObject({ state: 'posted', status: 'partial' });
    expect(w.hub.comments(5)[0]!.body).toBe(renderCard(partial, view(computer(head, changed))));
    expect(w.hub.state.checks.at(-1)!.conclusion).toBe('neutral');
    expect((await w.ask(w.ann, 'branch=feature/parser')).body).toMatchObject({
      status: 'partial',
      why: ['files-changed'],
    });
    // No check at all, on Bob's branch's pull request: none.
    const q = w.hub.open(6, { branch: 'feature/lexer' });
    const none = unchecked(q.commits[0]!, { branch: 'feature/lexer' });
    const two = await w.post(w.bob, { evidence: none, now: code(q.commits[0]!) });
    expect(two.body).toMatchObject({ state: 'posted', status: 'none', pr: 6 });
    expect(w.hub.state.checks.at(-1)!.conclusion).toBe('neutral');
    expect(w.hub.state.checks.map((c) => c.conclusion)).not.toContain('failure');
    // A failed check makes the card partial, still neutral.
    const failed = record(head, {
      made: NOW + 2,
      checks: [
        ...partial.checks,
        { ...partial.checks[0]!, command: 'pnpm lint', kind: 'lint', result: 'failed' },
      ],
    });
    await w.post(w.ann, { evidence: failed, now: code(head) });
    expect(w.hub.state.checks.map((c) => c.conclusion)).toEqual(['neutral', 'neutral']);
    expect((await w.ask(w.ann, 'branch=feature/parser')).body).toMatchObject({
      status: 'partial',
      why: ['failed'],
    });
  });

  it('takes the repository and installation from the project, never from the body', async () => {
    const w = await world();
    w.connect();
    const p = w.hub.open(5);
    const head = p.commits[0]!;
    w.hub.state.repos.set('mallory/api', { id: 66, private: true });
    w.hub.open(5, { full: 'mallory/api' });
    const res = await w.post(w.ann, {
      evidence: record(head),
      now: code(head),
      installation: 99,
      owner: 'mallory',
      repo: 'mallory/api',
      repoId: 66,
      comment: 4321,
      checkRun: 4322,
      markdown: `${MARK} text to post`,
    });
    expect(res.body).toMatchObject({ state: 'posted', pr: 5 });
    expect(w.hub.calls.filter((c) => c.path.includes('mallory'))).toEqual([]);
    expect(w.hub.calls.filter((c) => /\/(99|4321|4322)\b/.test(c.path))).toEqual([]);
    expect(w.hub.comments(5)[0]!.body).not.toContain(MARK);
  });
});

describe('what the server refuses, each in one sentence', () => {
  it('refuses where MyPi does not post: no App, not GitHub, not connected, suspended, not covered', async () => {
    const none = await world({ app: false });
    const head = hex();
    const body = { evidence: record(head), now: code(head) };
    expect(await none.post(none.ann, body)).toEqual({
      status: 409,
      body: { error: { message: NOT_SERVED_WORDS['no-app'] } },
    });
    const info = await v1<{ features: string[] }>(none.server.base, none.ann.token, 'GET', 'info');
    expect(info.body.features).toContain('run-evidence');
    expect(info.body.features).not.toContain('evidence-post');
    await none.server.close();

    const w = await world();
    const features = await v1<{ features: string[] }>(w.server.base, w.ann.token, 'GET', 'info');
    expect(features.body.features).toEqual(
      expect.arrayContaining(['run-evidence', 'evidence-post']),
    );
    w.hub.open(5, { commits: [head] });
    // The project is not on GitHub.
    expect(
      await w.post(
        w.ann,
        { evidence: record(head, { repo: 'gitlab.com/acme/site' }), now: code(head) },
        w.projects.site,
      ),
    ).toEqual({ status: 409, body: { error: { message: NOT_SERVED_WORDS['not-github'] } } });
    // Not connected: a team owner reads why, a member reads the members' sentence.
    expect((await w.post(w.ann, body)).body).toEqual({
      error: { message: NOT_SERVED_WORDS['not-connected'] },
    });
    expect((await w.post(w.bob, body)).body).toEqual({ error: { message: NOT_SERVED_MEMBER } });
    // Connected, but nobody showed this repository: not covered.
    w.connect(w.team.id, [['acme/tool', 2]]);
    expect((await w.post(w.ann, body)).body).toEqual({
      error: { message: NOT_SERVED_WORDS['not-covered'] },
    });
    expect(NOT_SERVED_WORDS['not-covered']).toContain(
      'A team owner who can write to this repository on GitHub presses Refresh under Settings, GitHub.',
    );
    // Suspended on GitHub.
    w.connect(w.team.id, [['acme/api', 1]], w.ann.id, true);
    expect((await w.post(w.ann, body)).body).toEqual({
      error: { message: NOT_SERVED_WORDS.suspended },
    });
    expect((await w.post(w.bob, body)).body).toEqual({ error: { message: NOT_SERVED_MEMBER } });
    // Nothing was asked of GitHub's repositories, and nothing was written.
    expect(w.hub.calls.filter((c) => c.path.startsWith('/repos/'))).toEqual([]);
    expect(w.cards()).toEqual([]);
  });

  it('refuses an outsider, a signed-out caller and a merged project before anything else', async () => {
    const w = await world();
    w.connect();
    const head = w.hub.open(5).commits[0]!;
    const body = { evidence: record(head), now: code(head) };
    const eve = await signUp(w.server, 'Eve');
    // Eve's own team has a project with the same key: it gives her nothing of Acme's.
    const theirs = await app<Team>(w.server.base, eve.cookie, 'POST', 'teams', { name: 'Eve Co' });
    const eves = await w.project(eve, 'api', 'github.com/acme/api', theirs.body.id);
    expect(await w.post(eve, body)).toEqual({
      status: 404,
      body: { error: { message: 'You are not a member of this project.' } },
    });
    expect((await w.post(eve, body, eves)).body).toEqual({
      error: { message: NOT_SERVED_WORDS['not-connected'] },
    });
    const out = await fetch(`${w.server.base}/v1/projects/${w.projects.api}/evidence`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-mypi-api': '2' },
      body: JSON.stringify(body),
    });
    expect(out.status).toBe(401);
    // A project merged into another points there; it posts nothing.
    const other = await w.project(w.ann, 'other', 'github.com/acme/other');
    mergeProject(w.db, w.projects.api, other, w.ann.id);
    expect(await w.post(w.ann, body)).toEqual({
      status: 409,
      body: { error: { message: 'This project was merged into another one.' } },
    });
    expect(w.hub.calls.filter((c) => c.path.startsWith('/repos/'))).toEqual([]);
    expect(w.cards()).toEqual([]);
  });

  it('refuses a record that is not valid: a secret, unknown fields, another repository, no branch, no code', async () => {
    const w = await world();
    w.connect();
    const head = w.hub.open(5).commits[0]!;
    const e = record(head);
    const refused = async (body: unknown) => {
      const res = await w.post(w.ann, body);
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      return (res.body as { error: { message: string } }).error.message;
    };
    const token = `ghp_${randomBytes(18).toString('hex')}`;
    expect(
      await refused({
        evidence: { ...e, checks: [{ ...e.checks[0]!, command: `deploy ${token}` }] },
        now: code(head),
      }),
    ).toMatch(/^The evidence field "checks\[0\]\.command" seems to contain/);
    expect(await refused({ evidence: { ...e, extra: 1 }, now: code(head) })).toBe(
      'The evidence has no field "extra".',
    );
    expect(await refused({ now: code(head) })).toBe('The evidence is not an object.');
    expect(
      await refused({ evidence: { ...e, repo: 'github.com/acme/other' }, now: code(head) }),
    ).toBe('The evidence is for another repository than this project.');
    expect(await refused({ evidence: { ...e, branch: null }, now: code(head) })).toBe(
      'The evidence names no branch, so it has no pull request.',
    );
    for (const now of [
      undefined,
      null,
      { head },
      { ...code(head), extra: 1 },
      { head: 5, files: [], total: 0 },
    ])
      expect(await refused({ evidence: e, now })).toBe(
        'Say which code the card was judged against.',
      );
    expect(await refused({ evidence: e, now: { head: 'main', files: [], total: 0 } })).toBe(
      'The commit on the computer is not a commit id.',
    );
    for (const file of [
      { path: '../outside', id: hex() },
      { path: 'src/x.ts', id: 'not-an-id' },
      { path: `keys/${token}`, id: hex() },
      { path: 'src/x.ts', id: hex(), more: 1 },
    ])
      expect(await refused({ evidence: e, now: { head, files: [file], total: 1 } })).toBe(
        'A changed file is not valid, or its path seems to contain a secret.',
      );
    const many = Array.from({ length: 201 }, (_, i) => ({ path: `f${i}.ts`, id: hex() }));
    expect(await refused({ evidence: e, now: { head, files: many, total: 201 } })).toBe(
      'List at most 200 changed files, and count them all in total.',
    );
    expect(await refused({ evidence: e, now: { head, files: FILES, total: 1 } })).toBe(
      'List at most 200 changed files, and count them all in total.',
    );
    expect(await refused({ evidence: e, now: code(head), pr: 'five' })).toBe(
      'Give the pull request as a whole number.',
    );
    // A body over about 96 KB is not read.
    const big = await w.post(w.ann, { evidence: e, now: code(head), pad: 'x'.repeat(100_000) });
    expect(big).toEqual({ status: 400, body: { error: { message: 'Request too large.' } } });
    // An oversized record.
    expect(await refused({ evidence: { ...e, goal: 'g'.repeat(601) }, now: code(head) })).toBe(
      'The evidence field "goal" is not valid.',
    );
    expect(w.hub.calls.filter((c) => c.path.startsWith('/repos/'))).toEqual([]);
    expect(w.cards()).toEqual([]);
  });

  it('refuses a pull request that is not open for the branch, a fork’s, and code not pushed yet', async () => {
    const w = await world();
    w.connect();
    const head = w.hub.open(5).commits[0]!;
    w.hub.open(7, { branch: 'feature/other' });
    const body = { evidence: record(head), now: code(head) };
    expect(await w.post(w.ann, { ...body, pr: 7 })).toEqual({
      status: 409,
      body: { error: { message: 'Pull request 7 is not open for the branch feature/parser.' } },
    });
    // A number nobody has: GitHub's 404 is for that number, not for the repository.
    expect((await w.post(w.ann, { ...body, pr: 9 })).body).toEqual({
      error: { message: 'Pull request 9 is not open for the branch feature/parser.' },
    });
    expect(w.all('SELECT repo FROM team_github_repos')).toEqual([{ repo: 'acme/api' }]);
    // A closed one.
    w.hub.open(8, { state: 'closed', commits: [head] });
    expect((await w.post(w.ann, { ...body, pr: 8 })).body).toEqual({
      error: { message: 'Pull request 8 is not open for the branch feature/parser.' },
    });
    // From a fork, though its branch has the same name.
    w.hub.open(10, { fork: true, commits: [head] });
    expect((await w.post(w.ann, { ...body, pr: 10 })).body).toEqual({
      error: {
        message:
          'That pull request comes from a fork. MyPi posts cards only on branches of the repository itself.',
      },
    });
    // The commit on the computer is not in the pull request: the computer tries again by itself.
    const later = hex();
    expect(await w.post(w.ann, { evidence: record(later), now: code(later) })).toEqual({
      status: 409,
      body: {
        error: {
          message:
            'The commit on your computer is not in pull request 5 yet. Push your branch, then run `mypi evidence` again.',
          code: 'not-pushed',
        },
      },
    });
    expect((await w.post(w.ann, { evidence: record(head), now: code(null as never) })).status).toBe(
      409,
    );
    expect(w.hub.writes()).toEqual([]);
    expect(w.cards()).toEqual([]);
    // Once pushed, the same post goes through.
    w.hub.push(5, later);
    expect((await w.post(w.ann, { evidence: record(later), now: code(later) })).body).toMatchObject(
      { state: 'posted', pr: 5 },
    );
  });

  it('writes nothing on a pull request of another repository under the same name', async () => {
    const w = await world();
    w.connect();
    // GitHub's answer names another repository number (the name passed to another one).
    const head = w.hub.open(5, { baseId: 555 }).commits[0]!;
    const body = { evidence: record(head), now: code(head) };
    expect(await w.post(w.ann, { ...body, pr: 5 })).toEqual({
      status: 409,
      body: { error: { message: NOT_SERVED_WORDS['not-covered'] } },
    });
    expect((await w.post(w.bob, { ...body, pr: 5 })).body).toEqual({
      error: { message: NOT_SERVED_MEMBER },
    });
    // Found by its branch: the list names the other number too.
    expect((await w.post(w.ann, body)).body).toEqual({
      error: { message: NOT_SERVED_WORDS['not-covered'] },
    });
    expect(w.hub.writes()).toEqual([]);
    expect(w.hub.calls.some((c) => c.path.includes('/comments'))).toBe(false);
    expect(w.cards()).toEqual([]);
  });

  it('says the repository is gone only when GitHub answers 404 for the repository itself', async () => {
    const w = await world();
    w.connect();
    const head = hex();
    const body = { evidence: record(head), now: code(head) };
    // GitHub does not know `acme/api` any more: its list of pull requests is a 404.
    w.hub.state.repos.delete('acme/api');
    expect(await w.post(w.ann, body)).toEqual({
      status: 409,
      body: { error: { message: NOT_SERVED_WORDS['not-covered'] } },
    });
    expect(w.all('SELECT repo FROM team_github_repos')).toEqual([]);
    expect(w.hub.calls.filter((c) => c.path.startsWith('/repos/')).map((c) => c.path)).toEqual([
      '/repos/acme/api/pulls',
    ]);
  });

  it('puts GitHub’s refusals in plain words, and never its own', async () => {
    const w = await world();
    w.connect();
    const head = w.hub.open(5).commits[0]!;
    const body = { evidence: record(head), now: code(head) };
    for (const [status, answer] of [
      [429, { status: 429, message: 'GitHub asks MyPi to slow down. MyPi tries again later.' }],
      [403, { status: 429, message: 'GitHub asks MyPi to slow down. MyPi tries again later.' }],
      [
        500,
        {
          status: 502,
          message: 'GitHub could not be reached, or did not answer. MyPi tries again later.',
        },
      ],
    ] as const) {
      w.hub.state.script.push({ match: /^GET \/repos\/acme\/api\/pulls$/, status });
      const res = await w.post(w.ann, body);
      expect(res).toEqual({ status: answer.status, body: { error: { message: answer.message } } });
    }
    // Refused while writing the comment: nothing is kept, and the computer is told.
    w.hub.state.script.push({
      match: /^POST \/repos\/acme\/api\/issues\/5\/comments$/,
      status: 403,
    });
    expect((await w.post(w.ann, body)).status).toBe(429);
    expect(w.cards()).toEqual([]);
    expect(JSON.stringify(logs)).not.toContain(MARK);
    // The check run is refused: the card stands, the next post writes the check.
    w.hub.state.script.push({ match: /^POST \/repos\/acme\/api\/check-runs$/, status: 500 });
    expect((await w.post(w.ann, body)).body).toMatchObject({ state: 'posted' });
    expect(w.hub.state.checks).toEqual([]);
    expect(logs.join('')).toContain('could not write its check');
    await w.post(w.ann, { ...body, evidence: { ...body.evidence, made: NOW + 1 } });
    expect(w.hub.state.checks).toHaveLength(1);
  });

  it('checks again at the moment of writing that the installation still serves the project', async () => {
    const w = await world();
    w.connect();
    const head = w.hub.open(5).commits[0]!;
    // While GitHub answers about the pull request, the repository leaves the team's list.
    w.hub.state.before.push({
      match: /^GET \/repos\/acme\/api\/pulls\/5$/,
      run: () => void w.connect(w.team.id, [['acme/tool', 2]]),
    });
    expect(await w.post(w.ann, { evidence: record(head), now: code(head), pr: 5 })).toEqual({
      status: 409,
      body: { error: { message: NOT_SERVED_WORDS['not-covered'] } },
    });
    expect(w.hub.writes()).toEqual([]);
    expect(w.cards()).toEqual([]);
    w.connect();
    // While GitHub answers about the pull request, the team disconnects the installation.
    w.hub.state.before.push({
      match: /^GET \/repos\/acme\/api\/pulls\/5$/,
      run: () => void disconnectInstallation(w.ctx, w.team.id, '77', w.ann.id),
    });
    expect(await w.post(w.ann, { evidence: record(head), now: code(head), pr: 5 })).toEqual({
      status: 409,
      body: { error: { message: NOT_SERVED_WORDS['not-connected'] } },
    });
    expect(w.hub.writes()).toEqual([]);
    expect(w.cards()).toEqual([]);
  });
});

describe('the comment', () => {
  it('adopts a card comment only when this App wrote it, and leaves look-alikes alone', async () => {
    const w = await world();
    w.connect();
    const head = w.hub.open(5).commits[0]!;
    const like = (id: number, user: Comment['user'], via: Comment['performed_via_github_app']) => ({
      id,
      body: `${CARD_MARKER}\n${MARK} look-alike`,
      user,
      performed_via_github_app: via,
    });
    w.hub.state.comments.set('acme/api#5', [
      // A person who named their account like the App's bot.
      like(501, { login: BOT.login, type: 'User', id: 1 }, null),
      // Another App's bot.
      like(502, { login: 'other-app[bot]', type: 'Bot', id: 2 }, { id: 99 }),
      // This bot's name, but GitHub says another App made it.
      like(503, BOT, { id: 99 }),
    ]);
    await w.post(w.ann, { evidence: record(head), now: code(head) });
    expect(w.hub.writes()).toEqual([
      'POST /repos/acme/api/issues/5/comments',
      'POST /repos/acme/api/check-runs',
    ]);
    for (const id of [501, 502, 503])
      expect(w.hub.comments(5).find((c) => c.id === id)!.body).toContain(MARK);
    // Another pull request holds a card this App wrote before (the row was lost): it is adopted.
    const q = w.hub.open(6, { branch: 'feature/lexer' });
    w.hub.state.comments.set('acme/api#6', [like(601, BOT, { id: APP_ID })]);
    const e = record(q.commits[0]!, { branch: 'feature/lexer' });
    const res = await w.post(w.ann, { evidence: e, now: code(q.commits[0]!) });
    expect(res.body).toMatchObject({ url: commentUrl(6, 601) });
    expect(w.hub.comments(6)).toHaveLength(1);
    expect(w.hub.comments(6)[0]!.body).toBe(
      renderCard(e, view(computer(q.commits[0]!), { pr: 6 })),
    );
  });

  it('edits the stored comment only when it is in the list and the App’s; a deleted one is made again', async () => {
    const w = await world();
    const { head, e } = await posted(w);
    const first = w.hub.comments(5)[0]!;
    // Deleted on GitHub: made again, and the row follows.
    w.hub.state.comments.set('acme/api#5', []);
    const again = await w.post(w.ann, { evidence: { ...e, made: NOW + 1 }, now: code(head) });
    const second = w.hub.comments(5)[0]!;
    expect(second.id).not.toBe(first.id);
    expect(again.body).toMatchObject({ url: commentUrl(5, second.id) });
    expect(w.hub.writes()).not.toContain(`PATCH /repos/acme/api/issues/comments/${first.id}`);
    expect(w.cards()[0]!.comment).toBe(String(second.id));
    // A row that names someone else's comment (it can never come from a client): never edited.
    w.hub.state.comments.get('acme/api#5')!.push({
      id: 777,
      body: `${CARD_MARKER} ${MARK}`,
      user: { login: 'ann', type: 'User', id: 3 },
      performed_via_github_app: null,
    });
    w.db.prepare("UPDATE github_cards SET comment = '777'").run();
    await w.post(w.ann, {
      evidence: { ...e, made: NOW + 2, ref: 'parser-speed-2' },
      now: code(head),
    });
    expect(w.hub.writes()).not.toContain('PATCH /repos/acme/api/issues/comments/777');
    expect(w.hub.comments(5).find((c) => c.id === 777)!.body).toContain(MARK);
    // It adopted the App's own card comment instead.
    expect(w.cards()[0]!.comment).toBe(String(second.id));
    // Edited away between the list and the edit (404): made again.
    w.hub.state.script.push({
      match: /^PATCH \/repos\/acme\/api\/issues\/comments\/\d+$/,
      status: 404,
    });
    await w.post(w.ann, {
      evidence: { ...e, made: NOW + 3, ref: 'parser-speed-3' },
      now: code(head),
    });
    expect(w.cards()[0]!.comment).not.toBe(String(second.id));
  });

  it('a second team on the same repository gets a comment of its own, and never edits the first', async () => {
    const w = await world();
    const { head } = await posted(w);
    const chen = await signUp(w.server, 'Chen');
    const beta = (await app<Team>(w.server.base, chen.cookie, 'POST', 'teams', { name: 'Beta' }))
      .body;
    const theirs = await w.project(chen, 'api', 'github.com/acme/api', beta.id);
    w.connect(beta.id, [['acme/api', 1]], chen.id);
    const e = record(head, { who: { person: 'Chen', agent: 'pi', model: null } });
    const res = await w.post(chen, { evidence: e, now: code(head) }, theirs);
    expect(res.body).toMatchObject({ state: 'posted', pr: 5 });
    expect(w.hub.comments(5)).toHaveLength(2);
    expect(w.hub.writes().filter((c) => c.startsWith('PATCH /repos/acme/api/issues'))).toEqual([]);
    expect(w.cards().map((c) => c.project)).toEqual([w.projects.api, theirs]);
  });
});

describe('the repository’s privacy and the team’s notes', () => {
  const noted = (head: string) =>
    record(head, {
      relied: {
        shared: [{ text: `${WORD} note first line`, author: 'Chen', at: NOW }],
        private: 1,
        shown: 4,
      },
    });

  it('shows notes as lines only where GitHub says the repository is private', async () => {
    for (const [said, notes] of [
      [true, 'lines'],
      [false, 'count'],
      [undefined, 'count'],
    ] as const) {
      const w = await world();
      w.connect();
      w.hub.state.repos.set('acme/api', { id: 1, private: said });
      const head = w.hub.open(5).commits[0]!;
      const e = await w.has(noted(head));
      await w.post(w.ann, { evidence: e, now: code(head) });
      const body = w.hub.comments(5)[0]!.body;
      expect(body).toBe(renderCard(e, view(computer(head), { notes })));
      if (notes === 'lines') expect(body).toContain(WORD);
      else expect(body).not.toContain(WORD);
      expect(w.cards()[0]!.notes).toBe(notes);
      await w.server.close();
    }
  });

  it('writes the cards again with a count when an event says the repository is public', async () => {
    const w = await world();
    w.connect();
    const head = w.hub.open(5).commits[0]!;
    await w.deliver('pull_request', w.pullEvent('opened', 5));
    const e = await w.has(noted(head));
    await w.post(w.ann, { evidence: e, now: code(head) });
    expect(w.hub.comments(5)[0]!.body).toContain(WORD);
    // The repository turned public: the next event says so.
    w.hub.state.repos.set('acme/api', { id: 1, private: false });
    w.hub.pr(5).updated += 1000;
    await w.deliver('pull_request', w.pullEvent('edited', 5));
    expect(w.hub.comments(5)[0]!.body).toBe(
      renderCard(e, view(computer(head), { notes: 'count' })),
    );
    expect(w.hub.comments(5)[0]!.body).not.toContain(WORD);
    expect(w.cards()[0]!.notes).toBe('count');
    // The newest event kept for the pull request is what counts: a post now gives a count too,
    // though the stand-in says private again.
    w.hub.state.repos.set('acme/api', { id: 1, private: true });
    await w.post(w.ann, { evidence: { ...e, made: NOW + 1 }, now: code(head) });
    expect(w.hub.comments(5)[0]!.body).not.toContain(WORD);
  });
});

/**
 * Version 2 of a record (0.34, `evidence-2`): version 1 with two team rules for the changed files
 * (the first reached the agent, the second did not) and one teammate who knows the area.
 */
function record2(head: string, over: Partial<EvidenceV2> = {}): EvidenceV2 {
  return {
    ...record(head),
    v: 2,
    rules: [
      {
        n: 1,
        uid: 'n_rule_reset',
        first: `Reset the ${WORD} database for each test file.`,
        author: 'Chen',
        paths: ['test/**'],
        had: true,
      },
      {
        n: 2,
        uid: 'n_rule_names',
        first: 'Name a test after the behaviour.',
        author: 'Dana',
        paths: ['test/', 'src/parser.ts'],
        had: false,
      },
    ],
    knows: [{ name: 'Chen', why: 'wrote 2 rules for test/' }],
    ...over,
  };
}

describe('version 2 of the card: team rules and who knows the area (0.34)', () => {
  it('shows both parts on a private repository, and keeps the record as sent', async () => {
    const w = await world();
    w.connect();
    const head = w.hub.open(5).commits[0]!;
    const e = await w.has(record2(head));
    expect((await w.post(w.ann, { evidence: e, now: code(head) })).body).toMatchObject({
      state: 'posted',
      pr: 5,
    });
    const body = w.hub.comments(5)[0]!.body;
    expect(body).toBe(renderCard(e, view(computer(head))));
    expect(body.startsWith(CARD_MARKER)).toBe(true);
    const text = cardText(body);
    expect(text).toContain('**Team rules for these files**');
    expect(text).toContain(
      `1. Reset the ${WORD} database for each test file (Chen) — the agent had it.`,
    );
    expect(text).toContain(
      '2. Name a test after the behaviour (Dana) — the agent did not have it.',
    );
    expect(text).toContain('**Knows this area:** Chen (wrote 2 rules for test/).');
    // The hidden record keeps both lists; so does the table.
    expect(readCard(body)).toEqual(
      expect.objectContaining({ v: 2, rules: e.rules, knows: e.knows }),
    );
    expect(w.cards()[0]!.notes).toBe('lines');
    expect(JSON.parse(String(w.cards()[0]!.evidence))).toEqual(e);
  });

  it('gives a count and no names on a repository not known to be private, also in the hidden record', async () => {
    for (const said of [false, undefined]) {
      const w = await world();
      w.connect();
      w.hub.state.repos.set('acme/api', { id: 1, private: said });
      const head = w.hub.open(5).commits[0]!;
      const e = await w.has(record2(head));
      expect((await w.post(w.ann, { evidence: e, now: code(head) })).status).toBe(200);
      const body = w.hub.comments(5)[0]!.body;
      expect(body).toBe(renderCard(e, view(computer(head), { notes: 'count' })));
      expect(cardText(body)).toContain('2 team rules apply to these files.');
      for (const hidden of [WORD, 'Chen', 'Dana', 'behaviour', 'Knows this area', 'test/**'])
        expect(body, String(said)).not.toContain(hidden);
      // The hidden record is version 2, with empty lists.
      expect(readCard(body)).toEqual(expect.objectContaining({ v: 2, rules: [], knows: [] }));
      // The table keeps the lists: `/mypi again N` reads rule N from it (github-rules.ts).
      expect(w.cards()[0]!.notes).toBe('count');
      expect(JSON.parse(String(w.cards()[0]!.evidence))).toEqual(e);
    }
  });

  it('turns the rules into a count when the repository is made public', async () => {
    const w = await world();
    w.connect();
    const head = w.hub.open(5).commits[0]!;
    await w.deliver('pull_request', w.pullEvent('opened', 5));
    const e = await w.has(record2(head));
    await w.post(w.ann, { evidence: e, now: code(head) });
    expect(w.hub.comments(5)[0]!.body).toContain('**Knows this area:**');
    w.hub.state.repos.set('acme/api', { id: 1, private: false });
    await w.deliver('repository', {
      action: 'publicized',
      repository: w.hub.repoJson('acme/api'),
      installation: { id: 77 },
      sender: { login: `${MARK}-sender`, id: 6 },
    });
    const body = w.hub.comments(5)[0]!.body;
    expect(body).toBe(renderCard(e, view(computer(head), { notes: 'count' })));
    expect(body).toContain('2 team rules apply to these files.');
    expect(body).not.toContain('Chen');
    expect(w.cards()[0]!.notes).toBe('count');
  });

  describe('a card that showed lines is deleted and posted again with a count, never edited', () => {
    // GitHub shows an edited comment's earlier versions to anyone who can read it.
    const NOTED = {
      shared: [{ text: `${WORD} staging panel`, author: 'Eve', at: NOW }],
      private: 0,
      shown: 1,
    };
    // The card names who sent it (Ann) on any repository; these show only on a private one.
    const HIDDEN = [WORD, 'Chen', 'Dana', 'Eve', 'Knows this area'];
    const PUBLICIZED = {
      action: 'publicized',
      repository: { id: 1, full_name: 'acme/api', name: 'api', owner: { login: 'acme' } },
      installation: { id: 77 },
      sender: { login: `${MARK}-sender`, id: 6 },
    };
    /** A card on pull request 5 of a private repository, showing its notes, rules and names. */
    const shown = async () => {
      const w = await world();
      w.connect();
      const head = w.hub.open(5).commits[0]!;
      await w.deliver('pull_request', w.pullEvent('opened', 5));
      const e = await w.has(record2(head, { relied: NOTED }));
      await w.post(w.ann, { evidence: e, now: code(head) });
      const before = w.cards()[0]!;
      expect(before.notes).toBe('lines');
      expect(w.hub.comments(5).map((c) => c.id)).toEqual([Number(before.comment)]);
      expect(w.hub.comments(5)[0]!.body).toContain(WORD);
      // The check run's summary never shows a note, a rule or a name, on any repository.
      const check = () => w.hub.state.checks.at(-1)!;
      for (const hidden of HIDDEN) expect(JSON.stringify(check().output)).not.toContain(hidden);
      w.hub.state.repos.set('acme/api', { id: 1, private: false });
      const from = w.hub.writes().length;
      const comments = () =>
        w.hub
          .writes()
          .slice(from)
          .filter((one) => one.includes('/comments'));
      return { w, head, e, before: String(before.comment), check, comments };
    };

    it('when GitHub says the repository was made public: one DELETE, then one POST', async () => {
      const { w, head, e, before, check, comments } = await shown();
      await w.deliver('repository', { ...PUBLICIZED, repository: w.hub.repoJson('acme/api') });
      expect(comments()).toEqual([
        `DELETE /repos/acme/api/issues/comments/${before}`,
        'POST /repos/acme/api/issues/5/comments',
      ]);
      const [card, ...more] = w.hub.comments(5);
      expect(more).toEqual([]);
      expect(card!.body).toBe(renderCard(e, view(computer(head), { notes: 'count' })));
      for (const hidden of HIDDEN) expect(card!.body).not.toContain(hidden);
      expect(w.cards()[0]!.comment).toBe(String(card!.id));
      expect(w.cards()[0]!.comment).not.toBe(before);
      expect(w.cards()[0]!.notes).toBe('count');
      // The check run now links the new comment, and still shows no note, rule or name.
      expect(check().details_url).toMatch(new RegExp(`#issuecomment-${card!.id}$`));
      for (const hidden of HIDDEN) expect(JSON.stringify(check().output)).not.toContain(hidden);
      // Written again later (a push), the new comment is edited: it never showed lines.
      w.hub.push(5);
      await w.deliver('pull_request', w.pullEvent('synchronize', 5));
      expect(comments().slice(2)).toEqual([`PATCH /repos/acme/api/issues/comments/${card!.id}`]);
    });

    it('when a pull request’s event no longer says private: the same', async () => {
      const { w, head, e, before, comments } = await shown();
      w.hub.open(6, { branch: 'feature/other', updated: NOW });
      await w.deliver('pull_request', w.pullEvent('opened', 6));
      expect(comments()).toEqual([
        `DELETE /repos/acme/api/issues/comments/${before}`,
        'POST /repos/acme/api/issues/5/comments',
      ]);
      expect(w.hub.comments(5)).toHaveLength(1);
      expect(w.hub.comments(5)[0]!.body).toBe(
        renderCard(e, view(computer(head), { notes: 'count' })),
      );
      expect(w.cards()[0]!.comment).toBe(String(w.hub.comments(5)[0]!.id));
    });

    it('a 404 on the delete still posts the card with a count', async () => {
      const { w, head, e, before, comments } = await shown();
      w.hub.state.script.push({ match: /^DELETE /, status: 404 });
      await w.deliver('repository', { ...PUBLICIZED, repository: w.hub.repoJson('acme/api') });
      expect(comments()).toEqual([
        `DELETE /repos/acme/api/issues/comments/${before}`,
        'POST /repos/acme/api/issues/5/comments',
      ]);
      const made = w.hub.comments(5).at(-1)!;
      expect(made.body).toBe(renderCard(e, view(computer(head), { notes: 'count' })));
      expect(w.cards()[0]!.comment).toBe(String(made.id));
      expect(w.cards()[0]!.notes).toBe('count');
    });

    it('any other failure posts nothing, keeps the old card, and the next event tries again', async () => {
      const { w, head, e, before, comments } = await shown();
      w.hub.state.script.push({ match: /^DELETE /, status: 500 });
      await w.deliver('repository', { ...PUBLICIZED, repository: w.hub.repoJson('acme/api') });
      expect(comments()).toEqual([`DELETE /repos/acme/api/issues/comments/${before}`]);
      expect(w.hub.comments(5).map((c) => String(c.id))).toEqual([before]);
      expect(w.cards()[0]!.comment).toBe(before);
      expect(w.cards()[0]!.notes).toBe('lines');
      const said = logs.join('');
      expect(said).toContain(
        'The App could not delete a card to post it again with a count. The old card stays, and the next event tries again.',
      );
      for (const hidden of [...HIDDEN, MARK]) expect(said).not.toContain(hidden);
      // The next event of a pull request does it.
      w.hub.open(6, { branch: 'feature/other', updated: NOW });
      await w.deliver('pull_request', w.pullEvent('opened', 6));
      expect(comments().slice(1)).toEqual([
        `DELETE /repos/acme/api/issues/comments/${before}`,
        'POST /repos/acme/api/issues/5/comments',
      ]);
      expect(w.hub.comments(5)[0]!.body).toBe(
        renderCard(e, view(computer(head), { notes: 'count' })),
      );
      expect(w.cards()[0]!.notes).toBe('count');
    });
  });

  it('a repeat keeps version 2; a computer asking for the record gets version 1', async () => {
    const w = await world();
    w.connect();
    const head = w.hub.open(5).commits[0]!;
    const e = await w.has(record2(head));
    await w.post(w.ann, { evidence: e, now: code(head) });
    // What a repeat reads: version 1's fields only, which a 0.33 computer takes as a card.
    const asked = (await w.ask(w.bob, 'pr=5')).body.evidence as Record<string, unknown>;
    expect(asked).toEqual(evidenceV1(e));
    expect(asked.v).toBe(1);
    expect(evidenceProblem(asked)).toBeNull();
    expect((await w.repeat(w.bob, { pr: 5, head, repeat: REPEATED })).status).toBe(200);
    const kept = JSON.parse(String(w.cards()[0]!.evidence)) as EvidenceV2;
    expect(kept).toMatchObject({ v: 2, rules: e.rules, knows: e.knows });
    expect(kept.repeats.map((r) => r.by)).toEqual(['Bob']);
    expect(cardText(w.hub.comments(5)[0]!.body)).toContain('**Team rules for these files**');
  });

  it('refuses a version 2 record over its limits, or with a rule out of its place', async () => {
    const w = await world();
    w.connect();
    const head = w.hub.open(5).commits[0]!;
    const six = Array.from({ length: 6 }, (_, i) => ({
      ...record2(head).rules[0]!,
      n: i + 1,
      uid: `n_r${i}`,
    }));
    for (const evidence of [
      record2(head, { rules: six }),
      // Rule 2 in the first place: `/mypi again 1` would count the wrong rule.
      record2(head, { rules: [record2(head).rules[1]!] }),
      // A pattern a note's paths may not hold.
      record2(head, { rules: [{ ...record2(head).rules[0]!, paths: ['/etc/**'] }] }),
      record2(head, {
        knows: [
          { name: 'Chen', why: 'x' },
          { name: 'Dana', why: 'y' },
          { name: 'Eve', why: 'z' },
        ],
      }),
      { ...record2(head), extra: true },
    ]) {
      const res = await w.post(w.ann, { evidence, now: code(head) });
      expect(res.status).toBe(400);
    }
    expect(w.hub.comments(5)).toEqual([]);
  });

  it('a deleted account’s name leaves the rules, and it no longer knows the area', async () => {
    const w = await world();
    w.connect();
    const head = w.hub.open(5).commits[0]!;
    const e = record2(head, {
      rules: [{ ...record2(head).rules[0]!, author: 'Bob' }],
      knows: [
        { name: 'Bob', why: 'wrote 1 rule for test/' },
        { name: 'Chen', why: 'shared 3 notes about test/' },
      ],
    });
    await w.has(e);
    expect((await w.post(w.ann, { evidence: e, now: code(head) })).status).toBe(200);
    const gone = await app(w.server.base, w.bob.cookie, 'POST', 'account/delete', {
      confirm: w.bob.email,
    });
    expect(gone.status).toBe(200);
    const kept = JSON.parse(String(w.cards()[0]!.evidence)) as EvidenceV2;
    expect(kept.rules.map((r) => r.author)).toEqual(['Former member']);
    expect(kept.knows).toEqual([{ name: 'Chen', why: 'shared 3 notes about test/' }]);
    expect(evidenceProblem(kept)).toBeNull();
    expect(JSON.stringify(w.cards())).not.toMatch(/\\?"Bob\\?"/);
  });
});

describe('when GitHub says a pull request changed', () => {
  it('a card waits for its branch’s pull request, and is posted when it opens', async () => {
    const w = await world();
    w.connect();
    const head = hex();
    const e = record(head);
    expect((await w.post(w.ann, { evidence: e, now: code(head) })).body).toEqual({
      state: 'waiting',
    });
    expect((await w.ask(w.ann, 'branch=feature/parser')).body).toEqual({
      state: 'waiting',
      status: null,
      why: [],
      pr: null,
      url: null,
      head: null,
      marked: false,
    });
    expect(w.cards()).toEqual([expect.objectContaining({ number: null, comment: null })]);
    // Bob's older card for the same branch waits too; Ann's is newer.
    await w.post(w.bob, { evidence: { ...e, made: NOW - 1000 }, now: code(head) });
    expect(w.cards()).toHaveLength(2);
    // The branch's pull request opens, while both computers are off.
    w.hub.open(5, { commits: [head] });
    await w.deliver('pull_request', w.pullEvent('opened', 5));
    const [comment] = w.hub.comments(5);
    expect(w.hub.comments(5)).toHaveLength(1);
    expect(comment!.body).toBe(renderCard(e, view(computer(head))));
    expect(w.cards()).toEqual([
      expect.objectContaining({ number: 5, author: w.ann.id, comment: String(comment!.id) }),
    ]);
    expect((await w.ask(w.ann, 'branch=feature/parser')).body).toMatchObject({
      state: 'posted',
      pr: 5,
      url: commentUrl(5, comment!.id),
    });
    expect((await w.ask(w.bob, 'branch=feature/parser')).body).toMatchObject({ state: 'none' });
    expect(w.told().at(-1)).toMatchObject({ author: w.ann.id, state: 'posted', pr: 5 });
    // Opened again (a delivery GitHub repeats, a reopen): nothing more is written.
    const writes = w.hub.writes().length;
    w.hub.pr(5).updated += 1000;
    await w.deliver('pull_request', w.pullEvent('reopened', 5));
    expect(w.hub.writes()).toHaveLength(writes);
  });

  it('acts only for teams that count the repository through the event’s installation', async () => {
    const w = await world();
    w.connect();
    const head = hex();
    await w.post(w.ann, { evidence: record(head), now: code(head) });
    // Beta counts the same repository through the same installation, and holds no card.
    const chen = await signUp(w.server, 'Chen');
    const beta = (await app<Team>(w.server.base, chen.cookie, 'POST', 'teams', { name: 'Beta' }))
      .body;
    await w.project(chen, 'api', 'github.com/acme/api', beta.id);
    w.connect(beta.id, [['acme/api', 1]], chen.id);
    // Gamma's project has the key, holds a waiting card, and is not connected.
    const dan = await signUp(w.server, 'Dan');
    const gamma = (await app<Team>(w.server.base, dan.cookie, 'POST', 'teams', { name: 'Gamma' }))
      .body;
    const gammas = await w.project(dan, 'api', 'github.com/acme/api', gamma.id);
    w.db
      .prepare(
        `INSERT INTO github_cards(project, repo, repo_id, branch, author, evidence, now, created, changed)
         VALUES (?, 'github.com/acme/api', '1', 'feature/parser', ?, ?, ?, ?, ?)`,
      )
      .run(gammas, dan.id, JSON.stringify(record(head)), JSON.stringify(code(head)), NOW, NOW);
    w.hub.open(5, { commits: [head] });
    await w.deliver('pull_request', w.pullEvent('opened', 5));
    expect(w.hub.comments(5)).toHaveLength(1);
    expect(w.all('SELECT project, number FROM github_cards ORDER BY id')).toEqual([
      { project: gammas, number: null },
      { project: w.projects.api, number: 5 },
    ]);
    // Gamma connects the repository through another installation, 78. An event through 78
    // counts for Gamma only: Acme's card, written through 77, is not judged again.
    connectInstallation(
      w.db,
      gamma.id,
      { id: '78', account: 'acme', kind: 'organisation', repos: 'all', suspended: false },
      dan.id,
      { repos: [{ repo: 'acme/api', id: '1' }], total: 1 },
    );
    const writes = w.hub.writes().length;
    w.hub.push(5);
    await w.deliver(
      'pull_request',
      w.pullEvent('synchronize', 5, { installation: { id: 78, node_id: 'x' } }),
    );
    expect(w.all('SELECT head FROM github_pulls')).toEqual([{ head: w.hub.pr(5).commits.at(-1) }]);
    expect(w.hub.writes()).toHaveLength(writes);
    expect(w.cards().find((c) => c.number === 5)).toMatchObject({ head, marked: 0 });
    // The same event through 77 judges Acme's card again.
    w.hub.pr(5).updated += 1000;
    await w.deliver('pull_request', w.pullEvent('synchronize', 5));
    expect(w.cards().find((c) => c.number === 5)).toMatchObject({ marked: 1 });
  });

  it('a waiting card whose commit is not in the pull request keeps waiting, and one of someone who left goes', async () => {
    const w = await world();
    w.connect();
    const mine = hex();
    await w.post(w.ann, { evidence: record(mine), now: code(mine) });
    await w.post(w.bob, { evidence: record(mine), now: code(mine) });
    // Bob leaves the project: his waiting card goes.
    expect(
      (await v1(w.server.base, w.bob.token, 'DELETE', `projects/${w.projects.api}/members/me`, {}))
        .status,
    ).toBe(200);
    expect(w.cards().map((c) => c.author)).toEqual([w.ann.id]);
    // The pull request does not hold Ann's commit yet.
    w.hub.open(5);
    await w.deliver('pull_request', w.pullEvent('opened', 5));
    expect(w.hub.writes()).toEqual([]);
    expect(w.cards()).toEqual([expect.objectContaining({ author: w.ann.id, number: null })]);
    // It does after a push and the next "ready" event.
    w.hub.push(5, mine);
    await w.deliver('pull_request', w.pullEvent('ready_for_review', 5));
    expect(w.cards()).toEqual([expect.objectContaining({ author: w.ann.id, number: 5 })]);
  });

  it('a new commit marks the card partial, with how many commits came after; a refresh clears it', async () => {
    const w = await world();
    const { head, e } = await posted(w);
    const firstCheck = w.hub.state.checks[0]!;
    const second = w.hub.push(5);
    const third = w.hub.push(5);
    await w.deliver('pull_request', w.pullEvent('synchronize', 5));
    const marked = renderCard(e, view({ by: 'server', head: third, after: 2 }));
    expect(w.hub.comments(5)).toHaveLength(1);
    expect(w.hub.comments(5)[0]!.body).toBe(marked);
    expect(w.hub.state.checks).toHaveLength(2);
    expect(w.hub.state.checks[1]).toMatchObject({ head_sha: third, conclusion: 'neutral' });
    expect(firstCheck).toMatchObject({ head_sha: head, conclusion: 'success' });
    expect((await w.ask(w.ann, 'branch=feature/parser')).body).toMatchObject({
      state: 'posted',
      status: 'partial',
      why: ['commits-after'],
      head: third,
      marked: true,
    });
    expect(w.told().at(-1)).toMatchObject({
      author: w.ann.id,
      status: 'partial',
      head: third,
      marked: true,
    });
    expect(second).not.toBe(third);
    // A forced push: the covered commit is no longer in the pull request.
    const forced = hex();
    w.hub.force(5, [forced]);
    await w.deliver('pull_request', w.pullEvent('synchronize', 5));
    expect(w.hub.comments(5)[0]!.body).toBe(
      renderCard(e, view({ by: 'server', head: forced, after: null })),
    );
    expect(w.cards()[0]).toMatchObject({ head: forced, marked: 1, status: 'partial' });
    // The computer sends its code for the new commit: judged there, and the mark is cleared.
    const fresh = record(forced, { made: NOW + 5 });
    const res = await w.post(w.ann, { evidence: fresh, now: code(forced) });
    expect(res.body).toMatchObject({ state: 'posted', status: 'complete' });
    expect(w.hub.comments(5)[0]!.body).toBe(renderCard(fresh, view(computer(forced))));
    expect((await w.ask(w.ann, 'branch=feature/parser')).body).toMatchObject({
      status: 'complete',
      head: forced,
      marked: false,
    });
    // The new commit's check was edited, not made again.
    expect(w.hub.state.checks).toHaveLength(3);
    expect(w.hub.state.checks[2]).toMatchObject({ head_sha: forced, conclusion: 'success' });
  });

  it('a failure after an event is logged in plain words, and the event is kept', async () => {
    const w = await world();
    const { e } = await posted(w);
    w.hub.push(5);
    w.hub.state.script.push({ match: /^GET \/repos\/acme\/api\/pulls\/5$/, status: 500 });
    await w.deliver('pull_request', w.pullEvent('synchronize', 5));
    expect(logs.join('')).toContain('A card could not be written after a GitHub event.');
    expect(logs.join('')).not.toContain(MARK);
    expect(w.cards()[0]).toMatchObject({ marked: 0 });
    expect(w.all('SELECT head FROM github_pulls')).toEqual([{ head: w.hub.pr(5).commits.at(-1) }]);
    expect(e.branch).toBe('feature/parser');
  });
});

describe('who may replace a card', () => {
  it('a card with a passing check is not replaced by one without; older evidence never wins', async () => {
    const w = await world();
    const { head } = await posted(w);
    const ask = (body: unknown) => w.post(w.bob, body);
    expect(await ask({ evidence: unchecked(head, { made: NOW + 10 }), now: code(head) })).toEqual({
      status: 409,
      body: {
        error: {
          message:
            'The card on pull request 5 shows a check that passed. A card without one does not replace it.',
        },
      },
    });
    expect(
      (await ask({ evidence: record(head, { made: NOW - 10 }), now: code(head) })).body,
    ).toEqual({
      error: { message: 'A newer card is on pull request 5 already.' },
    });
    expect(w.audits().map((a) => a.action)).toEqual(['evidence.post']);
    // Newer, with a passing check: Bob's card replaces Ann's, and the log says so.
    const bobs = record(head, { made: NOW + 20, who: { person: 'Bob', agent: 'pi', model: null } });
    expect((await ask({ evidence: bobs, now: code(head) })).body).toMatchObject({
      state: 'posted',
    });
    expect(w.hub.comments(5)).toHaveLength(1);
    expect(w.hub.comments(5)[0]!.body).toBe(renderCard(bobs, view(computer(head))));
    expect(w.audits()).toEqual([
      { action: 'evidence.post', actor: w.ann.id, project: w.projects.api, target: '5' },
      { action: 'evidence.replace', actor: w.bob.id, project: w.projects.api, target: '5' },
    ]);
    expect((await w.ask(w.ann, 'branch=feature/parser')).body).toMatchObject({ state: 'none' });
    expect((await w.ask(w.bob, 'branch=feature/parser')).body).toMatchObject({ state: 'posted' });
  });

  it('limits cards for each person and each pull request in an hour', async () => {
    const before = { ...CARD_LIMITS };
    Object.assign(CARD_LIMITS, { person: 3, pull: 4 });
    try {
      const w = await world();
      const { head, e } = await posted(w);
      for (const made of [1, 2])
        expect(
          (await w.post(w.ann, { evidence: { ...e, made: NOW + made }, now: code(head) })).status,
        ).toBe(200);
      expect(await w.post(w.ann, { evidence: { ...e, made: NOW + 3 }, now: code(head) })).toEqual({
        status: 429,
        body: { error: { message: 'You sent 3 cards in the last hour. MyPi tries again later.' } },
      });
      // Bob has his own count; the pull request's is shared, and full after his first.
      const bobs = { ...e, made: NOW + 4 };
      expect((await w.post(w.bob, { evidence: bobs, now: code(head) })).status).toBe(200);
      expect(
        await w.post(w.bob, { evidence: { ...bobs, made: NOW + 5 }, now: code(head) }),
      ).toEqual({
        status: 429,
        body: {
          error: {
            message: 'Pull request 5 got 4 cards in the last hour. MyPi tries again later.',
          },
        },
      });
    } finally {
      Object.assign(CARD_LIMITS, before);
    }
  });
});

describe('a repeat on a second computer', () => {
  const measured = { base: 120, head: 96, noise: 1.5, verdict: 'confirmed', at: 123 };

  it('is refused from the computer that sent the evidence, and shows on the card from another', async () => {
    const w = await world();
    const { head, e } = await posted(w);
    expect(await w.repeat(w.ann, { pr: 5, head, repeat: measured })).toEqual({
      status: 409,
      body: {
        error: {
          message: 'This computer sent the card’s evidence. Repeat it on another computer.',
        },
      },
    });
    // The name on a repeat is the server's: a name in the body is refused.
    expect(
      (await w.repeat(w.bob, { pr: 5, head, repeat: { ...measured, by: 'Mallory' } })).status,
    ).toBe(400);
    expect((await w.repeat(w.bob, { pr: 6, head, repeat: measured })).body).toEqual({
      error: { message: 'Pull request 6 has no MyPi card here yet.' },
    });
    expect((await w.repeat(w.bob, { pr: 5, head: hex(), repeat: measured })).body).toEqual({
      error: { message: 'That commit is not in pull request 5.' },
    });
    const before = Date.now();
    const res = await w.repeat(w.bob, { pr: 5, head, repeat: measured });
    expect(res.body).toMatchObject({ state: 'posted', status: 'complete', pr: 5 });
    const kept = JSON.parse(String(w.cards()[0]!.evidence)) as EvidenceV1;
    expect(kept.repeats).toEqual([
      { by: 'Bob', at: expect.any(Number), base: 120, head: 96, noise: 1.5, verdict: 'confirmed' },
    ]);
    expect(kept.repeats[0]!.at).toBeGreaterThanOrEqual(before);
    expect(kept.gaps).toEqual([]);
    expect(w.hub.comments(5)[0]!.body).toBe(renderCard(kept, view(computer(head))));
    expect(w.hub.comments(5)[0]!.body).toContain('Bob');
    expect(w.hub.comments(5)[0]!.body).not.toContain('Mallory');
    // Still Ann's card, from Ann's laptop.
    expect(w.cards()[0]).toMatchObject({ author: w.ann.id });
    expect(w.audits().map((a) => [a.action, a.actor])).toEqual([
      ['evidence.post', w.ann.id],
      ['evidence.repeat', w.bob.id],
    ]);
    // Ann's other computer may repeat it too; the newest five are kept.
    const desk = await signInComputer(w.server.base, w.ann.cookie, 'Ann’s desk');
    for (let i = 0; i < 5; i++)
      expect((await w.repeat(desk, { pr: 5, head, repeat: measured })).status).toBe(200);
    const five = JSON.parse(String(w.cards()[0]!.evidence)) as EvidenceV1;
    expect(five.repeats).toHaveLength(5);
    expect(five.repeats.map((r) => r.by)).toEqual(['Ann', 'Ann', 'Ann', 'Ann', 'Ann']);
    expect(e.repeats).toEqual([]);
  });

  it('keeps the repeats when the same commit’s record is sent again, and not for a new commit', async () => {
    const w = await world();
    const { head, e } = await posted(w);
    expect((await w.repeat(w.bob, { pr: 5, head, repeat: measured })).status).toBe(200);
    // Ann's computer sends its record again (it knows nothing of Bob's repeat).
    await w.post(w.ann, { evidence: { ...e, made: NOW + 1 }, now: code(head) });
    const again = JSON.parse(String(w.cards()[0]!.evidence)) as EvidenceV1;
    expect(again.repeats.map((r) => r.by)).toEqual(['Bob']);
    expect(again.gaps).toEqual([]);
    expect(again.made).toBe(NOW + 1);
    // Nothing a person reads changed, so GitHub was not written again: Bob's repeat stays on it.
    expect(cardText(w.hub.comments(5)[0]!.body)).toBe(
      cardText(renderCard(again, view(computer(head)))),
    );
    // A record for a new commit measured other code: the repeat is not carried over.
    const next = w.hub.push(5);
    const fresh = record(next, { made: NOW + 2 });
    await w.post(w.ann, { evidence: fresh, now: code(next) });
    expect(JSON.parse(String(w.cards()[0]!.evidence))).toEqual(fresh);
  });

  it('GET ?pr= gives the record and whether this computer sent it, to members only', async () => {
    const w = await world();
    const { head, e } = await posted(w);
    const url = commentUrl(5, w.hub.comments(5)[0]!.id);
    const state = {
      state: 'posted',
      status: 'complete',
      why: [],
      pr: 5,
      url,
      head,
      marked: false,
    };
    expect((await w.ask(w.ann, 'pr=5')).body).toEqual({ ...state, evidence: e, mine: true });
    const desk = await signInComputer(w.server.base, w.ann.cookie, 'Ann’s desk');
    expect((await w.ask(desk, 'pr=5')).body).toEqual({ ...state, evidence: e, mine: false });
    expect((await w.ask(w.bob, 'pr=5')).body).toEqual({ ...state, evidence: e, mine: false });
    // `?branch=` answers keep the stand-in's shape: neither field.
    expect((await w.ask(w.ann, 'branch=feature/parser')).body).toEqual(state);
    expect((await w.ask(w.ann, 'pr=6')).body).toEqual({
      state: 'none',
      status: null,
      why: [],
      pr: null,
      url: null,
      head: null,
      marked: false,
      evidence: null,
      mine: false,
    });
    // A member of another project gets nothing: not Acme's card, and none in their own project.
    const eve = await signUp(w.server, 'Eve');
    const theirs = await app<Team>(w.server.base, eve.cookie, 'POST', 'teams', { name: 'Eve Co' });
    const eves = await w.project(eve, 'api', 'github.com/acme/api', theirs.body.id);
    expect(await w.ask(eve, 'pr=5')).toEqual({
      status: 404,
      body: { error: { message: 'You are not a member of this project.' } },
    });
    expect((await w.ask(eve, 'branch=feature/parser')).status).toBe(404);
    expect((await w.ask(eve, 'pr=5', eves)).body).toMatchObject({
      state: 'none',
      evidence: null,
      mine: false,
    });
    expect((await w.ask(w.ann, '')).status).toBe(400);
    expect((await w.ask(w.ann, 'pr=5&branch=feature/parser')).status).toBe(400);
    expect((await w.ask(w.ann, 'pr=0')).status).toBe(400);
  });
});

describe('what is kept, and for how long', () => {
  it('a waiting card goes after 30 days', async () => {
    const w = await world();
    w.connect();
    const head = hex();
    await w.post(w.ann, { evidence: record(head), now: code(head) });
    w.db.prepare('UPDATE github_cards SET changed = ?').run(Date.now() - 31 * DAY);
    expect((await w.ask(w.ann, 'branch=feature/parser')).body).toMatchObject({ state: 'none' });
    expect(w.cards()).toEqual([]);
  });

  it('cards go to the team’s export without the sign-in that sent them', async () => {
    const w = await world();
    await posted(w);
    const waiting = hex();
    await w.post(w.bob, {
      evidence: record(waiting, { branch: 'feature/lexer' }),
      now: code(waiting),
    });
    const old = hex();
    await w.post(w.bob, { evidence: record(old, { branch: 'feature/old' }), now: code(old) });
    w.db
      .prepare("UPDATE github_cards SET changed = ? WHERE branch = 'feature/old'")
      .run(Date.now() - 31 * DAY);
    const out = join(dir.path, 'export');
    exportTeam(w.db, w.team.slug, out);
    const copy = new DatabaseSync(join(out, 'server.sqlite'), { readOnly: true });
    try {
      const rows = copy
        .prepare(
          'SELECT project, number, branch, author, device, comment FROM github_cards ORDER BY id',
        )
        .all();
      expect(rows).toEqual([
        expect.objectContaining({ number: 5, author: w.ann.id, device: null }),
        expect.objectContaining({ number: null, branch: 'feature/lexer', device: null }),
      ]);
    } finally {
      copy.close();
    }
    // A member's download: the posted cards, and only their own waiting ones.
    const download = async (who: Person) =>
      (
        await app<{ cards: Record<string, unknown>[] }>(
          w.server.base,
          who.cookie,
          'GET',
          `teams/${w.team.id}/export`,
        )
      ).body.cards;
    const anns = await download(w.ann);
    expect(anns.map((c) => [c.state, c.pr, c.branch])).toEqual([['posted', 5, 'feature/parser']]);
    expect(anns[0]).toMatchObject({ author: w.ann.id, status: 'complete' });
    expect(Object.keys(anns[0]!)).not.toContain('device');
    expect((await download(w.bob)).map((c) => [c.state, c.branch])).toEqual([
      ['posted', 'feature/parser'],
      ['waiting', 'feature/lexer'],
    ]);
  });

  it('cards go with their project, their team, and a project that leaves its workspace', async () => {
    const w = await world();
    await posted(w);
    // Deleting the project.
    expect(
      (await v1(w.server.base, w.ann.token, 'DELETE', `projects/${w.projects.api}`)).status,
    ).toBe(200);
    expect(w.cards()).toEqual([]);

    const v = await world();
    await posted(v);
    expect((await v1(v.server.base, v.ann.token, 'DELETE', `teams/${v.team.id}`)).status).toBe(200);
    expect(v.cards()).toEqual([]);

    // A private project that moves into a team, and one merged into another.
    const u = await world();
    u.connect();
    const mine = (
      await v1<{ id: string }>(u.server.base, u.ann.token, 'POST', 'projects', {
        name: 'mine',
        remote: 'github.com/acme/mine',
      })
    ).body.id;
    const into = (
      await v1<{ id: string }>(u.server.base, u.ann.token, 'POST', 'projects', {
        name: 'into',
        remote: 'github.com/acme/into',
      })
    ).body.id;
    const merged = (
      await v1<{ id: string }>(u.server.base, u.ann.token, 'POST', 'projects', {
        name: 'merged',
        remote: 'github.com/acme/merged',
      })
    ).body.id;
    const card = (project: string) =>
      u.db
        .prepare(
          `INSERT INTO github_cards(project, repo, repo_id, number, branch, author, evidence, now, created, changed)
           VALUES (?, 'github.com/acme/x', '9', 3, 'b', ?, '{}', '{}', 1, 1)`,
        )
        .run(project, u.ann.id);
    card(mine);
    card(merged);
    card(into);
    const moved = await v1(
      u.server.base,
      u.ann.token,
      'POST',
      `projects/${mine}/move`,
      {
        team: u.team.id,
      },
      3,
    );
    expect(moved.status).toBe(200);
    expect(
      (await v1(u.server.base, u.ann.token, 'POST', `projects/${merged}/merge`, { into }, 3))
        .status,
    ).toBe(200);
    expect(u.all('SELECT project FROM github_cards')).toEqual([{ project: into }]);
  });

  it('a deleted account’s posted cards stay with the team; its waiting ones go', async () => {
    const w = await world();
    w.connect();
    const head = w.hub.open(5).commits[0]!;
    await w.post(w.bob, { evidence: record(head), now: code(head) });
    const waiting = hex();
    await w.post(w.bob, {
      evidence: record(waiting, { branch: 'feature/lexer' }),
      now: code(waiting),
    });
    expect(w.cards()).toHaveLength(2);
    const gone = await app(w.server.base, w.bob.cookie, 'POST', 'account/delete', {
      confirm: w.bob.email,
    });
    expect(gone.status).toBe(200);
    expect(w.all('SELECT number, author, device FROM github_cards')).toEqual([
      { number: 5, author: w.bob.id, device: null },
    ]);
  });
});

// ─── The second security review (K3b) ──────────────────────────────────────────────────────────
//
// Each test makes one of the review's attacks (P1 to P9, and its notes N1 and N4) and checks
// that the server now refuses it or does the safe thing. Finding 1 (read access was enough to
// connect) is in github-connect.test.ts: a list keeps only what its person can write to.

/** Another team, Beta, of Chen's: its own project for `acme/api`, on the same installation. */
async function beta(w: World) {
  const chen = await signUp(w.server, 'Chen');
  const team = (await app<Team>(w.server.base, chen.cookie, 'POST', 'teams', { name: 'Beta' }))
    .body;
  const project = await w.project(chen, 'api', 'github.com/acme/api', team.id);
  w.connect(team.id, [['acme/api', 1]], chen.id);
  return { chen, team, project };
}
/** A record whose only check passed before the last edit: partial. */
const passedNotAfter = (head: string) =>
  record(head, {
    checks: [
      {
        command: 'pnpm test',
        kind: 'test',
        result: 'passed',
        why: null,
        afterLastEdit: false,
        at: NOW - 60_000,
      },
    ],
  });
/** A record that relies on one team note. */
const withNote = (head: string, over: Partial<EvidenceV1> = {}) =>
  record(head, {
    relied: {
      shared: [{ text: `${WORD} staging panel`, author: 'Ann', at: NOW }],
      private: 0,
      shown: 1,
    },
    ...over,
  });
const REPEATED = { base: 120, head: 96, noise: 1.5, verdict: 'confirmed', at: 123 };
const parsed = (row: Record<string, unknown> | undefined) =>
  JSON.parse(String(row?.evidence)) as EvidenceV1;

describe('the second security review', () => {
  it('lets a newer record whose check failed replace a complete card (P4)', async () => {
    const w = await world();
    const { head } = await posted(w);
    expect(w.hub.state.checks.at(-1)!.conclusion).toBe('success');
    const failed = record(head, {
      made: NOW + 60_000,
      checks: [
        {
          command: 'pnpm test',
          kind: 'test',
          result: 'failed',
          why: null,
          afterLastEdit: true,
          at: NOW,
        },
      ],
    });
    const res = await w.post(w.ann, { evidence: failed, now: code(head) });
    expect(res.body).toMatchObject({ state: 'posted', status: 'none', pr: 5 });
    // A card never reads complete beside a failed check (E2).
    expect(w.hub.comments(5)).toHaveLength(1);
    expect(w.hub.comments(5)[0]!.body).toBe(renderCard(failed, view(computer(head))));
    expect(w.hub.comments(5)[0]!.body).not.toContain('MyPi evidence: complete');
    expect(w.hub.state.checks.map((c) => c.conclusion)).toEqual(['neutral']);
  });

  it('refuses a record made more than five minutes ahead of the server’s clock (P2)', async () => {
    const w = await world();
    w.connect();
    const head = w.hub.open(5).commits[0]!;
    const ahead = {
      status: 400,
      body: {
        error: {
          message:
            'The evidence was made later than this server’s time. Check the clock on this computer, then send it again.',
        },
      },
    };
    // Bob's record, made far in the future, would lock Ann's newer ones out of the card.
    const far = record(head, { made: 9_000_000_000_000 });
    expect(await w.post(w.bob, { evidence: far, now: code(head) })).toEqual(ahead);
    expect(w.cards()).toEqual([]);
    expect(w.hub.writes()).toEqual([]);
    // A card that waits is refused the same way.
    const waiting = hex();
    const later = record(waiting, { branch: 'feature/lexer', made: Date.now() + 6 * 60_000 });
    expect(await w.post(w.bob, { evidence: later, now: code(waiting) })).toEqual(ahead);
    expect(w.cards()).toEqual([]);
    // A clock a few minutes fast is taken; Ann's record made after it then wins.
    const fast = record(head, { made: Date.now() + 4 * 60_000 });
    expect((await w.post(w.bob, { evidence: fast, now: code(head) })).status).toBe(200);
    const anns = record(head, { made: Date.now() + 4.5 * 60_000 });
    expect((await w.post(w.ann, { evidence: anns, now: code(head) })).body).toMatchObject({
      state: 'posted',
    });
    expect(w.cards()[0]).toMatchObject({ author: w.ann.id });
  });

  it('takes repeats only from the stored card, and the person’s name from this server (P3)', async () => {
    const w = await world();
    w.connect();
    const head = w.hub.open(5).commits[0]!;
    // Bob's computer claims a repeat by Chen that never happened, and names Ann as the person.
    const sent = record(head, {
      gaps: [{ kind: 'no-opinion' }, { kind: 'no-test-change' }],
      repeats: [{ by: 'Chen', at: NOW, base: 120, head: 96, noise: 1, verdict: 'confirmed' }],
      who: { person: 'Ann', agent: 'pi', model: null },
    });
    expect((await w.post(w.bob, { evidence: sent, now: code(head) })).body).toMatchObject({
      state: 'posted',
      status: 'complete',
    });
    const kept = parsed(w.cards()[0]);
    expect(kept.repeats).toEqual([]);
    // The gap comes back, in the place the computer would put it.
    expect(kept.gaps).toEqual([
      { kind: 'no-opinion' },
      { kind: 'not-repeated' },
      { kind: 'no-test-change' },
    ]);
    expect(kept.who).toEqual({ person: 'Bob', agent: 'pi', model: null });
    const body = w.hub.comments(5)[0]!.body;
    expect(body).toBe(renderCard(kept, view(computer(head))));
    expect(body).not.toContain('Chen');
    expect(body).toContain('Bob’s agent');
    // A repeat made through the server stays when Bob's computer sends its record again.
    const desk = await signInComputer(w.server.base, w.ann.cookie, 'Ann’s desk');
    expect((await w.repeat(desk, { pr: 5, head, repeat: REPEATED })).status).toBe(200);
    await w.post(w.bob, { evidence: { ...sent, made: NOW + 1 }, now: code(head) });
    const again = parsed(w.cards()[0]);
    expect(again.repeats.map((r) => r.by)).toEqual(['Ann']);
    expect(again.gaps).toEqual([{ kind: 'no-opinion' }, { kind: 'no-test-change' }]);
    expect(w.audits().map((a) => a.action)).toEqual(['evidence.post', 'evidence.repeat']);
    // A card that waits is kept the same way.
    const waiting = hex();
    const lexer = { ...sent, branch: 'feature/lexer', covers: { ...sent.covers, commit: waiting } };
    expect((await w.post(w.bob, { evidence: lexer, now: code(waiting) })).body).toEqual({
      state: 'waiting',
    });
    const stored = parsed(w.all('SELECT evidence FROM github_cards WHERE number IS NULL')[0]);
    expect(stored).toMatchObject({ repeats: [], who: { person: 'Bob' } });
  });

  it('counts each team’s cards on a pull request apart (P5)', async () => {
    const before = { ...CARD_LIMITS };
    Object.assign(CARD_LIMITS, { pull: 2 });
    try {
      const w = await world();
      w.connect();
      const head = w.hub.open(5).commits[0]!;
      const b = await beta(w);
      for (const made of [0, 1])
        expect(
          (
            await w.post(
              b.chen,
              { evidence: record(head, { made: NOW + made }), now: code(head) },
              b.project,
            )
          ).status,
        ).toBe(200);
      expect(
        (
          await w.post(
            b.chen,
            { evidence: record(head, { made: NOW + 2 }), now: code(head) },
            b.project,
          )
        ).status,
      ).toBe(429);
      // Acme's card goes on: Beta's cards are not counted against it.
      expect((await w.post(w.ann, { evidence: record(head), now: code(head) })).body).toMatchObject(
        { state: 'posted', pr: 5 },
      );
    } finally {
      Object.assign(CARD_LIMITS, before);
    }
  });

  it('writes one card at a time on a pull request, across teams (P6)', async () => {
    const w = await world();
    w.connect();
    const head = w.hub.open(5).commits[0]!;
    const b = await beta(w);
    // Acme's check run (the call between its new comment and its row) is held. Beta's post then
    // reaches its turn: it must wait for Acme's row before it looks for its own comment.
    const real = w.ctx.fetch;
    let release!: () => void;
    const gate = new Promise<void>((done) => (release = done));
    let held = false;
    let reached!: () => void;
    const atGate = new Promise<void>((done) => (reached = done));
    w.ctx.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const at = new URL(String(input));
      const method = init?.method ?? 'GET';
      if (method === 'POST' && at.pathname.endsWith('/check-runs') && !held) {
        held = true;
        reached();
        await gate;
      }
      // Beta's post found the pull request: let Acme's go on soon after, or at once if Beta's
      // looks for a comment before Acme's row is kept.
      if (held && method === 'GET' && at.pathname.endsWith('/pulls/5'))
        setTimeout(release, 50).unref();
      if (held && method === 'GET' && at.pathname.endsWith('/issues/5/comments')) release();
      return real(input, init);
    }) as typeof fetch;
    try {
      const anns = w.post(w.ann, { evidence: passedNotAfter(head), now: code(head) });
      await atGate;
      const chens = await w.post(b.chen, { evidence: record(head), now: code(head) }, b.project);
      expect((await anns).body).toMatchObject({ state: 'posted', status: 'partial' });
      expect(chens.body).toMatchObject({ state: 'posted', status: 'complete' });
    } finally {
      w.ctx.fetch = real;
    }
    const comments = w.hub.comments(5);
    expect(comments).toHaveLength(2);
    const rows = w.cards();
    expect(new Set(rows.map((row) => row.comment)).size).toBe(2);
    // Each team's row points at the comment that holds its own card.
    for (const row of rows)
      expect(comments.find((c) => String(c.id) === row.comment)!.body).toContain(
        `### MyPi evidence: ${String(row.status)}`,
      );
  });

  it('writes a closed pull request’s card again with a count when the repository turns public (P9)', async () => {
    const w = await world();
    w.connect();
    const p5 = w.hub.open(5);
    const head = p5.commits[0]!;
    const e = await w.has(withNote(head));
    await w.post(w.ann, { evidence: e, now: code(head) });
    expect(w.hub.comments(5)[0]!.body).toContain(WORD);
    // Pull request 5 is merged and closed.
    p5.state = 'closed';
    p5.updated += 1000;
    await w.deliver('pull_request', w.pullEvent('closed', 5));
    // The repository is made public; the next event says so.
    w.hub.state.repos.set('acme/api', { id: 1, private: false });
    w.hub.open(6, { branch: 'feature/other', updated: NOW });
    await w.deliver('pull_request', w.pullEvent('opened', 6));
    const body = w.hub.comments(5)[0]!.body;
    expect(body).toBe(renderCard(e, view(computer(head), { notes: 'count' })));
    expect(body).not.toContain(WORD);
    expect(w.cards()[0]!.notes).toBe('count');
  });

  it('asks GitHub after a repository is made public, and then writes its cards with a count', async () => {
    const w = await world();
    w.connect();
    const p4 = w.hub.open(4, { branch: 'feature/old' });
    const p5 = w.hub.open(5);
    const [four, five] = [p4.commits[0]!, p5.commits[0]!];
    const e4 = await w.has(withNote(four, { branch: 'feature/old' }));
    const e5 = withNote(five);
    expect((await w.post(w.ann, { evidence: e4, now: code(four), pr: 4 })).body).toMatchObject({
      pr: 4,
    });
    expect((await w.post(w.ann, { evidence: e5, now: code(five) })).body).toMatchObject({ pr: 5 });
    p4.state = 'closed';
    const repository = (action: string, over: Record<string, unknown> = {}) => ({
      action,
      repository: w.hub.repoJson('acme/api'),
      installation: { id: 77, node_id: 'MDIzOk' },
      sender: { login: `${MARK}-sender`, id: 6 },
      ...over,
    });
    const asked = (from: number) =>
      w.hub.calls
        .slice(from)
        .filter((c) => !c.path.startsWith('/app/'))
        .map((c) => `${c.method} ${c.path}`);
    // The event is a hint: GitHub still says the repository is private, so nothing is written.
    const writes = w.hub.writes().length;
    let from = w.hub.calls.length;
    await w.deliver('repository', repository('publicized'));
    expect(asked(from)).toEqual(['GET /repos/acme/api/pulls/4', 'GET /repos/acme/api/pulls/5']);
    expect(w.hub.writes().length).toBe(writes);
    expect(w.cards().map((c) => c.notes)).toEqual(['lines', 'lines']);
    // GitHub says public now: both cards show a count, the closed pull request's too.
    w.hub.state.repos.set('acme/api', { id: 1, private: false });
    await w.deliver('repository', repository('publicized'));
    expect(w.hub.comments(4)[0]!.body).toBe(
      renderCard(e4, view(computer(four), { notes: 'count', pr: 4 })),
    );
    expect(w.hub.comments(5)[0]!.body).toBe(
      renderCard(e5, view(computer(five), { notes: 'count' })),
    );
    expect(w.cards().map((c) => c.notes)).toEqual(['count', 'count']);
    // Another action, another installation, or a repository no team counts: nothing is asked.
    from = w.hub.calls.length;
    await w.deliver('repository', repository('privatized'));
    await w.deliver('repository', repository('publicized', { installation: { id: 78 } }));
    await w.deliver(
      'repository',
      repository('publicized', { repository: w.hub.repoJson('acme/other', 2) }),
    );
    expect(asked(from)).toEqual([]);
  });

  it('shows notes as lines only where GitHub says the visibility is private', async () => {
    for (const [visibility, notes] of [
      ['private', 'lines'],
      // GitHub says `private: true` for an internal repository: the whole enterprise reads it.
      ['internal', 'count'],
      ['public', 'count'],
      ['something new', 'count'],
    ] as const) {
      const w = await world();
      w.connect();
      w.hub.state.repos.set('acme/api', { id: 1, private: true, visibility });
      const head = w.hub.open(5).commits[0]!;
      const e = await w.has(withNote(head));
      await w.post(w.ann, { evidence: e, now: code(head) });
      expect(w.hub.comments(5)[0]!.body, visibility).toBe(
        renderCard(e, view(computer(head), { notes })),
      );
      expect(w.cards()[0]!.notes, visibility).toBe(notes);
      await w.server.close();
    }
  });

  it('takes a former owner’s repositories off the list; a refresh drops rows that name nobody (P7)', async () => {
    const w = await world();
    const owner = (who: Person) =>
      w.db
        .prepare("UPDATE team_members SET role = 'owner' WHERE team = ? AND user = ?")
        .run(w.team.id, who.id);
    const list = () =>
      w
        .all<{
          repo: string;
          by: string | null;
        }>('SELECT repo, "by" FROM team_github_repos WHERE team = ? ORDER BY repo', w.team.id)
        .map((row) => [row.repo, row.by]);
    w.connect(w.team.id, [
      ['acme/api', 1],
      ['acme/secret', 2],
    ]);
    owner(w.bob);
    w.connect(w.team.id, [['acme/web', 3]], w.bob.id);
    expect(list()).toEqual([
      ['acme/api', w.ann.id],
      ['acme/secret', w.ann.id],
      ['acme/web', w.bob.id],
    ]);
    const shown = [
      ['acme/api', w.ann.id],
      ['acme/secret', w.ann.id],
    ];
    // Bob is made a member: what he showed leaves the list.
    const role = (r: string) =>
      app(w.server.base, w.ann.cookie, 'POST', `teams/${w.team.id}/members/${w.bob.id}`, {
        role: r,
      });
    expect((await role('member')).status).toBe(200);
    expect(list()).toEqual(shown);
    // An owner again, he shows `web` again, and leaves the team: it goes.
    expect((await role('owner')).status).toBe(200);
    w.connect(w.team.id, [['acme/web', 3]], w.bob.id);
    expect(
      (await app(w.server.base, w.bob.cookie, 'DELETE', `teams/${w.team.id}/members/me`)).status,
    ).toBe(200);
    expect(list()).toEqual(shown);
    // A row that names nobody (an account deleted before this release) goes at the next refresh.
    w.db.prepare('UPDATE team_github_repos SET "by" = NULL WHERE repo = ?').run('acme/secret');
    w.connect(w.team.id, [['acme/api', 1]]);
    expect(list()).toEqual([['acme/api', w.ann.id]]);
    // An owner who deletes the account takes what they showed with them.
    const chen = await signUp(w.server, 'Chen');
    joinTeam(w.db, w.team.id, chen.id, 'owner');
    w.connect(w.team.id, [['acme/web', 3]], chen.id);
    expect(
      (await app(w.server.base, chen.cookie, 'POST', 'account/delete', { confirm: chen.email }))
        .status,
    ).toBe(200);
    expect(list()).toEqual([['acme/api', w.ann.id]]);
  });

  it('puts "Former member" for a deleted account’s name in the evidence it keeps (P8)', async () => {
    const w = await world();
    w.connect();
    const head = w.hub.open(5).commits[0]!;
    // Ann's card relies on a note of Bob's; Bob repeats it, and posts a card of his own.
    const e = record(head, {
      relied: {
        shared: [
          { text: 'The parser keeps a cache', author: 'Bob', at: NOW },
          { text: 'Benchmarks run warm', author: 'Ann', at: NOW },
        ],
        private: 0,
        shown: 2,
      },
    });
    await w.has(e);
    expect((await w.post(w.ann, { evidence: e, now: code(head) })).status).toBe(200);
    expect((await w.repeat(w.bob, { pr: 5, head, repeat: REPEATED })).status).toBe(200);
    const six = w.hub.open(6, { branch: 'feature/lexer' }).commits[0]!;
    const bobs = record(six, { branch: 'feature/lexer' });
    expect((await w.post(w.bob, { evidence: bobs, now: code(six) })).status).toBe(200);
    const gone = await app(w.server.base, w.bob.cookie, 'POST', 'account/delete', {
      confirm: w.bob.email,
    });
    expect(gone.status).toBe(200);
    const asked = async (pr: number) =>
      (await w.ask(w.ann, `pr=${pr}`)).body.evidence as EvidenceV1;
    const card5 = await asked(5);
    expect(card5.repeats.map((r) => r.by)).toEqual(['Former member']);
    expect(card5.relied.shared.map((n) => n.author)).toEqual(['Former member', 'Ann']);
    expect(card5.who.person).toBe('Ann');
    expect((await asked(6)).who.person).toBe('Former member');
    // Nowhere in the table, the team's download or its export.
    expect(JSON.stringify(w.cards())).not.toMatch(/\\?"Bob\\?"/);
    const download = await app(w.server.base, w.ann.cookie, 'GET', `teams/${w.team.id}/export`);
    expect(download.text).not.toMatch(/\\?"Bob\\?"/);
    // A comment already on GitHub stays as it was posted.
    expect(w.hub.comments(5)[0]!.body).toContain('Bob');
  });

  it('puts "Former member" on the cards a deleted account sent, also in a team it left', async () => {
    const w = await world();
    w.connect();
    const head = w.hub.open(5).commits[0]!;
    expect((await w.post(w.ann, { evidence: record(head), now: code(head) })).status).toBe(200);
    expect((await w.repeat(w.bob, { pr: 5, head, repeat: REPEATED })).status).toBe(200);
    const six = w.hub.open(6, { branch: 'feature/lexer' }).commits[0]!;
    const bobs = record(six, {
      branch: 'feature/lexer',
      relied: {
        shared: [{ text: 'The lexer is hand written', author: 'Bob', at: NOW }],
        private: 0,
        shown: 1,
      },
    });
    await w.has(bobs);
    expect((await w.post(w.bob, { evidence: bobs, now: code(six) })).status).toBe(200);
    // Bob leaves the team, then deletes his account.
    const left = await app(w.server.base, w.bob.cookie, 'DELETE', `teams/${w.team.id}/members/me`);
    expect(left.status).toBe(200);
    const gone = await app(w.server.base, w.bob.cookie, 'POST', 'account/delete', {
      confirm: w.bob.email,
    });
    expect(gone.status).toBe(200);
    const asked = async (pr: number) =>
      (await w.ask(w.ann, `pr=${pr}`)).body.evidence as EvidenceV1;
    // The card he sent names him nowhere: as its person, or as its note's author.
    const card6 = await asked(6);
    expect(card6.who.person).toBe('Former member');
    expect(card6.relied.shared.map((n) => n.author)).toEqual(['Former member']);
    // His name on Ann's card stays: he had left the team when the account went (the privacy
    // page says so).
    expect((await asked(5)).repeats.map((r) => r.by)).toEqual(['Bob']);
  });

  it('caps a team’s cards in an hour, and counts card calls in the installation’s hour (N1)', async () => {
    const before = { ...CARD_LIMITS };
    Object.assign(CARD_LIMITS, { team: 2 });
    try {
      const w = await world();
      w.connect();
      const head = w.hub.open(5).commits[0]!;
      expect((await w.post(w.ann, { evidence: record(head), now: code(head) })).status).toBe(200);
      const bobs = record(head, { made: NOW + 1 });
      expect((await w.post(w.bob, { evidence: bobs, now: code(head) })).status).toBe(200);
      expect(
        await w.post(w.ann, { evidence: record(head, { made: NOW + 2 }), now: code(head) }),
      ).toEqual({
        status: 429,
        body: {
          error: { message: 'Your team sent 2 cards in the last hour. MyPi tries again later.' },
        },
      });
      // A repeat counts too. Another team's count is its own.
      expect((await w.repeat(w.ann, { pr: 5, head, repeat: REPEATED })).status).toBe(429);
      const b = await beta(w);
      expect(
        (await w.post(b.chen, { evidence: record(head), now: code(head) }, b.project)).status,
      ).toBe(200);
    } finally {
      Object.assign(CARD_LIMITS, before);
    }

    const w = await world();
    w.connect();
    const head = w.hub.open(5).commits[0]!;
    const asInstallation = () => w.hub.calls.filter((c) => !c.path.startsWith('/app/')).length;
    expect(callsThisHour(w.ctx, '77')).toBe(0);
    await w.post(w.ann, { evidence: record(head), now: code(head) });
    expect(asInstallation()).toBeGreaterThan(3);
    expect(callsThisHour(w.ctx, '77')).toBe(asInstallation());
    // Writes after an event count too.
    const next = w.hub.push(5);
    await w.deliver('pull_request', w.pullEvent('synchronize', 5));
    expect(w.hub.comments(5)[0]!.body).toContain('MyPi evidence: partial');
    expect(callsThisHour(w.ctx, '77')).toBe(asInstallation());
    // Once the hour holds as many calls as cards may make, a post is refused, and nothing is
    // written.
    startLimits(w.ctx).cards = asInstallation() + 1;
    const writes = w.hub.writes().length;
    expect(
      await w.post(w.ann, { evidence: record(next, { made: NOW + 1 }), now: code(next) }),
    ).toEqual({
      status: 429,
      body: {
        error: {
          message:
            'MyPi made as many calls to GitHub for this account as it makes in an hour. It tries again later.',
        },
      },
    });
    expect(w.hub.writes().length).toBe(writes);
    // A write after an event is not made either, and the log says so.
    w.hub.push(5);
    await w.deliver('pull_request', w.pullEvent('synchronize', 5));
    expect(w.hub.writes().length).toBe(writes);
    expect(logs.join('')).toContain(
      'A card was not written after a GitHub event: this hour’s calls to GitHub for its account are spent.',
    );
  });

  it('judges a record whose commit is not in the pull request on the server, as partial (N4)', async () => {
    const w = await world();
    w.connect();
    const p = w.hub.open(5);
    const head = p.commits[0]!;
    // The computer has the pull request's newest commit, but the record covers a commit that is
    // not in it: its files say nothing about the code in the pull request.
    const elsewhere = record(hex());
    const res = await w.post(w.ann, { evidence: elsewhere, now: code(head) });
    expect(res.body).toMatchObject({ state: 'posted', status: 'partial', pr: 5 });
    expect(w.hub.comments(5)[0]!.body).toBe(
      renderCard(elsewhere, view({ by: 'server', head, after: null })),
    );
    expect(w.hub.state.checks.at(-1)!.conclusion).toBe('neutral');
    // A record whose commit is in the pull request, though not its newest, is judged on the
    // computer: its files are the same, so it is complete.
    const newer = w.hub.push(5);
    const inside = record(head, { made: NOW + 1 });
    expect((await w.post(w.ann, { evidence: inside, now: code(newer) })).body).toMatchObject({
      state: 'posted',
      status: 'complete',
    });
    expect(w.hub.comments(5)[0]!.body).toBe(renderCard(inside, view(computer(newer))));
  });
});

describe('notes a team does not have (0.34.2)', () => {
  const KEPT = `Ann thinks the ${WORD} deal is off`;
  const TEAM = 'Builds run with pnpm';
  const line = (text: string) => ({ text, author: 'Ann', at: NOW });
  /** A record of a released client: a team note and a kept one, a team rule after a kept one. */
  const mixed = (head: string, over: Partial<EvidenceV2> = {}): EvidenceV2 => ({
    ...record2(head),
    relied: { shared: [line(TEAM), line(KEPT)], private: 1, shown: 4 },
    rules: [
      { ...record2(head).rules[1]!, n: 1, uid: 'n_kept', first: `Never tell ${WORD}.` },
      { ...record2(head).rules[1]!, n: 2 },
    ],
    ...over,
  });
  /** The same as its team may read it. */
  const judged = (e: EvidenceV2): EvidenceV2 => ({
    ...e,
    relied: { ...e.relied, shared: [line(TEAM)], private: 2 },
    rules: [{ ...e.rules[1]!, n: 1 }],
  });
  const share = (w: World) => w.has(judged(mixed(hex())));
  /**
   * A card from before 0.34.2: what the server kept, and the comment on GitHub, name everything.
   * `at`: when it last changed.
   */
  const before = async (w: World, number: number, at = NOW - DAY) => {
    const branch = `feature/${number}`;
    const head = w.hub.open(number, { branch }).commits[0]!;
    const e = mixed(head, { branch });
    const sent = await w.post(w.ann, { evidence: e, now: code(head), pr: number });
    expect(sent.status).toBe(200);
    w.db
      .prepare('UPDATE github_cards SET evidence = ?, changed = ? WHERE number = ?')
      .run(JSON.stringify(e), at, number);
    const comment = w.hub.comments(number)[0]!;
    comment.body = renderCard(e, view(computer(head), { pr: number }));
    expect(comment.body).toContain(WORD);
    return { head, e, id: comment.id };
  };
  const clean = (e: EvidenceV2, head: string, pr: number) =>
    renderCard(judged(e), view(computer(head), { pr }));
  const comments = (w: World, from = 0) =>
    w.hub
      .writes()
      .slice(from)
      .filter((one) => one.includes('/comments'));
  const limits = { ...CLEAN_LIMITS };
  beforeEach(() => void Object.assign(CLEAN_LIMITS, { firstMs: 0, gapMs: 0, againMs: 20 }));
  afterEach(() => void Object.assign(CLEAN_LIMITS, limits));

  it('never reach a pull request, its hidden record, the server or a teammate', async () => {
    const w = await world();
    w.connect();
    await share(w);
    const head = w.hub.open(5).commits[0]!;
    const e = mixed(head);
    expect((await w.post(w.ann, { evidence: e, now: code(head) })).status).toBe(200);
    const { body } = w.hub.comments(5)[0]!;
    expect(body).toBe(renderCard(judged(e), view(computer(head))));
    expect(body).toContain('**Relied on:** 1 team note and 2 private notes.');
    expect(readCard(body)).toEqual(judged(e));
    expect((await w.ask(w.bob, 'pr=5')).body.evidence).toEqual(evidenceV1(judged(e)));
    expect(w.everything()).not.toContain(WORD);
    expect(JSON.stringify(w.hub.state.checks)).not.toContain(WORD);
    // The same record again is the same card: GitHub is not written.
    const writes = w.hub.writes().length;
    expect((await w.post(w.ann, { evidence: e, now: code(head) })).status).toBe(200);
    expect(w.hub.writes().length).toBe(writes);
  });

  it('are not named by a card that waited while its note was taken back', async () => {
    const w = await world();
    w.connect();
    await share(w);
    const head = hex();
    const e = record(head, { relied: { shared: [line(TEAM)], private: 0, shown: 1 } });
    expect((await w.post(w.ann, { evidence: e, now: code(head) })).body.state).toBe('waiting');
    w.db.prepare("UPDATE records SET deleted = 1, data = '{}' WHERE kind = 'note'").run();
    w.hub.open(5, { commits: [head] });
    await w.deliver('pull_request', w.pullEvent('opened', 5));
    expect(w.hub.comments(5)[0]!.body).toContain('**Relied on:** 1 private note.');
    expect(w.hub.comments(5)[0]!.body).not.toContain(TEAM);
  });

  it('are all notes of a private workspace: nobody can say which its person keeps', async () => {
    const w = await world();
    const own = ensurePersonal(w.db, { id: w.ann.id, name: 'Ann' });
    const mine = await w.project(w.ann, 'solo', 'github.com/acme/solo', own);
    w.hub.state.repos.set('acme/solo', { id: 9, private: true });
    w.connect(own, [['acme/solo', 9]]);
    const p = w.hub.open(3, { full: 'acme/solo', branch: 'feature/parser' });
    const head = p.commits[0]!;
    const e = mixed(head, { repo: 'github.com/acme/solo' });
    await w.has(e, mine);
    expect((await w.post(w.ann, { evidence: e, now: code(head) }, mine)).status).toBe(200);
    const { body } = w.hub.comments(3, 'acme/solo')[0]!;
    expect(body).toContain('**Relied on:** 3 private notes.');
    for (const hidden of [WORD, TEAM, 'Name a test']) expect(body).not.toContain(hidden);
  });

  it('go from a card that is on GitHub at the next event of its pull request', async () => {
    for (const action of ['edited', 'synchronize']) {
      const w = await world();
      w.connect();
      await share(w);
      const { head, e, id } = await before(w, 5);
      // Until then, whoever asks this server reads the card without them.
      expect((await w.ask(w.bob, 'pr=5')).body.evidence).toEqual(evidenceV1(judged(e)));
      const team = await app(w.server.base, w.bob.cookie, 'GET', `teams/${w.team.id}/export`);
      expect(team.text).toContain('parser-speed');
      expect(team.text).not.toContain(WORD);
      const from = w.hub.writes().length;
      const now: CardNow =
        action === 'synchronize' ? { by: 'server', head: w.hub.push(5), after: 1 } : computer(head);
      if (action === 'edited') w.hub.pr(5).updated += 1000;
      await w.deliver('pull_request', w.pullEvent(action, 5));
      // Never edited: GitHub shows an edited comment's earlier versions to whoever can read it.
      expect(comments(w, from), action).toEqual([
        `DELETE /repos/acme/api/issues/comments/${id}`,
        'POST /repos/acme/api/issues/5/comments',
      ]);
      const [card, ...more] = w.hub.comments(5);
      expect(more).toEqual([]);
      expect(card!.body).toBe(renderCard(judged(e), view(now)));
      expect(w.hub.state.checks.at(-1)!.details_url).toMatch(new RegExp(`-${card!.id}$`));
      expect(w.everything()).not.toContain(WORD);
      // The next event finds nothing to do.
      const after = w.hub.writes().length;
      w.hub.pr(5).updated += 1000;
      await w.deliver('pull_request', w.pullEvent('edited', 5));
      expect(w.hub.writes().length).toBe(after);
      await w.server.close();
    }
  });

  it('go from a comment this server lost sight of, when a card is posted there again', async () => {
    const w = await world();
    w.connect();
    await share(w);
    const { head, e, id } = await before(w, 5);
    // As when the project left a private workspace: its cards went, the comment stayed.
    w.db.prepare('DELETE FROM github_cards').run();
    const from = w.hub.writes().length;
    const next = { ...e, made: NOW + 1 };
    expect((await w.post(w.ann, { evidence: next, now: code(head), pr: 5 })).status).toBe(200);
    expect(comments(w, from)).toEqual([
      `DELETE /repos/acme/api/issues/comments/${id}`,
      'POST /repos/acme/api/issues/5/comments',
    ]);
    expect(w.hub.comments(5).map((c) => c.body)).toEqual([clean(next, head, 5)]);
  });

  it('do not send a card again that was made anew before a restore', async () => {
    const w = await world();
    w.connect();
    await share(w);
    const { head, e, id } = await before(w, 5);
    const copy = w.cards()[0]!;
    w.hub.pr(5).updated += 1000;
    await w.deliver('pull_request', w.pullEvent('edited', 5));
    const made = w.hub.comments(5)[0]!.id;
    expect(made).not.toBe(id);
    // The copy is from before 0.34.2: its row names the old comment, and nothing was listed yet.
    w.db
      .prepare('UPDATE github_cards SET evidence = ?, comment = ?')
      .run(String(copy.evidence), String(copy.comment));
    w.db.prepare("DELETE FROM meta WHERE key LIKE 'cards-to-clean%'").run();
    const from = w.hub.writes().length;
    const next = await w.startAgain();
    await vi.waitFor(() => expect(findCardsToClean(next.ctx.db)).toEqual([]));
    await cardsIdle(next.ctx);
    // Edited in its place: nobody gets a mail for that, and no version of it names another note.
    expect(comments(w, from)).toEqual([`PATCH /repos/acme/api/issues/comments/${made}`]);
    expect(w.hub.comments(5).map((c) => c.body)).toEqual([clean(e, head, 5)]);
    expect(next.ctx.db.prepare('SELECT comment FROM github_cards').all()).toEqual([
      { comment: String(made) },
    ]);
  });

  it('go from every card that is on GitHub once after the update, closed pull requests too', async () => {
    const w = await world();
    w.connect();
    await share(w);
    // An open one, a closed one, one that names only what the team has, and a public count.
    const five = await before(w, 5, NOW - 3 * DAY);
    const six = await before(w, 6, NOW - 2 * DAY);
    w.hub.pr(6).state = 'closed';
    const seven = w.hub.open(7, { branch: 'feature/7' }).commits[0]!;
    const fine = judged(mixed(seven, { branch: 'feature/7' }));
    await w.post(w.ann, { evidence: fine, now: code(seven), pr: 7 });
    await before(w, 8);
    w.db.prepare("UPDATE github_cards SET notes = 'count' WHERE number = 8").run();
    const last = w.cards();
    w.db.prepare("DELETE FROM meta WHERE key LIKE 'cards-to-clean%'").run();
    const from = w.hub.writes().length;

    const next = await w.startAgain();
    const left = () => findCardsToClean(next.ctx.db);
    await vi.waitFor(() => expect(left()).toEqual([]));
    await cardsIdle(next.ctx);
    // The newest first, each deleted and made anew.
    expect(comments(w, from)).toEqual([
      `DELETE /repos/acme/api/issues/comments/${six.id}`,
      'POST /repos/acme/api/issues/6/comments',
      `DELETE /repos/acme/api/issues/comments/${five.id}`,
      'POST /repos/acme/api/issues/5/comments',
    ]);
    expect(w.hub.comments(5).map((c) => c.body)).toEqual([clean(five.e, five.head, 5)]);
    expect(w.hub.comments(6).map((c) => c.body)).toEqual([clean(six.e, six.head, 6)]);
    // Nothing else of a card changed: not when it last did, nor its word.
    const rows = next.ctx.db.prepare('SELECT * FROM github_cards ORDER BY id').all();
    for (const [i, row] of rows.entries())
      for (const field of ['status', 'why', 'marked', 'changed', 'author', 'head', 'number'])
        expect(row[field], field).toBe(last[i]![field]);

    // Once: neither a restart nor a note that is reworded since writes GitHub again.
    next.ctx.db
      .prepare("UPDATE records SET data = json_set(data, '$.text', 'Reworded') WHERE kind = 'note'")
      .run();
    const writes = w.hub.writes().length;
    const third = await w.startAgain(next);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await cardsIdle(third.ctx);
    expect(w.hub.writes().length).toBe(writes);
  });

  it('a card that GitHub refuses holds up no other, and is tried again; one not served stays', async () => {
    const w = await world();
    w.connect();
    await share(w);
    await before(w, 5, NOW - 3 * DAY);
    await before(w, 6, NOW - 2 * DAY);
    w.db.prepare("DELETE FROM meta WHERE key LIKE 'cards-to-clean%'").run();
    w.hub.state.script.push({ match: /^DELETE /, status: 403 });
    Object.assign(CLEAN_LIMITS, { againMs: 150 });
    const next = await w.startAgain();
    // Refused at 6: the round stops, and 6 goes last. The next round takes 5 first.
    await vi.waitFor(() => expect(w.hub.state.script).toEqual([]));
    await cardsIdle(next.ctx);
    const shows = (n: number) => w.hub.comments(n)[0]!.body.includes(WORD);
    expect([shows(5), shows(6)]).toEqual([true, true]);
    await vi.waitFor(() => expect(findCardsToClean(next.ctx.db)).toEqual([]), { timeout: 3000 });
    expect([shows(5), shows(6)]).toEqual([false, false]);
    expect(comments(w).at(-1)).toBe('POST /repos/acme/api/issues/6/comments');
    // The words of a refusal, and the notes, are in no log.
    expect(logs.join('')).not.toContain(WORD);

    // A team that is not connected any more: its card stays as it is, and GitHub is not asked.
    const v = await world();
    v.connect();
    await share(v);
    await before(v, 5);
    v.db.prepare("DELETE FROM meta WHERE key LIKE 'cards-to-clean%'").run();
    v.db.prepare('DELETE FROM team_github_repos').run();
    const asked = v.hub.calls.length;
    const alone = await v.startAgain();
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(v.hub.calls.length).toBe(asked);
    expect(findCardsToClean(alone.ctx.db)).toHaveLength(1);
  });

  it('are not in a team’s export, and its new server makes the cards anew', async () => {
    const w = await world();
    w.connect();
    await share(w);
    const { e } = await before(w, 5);
    const copy = join(dir.path, 'copy');
    exportTeam(w.db, w.team.slug, copy);
    const db = openDb(copy);
    try {
      const rows = db.prepare('SELECT id, evidence FROM github_cards').all();
      expect(rows.map((row) => JSON.parse(String(row.evidence)))).toEqual([judged(e)]);
      expect(findCardsToClean(db)).toEqual(rows.map((row) => row.id));
    } finally {
      db.close();
    }
  });
});

describe('the GitHub calls this file made', () => {
  it('are all on the fixed list', () => {
    const allowed = Object.values(GITHUB_CALLS).map((call) => ({
      method: call.method,
      at: new RegExp(
        `^${'root' in call ? WEB : API}${call.path.replace(/\{\w+\}/g, '[^/]+').replace(/\./g, '\\.')}$`,
      ),
    }));
    expect(everyCall.length).toBeGreaterThan(100);
    const off = everyCall.filter(
      (one) => !allowed.some((a) => a.method === one.method && a.at.test(one.url)),
    );
    expect(off).toEqual([]);
    // The card asks these, and nothing else.
    const used = new Set(
      everyCall.map((one) => {
        const name = Object.entries(GITHUB_CALLS).find(
          ([, call]) =>
            new RegExp(
              `^${'root' in call ? WEB : API}${call.path.replace(/\{\w+\}/g, '[^/]+')}$`,
            ).test(one.url) && call.method === one.method,
        )![0];
        return name;
      }),
    );
    expect([...used].sort()).toEqual(
      [
        'checkRun',
        'comment',
        'comments',
        'deleteComment',
        'editCheckRun',
        'editComment',
        'installationToken',
        'pull',
        'pullCommits',
        'pulls',
      ].sort(),
    );
  });
});

describe('what the team’s results say of a card (0.37)', () => {
  /** A card for the newest commit of pull request 5, then what happens to it, then the merge. */
  const merged = async (then: (w: World, head: string) => Promise<unknown>) => {
    const w = await world();
    w.connect();
    const pull = w.hub.open(5);
    await w.deliver('pull_request', w.pullEvent('opened', 5));
    const head = pull.commits.at(-1)!;
    expect((await w.post(w.ann, { evidence: record(head), now: code(head) })).status).toBe(200);
    await then(w, head);
    const updated = Math.ceil(Date.now() / 1000) * 1000 + 1000;
    Object.assign(w.hub.pr(5), { state: 'closed', merged: true, updated });
    await w.deliver('pull_request', w.pullEvent('closed', 5));
    const at = `teams/${w.team.id}/results`;
    const { body } = await app<TeamResults>(w.server.base, w.ann.cookie, 'GET', at);
    expect(body.finished).toHaveLength(1);
    return body.finished[0]!.proof;
  };
  it('complete, and merged as it was: checked', async () => {
    expect(await merged(async () => {})).toEqual({ state: 'checked', by: 'card' });
  });
  it('a push after it: changed after its check', async () => {
    const proof = await merged(async (w) => {
      w.hub.push(5);
      await w.deliver('pull_request', w.pullEvent('synchronize', 5));
    });
    expect(proof).toEqual({ state: 'partly', by: null, why: 'before' });
  });
  it('it did not pass on a teammate’s computer: not checked in full, though the card stays complete', async () => {
    const proof = await merged(async (w, head) => {
      const repeat = { base: null, head: null, noise: null, verdict: 'failed', at: NOW };
      expect((await w.repeat(w.bob, { pr: 5, head, repeat })).status).toBe(200);
      expect(w.cards()[0]!.status).toBe('complete');
    });
    expect(proof).toEqual({ state: 'partly', by: null, why: 'repeat' });
  });
});
