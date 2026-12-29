// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GOAL_LIMITS } from '@mypi/protocol';
import type { TodayFeed, TodayItem } from '../../packages/platform/src/today.js';
import { cloudServer, type Cloud } from '../helpers/cloud.js';
import { board } from '../helpers/goals.js';
import { acme, type Acme, type Computer } from '../helpers/threads.js';
import { tempDir } from '../helpers/tmp.js';

// A team's board on Today (0.36, STEP4), as the server says it: what is offered, what to look at, what is quiet, and what
// is done. Each item's actions are routes of the dashboard, and do what they say. Ben, Chen and Gus are in acme/api.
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
const today = async (who: Computer) =>
  (await who.app<TodayFeed>('GET', 'today?since=0')).body.needs.filter((n) => n.kind === 'goal');
const ids = (items: TodayItem[]) => items.map((item) => item.id);
/** Do what a button of an item does, as the dashboard sends it. */
const press = (who: Computer, item: TodayItem, label: string) => {
  const { route, body } = item.actions.find((action) => action.label === label)!;
  return who.app(route.endsWith('/follow') ? 'PUT' : 'POST', route, body);
};
const written = async (more = {}) =>
  (await board(a.ben).add(a.api, 'Say why an import failed', more)).body.id;

describe('Today and the board', () => {
  it('a goal that Ben offers is Chen’s to take or to pass on, and nobody else reads of it', async () => {
    const id = await written({ offer: a.chen.who.id });
    const [item, ...more] = await today(a.chen);
    expect(more).toEqual([]);
    expect(item).toMatchObject({
      id: `goal:offered:${id}`,
      project: { name: 'api', scope: a.api },
      title: 'Ben offers you a goal: Say why an import failed',
      href: `#/board/${id}`,
    });
    for (const who of [a.ann, a.ben, a.gus, a.dara]) expect(await today(who)).toEqual([]);
    expect((await press(a.chen, item!, 'Not me')).status).toBe(200);
    expect(await today(a.chen)).toEqual([]);
    await board(a.ben).act(id, 'offer', { to: a.chen.who.id });
    expect((await press(a.chen, (await today(a.chen))[0]!, 'Take it')).status).toBe(200);
    expect(await today(a.chen)).toEqual([]);
    expect((await board(a.ben).read(id)).body.owner).toBe(a.chen.who.id);
  });

  it('a goal at work that Ben is to look at; "Not yet" is not asked again until something happens', async () => {
    const id = await written({ check: { kind: 'look' } });
    expect(await today(a.ben)).toEqual([]);
    await board(a.chen).act(id, 'take');
    const [item] = await today(a.ben);
    expect(item!.id).toBe(`goal:look:${id}`);
    expect(await today(a.chen)).toEqual([]);
    expect((await press(a.ben, item!, 'Not yet')).status).toBe(200);
    expect(await today(a.ben)).toEqual([]);
    // Chen's computer says on which branch it goes on, a little later.
    server.ctx.db
      .prepare(
        `UPDATE goals SET failed = json_set(failed, '$.at', json_extract(failed, '$.at') - 60000) WHERE id = ?`,
      )
      .run(id);
    await board(a.chen).told(id, { branch: 'say-why' });
    expect((await press(a.ben, (await today(a.ben))[0]!, 'Looks good')).status).toBe(200);
    expect((await board(a.ben).read(id)).body.passed).toMatchObject({ how: 'look' });
    expect(await today(a.ben)).toEqual([]);
  });

  it('two weeks without a sign of life: its owner is asked, and any of the three answers ends it', async () => {
    for (const [label, is] of [
      ['Done', (goal: { done: unknown }) => !!goal.done],
      ['Give it back', (goal: { owner: unknown }) => goal.owner === null],
      ['Set aside', (goal: { aside: unknown }) => !!goal.aside],
    ] as const) {
      const id = await written({ take: true });
      expect(await today(a.ben)).toEqual([]);
      server.ctx.db
        .prepare('UPDATE goals SET updated = ? WHERE id = ?')
        .run(Date.now() - GOAL_LIMITS.quietMs, id);
      const items = await today(a.ben);
      expect(ids(items)).toEqual([`goal:quiet:${id}`]);
      expect((await press(a.ben, items[0]!, label)).status).toBe(200);
      expect(is((await board(a.ben).read(id)).body as never), label).toBe(true);
      expect(await today(a.ben)).toEqual([]);
    }
  });

  it('a goal that Gus follows is done: he hears it once, until he has seen it', async () => {
    const id = await written({ take: true });
    await a.gus.app('PUT', `goals/${id}/follow`, { on: true });
    expect(await today(a.gus)).toEqual([]);
    await board(a.ben).act(id, 'done');
    const items = await today(a.gus);
    expect(ids(items)).toEqual([`goal:done:${id}`]);
    expect((await press(a.gus, items[0]!, 'Got it')).status).toBe(200);
    expect(await today(a.gus)).toEqual([]);
  });
});
