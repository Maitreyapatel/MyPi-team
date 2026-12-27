// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { evidenceProblem, type EvidenceV1, type PushResult } from '@mypi/protocol';
import type { GithubEnv } from '../../packages/platform/src/github-app.js';
import { startingPointsIdle } from '../../packages/platform/src/github-start.js';
import type { TeamEvidence } from '../../packages/platform/src/evidence-view.js';
import {
  app,
  cloudServer,
  joinByInvite,
  op,
  signUp,
  v1,
  type Cloud,
  type Person,
} from '../helpers/cloud.js';
import { tempDir } from '../helpers/tmp.js';

// Evidence on the dashboard (0.33, K5): a run's Evidence on its page, and a team's Evidence panel
// (`GET /app/api/teams/:team/evidence`). The numbers come from kept rows. GitHub is a stand-in,
// asked only when an owner reads a starting point again.
const PEM = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
  type: 'pkcs1',
  format: 'pem',
}) as string;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.now();
const sha = (n: number) => n.toString(16).padStart(40, '0');
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
/** A run's evidence record, complete unless a test says otherwise. */
const record = (over: Partial<EvidenceV1> = {}): EvidenceV1 => ({
  v: 1,
  source: 'run',
  ref: 'faster-tests',
  goal: 'Make the tests faster.',
  repo: 'github.com/acme/api',
  branch: 'feature/faster',
  base: sha(1),
  covers: { commit: sha(2), files: [{ path: 'src/a.ts', id: sha(3) }], total: 1 },
  checks: [
    {
      command: 'pnpm test',
      kind: 'test',
      result: 'passed',
      why: null,
      afterLastEdit: true,
      at: NOW - HOUR,
    },
  ],
  measure: null,
  tried: [],
  attempts: 1,
  kept: 1,
  opinion: null,
  relied: { shared: [], private: 0, shown: 0 },
  repeats: [],
  gaps: [{ kind: 'no-opinion' }],
  who: { person: 'Ann', agent: 'pi', model: null },
  made: NOW - HOUR,
  client: '0.33.0',
  ...over,
});

let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
let bob: Person;
let eve: Person;
let team: { id: string; slug: string };
let evesTeam: { id: string; slug: string };
const projects: Record<string, string> = {};
/** What the stand-in for GitHub was asked. */
const asked: string[] = [];

