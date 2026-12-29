// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PushResult } from '@mypi/protocol';
import type { TeamResults } from '../../packages/platform/src/results.js';
import { savePull } from '../../packages/platform/src/github-pulls.js';
import {
  headline,
  isNew,
  markOf,
  proofText,
  saidText,
  titleOf,
  waitText,
} from '../../apps/dashboard/src/results/model.js';
import { cloudServer, op, type Cloud } from '../helpers/cloud.js';
import { board, COMMIT, countRepository, githubSays } from '../helpers/goals.js';
import { acme, type Acme, type Computer, type Refusal } from '../helpers/threads.js';
import { tempDir } from '../helpers/tmp.js';

// What the Results page says, against what is true (0.37). Somebody who did not build the page broke each of these on
// 2026-12-29, through real calls: a computer that tells, a browser that acts, GitHub that says something.
// How goals, runs and pull requests come together on one line of Results (0.37), and when they do not. Somebody who did not
// build it broke the first rules of that on 2026-12-29. The rule since: a merged pull request is always a line.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let a: Acme;
beforeEach(async () => {
  dir = await tempDir();
  server = await cloudServer(dir.path);
  a = await acme(server);
});
afterEach(async () => {
  await server.close();
  await dir.cleanup();
});
const DAY = 86_400_000;
const results = async (who: Computer, query = '', team = a.team) =>
  (await who.app<TeamResults & Refusal>('GET', `teams/${team}/results${query}`)).body;
const github = () => countRepository(server, a.team, a.dara.who.id);
const merge = (number: number, branch: string, head: string) => {
  githubSays(server, 'opened', { number, branch, head });
  githubSays(server, 'closed', { number, branch, head, merged: true });
};
async function checked(text: string, branch: string, commit: string = COMMIT.one, who = a.ben) {
  const { id } = (await board(who).add(a.api, text, { take: true })).body;
  const res = await board(who).told(id, {
    branch,
    passed: { how: 'fresh', ago: 0, commit, of: [3, 3] },
  });
  expect(res.status).toBe(200);
  return id;
}
async function shareRun(who: Computer, name: string, data: object) {
  const uid = `${who.who.id}:${name.replace(/ /g, '-')}`;
  const pushed = await who.v1<{ results: PushResult[] }>('POST', 'push', {
    ops: [
      op(a.api, {
        kind: 'run',
        uid,
        patch: { name, state: 'done', finished: Date.now(), ...data },
      }),
    ],
  });
  expect(pushed.body.results[0]).toMatchObject({ ok: true });
  return uid;
}
const evidence = (commit: string | null, branch: string, over: object = {}) => ({
  v: 1,
  source: 'run',
  ref: 'orders',
  goal: 'Faster orders',
  repo: 'github.com/acme/api',
  branch,
  base: null,
  covers: { commit, files: [], total: 0 },
  checks: [],
  measure: null,
  tried: [],
  attempts: 14,
  kept: 3,
  opinion: null,
  relied: { shared: [], private: 0, shown: 0 },
  repeats: [],
  gaps: [],
  who: { person: null, agent: null, model: null },
  made: Date.now(),
  client: '0.36.0',
  ...over,
});
/** What a reader sees: the first sentence, each finished line, each waiting line. */
const page = (r: TeamResults) => ({
  first: saidText(headline(r.sums)),
  finished: r.finished.map(
    (one) =>
      `${markOf(one).word}: ${titleOf(one)}${one.pull ? ` #${one.pull.number}` : ''}: ${proofText(one)}`,
  ),
  waiting: r.waiting.map(
    (one) => `${titleOf(one)}: ${waitText(one, Date.now()).replace(/,.*/, '')}`,
  ),
});

const start = (at: number) =>
  server.ctx.db
    .prepare(
      'INSERT INTO github_starts(repo_id, repo, started, finished, pulls) VALUES (?, ?, ?, ?, 1)',
    )
    .run('880011', 'github.com/acme/api', at, at);
