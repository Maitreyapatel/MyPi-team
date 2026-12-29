// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { columnOf, GOAL_LIMITS, type BoardView, type GoalPage } from '@mypi/protocol';
import { cloudServer, type Cloud } from '../helpers/cloud.js';
import { board, COMMIT, countRepository, githubSays, goalId, TESTS } from '../helpers/goals.js';
import { acme, type Acme, type Refusal } from '../helpers/threads.js';
import { tempDir } from '../helpers/tmp.js';

// A team's board (0.36, STEP4). Ann does UI in acme/web. Ben, Chen and Gus, a guest, are in acme/api, which is Ben's.
// Eve is not in the team at all.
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
/** Do something as if it were so much later. The server runs in this program. */
async function after<T>(ms: number, run: () => Promise<T>): Promise<T> {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + ms);
  try {
    return await run();
  } finally {
    clock.mockRestore();
  }
}
const count = (table: string) =>
  Number((server.ctx.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
/** A goal in acme/api that Chen wrote. */
const written = async (more = {}) =>
  (await board(a.chen).add(a.api, 'Say why an import failed', more)).body;
const code = (answer: { status: number; body: Refusal }) => [
  answer.status,
  answer.body.error?.code ?? null,
];

describe('a goal, from one sentence to done', () => {
  it('is written, taken, tried, checked and done, and its page says what happened', async () => {
    const { id, n, author } = await written({ why: 'People ask us each week' });
    expect([n, author]).toEqual([1, a.chen.who.id]);
    const taken = await board(a.ben).act(id, 'take');
    expect(taken.body).toMatchObject({ owner: a.ben.who.id, why: 'People ask us each week' });
    expect(columnOf(taken.body)).toBe('work');
    const run = { uid: `${a.ben.who.id}:t_1`, attempt: 1, of: 10 };
    await board(a.ben).told(id, { run, branch: 'mypi/imports' });
    await board(a.ben).told(id, { run: { ...run, attempt: 2 } });
    await board(a.ben).told(id, { failed: { ago: 0 } });
    const passed = await board(a.ben).told(id, {
      run: { uid: run.uid, ended: true },
      passed: { how: 'fresh', ago: 0, of: [3, 3], commit: COMMIT.one },
    });
    expect(columnOf(passed.body)).toBe('checked');
    expect(passed.body.failed).toBeNull();
    const done = await board(a.ben).act(id, 'done');
    expect(columnOf(done.body)).toBe('done');
    expect(done.body.done).toMatchObject({ how: 'said', by: a.ben.who.id });
    // Of its run only the id is left: its result stands in the project.
    expect(done.body.run).toEqual({ uid: run.uid, ended: true });
    expect(done.body.events.map((event) => event.what)).toEqual([
      'made',
      'take',
      'run',
      'failed',
      'run-ended',
      'passed',
      'done',
    ]);
    const page = (await a.chen.app<GoalPage>('GET', `goals/${id}`)).body;
    expect(page).toMatchObject({
      column: 'done',
      ownerName: 'Ben',
      can: ['again'],
      place: { name: 'api' },
    });
    expect(page.events.map(({ parts }) => parts[0])).toContainEqual({ text: 'Ben took it' });
  });

  it('sent twice, it is there once; another one with its id is refused', async () => {
    const body = { id: goalId(), text: 'Once', check: TESTS };
    const send = () => a.ben.v1<Refusal>('POST', `projects/${a.api}/goals`, body);
    expect([(await send()).status, (await send()).status, count('goals')]).toEqual([200, 200, 1]);
    expect((await a.chen.v1('POST', `projects/${a.api}/goals`, body)).status).toBe(409);
    await a.ben.v1('DELETE', `goals/${body.id}`);
    expect((await send()).body.error.message).toBe('This goal was deleted.');
  });

  it('two people take it at the same moment: one has it, and the other is told', async () => {
    const { id } = await written();
    const both = await Promise.all([board(a.ben).act(id, 'take'), board(a.gus).act(id, 'take')]);
    expect(both.map((answer) => answer.status).sort()).toEqual([200, 409]);
    const { owner } = (await board(a.chen).read(id)).body;
    expect([a.ben.who.id, a.gus.who.id]).toContain(owner);
    expect(code(both.find((answer) => answer.status === 409)!)).toEqual([409, 'moved-on']);
  });

  it('is handed over: it stays with its owner until the other one takes it', async () => {
    const { id } = await written({ take: true });
    await board(a.chen).told(id, { branch: 'imports', passed: { how: 'session', ago: 0 } });
    const offered = await board(a.chen).act(id, 'offer', { to: a.gus.who.id });
    expect(offered.body).toMatchObject({ owner: a.chen.who.id, offered: a.gus.who.id });
    expect(code(await board(a.ben).act(id, 'take'))).toEqual([409, 'moved-on']);
    expect((await board(a.gus).act(id, 'refuse')).body.offered).toBeNull();
    await board(a.chen).act(id, 'offer', { to: a.gus.who.id });
    // The branch and what passed go along: it is the same work.
    expect((await board(a.gus).act(id, 'take')).body).toMatchObject({
      owner: a.gus.who.id,
      offered: null,
      branch: 'imports',
      passed: { how: 'session' },
    });
    expect(code(await board(a.chen).told(id, { failed: { ago: 0 } }))).toEqual([409, 'moved-on']);
    // Only to somebody who can read it.
    for (const who of [a.ann, a.eve]) {
      const out = await board(a.gus).act(id, 'offer', { to: who.who.id });
      expect(out.body.error.message).toBe('That person is not in this project.');
    }
  });

  it('given back, set aside, brought back, opened again', async () => {
    const { id } = await written({ take: true });
    await board(a.chen).told(id, { branch: 'imports', passed: { how: 'session', ago: 0 } });
    expect((await board(a.chen).act(id, 'free')).body).toMatchObject({
      owner: null,
      branch: null,
      passed: null,
    });
    expect(columnOf((await board(a.chen).act(id, 'aside')).body)).toBeNull();
    expect(code(await board(a.ben).act(id, 'take'))).toEqual([409, 'moved-on']);
    expect(columnOf((await board(a.ben).act(id, 'back')).body)).toBe('take');
    await board(a.gus).act(id, 'take');
    await board(a.gus).act(id, 'done');
    expect(columnOf((await board(a.chen).act(id, 'again')).body)).toBe('work');
  });

  it('someone looks at it: who wrote it, or who is named, and nobody else', async () => {
    const { id } = await written({ check: { kind: 'look' } });
    await board(a.gus).act(id, 'take');
    // Its own computer cannot say that it is good.
    expect((await board(a.gus).told(id, { passed: { how: 'session', ago: 0 } })).status).toBe(400);
    expect(code(await board(a.gus).act(id, 'good'))).toEqual([409, 'moved-on']);
    expect(code(await board(a.ben).act(id, 'good'))).toEqual([409, 'moved-on']);
    expect((await board(a.chen).act(id, 'not-good')).body).toMatchObject({
      passed: null,
      failed: {},
    });
    const good = await board(a.chen).act(id, 'good');
    expect(good.body.passed).toMatchObject({ how: 'look', by: a.chen.who.id });
    expect(columnOf(good.body)).toBe('checked');
    const named = await board(a.chen).add(a.api, 'A calmer page', {
      check: { kind: 'look', who: a.ann.who.id },
    });
    expect(named.body.error.message).toBe('Who looks at it has to be in this project.');
  });

  it('a number is compared here: what is not reached does not pass', async () => {
    const check = {
      kind: 'number',
      name: 'time',
      unit: 's',
      direction: 'lower',
      target: 30,
      now: 41,
      noise: 2,
    } as const;
    const { id } = await written({ check, from: 'mypi', take: true });
    const tell = (value: number) =>
      board(a.chen).told(id, { passed: { how: 'fresh', ago: 0, value } });
    expect((await tell(33)).status).toBe(400);
    expect((await board(a.chen).told(id, { passed: { how: 'fresh', ago: 0 } })).status).toBe(400);
    expect(
      (await board(a.chen).told(id, { failed: { ago: 0, value: 33 } })).body.failed,
    ).toMatchObject({ value: 33 });
    expect((await tell(28)).body.passed).toMatchObject({ value: 28 });
    const any = await written({ check: { ...check, target: null }, take: true });
    expect(
      (await board(a.chen).told(any.id, { passed: { how: 'fresh', ago: 0, value: 42 } })).status,
    ).toBe(400);
    expect(
      (await board(a.chen).told(any.id, { passed: { how: 'fresh', ago: 0, value: 40 } })).status,
    ).toBe(200);
  });

  it('is changed only while nobody has it, by whoever wrote it', async () => {
    const { id } = await written();
    expect(code(await board(a.ben).act(id, 'edit', { text: 'Mine now' }))).toEqual([
      409,
      'moved-on',
    ]);
    const next = await board(a.chen).act(id, 'edit', { text: 'Say in words why', why: null });
    expect(next.body).toMatchObject({ text: 'Say in words why', check: TESTS });
    await board(a.gus).act(id, 'take');
    expect(code(await board(a.chen).act(id, 'edit', { text: 'Too late' }))).toEqual([
      409,
      'moved-on',
    ]);
  });
});

describe('who sees it', () => {
  it('the people of its project, and nobody learns that there is one', async () => {
    const { id } = await written();
    for (const who of [a.ben, a.chen, a.gus])
      expect((await board(who).since()).goals.map((g) => g.id)).toEqual([id]);
    for (const who of [a.ann, a.eve, a.dara]) {
      expect((await board(who).since()).goals).toEqual([]);
      for (const answer of [
        await board(who).read(id),
        await board(who).act(id, 'take'),
        await board(who).told(id, { failed: { ago: 0 } }),
        await who.v1<Refusal>('DELETE', `goals/${id}`),
        await who.v1<Refusal>('PUT', `goals/${id}/follow`, { on: true }),
        await who.app<Refusal>('GET', `goals/${id}`),
        await board(who).read(goalId()),
      ]) {
        expect(answer.status).toBe(404);
        expect((answer.body as Refusal).error.message).toBe(
          'No such goal, or it is in a project you are not in.',
        );
      }
    }
  });

  it('only a team’s project has a board: no private one, and no handbook', async () => {
    const mine = (
      await a.ben.v1<{ id: string }>('POST', 'projects', {
        name: 'diary',
        remote: 'github.com/ben/diary',
      })
    ).body.id;
    const refused = await board(a.ben).add(mine, 'Mine alone');
    expect([refused.status, refused.body.error.message]).toEqual([
      409,
      'Only a project of a team has a board. Share it with your team first.',
    ]);
    const { places } = (await a.ben.app<BoardView>('GET', 'board')).body;
    expect(places.map((place) => place.name)).toEqual(['api']);
    expect(places[0]!.people.map((person) => person.name)).toEqual(['Ben', 'Chen', 'Gus']);
  });

  it('a page never says that a check passed', async () => {
    const { id } = await written({ take: true });
    expect(
      (await a.chen.app('PUT', `goals/${id}/told`, { passed: { how: 'fresh', ago: 0 } })).status,
    ).toBe(404);
  });

  it('the board: what is done for two weeks goes from it, what is set aside too; the list of all has them', async () => {
    const [old, aside, live] = [await written({ take: true }), await written(), await written()];
    await board(a.chen).act(old.id, 'done');
    await board(a.chen).act(aside.id, 'aside');
    const cards = async (query = '') =>
      (await a.gus.app<BoardView>('GET', `board${query}`)).body.cards.map((card) => card.id).sort();
    expect(await cards()).toEqual([old.id, live.id].sort());
    server.ctx.db
      .prepare("UPDATE goals SET done = json_set(done, '$.at', ?) WHERE id = ?")
      .run(Date.now() - GOAL_LIMITS.doneMs - 1000, old.id);
    expect(await cards()).toEqual([live.id]);
    expect(await cards('?all=1')).toEqual([old.id, aside.id, live.id].sort());
  });
});

describe('each computer hears of it', () => {
  it('by a cursor: each change once, and what was deleted', async () => {
    const one = await written();
    const first = await board(a.gus).since();
    expect(first.places).toEqual([
      {
        id: a.api,
        name: 'api',
        leads: false,
        people: [a.ben, a.chen, a.gus].map((who) => who.who.id),
      },
    ]);
    expect(first.people[a.chen.who.id]).toBe('Chen');
    // Who knows them already does not get them again.
    expect(await board(a.gus).since(first.cursor, first.reads)).not.toHaveProperty('places');
    expect((await board(a.gus).since(first.cursor)).goals).toEqual([]);
    const two = await written();
    await board(a.ben).act(one.id, 'take');
    const next = await board(a.gus).since(first.cursor);
    expect(next.goals.map((goal) => goal.id)).toEqual([two.id, one.id]);
    await a.chen.v1('DELETE', `goals/${two.id}`);
    expect(await board(a.gus).since(next.cursor)).toMatchObject({
      goals: [],
      gone: [two.id],
      more: false,
    });
  });

  it('who reads another project now hears that by `reads`, and asks from the beginning', async () => {
    await written();
    const before = await board(a.ann).since();
    server.ctx.db
      .prepare("INSERT INTO members(project, user, role, joined) VALUES (?, ?, 'member', 1)")
      .run(a.api, a.ann.who.id);
    const after = await board(a.ann).since(before.cursor);
    expect(after.reads).not.toBe(before.reads);
    expect(after.places!.map((place) => place.name).sort()).toEqual(['api', 'web']);
    expect((await board(a.gus).since()).reads).toBe((await board(a.gus).since(99)).reads);
  });

  it('at once, by an event with the ids and nothing else', async () => {
    const [near, far] = [await a.gus.events(), await a.ann.events()];
    const { id } = await written();
    expect((await near.next('goal')).data).toEqual({ project: a.api, id });
    await board(a.ben).act(id, 'take');
    await vi.waitFor(() =>
      expect(near.frames.filter(({ event }) => event === 'goal')).toHaveLength(2),
    );
    expect(far.frames.filter(({ event }) => event === 'goal')).toEqual([]);
    await near.close();
    await far.close();
  });

  it('who follows one hears when it is done, until they say "Got it"', async () => {
    const { id } = await written({ take: true });
    await a.ben.v1('PUT', `goals/${id}/follow`, { on: true });
    expect((await board(a.ben).read(id)).body.follows).toBe(true);
    // It is nobody else's to know.
    expect((await board(a.chen).read(id)).body.follows).toBe(false);
    expect((await board(a.ben).since()).news).toEqual([]);
    await board(a.chen).act(id, 'done');
    expect((await board(a.ben).since()).news).toEqual([id]);
    expect((await board(a.chen).since()).news).toEqual([]);
    await a.ben.v1('PUT', `goals/${id}/follow`, { on: false });
    expect((await board(a.ben).since()).news).toEqual([]);
  });
});

describe('pull requests move it', () => {
  const PULL = { number: 214, branch: 'imports', head: COMMIT.one };
  let id: string;
  beforeEach(async () => {
    countRepository(server, a.team, a.ben.who.id);
    id = (await written({ take: true })).id;
  });
  const now = async () => {
    const { body } = await board(a.gus).read(id);
    return [columnOf(body), body.pull && `#${body.pull.number} ${body.pull.state}`];
  };
  it('opened, changed since the check, checked again, merged', async () => {
    await board(a.chen).told(id, { branch: 'imports' });
    expect(await now()).toEqual(['work', null]);
    githubSays(server, 'opened', PULL);
    expect(await now()).toEqual(['work', '#214 open']);
    await board(a.chen).told(id, { passed: { how: 'session', ago: 0, commit: COMMIT.one } });
    expect(await now()).toEqual(['checked', '#214 open']);
    githubSays(server, 'synchronize', { ...PULL, head: COMMIT.two });
    expect(await now()).toEqual(['work', '#214 open']);
    // The computer says which commit holds what passed: this one does.
    await board(a.chen).told(id, { passed: { how: 'session', ago: 0, commit: COMMIT.two } });
    expect(await now()).toEqual(['checked', '#214 open']);
    githubSays(server, 'closed', { ...PULL, head: COMMIT.two, merged: true });
    expect(await now()).toEqual(['done', '#214 merged']);
    const { events } = (await board(a.gus).read(id)).body;
    expect(events.map((event) => event.what)).toEqual([
      'made',
      'take',
      'opened',
      'passed',
      'commit',
      'passed',
      'merged',
    ]);
  });
  it('named after it was opened: it is found', async () => {
    githubSays(server, 'opened', PULL);
    await board(a.chen).told(id, { branch: 'imports' });
    expect(await now()).toEqual(['work', '#214 open']);
    githubSays(server, 'closed', PULL);
    expect(await now()).toEqual(['work', '#214 closed']);
    githubSays(server, 'reopened', PULL);
    expect(await now()).toEqual(['work', '#214 open']);
  });
  it('one from a fork, of another branch, of another repository or from before moves nothing', async () => {
    await board(a.chen).told(id, { branch: 'imports' });
    githubSays(server, 'opened', { ...PULL, fork: true });
    githubSays(server, 'closed', { ...PULL, number: 215, branch: 'other', merged: true });
    githubSays(server, 'closed', { ...PULL, number: 216, merged: true }, 'github.com/acme/web');
    expect(await now()).toEqual(['work', null]);
    githubSays(server, 'closed', { ...PULL, number: 210, branch: 'again', merged: true });
    const next = await after(5000, () => written({ take: true }));
    await after(6000, () => board(a.chen).told(next.id, { branch: 'again' }));
    expect((await board(a.chen).read(next.id)).body.pull).toBeNull();
  });
  it('who looked at it says which commit they saw', async () => {
    const look = await board(a.chen).add(a.api, 'A calmer page', { check: { kind: 'look' } });
    await board(a.gus).act(look.body.id, 'take');
    await board(a.gus).told(look.body.id, { branch: 'calm' });
    githubSays(server, 'opened', { number: 220, branch: 'calm', head: COMMIT.one });
    githubSays(server, 'synchronize', { number: 220, branch: 'calm', head: COMMIT.two });
    const stale = await board(a.chen).act(look.body.id, 'good', { saw: COMMIT.one });
    expect(stale.body.error.message).toBe('A new commit came since you looked. Look at it again.');
    expect(
      columnOf((await board(a.chen).act(look.body.id, 'good', { saw: COMMIT.two })).body),
    ).toBe('checked');
  });
});

describe('when someone leaves', () => {
  it('a project: what they had is free, what they were offered is not theirs, what they wrote stays', async () => {
    const had = await written({ take: true });
    const wrote = await written();
    const offered = await board(a.ben).add(a.api, 'For Chen', { offer: a.chen.who.id });
    const over = await written({ take: true });
    await board(a.chen).act(over.id, 'done');
    await a.ben.v1('PUT', `goals/${had.id}/follow`, { on: true });
    await a.chen.v1('PUT', `goals/${wrote.id}/follow`, { on: true });
    const out = await a.ben.v1('DELETE', `projects/${a.api}/members/${a.chen.who.id}`);
    expect(out.status).toBe(200);
    const goals = Object.fromEntries(
      (await board(a.ben).since()).goals.map((goal) => [goal.id, goal]),
    );
    expect(goals[had.id]).toMatchObject({ owner: null, author: a.chen.who.id });
    expect((await board(a.ben).read(had.id)).body.events.at(-1)).toMatchObject({ what: 'left' });
    expect(goals[wrote.id]).toMatchObject({ owner: null });
    expect(goals[offered.body.id]!.offered).toBeNull();
    expect(columnOf(goals[over.id]!)).toBe('done');
    expect((await board(a.chen).since()).goals).toEqual([]);
    expect(count('goal_follows')).toBe(1);
  });
  it('with their notes: what they wrote and nobody else has goes too', async () => {
    const [free, taken] = [await written(), await written()];
    await board(a.gus).act(taken.id, 'take');
    await a.ben.v1('DELETE', `projects/${a.api}/members/${a.chen.who.id}`, { notes: 'delete' });
    const { goals, gone } = await board(a.gus).since();
    expect([goals.map((goal) => goal.id), gone]).toEqual([[taken.id], [free.id]]);
  });
  it('the team, or MyPi: their name goes, and the board goes on', async () => {
    const { id } = await written({ take: true });
    await a.chen.app('POST', 'account/delete', {
      confirm: a.chen.who.email,
      password: 'correct horse battery',
    });
    const { goals, people } = await board(a.gus).since();
    expect(goals[0]).toMatchObject({ id, owner: null, author: a.chen.who.id });
    expect(people[a.chen.who.id]).toBe('Former member');
  });
  it('a number counts in its project alone: it tells nobody of goals they cannot see', async () => {
    const numbers = async (who: typeof a.ann, project: string) =>
      (await board(who).add(project, 'One more')).body.n;
    expect(await numbers(a.ann, a.web)).toBe(1);
    for (const n of [1, 2, 3]) expect(await numbers(a.ben, a.api)).toBe(n);
    const { id, n } = (await board(a.ann).add(a.web, 'And one')).body;
    expect(n).toBe(2);
    // A number is not given twice, also when its goal is gone.
    await a.ann.v1('DELETE', `goals/${id}`);
    expect(await numbers(a.ann, a.web)).toBe(3);
  });
  it('an owner deletes any goal; others only one that they wrote and nobody has', async () => {
    const { id } = await written();
    expect((await a.gus.v1('DELETE', `goals/${id}`)).status).toBe(403);
    await board(a.gus).act(id, 'take');
    expect((await a.chen.v1('DELETE', `goals/${id}`)).status).toBe(403);
    expect((await a.ben.v1('DELETE', `goals/${id}`)).status).toBe(200);
    expect([count('goals'), count('goal_events')]).toEqual([0, 0]);
  });
  it('a project or a team is deleted: nothing of its board is left', async () => {
    const { id } = await written({ take: true });
    await a.ben.v1('PUT', `goals/${id}/follow`, { on: true });
    await a.dara.app('DELETE', `teams/${a.slug}`);
    for (const table of [
      'goals',
      'goal_events',
      'goal_follows',
      'goal_gone',
      'goal_numbers',
      'file_yes',
      'file_touches',
    ])
      expect(count(table), table).toBe(0);
  });
});

describe('limits', () => {
  it('no more goals than a person writes', async () => {
    const add = server.ctx.db.prepare(
      `INSERT INTO goals(id, project, n, text, check_, origin, author, created, updated, seq)
       VALUES (?, ?, ?, 'x', '{"kind":"look"}', 'person', ?, ?, 1, 1)`,
    );
    for (let i = 0; i < GOAL_LIMITS.perHour; i++)
      add.run(goalId(), a.api, 100 + i, a.chen.who.id, Date.now());
    expect((await board(a.chen).add(a.api, 'One more')).status).toBe(429);
    expect((await board(a.gus).add(a.api, 'Another person')).status).toBe(200);
  });
  it('a hundred lines of what happened, the newest ones', async () => {
    const { id } = await written({
      take: true,
      check: {
        kind: 'number',
        name: 'size',
        unit: 'KB',
        direction: 'lower',
        target: 1,
        now: 999,
        noise: null,
      },
    });
    for (let value = 200; value > 90; value--)
      await board(a.chen).told(id, { failed: { ago: 0, value } });
    const { events } = (await board(a.chen).read(id)).body;
    expect([events.length, events.at(-1)!.value]).toEqual([GOAL_LIMITS.events, 91]);
  });
});