beforeAll(async () => {
  dir = await tempDir('mypi-evidence-view-');
  const key = join(dir.path, 'app-key.pem');
  writeFileSync(key, PEM, { mode: 0o600 });
  chmodSync(key, 0o600);
  const env: GithubEnv = {
    MYPI_GITHUB_APP_ID: '4242',
    MYPI_GITHUB_APP_SLUG: 'mypi-acme',
    MYPI_GITHUB_APP_KEY_FILE: key,
    MYPI_GITHUB_APP_WEBHOOK_SECRET: `hook-${randomBytes(8).toString('hex')}`,
    MYPI_GITHUB_APP_CLIENT_ID: 'Iv1.acme',
    MYPI_GITHUB_APP_CLIENT_SECRET: `client-${randomBytes(8).toString('hex')}`,
  };
  // GitHub: a token for the installation, and no pull request in the 30 days read again.
  const stub = (async (input: string | URL | Request, init?: RequestInit) => {
    const at = new URL(String(input));
    asked.push(`${init?.method ?? 'GET'} ${at.pathname}`);
    if (/^\/app\/installations\/\d+\/access_tokens$/.test(at.pathname))
      return json(
        { token: `ghs_${randomBytes(8).toString('hex')}`, expires_at: new Date(NOW + HOUR) },
        201,
      );
    if (at.pathname === '/repos/acme/web/pulls') return json([]);
    return json({ message: 'Not Found' }, 404);
  }) as typeof fetch;
  server = await cloudServer(dir.path, { fetch: stub, githubEnv: env });
  ann = await signUp(server, 'Ann');
  eve = await signUp(server, 'Eve');
  team = (await app<typeof team>(server.base, ann.cookie, 'POST', 'teams', { name: 'Acme' })).body;
  evesTeam = (await app<typeof team>(server.base, eve.cookie, 'POST', 'teams', { name: 'Eve Co' }))
    .body;
  const invite = await app<{ link: string }>(
    server.base,
    ann.cookie,
    'POST',
    `teams/${team.id}/invites`,
    {},
  );
  bob = await joinByInvite(server, invite.body.link, 'Bob');
  for (const name of ['api', 'web', 'tool']) {
    const made = await v1<{ id: string }>(server.base, ann.token, 'POST', 'projects', {
      name,
      remote: `github.com/${name === 'tool' ? 'other' : 'acme'}/${name}`,
      team: team.id,
    });
    expect(made.status).toBe(200);
    projects[name] = made.body.id;
  }
  // Bob is not in `web`.
  const left = await v1(
    server.base,
    ann.token,
    'DELETE',
    `projects/${projects.web}/members/${bob.id}`,
  );
  expect(left.status).toBe(200);
  // The team is connected to `acme`, whose list holds `acme/api` (GitHub's number 1) and
  // `acme/web` (2). `other/tool` is on no list.
  const db = server.ctx.db;
  db.prepare(
    "INSERT INTO github_installations(id, account, kind, repos, created) VALUES ('77', 'acme', 'organisation', 'all', 1)",
  ).run();
  db.prepare(
    'INSERT INTO team_github(team, installation, "by", created) VALUES (?, \'77\', ?, 1)',
  ).run(team.id, ann.id);
  for (const [name, id] of [
    ['acme/api', '1'],
    ['acme/web', '2'],
  ] as const)
    db.prepare(
      'INSERT INTO team_github_repos(team, installation, repo, repo_id, "by", proved) VALUES (?, \'77\', ?, ?, ?, 1)',
    ).run(team.id, name, id, ann.id);
  // `api` began to count 10 days ago; its 30 days before were read. `web`'s reading failed two
  // days ago, so it may be read again.
  db.prepare(
    "INSERT INTO github_starts(repo_id, repo, started, finished, pulls) VALUES ('1', 'github.com/acme/api', ?, ?, 6)",
  ).run(NOW - 10 * DAY, NOW - 10 * DAY + HOUR);
  db.prepare(
    "INSERT INTO github_starts(repo_id, repo, started, failed) VALUES ('2', 'github.com/acme/web', ?, 'GitHub kept refusing, or asking to slow down. Try again later.')",
  ).run(NOW - 2 * DAY);
  db.prepare("INSERT INTO github_readings(repo_id, started) VALUES ('2', ?)").run(NOW - 2 * DAY);
  // Pull requests of `api`. Since it began to count: six with a card (five approved), six
  // without (five approved), one draft, one closed without approval. Before: five approved.
  let number = 0;
  const pull = (
    repoId: string,
    opened: number,
    over: { approved?: number; ready?: number | null; closed?: number; draft?: boolean } = {},
  ) => {
    number++;
    db.prepare(
      `INSERT INTO github_pulls(repo_id, number, repo, opened, ready, approved, closed, head,
         branch, draft, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      repoId,
      number,
      repoId === '1' ? 'github.com/acme/api' : 'github.com/acme/web',
      opened,
      over.ready === undefined ? opened : over.ready,
      over.approved ?? null,
      over.closed ?? null,
      sha(number),
      `branch-${number}`,
      over.draft ? 1 : 0,
      opened,
    );
    return number;
  };
  const card = (n: number, status: string, project = projects.api!) =>
    db
      .prepare(
        `INSERT INTO github_cards(project, repo, repo_id, number, branch, author, device, evidence,
           now, head, status, comment, created, changed, posts)
         VALUES (?, 'github.com/acme/api', '1', ?, ?, ?, 'secret-device-id', ?, '{}', ?, ?, ?, 1, 1, 1)`,
      )
      .run(project, n, `branch-${n}`, ann.id, JSON.stringify(record()), sha(n), status, `90${n}`);
  const since = NOW - 9 * DAY;
  for (const hours of [2, 4, 6, 8, 10])
    card(pull('1', since, { approved: since + hours * HOUR }), 'complete');
  card(pull('1', since), 'partial');
  for (const hours of [20, 22, 24, 26, 28]) pull('1', since, { approved: since + hours * HOUR });
  pull('1', since);
  pull('1', since, { ready: null, draft: true });
  pull('1', since, { closed: since + HOUR });
  // Before it began to count (and not in the last 30 days' window, which starts 10 days ago).
  const before = NOW - 20 * DAY;
  for (const hours of [30, 32, 34, 36, 38]) pull('1', before, { approved: before + hours * HOUR });
  // Older than both windows: counted nowhere.
  pull('1', NOW - 45 * DAY, { approved: NOW - 44 * DAY });
  // `web`: three pull requests, two approved. Too few for a median.
  for (const hours of [3, 5]) pull('2', NOW - 5 * DAY, { approved: NOW - 5 * DAY + hours * HOUR });
  pull('2', NOW - 4 * DAY);
}, 60_000);
afterAll(async () => {
  await server?.close();
  await dir?.cleanup();
});

const panel = (who: Person, key = team.id) =>
  app<TeamEvidence>(server.base, who.cookie, 'GET', `teams/${key}/evidence`);

describe('a team’s Evidence panel', () => {
  it('gives an owner each repository the team counts, with its numbers and starting point', async () => {
    const res = await panel(ann);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ app: true, connected: true, days: 30 });
    // `other/tool` is on no list, so it does not count.
    expect(res.body.repos.map((r) => r.repo)).toEqual([
      'github.com/acme/api',
      'github.com/acme/web',
    ]);
    const api = res.body.repos[0]!;
    expect(api).toMatchObject({ name: 'acme/api', projects: ['api'] });
    // The window starts when it began to count, 10 days ago: not 30, so nothing is in both.
    expect(api.from).toBe(NOW - 10 * DAY);
    expect(api.numbers).toEqual({
      opened: 14,
      approved: 10,
      open: 2,
      drafts: 1,
      closed: 1,
      cards: 6,
      complete: 5,
      withCard: { hours: 6, count: 5 },
      withoutCard: { hours: 24, count: 5 },
    });
    expect(api.start).toEqual({
      state: 'done',
      from: NOW - 40 * DAY,
      to: NOW - 10 * DAY,
      opened: 5,
      median: { hours: 34, count: 5 },
      failed: null,
      again: null,
    });
    const web = res.body.repos[1]!;
    expect(web.from).toBe(NOW - 2 * DAY);
    // Its window starts at its own start: the three pull requests before it are not in it.
    expect(web.numbers).toMatchObject({ opened: 0, approved: 0 });
    expect(web.start).toMatchObject({
      state: 'failed',
      failed: 'GitHub kept refusing, or asking to slow down. Try again later.',
      median: null,
      again: null,
    });
    // Nothing that names a person, and never the sign-in a card came from.
    expect(res.text).not.toContain('secret-device-id');
    expect(res.text).not.toContain('Ann');
    expect(res.text).not.toContain(ann.id);
  });

  it('cuts a median of fewer than five', async () => {
    const db = server.ctx.db;
    // Two of `web`'s pull requests were approved after its start: too few to say.
    db.prepare("UPDATE github_starts SET started = ? WHERE repo_id = '2'").run(NOW - 6 * DAY);
    try {
      const web = (await panel(ann)).body.repos[1]!;
      expect(web.numbers).toMatchObject({
        opened: 3,
        approved: 2,
        open: 1,
        withoutCard: { hours: null, count: 2 },
        withCard: { hours: null, count: 0 },
      });
    } finally {
      db.prepare("UPDATE github_starts SET started = ? WHERE repo_id = '2'").run(NOW - 2 * DAY);
    }
  });

  it('counts a card only when it was first posted before the first approval', async () => {
    const db = server.ctx.db;
    const since = NOW - 9 * DAY;
    // Pull request 1 was approved 2 hours after it opened; its card is posted an hour later.
    db.prepare("UPDATE github_cards SET created = ? WHERE repo_id = '1' AND number = 1").run(
      since + 3 * HOUR,
    );
    try {
      const late = (await panel(ann)).body.repos[0]!.numbers;
      expect(late).toMatchObject({
        cards: 5,
        complete: 4,
        withCard: { hours: null, count: 4 },
        withoutCard: { hours: 23, count: 6 },
      });
      // Another project's card on it came before the approval: the first card counts.
      db.prepare(
        `INSERT INTO github_cards(project, repo, repo_id, number, branch, author, evidence, now,
           head, status, comment, created, changed, posts)
         VALUES (?, 'github.com/acme/api', '1', 1, 'branch-1', ?, ?, '{}', ?, 'partial', '9100', ?, 0, 1)`,
      ).run(projects.web!, ann.id, JSON.stringify(record()), sha(1), since + HOUR);
      expect((await panel(ann)).body.repos[0]!.numbers).toMatchObject({
        cards: 6,
        withCard: { hours: 6, count: 5 },
      });
    } finally {
      db.prepare("DELETE FROM github_cards WHERE comment = '9100'").run();
      db.prepare("UPDATE github_cards SET created = 1 WHERE repo_id = '1' AND number = 1").run();
    }
  });

  it('gives a member only the repositories of their own projects', async () => {
    const res = await panel(bob);
    expect(res.status).toBe(200);
    expect(res.body.repos.map((r) => r.repo)).toEqual(['github.com/acme/api']);
    expect(res.body.repos[0]!.numbers).toMatchObject({ opened: 14, cards: 6 });
    expect(res.text).not.toContain('acme/web');
    expect(res.text).not.toContain('secret-device-id');
  });

  it('answers an outsider 404, with nothing of the team', async () => {
    for (const key of [team.id, team.slug]) {
      const res = await panel(eve, key);
      expect(res.status).toBe(404);
      expect(res.text).not.toContain('acme');
    }
    const again = await app(server.base, eve.cookie, 'POST', `teams/${team.id}/evidence/again`, {
      repo: 'github.com/acme/web',
    });
    expect(again.status).toBe(404);
  });

  it('says a team with no connection has none', async () => {
    const res = await panel(eve, evesTeam.id);
    expect(res.body).toEqual({ app: true, connected: false, days: 30, repos: [] });
  });

  it('lets only an owner read a failed starting point again, once a day', async () => {
    const path = `teams/${team.id}/evidence/again`;
    const asBob = await app(server.base, bob.cookie, 'POST', path, { repo: 'github.com/acme/api' });
    expect(asBob.status).toBe(403);
    const unknown = await app(server.base, ann.cookie, 'POST', path, {
      repo: 'github.com/other/tool',
    });
    expect(unknown.status).toBe(404);
    expect(asked).toEqual([]);
    const res = await app(server.base, ann.cookie, 'POST', path, { repo: 'github.com/acme/web' });
    expect(res.status).toBe(200);
    await startingPointsIdle(server.ctx);
    // Read through the stand-in: a token, then the list of pull requests.
    expect(asked).toEqual([
      'POST /app/installations/77/access_tokens',
      'GET /repos/acme/web/pulls',
    ]);
    const web = (await panel(ann)).body.repos[1]!;
    // Its 30 days before now hold the three kept earlier: two approved, too few to say.
    expect(web.start).toMatchObject({
      state: 'done',
      failed: null,
      opened: 3,
      median: { hours: null, count: 2 },
    });
    // It was read a moment ago: the next reading waits a day.
    expect(web.start.again).toBeGreaterThan(NOW + 23 * HOUR);
    server.ctx.db
      .prepare("UPDATE github_starts SET failed = 'GitHub said no.' WHERE repo_id = '2'")
      .run();
    const soon = await app(server.base, ann.cookie, 'POST', path, { repo: 'github.com/acme/web' });
    expect(soon).toMatchObject({
      status: 409,
      body: {
        error: {
          message: 'MyPi reads a repository from GitHub at most once a day. Try again later.',
        },
      },
    });
    expect(asked.length).toBe(2);
  });
});

describe('a run’s evidence on its page', () => {
  const runPage = (who: Person, uid: string, project = projects.api!) =>
    app<{
      run: { data: Record<string, unknown> };
      card: { pr: number; url: string | null } | null;
    }>(server.base, who.cookie, 'GET', `projects/${project}/runs/${encodeURIComponent(uid)}`);
  const push = async (
    who: Person,
    project: string,
    uid: string,
    patch: Record<string, unknown>,
  ) => {
    const res = await v1<{ results: PushResult[] }>(
      server.base,
      who.token,
      'POST',
      'push',
      { ops: [op(project, { kind: 'run', uid, patch })] },
      3,
    );
    expect(res.body.results.map((r) => r.error ?? 'ok')).toEqual(['ok']);
  };
  beforeAll(async () => {
    expect(evidenceProblem(record())).toBeNull();
    await push(ann, projects.api!, `${ann.id}:r_ev`, {
      name: 'faster-tests',
      state: 'done',
      branch: 'feature/faster',
      evidence: record(),
    });
    await push(ann, projects.api!, `${ann.id}:r_plain`, { name: 'plain', state: 'done' });
    await push(ann, projects.api!, `${ann.id}:r_bad`, {
      name: 'broken',
      state: 'done',
      evidence: record({ ref: 'broken' }),
    });
    // A record the rules refuse when it is read: an unknown field, and a path from the root.
    server.ctx.db
      .prepare(
        `UPDATE records SET data = json_set(data, '$.evidence.extra', 'x',
           '$.evidence.covers.files[0].path', '/etc/passwd') WHERE uid = ?`,
      )
      .run(`${ann.id}:r_bad`);
  });

  it('gives the record on the run’s page, and no field of one the check refuses', async () => {
    const good = await runPage(bob, `${ann.id}:r_ev`);
    expect(good.status).toBe(200);
    expect(good.body.run.data.evidence).toEqual(record());
    const plain = await runPage(bob, `${ann.id}:r_plain`);
    expect(plain.body.run.data).not.toHaveProperty('evidence');
    expect(plain.body.card).toBeNull();
    const bad = await runPage(bob, `${ann.id}:r_bad`);
    expect(bad.status).toBe(200);
    expect(bad.body.run.data).not.toHaveProperty('evidence');
    expect(bad.text).not.toContain('/etc/passwd');
    expect(bad.body.card).toBeNull();
  });

  it('lists runs without their evidence, everywhere runs are listed', async () => {
    for (const path of ['runs', `projects/${projects.api}/runs`]) {
      const res = await app<{ runs: { uid: string; data: Record<string, unknown> }[] }>(
        server.base,
        ann.cookie,
        'GET',
        path,
      );
      expect(res.status).toBe(200);
      const run = res.body.runs.find((r) => r.uid === `${ann.id}:r_ev`)!;
      expect(run.data).toMatchObject({ name: 'faster-tests', branch: 'feature/faster' });
      expect(run.data).not.toHaveProperty('evidence');
      expect(res.text).not.toContain('pnpm test');
    }
  });

  it('links the card posted for the run, and only that one', async () => {
    const db = server.ctx.db;
    const cardFor = (
      project: string,
      evidence: EvidenceV1,
      number: number | null,
      comment: string | null,
    ) =>
      db
        .prepare(
          `INSERT INTO github_cards(project, repo, repo_id, number, branch, author, device, evidence,
             now, head, status, comment, created, changed, posts)
           VALUES (?, 'github.com/acme/api', '1', ?, 'feature/faster', ?, 'secret-device-id', ?,
             '{}', ?, 'complete', ?, 1, ?, 1)`,
        )
        .run(project, number, ann.id, JSON.stringify(evidence), sha(9), comment, NOW);
    // A card for the same branch in another project: not this one's.
    cardFor(projects.web!, record(), 41, '5001');
    expect((await runPage(bob, `${ann.id}:r_ev`)).body.card).toBeNull();
    // A card of this project that waits for its pull request: not shown.
    cardFor(projects.api!, record(), null, null);
    expect((await runPage(bob, `${ann.id}:r_ev`)).body.card).toBeNull();
    // A posted card for the same branch, from another run: not this run's.
    db.prepare('DELETE FROM github_cards WHERE project = ? AND number IS NULL').run(projects.api!);
    cardFor(projects.api!, record({ ref: 'another-run' }), 42, '5002');
    expect((await runPage(bob, `${ann.id}:r_ev`)).body.card).toBeNull();
    // This run's card, posted on pull request 43.
    db.prepare('DELETE FROM github_cards WHERE project = ? AND number = 42').run(projects.api!);
    cardFor(projects.api!, record(), 43, '5003');
    const page = await runPage(bob, `${ann.id}:r_ev`);
    expect(page.body.card).toEqual({
      pr: 43,
      url: 'https://github.com/acme/api/pull/43#issuecomment-5003',
    });
    expect(page.text).not.toContain('secret-device-id');
    // An outsider gets nothing of it.
    const theirs = await runPage(eve, `${ann.id}:r_ev`);
    expect(theirs.status).toBe(404);
    expect(theirs.text).not.toContain('pnpm test');
  });
});