const row = (number: number, branch: string, head: string, merged: number, before = false) =>
  savePull(
    server.ctx.db,
    { repoId: '880011', repo: 'github.com/acme/api' },
    {
      number,
      opened: merged - 1000,
      merged,
      closed: merged,
      head,
      branch,
      fork: false,
      draft: false,
      updated: merged,
      private: true,
    },
    { before },
  );
/** Put what happened to a goal some days into the past, as if it had been done then. */
const back = (id: string, days: number) => {
  const { db } = server.ctx;
  const g = db.prepare('SELECT * FROM goals WHERE id = ?').get(id) as Record<
    string,
    string | number | null
  >;
  const by = days * DAY;
  const moved = (json: unknown) => {
    if (json == null) return null;
    const value = JSON.parse(String(json)) as { at: number };
    return JSON.stringify({ ...value, at: value.at - by });
  };
  db.prepare(
    'UPDATE goals SET created = ?, taken = ?, updated = ?, done = ?, passed = ? WHERE id = ?',
  ).run(
    Number(g.created) - by,
    Number(g.taken) - by,
    Number(g.updated) - by,
    moved(g.done),
    moved(g.passed),
    id,
  );
};

describe('a merge that is on no line', () => {
  it('a goal opened again: its merge stays on the page, and the line says so', async () => {
    github();
    const id = await checked('Say why an import failed', 'imports');
    merge(5, 'imports', COMMIT.one);
    await board(a.ben).act(id, 'again');
    const r = await results(a.ben);
    expect(r.sums.finished).toBe(1);
    expect(page(r).finished[0]).toContain('its goal was opened again after that');
  });
  it('somebody takes a new goal, and its check passes on the merged commit: the merge stays where it is', async () => {
    github();
    merge(5, 'imports', COMMIT.one);
    expect((await results(a.ben)).sums).toMatchObject({ finished: 1, checked: 0 });
    // Ben is still on that branch. "Check now" tells the branch and its last commit.
    await checked('Say why an import failed', 'imports');
    const r = await results(a.ben);
    // What passed is exactly what was merged, whoever says so. The goal itself is not finished, and waits for nothing.
    expect(r.sums).toMatchObject({ finished: 1, checked: 1 });
    expect(r.finished[0]!.goal).toBeNull();
    expect(r.waiting).toEqual([]);
  });
  it('a goal that was done weeks ago takes no pull request of a branch that is used again', async () => {
    github();
    const id = await checked('Say why an import failed', 'dev');
    await board(a.ben).act(id, 'done');
    back(id, 35);
    expect((await results(a.ben, '?weeks=12')).sums).toMatchObject({ finished: 1, checked: 1 });
    merge(9, 'dev', COMMIT.two);
    const four = await results(a.ben, '?weeks=4');
    const r = await results(a.ben, '?weeks=12');
    expect(four.sums.finished).toBe(1);
    expect(r.sums).toMatchObject({ finished: 2, checked: 1 });
  });
  it('the same pull request taken back: the old goal is not', async () => {
    github();
    const id = await checked('Say why an import failed', 'dev');
    await board(a.ben).act(id, 'done');
    back(id, 35);
    merge(9, 'dev', COMMIT.two);
    merge(10, 'revert-9-dev', COMMIT.three);
    const r = await results(a.ben, '?weeks=12');
    expect(r.finished.find((one) => one.goal === id)!.back).toBeNull();
  });
});

describe('one piece of work twice', () => {
  it('`git merge` of the run’s branch, as MyPi says, then a pull request with that very commit: one line', async () => {
    github();
    const id = await checked('Say why an import failed', 'mypi/research/imports-1a2b3c');
    merge(5, 'fix-imports', COMMIT.one);
    const between = page(await results(a.ben));
    await board(a.ben).act(id, 'done');
    const r = await results(a.ben);
    expect(between.waiting).toEqual([]);
    expect(r.sums.finished).toBe(1);
  });
  it('its first pull request was closed, it was said done, and a second one of the branch was merged: one line', async () => {
    github();
    const id = await checked('Say why an import failed', 'imports');
    githubSays(server, 'opened', { number: 5, branch: 'imports', head: COMMIT.one });
    githubSays(server, 'closed', { number: 5, branch: 'imports', head: COMMIT.one });
    await board(a.ben).act(id, 'done');
    merge(6, 'imports', COMMIT.one);
    const r = await results(a.ben);
    expect(r.sums.finished).toBe(1);
  });
});

