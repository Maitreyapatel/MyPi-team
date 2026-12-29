// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// What moves a card by itself (0.36, STEP4 A2 and A3), when it comes late, twice, or from somewhere else: the word of a
// computer, and pull requests. Ben has the goal that Chen wrote.
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { columnOf, type GoalCheck, type GoalsAnswer } from '@mypi/protocol';
import { restoreFrom } from '../../packages/platform/src/db.js';
import { snapshot } from '../../packages/platform/src/lib.js';
import { cloudServer, type Cloud } from '../helpers/cloud.js';
import { board, COMMIT, countRepository, githubSays } from '../helpers/goals.js';
import { acme, type Acme } from '../helpers/threads.js';
import { tempDir } from '../helpers/tmp.js';

const HOUR = 3_600_000;
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let a: Acme;
let id: string;
beforeEach(async () => {
  dir = await tempDir();
  server = await cloudServer(dir.path);
  a = await acme(server);
  id = await taken();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await server.close();
  await dir.cleanup();
});
const taken = async (check?: GoalCheck) => {
  const made = await board(a.chen).add(a.api, 'Imports work', check ? { check } : {});
  await board(a.ben).act(made.body.id, 'take');
  return made.body.id;
};
/** The clock goes on by so much, for all that follows. */
const clock = Date.now.bind(Date);
let ahead = 0;
beforeEach(() => void (ahead = 0));
const later = (ms: number) => {
  ahead += ms;
  vi.spyOn(Date, 'now').mockImplementation(() => clock() + ahead);
};
const now = async (goal = id) => (await board(a.chen).read(goal)).body;
const told = (body: Parameters<ReturnType<typeof board>['told']>[1], goal = id) =>
  board(a.ben).told(goal, body);
const what = async () => (await now()).events.map((event) => event.what);

describe('the word of a computer', () => {
  it('the newest result counts, whenever an older one arrives', async () => {
    later(2 * HOUR);
    await told({ failed: { ago: 0 } });
    later(60_000);
    await told({ passed: { how: 'session', ago: HOUR }, branch: 'old' });
    expect(await now()).toMatchObject({ passed: null, failed: {}, branch: null });
    await told({ passed: { how: 'fresh', ago: 0, of: [3, 3], commit: COMMIT.one }, branch: 'x' });
    later(60_000);
    await told({ failed: { ago: HOUR } });
    expect(await now()).toMatchObject({ passed: { how: 'fresh' }, failed: null, branch: 'x' });
    expect(await what()).toEqual(['made', 'take', 'failed', 'passed']);
  });
  it('one from before the goal was taken, or opened again, says nothing of the work on it', async () => {
    later(HOUR);
    await board(a.ben).act(id, 'free');
    const check = { kind: 'command', command: 'pnpm test everything' } as const;
    await board(a.chen).act(id, 'edit', { check });
    await board(a.ben).act(id, 'take');
    later(60_000);
    expect((await told({ passed: { how: 'session', ago: 50 * 60_000 } })).status).toBe(200);
    expect(columnOf(await now())).toBe('work');
    await board(a.ben).act(id, 'done');
    later(HOUR);
    await board(a.ben).act(id, 'again');
    later(60_000);
    await told({ passed: { how: 'session', ago: HOUR } });
    expect(columnOf(await now())).toBe('work');
  });
  it('a goal that is set aside still hears how its run ended', async () => {
    const run = { uid: `${a.ben.who.id}:t_1` };
    await told({ run: { ...run, attempt: 4, of: 10 } });
    await board(a.ben).act(id, 'aside');
    await told({ run: { ...run, ended: true }, passed: { how: 'fresh', ago: 0, of: [3, 3] } });
    expect(columnOf(await now())).toBeNull();
    await board(a.ben).act(id, 'back');
    expect(await now()).toMatchObject({ run: { ended: true }, passed: { how: 'fresh' } });
  });
  it('the last word of a run whose place another one took changes nothing', async () => {
    await told({ run: { uid: 'u:one', attempt: 1, of: 10 } });
    const two = { uid: 'u:two', attempt: 1, of: 10 };
    await board(a.ben.second()).told(id, { run: two });
    await told({ run: { uid: 'u:one', ended: true }, failed: { ago: 0 }, branch: 'one' });
    expect(await now()).toMatchObject({ run: two, failed: null, branch: null });
  });
  it('a number has to be better than at the start, or reach what was asked for', async () => {
    const check = {
      kind: 'number',
      name: 'tests',
      unit: 's',
      direction: 'lower',
      now: 41,
      noise: 2,
    } as const;
    const open = await taken({ ...check, target: null });
    const says = async (value: number, goal: string) =>
      (await told({ passed: { how: 'fresh', ago: 0, value } }, goal)).status;
    expect(await says(41, open)).toBe(400);
    expect(await says(40.9, open)).toBe(200);
    const under = await taken({ ...check, target: 30 });
    expect(await says(30.1, under)).toBe(400);
    expect(await says(30, under)).toBe(200);
  });
});

