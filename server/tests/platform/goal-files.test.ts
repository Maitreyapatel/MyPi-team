// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FILE_LIMITS, type BoardView, type FilesAnswer, type InfoResponse } from '@mypi/protocol';
import { forgetOldFiles } from '../../packages/platform/src/goal-files.js';
import { FILE_NAMES } from '../../packages/platform/src/legal.js';
import { cloudServer, type Cloud } from '../helpers/cloud.js';
import { board } from '../helpers/goals.js';
import { acme, type Acme, type Computer, type Refusal } from '../helpers/threads.js';
import { tempDir } from '../helpers/tmp.js';

// The heads-up (0.36, STEP4 A5): names of files that people's agents are about to change. Ben, Chen and Gus are in acme/api.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let a: Acme;
const start = async (options: { filesFrom?: number }) => {
  server = await cloudServer(dir.path, options);
  a = await acme(server);
};
beforeEach(async () => void (dir = await tempDir()));
afterEach(async () => {
  vi.restoreAllMocks();
  await server.close();
  await dir.cleanup();
});
const yes = (who: Computer, on = true, project = a.api) =>
  who.v1<Refusal>('PUT', `projects/${project}/files/yes`, { on });
const names = (who: Computer, paths: string[], more: object = {}) =>
  who.v1<Refusal>('POST', `projects/${a.api}/files`, {
    files: paths.map((path) => ({ path, ago: 0 })),
    ...more,
  });
const read = async (who: Computer) => (await who.v1<FilesAnswer>('GET', 'files')).body;
const seen = async (who: Computer) => (await read(who)).files.map((file) => file.path).sort();
const kept = () =>
  (
    server.ctx.db.prepare('SELECT path FROM file_touches ORDER BY path').all() as { path: string }[]
  ).map((row) => row.path);

describe('MyPi Cloud before the day that its privacy page names', () => {
  it('takes no name and no yes, does not offer it, and says from when on', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse(`${FILE_NAMES.from} UTC`) - 1000);
    await start({});
    const info = async () =>
      ((await a.ben.v1<InfoResponse>('GET', 'info')).body.features ?? []).includes('files');
    expect(await info()).toBe(false);
    for (const answer of [await yes(a.ben), await names(a.ben, ['src/orders.ts'])]) {
      expect(answer.status).toBe(409);
      expect(answer.body.error.message).toBe(
        `Names of files can go here from ${FILE_NAMES.from} on. The privacy page says why.`,
      );
    }
    expect((await a.ben.app<BoardView>('GET', 'board')).body.files).toEqual({
      open: false,
      from: FILE_NAMES.from,
    });
    expect(await read(a.ben)).toEqual({ yes: [], files: [], people: {}, from: FILE_NAMES.from });
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse(`${FILE_NAMES.from} UTC`));
    expect(await info()).toBe(true);
    expect((await yes(a.ben)).status).toBe(200);
    expect(await read(a.ben)).not.toHaveProperty('from');
  });
  it('a team’s own server has no such day', async () => {
    server = await cloudServer(dir.path, { mode: 'team' });
    expect(server.ctx.filesFrom).toBe(0);
  });
});