describe('words', () => {
  it('merged and taken back in one week, and its goal opened again: that is not from before', async () => {
    github();
    const id = await checked('Say why an import failed', 'imports');
    merge(5, 'imports', COMMIT.one);
    merge(6, 'revert-5-imports', COMMIT.two);
    await board(a.ben).act(id, 'again');
    const r = await results(a.ben);
    expect(r.earlier).toEqual([]);
  });
  it('merged in this time, before GitHub was connected, and taken back now: that is not from before either', async () => {
    github();
    const at = Date.now();
    start(at - 5 * DAY);
    row(5, 'imports', COMMIT.one, at - 7 * DAY, true);
    merge(6, 'revert-5-imports', COMMIT.two);
    const r = await results(a.ben, '?weeks=4');
    expect(r.earlier).toEqual([]);
  });
  it('the App is suspended on GitHub: it says that merges are not seen', async () => {
    github();
    await checked('Say why an import failed', 'imports');
    server.ctx.db.prepare('UPDATE github_installations SET suspended = 1').run();
    const r = await results(a.ben);
    expect(r.unseen).toEqual([a.api]);
  });
  it('a team whose only work is a confirmed run is not new', async () => {
    await shareRun(a.ben, 'Order list', {
      kind: 'optimize',
      verdict: 'confirmed',
      branch: 'mypi/research/orders',
      evidence: evidence(COMMIT.one, 'mypi/research/orders'),
    });
    const r = await results(a.ben);
    expect(isNew(r)).toBe(false);
  });
  it('two runs on one branch: each counts for the commit it covered', async () => {
    github();
    const branch = 'ben-work';
    await shareRun(a.ben, 'First', {
      kind: 'build',
      verdict: 'confirmed',
      branch,
      evidence: evidence(COMMIT.one, branch),
    });
    await shareRun(a.ben, 'Second', {
      kind: 'optimize',
      verdict: 'worse',
      branch,
      evidence: evidence(COMMIT.one, branch),
    });
    merge(5, branch, COMMIT.one);
    const r = await results(a.ben);
    expect(page(r).finished[0]).not.toContain('no check known');
  });
});

describe('names', () => {
  it('an accent, and the name in the address of a sign-in', async () => {
    github();
    const { db } = server.ctx;
    db.prepare('UPDATE users SET name = ?, email = ? WHERE id = ?').run(
      'Zoë Beckmann',
      'zbeck@example.com',
      a.ben.who.id,
    );
    merge(5, 'fix-sums-zoe', COMMIT.one);
    merge(6, 'zbeck-orders', COMMIT.two);
    const r = await results(a.chen);
    expect(JSON.stringify(r.finished)).not.toMatch(/zoe|zbeck/);
  });
});

describe('one commit, two pull requests', () => {
  it('the first was closed, the second one with the same commit was merged: its confirmed run goes along', async () => {
    github();
    const branch = 'mypi/research/orders-1a2b3c';
    await shareRun(a.ben, 'Order list', {
      kind: 'optimize',
      verdict: 'confirmed',
      metric: 'latency (ms)',
      direction: 'minimize',
      baseline: 1240,
      best: 310,
      branch,
      evidence: evidence(COMMIT.one, branch),
    });
    githubSays(server, 'opened', { number: 5, branch, head: COMMIT.one });
    githubSays(server, 'closed', { number: 5, branch, head: COMMIT.one });
    merge(6, branch, COMMIT.one);
    const r = await results(a.ben);
    expect(r.finished[0]!.proof.state).toBe('checked');
  });
});