describe('pull requests', () => {
  beforeEach(() => countRepository(server, a.team, a.ben.who.id));
  const one = { number: 1, branch: 'x', head: COMMIT.one };
  const passed = { how: 'fresh', ago: 0, commit: COMMIT.one } as const;

  it('one that was over before the goal was taken stays another’s, whatever is said of it now', async () => {
    githubSays(server, 'opened', one);
    const over = Date.now();
    githubSays(server, 'closed', { ...one, merged: true, over });
    later(HOUR);
    const next = await taken();
    await told({ branch: 'x', failed: { ago: 0 } }, next);
    // Its title changes: GitHub tells of it again, with a new time.
    later(HOUR);
    githubSays(server, 'closed', { ...one, merged: true, over });
    expect(await now(next)).toMatchObject({ pull: null, done: null });
  });
  it('merged before the branch was named: the goal is done, and it was checked', async () => {
    githubSays(server, 'opened', one);
    githubSays(server, 'closed', { ...one, merged: true });
    later(1000);
    await told({ branch: 'x', passed, run: { uid: 'u:t', ended: true } });
    expect(await now()).toMatchObject({ done: { how: 'merged' }, passed: { commit: COMMIT.one } });
    expect((await what()).slice(2)).toEqual(['passed', 'opened', 'merged']);
  });
  it('a teammate pushed after the commit that was checked: it is not Checked, also when that check ran later', async () => {
    githubSays(server, 'opened', one);
    await told({ branch: 'x', failed: { ago: 0 } });
    githubSays(server, 'synchronize', { ...one, head: COMMIT.two });
    later(60_000);
    await told({ branch: 'x', passed: { ...passed, how: 'session' } });
    expect(columnOf(await now())).toBe('work');
    await told({ passed: { ...passed, commit: COMMIT.two } });
    expect(columnOf(await now())).toBe('checked');
  });
  it('checked again soon after a new commit: that is a check of its own, with or without its commit', async () => {
    githubSays(server, 'opened', one);
    await told({ branch: 'x', passed });
    githubSays(server, 'synchronize', { ...one, head: COMMIT.two });
    await told({ branch: 'x', passed: { ...passed, commit: COMMIT.two } });
    expect(columnOf(await now())).toBe('checked');
    expect((await what()).filter((word) => word === 'passed')).toHaveLength(2);
    githubSays(server, 'synchronize', { ...one, head: COMMIT.three });
    // In a session, before anything is committed.
    later(30_000);
    await told({ branch: 'x', passed: { how: 'fresh', ago: 0 } });
    expect(columnOf(await now())).toBe('checked');
    expect((await what()).filter((word) => word === 'passed')).toHaveLength(3);
    // The same one said again, with its commit, is no news.
    later(2_000);
    await told({ passed: { ...passed, ago: 2_000, commit: COMMIT.three } });
    expect((await now()).passed).toMatchObject({ commit: COMMIT.three });
    expect((await what()).filter((word) => word === 'passed')).toHaveLength(3);
  });
  it('closed after a commit that nobody checked: it stays at work', async () => {
    githubSays(server, 'opened', one);
    await told({ branch: 'x', passed });
    githubSays(server, 'synchronize', { ...one, head: COMMIT.two });
    githubSays(server, 'closed', { ...one, head: COMMIT.two });
    expect(await now()).toMatchObject({ pull: { state: 'closed' }, done: null });
    expect(columnOf(await now())).toBe('work');
  });
  it('two of one branch: the goal keeps the one it has, and takes the other when that is closed', async () => {
    githubSays(server, 'opened', one);
    await told({ branch: 'x', passed });
    const two = { ...one, number: 2 };
    githubSays(server, 'opened', two);
    for (const head of [COMMIT.two, COMMIT.three])
      for (const pull of [one, two]) githubSays(server, 'synchronize', { ...pull, head });
    expect((await what()).filter((word) => word === 'opened')).toHaveLength(1);
    expect((await now()).pull).toMatchObject({ number: 1, head: COMMIT.three });
    githubSays(server, 'closed', { ...one, head: COMMIT.three });
    expect((await now()).pull).toMatchObject({ number: 2, state: 'open' });
    githubSays(server, 'closed', { ...two, head: COMMIT.three, merged: true });
    expect((await now()).done).toMatchObject({ how: 'merged' });
  });
  it('while it is open, the same command on another branch says nothing, and that one’s merge neither', async () => {
    githubSays(server, 'opened', one);
    await told({ branch: 'x', failed: { ago: 0 } });
    const typo = { number: 2, branch: 'typo', head: COMMIT.two };
    githubSays(server, 'opened', typo);
    await told({ branch: 'typo', passed: { how: 'session', ago: 0, commit: COMMIT.two } });
    githubSays(server, 'closed', { ...typo, merged: true });
    expect(await now()).toMatchObject({
      branch: 'x',
      pull: { number: 1 },
      passed: null,
      done: null,
    });
    // A run that was started for the goal takes it to a branch of its own.
    await told({ run: { uid: 'u:t', ended: true }, branch: 'mypi/x', passed });
    expect(await now()).toMatchObject({ branch: 'mypi/x', pull: null, passed: {} });
  });
  it('Ben said that it is done: the merge that follows shows, and changes nothing else', async () => {
    githubSays(server, 'opened', one);
    await told({ branch: 'x', passed });
    await board(a.ben).act(id, 'done');
    githubSays(server, 'closed', { ...one, merged: true });
    expect(await now()).toMatchObject({ done: { how: 'said' }, pull: { state: 'merged' } });
  });
});