describe('from then on', () => {
  beforeEach(() => start({ filesFrom: 0 }));

  it('a name goes only from who said yes, and only to who said yes: give and take', async () => {
    expect((await names(a.ben, ['src/orders.ts'])).body.error.message).toBe(
      'You have not said yes to this for the project.',
    );
    await yes(a.ben);
    await names(a.ben, ['src/orders.ts']);
    expect(await seen(a.chen)).toEqual([]);
    expect(await read(a.chen)).toEqual({ yes: [], files: [], people: {} });
    await yes(a.chen);
    expect(await read(a.chen)).toMatchObject({
      yes: [{ project: a.api, others: 1 }],
      files: [{ path: 'src/orders.ts', user: a.ben.who.id, goal: null }],
      people: { [a.ben.who.id]: 'Ben' },
    });
    // Never your own, and nothing to people of other projects.
    expect(await seen(a.ben)).toEqual([]);
    for (const who of [a.ann, a.eve]) {
      expect((await yes(who)).status).toBe(404);
      expect((await names(who, ['src/orders.ts'])).status).toBe(404);
      expect(await seen(who)).toEqual([]);
    }
  });

  it('a yes taken back: the names go at once, and it hears nothing more', async () => {
    await yes(a.ben);
    await yes(a.chen);
    await names(a.ben, ['src/orders.ts']);
    await yes(a.ben, false);
    expect(kept()).toEqual([]);
    expect(await seen(a.chen)).toEqual([]);
    expect((await names(a.ben, ['src/orders.ts'])).status).toBe(409);
  });

  it('the dashboard takes a yes back and never says it: that is for the person at the computer', async () => {
    const web = (who: Computer, on: unknown, project = a.api) =>
      who.app<Refusal>('PUT', `projects/${project}/files/yes`, { on });
    const refused = await web(a.ben, true);
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toBe(
      "Say yes at your computer: `mypi board heads-up on` in the project's folder.",
    );
    expect((await read(a.ben)).yes).toEqual([]);
    await yes(a.ben);
    await yes(a.chen);
    await names(a.ben, ['src/orders.ts']);
    expect(await seen(a.chen)).toEqual(['src/orders.ts']);
    expect((await web(a.ben, false)).status).toBe(200);
    expect(kept()).toEqual([]);
    expect((await read(a.ben)).yes).toEqual([]);
    expect(await seen(a.chen)).toEqual([]);
    expect((await web(a.ben, 'no')).status).toBe(400);
    // Who is not in the project learns nothing of it.
    for (const on of [true, false]) expect((await web(a.ann, on)).status).toBe(404);
  });

  it('no secret, nothing outside the project, and never what is in the file', async () => {
    await yes(a.ben);
    for (const path of ['.env', 'keys/id_rsa', '/etc/passwd', '../other/x.ts'])
      expect((await names(a.ben, ['src/fine.ts', path])).status, path).toBe(400);
    const more = { files: [{ path: 'src/a.ts', ago: 0, text: 'const x = 1' }] };
    expect((await a.ben.v1('POST', `projects/${a.api}/files`, more)).status).toBe(400);
    expect(kept()).toEqual([]);
  });

  it('a name is gone after three days, in what is read at once and in the data within the hour', async () => {
    await yes(a.ben);
    await yes(a.chen);
    await names(a.ben, ['src/orders.ts']);
    await a.ben.v1('POST', `projects/${a.api}/files`, {
      files: [
        { path: 'src/old.ts', ago: FILE_LIMITS.keepMs - 60_000 },
        { path: 'src/older.ts', ago: FILE_LIMITS.keepMs + 1 },
      ],
    });
    expect(await seen(a.chen)).toEqual(['src/old.ts', 'src/orders.ts']);
    const at = Date.now() + 120_000;
    vi.spyOn(Date, 'now').mockReturnValue(at);
    expect(await seen(a.chen)).toEqual(['src/orders.ts']);
    forgetOldFiles(server.ctx.db);
    expect(kept()).toEqual(['src/orders.ts']);
  });

  it('a person has at most a thousand names in a project, the newest ones', async () => {
    await yes(a.ben);
    for (let i = 0; i < 11; i++)
      await a.ben.v1('POST', `projects/${a.api}/files`, {
        files: Array.from({ length: 100 }, (_, j) => ({
          path: `src/${i * 100 + j}.ts`,
          ago: (11 - i) * 60_000,
        })),
      });
    expect(kept()).toHaveLength(FILE_LIMITS.perPerson);
    expect(kept()).not.toContain('src/5.ts');
  });

  it('the board names a file that two people’s agents change, and the goal it is for', async () => {
    const goal = (await board(a.ben).add(a.api, 'Retry failed uploads', { take: true })).body;
    for (const who of [a.ben, a.chen]) await yes(who);
    await names(a.ben, ['src/orders.ts', 'src/ben.ts'], { goal: goal.id });
    await names(a.chen, ['src/orders.ts', 'src/chen.ts']);
    const { headsUp } = (await a.chen.app<BoardView>('GET', 'board')).body;
    expect(headsUp).toHaveLength(1);
    expect(headsUp[0]).toMatchObject({
      path: 'src/orders.ts',
      name: 'Ben',
      goal: 'Retry failed uploads',
    });
    expect((await names(a.ben, ['src/x.ts'], { goal: `g_${'x'.repeat(24)}` })).status).toBe(400);
  });

  it('who leaves the project takes their names and their yes along', async () => {
    await yes(a.chen);
    await names(a.chen, ['src/chen.ts']);
    await a.ben.v1('DELETE', `projects/${a.api}/members/${a.chen.who.id}`);
    expect(kept()).toEqual([]);
    expect(server.ctx.db.prepare('SELECT * FROM file_yes').all()).toEqual([]);
  });

  it('their own download has them, a teammate’s has not', async () => {
    await yes(a.ben);
    await names(a.ben, ['src/orders.ts']);
    const mine = (
      await a.ben.app<{ files: { path: string; project: string }[] }>('GET', 'account/export')
    ).body;
    expect(mine.files).toMatchObject([{ path: 'src/orders.ts', project: 'api' }]);
    expect(JSON.stringify((await a.chen.app('GET', 'account/export')).body)).not.toContain(
      'src/orders.ts',
    );
    expect(JSON.stringify((await a.dara.app('GET', `teams/${a.slug}/export`)).body)).not.toContain(
      'src/orders.ts',
    );
  });
});
