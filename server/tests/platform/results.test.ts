// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PushResult } from '@mypi/protocol';
import { teamResults, type TeamResults } from '../../packages/platform/src/results.js';
import { cloudServer, op, type Cloud } from '../helpers/cloud.js';
import { board, COMMIT, countRepository, githubSays } from '../helpers/goals.js';
import { acme, type Acme, type Computer, type Refusal } from '../helpers/threads.js';
import { tempDir } from '../helpers/tmp.js';

// A team's Results page (0.37), from what a real server keeps. Ann does UI in acme/web, Ben backend in acme/api with Chen and
// Gus, a guest who is not in the team. Dara owns the team and is in no project. Eve is not here at all.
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
const results = (who: Computer, query = '', team = a.team) =>
  who.app<TeamResults & Refusal>('GET', `teams/${team}/results${query}`);
const github = () => countRepository(server, a.team, a.dara.who.id);
/** A goal of Ben's whose check passed on a commit of a branch. */
async function checked(text: string, branch: string, commit: string = COMMIT.one, who = a.ben) {
  const { id } = (await board(who).add(a.api, text, { take: true })).body;
  await board(who).told(id, { branch, passed: { how: 'fresh', ago: 0, commit, of: [3, 3] } });
  return id;
}
const runOf = (who: Computer, name: string) => `${who.who.id}:${name.replace(/ /g, '-')}`;
async function shareRun(who: Computer, project: string, name: string, data: object) {
  const pushed = await who.v1<{ results: PushResult[] }>('POST', 'push', {
    ops: [
      op(project, {
        kind: 'run',
        uid: runOf(who, name),
        patch: { name, state: 'done', finished: Date.now(), ...data },
      }),
    ],
  });
  expect(pushed.body.results[0]).toMatchObject({ ok: true });
}

it('a goal with a passed check and a merged pull request is one checked line, and it waited until then', async () => {
  github();
  const id = await checked('Say why an import failed', 'ben/imports');
  githubSays(server, 'opened', { number: 5, branch: 'ben/imports', head: COMMIT.one });
  const before = await results(a.chen);
  expect(before.status).toBe(200);
  expect(before.body.waiting).toMatchObject([{ goal: id, next: 'review' }]);
  expect(before.body.sums.finished).toBe(0);
  githubSays(server, 'closed', {
    number: 5,
    branch: 'ben/imports',
    head: COMMIT.one,
    merged: true,
  });
  // One that nobody checked, and one that is taken back.
  githubSays(server, 'opened', { number: 6, branch: 'chen/fix-sums', head: COMMIT.two });
  githubSays(server, 'closed', {
    number: 6,
    branch: 'chen/fix-sums',
    head: COMMIT.two,
    merged: true,
  });
  githubSays(server, 'opened', { number: 7, branch: 'revert-6-chen/fix-sums', head: COMMIT.three });
  const seven = { number: 7, branch: 'revert-6-chen/fix-sums', head: COMMIT.three };
  githubSays(server, 'closed', { ...seven, merged: true });
  const { body } = await results(a.chen);
  expect(body.waiting).toEqual([]);
  expect(body.sums).toEqual({ finished: 2, checked: 1, partly: 0, none: 1, back: 1 });
  expect(body.projects).toEqual([{ project: a.api, sums: body.sums }]);
  const byNumber = [...body.finished].sort((x, y) => x.pull!.number - y.pull!.number);
  expect(byNumber).toMatchObject([
    {
      title: 'Say why an import failed',
      goal: id,
      branch: null,
      pull: { number: 5, url: 'https://github.com/acme/api/pull/5' },
      proof: { state: 'checked', by: 'fresh', command: 'pnpm test imports', of: [3, 3] },
      back: null,
    },
    // Chen's name is not on it.
    {
      title: null,
      goal: null,
      branch: 'fix-sums',
      pull: { number: 6 },
      proof: { state: 'none' },
      back: 7,
    },
  ]);
  expect(body.review).toMatchObject({ opened: 3, approved: 0, all: { hours: null, count: 0 } });
});