it('back to a copy: every computer hears of what changes then', async () => {
  const copy = await snapshot(server.ctx.db, join(dir.path, 'copies'));
  for (let i = 0; i < 5; i++) {
    const made = await board(a.chen).add(a.api, `Goes ${i}`);
    await a.chen.v1('DELETE', `goals/${made.body.id}`);
  }
  await server.close();
  restoreFrom(join(dir.path, 'server'), copy);
  server = await cloudServer(dir.path);
  const ask = async <T>(who: typeof a.ben, method: string, path: string, body?: object) => {
    const answer = await fetch(`${server.base}/v1/${path}`, {
      method,
      headers: { authorization: `Bearer ${who.token}`, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return (await answer.json()) as T;
  };
  const whole = await ask<GoalsAnswer>(a.gus, 'GET', 'goals?since=0&reads=');
  await ask(a.ben, 'POST', `goals/${id}/act`, { act: 'done' });
  const next = await ask<GoalsAnswer>(
    a.gus,
    'GET',
    `goals?since=${whole.cursor}&reads=${whole.reads}`,
  );
  expect(next.goals.map((goal) => goal.id)).toEqual([id]);
});
it('who is to look has an account that is turned off: an owner of the project looks', async () => {
  const look = await taken({ kind: 'look', who: a.gus.who.id });
  const can = async () => (await a.ben.app<{ can: string[] }>('GET', `goals/${look}`)).body.can;
  expect(await can()).not.toContain('good');
  server.ctx.db.prepare('UPDATE users SET disabled = 1 WHERE id = ?').run(a.gus.who.id);
  expect(await can()).toContain('good');
});
it('a goal that is opened again is nobody’s when its owner left meanwhile', async () => {
  await board(a.ben).act(id, 'offer', { to: a.chen.who.id });
  await board(a.chen).act(id, 'take');
  await board(a.chen).act(id, 'done');
  // As a server from before 0.36 removes somebody, after a step back: it knows of no goals.
  server.ctx.db
    .prepare('DELETE FROM members WHERE project = ? AND user = ?')
    .run(a.api, a.chen.who.id);
  expect((await board(a.ben).act(id, 'again')).body).toMatchObject({ owner: null, taken: null });
});