it('names nobody: only these fields, and no name, id or address of a person anywhere', async () => {
  github();
  await checked('Say why an import failed', 'ben/imports');
  githubSays(server, 'opened', { number: 5, branch: 'ben/imports', head: COMMIT.one });
  githubSays(server, 'closed', {
    number: 5,
    branch: 'ben/imports',
    head: COMMIT.one,
    merged: true,
  });
  githubSays(server, 'opened', { number: 6, branch: 'gus-tests', head: COMMIT.two });
  githubSays(server, 'closed', { number: 6, branch: 'gus-tests', head: COMMIT.two, merged: true });
  const { id } = (
    await board(a.chen).add(a.api, 'A calmer page', {
      take: true,
      check: { kind: 'look', who: a.ben.who.id },
    })
  ).body;
  await board(a.ben).act(id, 'good');
  await checked('Retry uploads', 'chen/retry', COMMIT.three, a.chen);
  await shareRun(a.ben, a.api, 'lazy fonts', {
    kind: 'optimize',
    verdict: 'worse',
    experiments: 4,
    kept: [],
  });
  await a.share('n_rule', 'Money is counted in cents', a.api, { type: 'convention' });
  const { body } = await results(a.chen);
  expect(body.finished).toHaveLength(2);
  expect(body.waiting).toHaveLength(2);
  expect(body.without).toHaveLength(1);
  expect(body.rules.newest).toHaveLength(1);
  // A run's record is filed under its person's id (`<person>:<run>`), which its own page needs. Nothing else has one.
  const text = JSON.stringify({ ...body, without: body.without.map(({ title }) => title) });
  for (const who of [a.ann, a.ben, a.chen, a.dara, a.gus])
    for (const word of [who.who.name, who.who.id, who.who.email])
      expect(text.toLowerCase(), word).not.toMatch(new RegExp(`\\b${word.toLowerCase()}\\b`));
  const keys = (value: object) => Object.keys(value).sort();
  expect(keys(body)).toEqual(
    'before began better earlier finished github lines looked period places project projects review rules sums tries unseen waiting weeks without'.split(
      ' ',
    ),
  );
  const work = 'at attempts branch goal project pull run title value'.split(' ');
  expect(keys(body.finished[0]!)).toEqual(
    [...work, 'approved', 'back', 'proof', 'reopened'].sort(),
  );
  expect(keys(body.waiting[0]!)).toEqual([...work, 'next'].sort());
  expect(keys(body.without[0]!)).toEqual(['at', 'project', 'run', 'title']);
  expect(keys(body.rules.newest[0]!)).toEqual(['project', 'text', 'uid']);
});

describe('who sees what', () => {
  it('each person the projects they are in, and nothing of the others', async () => {
    const { id } = (await board(a.ann).add(a.web, 'A smaller first page', { take: true })).body;
    await board(a.ann).act(id, 'done');
    await checked('Say why an import failed', 'imports');
    await shareRun(a.ben, a.api, 'a second cache', {
      kind: 'optimize',
      verdict: 'worse',
      experiments: 4,
      kept: [],
    });
    await a.share('n_rule', 'Money is counted in cents', a.api, { type: 'convention' });
    const anns = await results(a.ann);
    expect(anns.body.places).toEqual([{ id: a.web, name: 'web' }]);
    expect(anns.body.finished).toMatchObject([{ title: 'A smaller first page' }]);
    expect(anns.body.rules).toEqual({ made: 0, again: 0, newest: [] });
    for (const word of ['import', 'cache', 'cents', 'api', a.api])
      expect(anns.text, word).not.toContain(word);
    const bens = await results(a.ben);
    expect(bens.body.finished).toEqual([]);
    expect(bens.body.waiting).toHaveLength(1);
    expect(bens.body.without).toMatchObject([{ title: 'a second cache' }]);
    expect(bens.body.rules).toMatchObject({
      made: 1,
      newest: [{ text: 'Money is counted in cents' }],
    });
    // The owner of the team is in none of its projects: an empty page, and no hint of what there is.
    const daras = await results(a.dara);
    expect(daras.status).toBe(200);
    expect(daras.body.places).toEqual([]);
    expect(daras.body.sums.finished).toBe(0);
    expect(daras.body.waiting).toEqual([]);
  });
  it('nobody from outside, no guest, and no other project by its id', async () => {
    for (const who of [a.eve, a.gus]) expect((await results(who)).status).toBe(404);
    const other = await results(a.ann, `?project=${a.api}`);
    expect(other.status).toBe(404);
    expect(other.body.error.message).toBe('No such project in this team, or you are not a member.');
    expect((await results(a.ann, '?project=p_none')).body.error.message).toBe(
      other.body.error.message,
    );
  });
  it('not of a private workspace, and not a period it does not know', async () => {
    const own = server.ctx.db
      .prepare(
        'SELECT t.id FROM teams t JOIN team_members m ON m.team = t.id WHERE m.user = ? AND t.personal = 1',
      )
      .get(a.ben.who.id) as { id: string };
    expect((await results(a.ben, '', own.id)).status).toBe(404);
    for (const weeks of ['0', '2', 'all', '-1'])
      expect((await results(a.ben, `?weeks=${weeks}`)).status).toBe(400);
    expect((await results(a.ben, '?weeks=12')).body.period.weeks).toBe(12);
  });
  it('who left sees nothing, and what they did stays without a name', async () => {
    github();
    await checked('Say why an import failed', 'imports');
    githubSays(server, 'opened', { number: 5, branch: 'imports', head: COMMIT.one });
    githubSays(server, 'closed', { number: 5, branch: 'imports', head: COMMIT.one, merged: true });
    expect((await a.ben.app('DELETE', `teams/${a.team}/members/me`)).status).toBe(200);
    expect((await results(a.ben)).status).toBe(404);
    expect((await results(a.chen)).body.sums).toMatchObject({ finished: 1, checked: 1 });
  });
});

it('what is deleted is gone from here: a goal, a run, a project', async () => {
  const id = await checked('Say why an import failed', 'imports');
  await board(a.ben).act(id, 'done');
  await shareRun(a.ben, a.api, 'a second cache', {
    kind: 'optimize',
    verdict: 'worse',
    experiments: 4,
    kept: [],
  });
  expect((await results(a.ben)).body).toMatchObject({ sums: { finished: 1 }, without: [{}] });
  await a.ben.v1('DELETE', `goals/${id}`);
  await a.ben.v1('POST', 'push', {
    ops: [op(a.api, { kind: 'run', uid: runOf(a.ben, 'a second cache'), deleted: true })],
  });
  const { body } = await results(a.ben);
  expect(body.sums.finished).toBe(0);
  expect(body.without).toEqual([]);
});

it('without GitHub it says so, and counts goals; pull requests from before it counted are not held against anyone', async () => {
  const id = await checked('Say why an import failed', 'imports');
  await board(a.ben).act(id, 'done');
  expect((await results(a.ben)).body).toMatchObject({
    github: false,
    unseen: [a.api],
    began: [],
    sums: { finished: 1, checked: 1 },
    review: { opened: 0, before: null },
  });
  github();
  const { db } = server.ctx;
  const at = Date.now();
  db.prepare(
    'INSERT INTO github_starts(repo_id, repo, started, finished, pulls) VALUES (?, ?, ?, ?, 6)',
  ).run('880011', 'github.com/acme/api', at - DAY, at - DAY);
  // Six from before: opened, and approved two hours later.
  const old = db.prepare(
    `INSERT INTO github_pulls(repo_id, repo, number, opened, ready, approved, merged, closed, head, branch, updated, "before")
     VALUES ('880011', 'github.com/acme/api', ?1, ?2, ?2, ?2 + 7200000, ?2 + 9000000, ?2 + 9000000, ?3, 'old', ?2, 1)`,
  );
  for (let n = 1; n <= 6; n++) old.run(n, at - (n + 2) * DAY, COMMIT.two);
  const { body } = await results(a.ben);
  expect(body).toMatchObject({
    github: true,
    unseen: [],
    began: [{ project: a.api, at: at - DAY }],
    sums: { finished: 1 },
    review: { opened: 0, before: { hours: 2, count: 6 } },
  });
});

it('the last week that is over does not change with the day it is read, and a project can be read alone', async () => {
  const { db } = server.ctx;
  const id = await checked('Say why an import failed', 'imports');
  await board(a.ben).act(id, 'done');
  const monday = Date.UTC(2026, 10, 9);
  db.prepare('UPDATE goals SET done = ?, updated = ?, created = ?').run(
    JSON.stringify({ at: monday - 2 * DAY, how: 'said', by: a.ben.who.id }),
    monday - 2 * DAY,
    monday - 30 * DAY,
  );
  const on = (at: number) => teamResults(server.ctx, a.team, a.ben.who.id, { weeks: 1 }, at);
  const first = on(monday + 1);
  expect(first).toMatchObject({
    period: { from: monday - 7 * DAY, to: monday },
    sums: { finished: 1 },
    before: { finished: 0, checked: 0 },
  });
  expect(on(monday + 7 * DAY - 1)).toEqual(first);
  expect(on(monday + 7 * DAY).sums.finished).toBe(0);
  expect((await results(a.ben, `?project=${a.api}`)).body.project).toBe(a.api);
});

it('a run’s result says what got better, what was tried, and what did not help', async () => {
  github();
  const branch = 'mypi/research/orders';
  const covers = { commit: COMMIT.one, files: [], total: 0 };
  const evidence = {
    v: 1,
    source: 'run',
    ref: 'orders',
    goal: 'Faster orders',
    repo: 'github.com/acme/api',
    branch,
    base: null,
    covers,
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
  };
  await shareRun(a.ben, a.api, 'Order list', {
    kind: 'optimize',
    verdict: 'confirmed',
    metric: 'latency (ms)',
    direction: 'minimize',
    baseline: 1240,
    best: 310,
    branch,
    evidence,
    kept: ['One query'],
  });
  await shareRun(a.ben, a.api, 'Where time goes', {
    kind: 'explore',
    verdict: null,
    experiments: 0,
  });
  // A run without a goal: nobody could say that it is in use, so it waits for nothing.
  expect((await results(a.chen)).body.waiting).toEqual([]);
  githubSays(server, 'opened', { number: 8, branch, head: COMMIT.one });
  githubSays(server, 'closed', { number: 8, branch, head: COMMIT.one, merged: true });
  const { body } = await results(a.chen);
  expect(body.better).toMatchObject([
    {
      title: 'Order list',
      value: { name: 'latency (ms)', from: 1240, to: 310 },
      attempts: 14,
      proof: { state: 'checked', by: 'fresh' },
    },
  ]);
  expect(body.waiting).toEqual([]);
  expect(body.looked).toMatchObject([{ title: 'Where time goes' }]);
  expect(body.tries).toEqual({ measured: 14, kept: 3 });
});
