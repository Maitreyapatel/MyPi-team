// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { exportTeam, openDb } from '@mypi/platform';
import type { GoalDetail } from '@mypi/protocol';
import { restoreFrom, SCHEMA_COMPAT, SCHEMA_VERSION } from '../../packages/platform/src/db.js';
import { snapshot } from '../../packages/platform/src/lib.js';
import { storedBy } from '../../packages/platform/src/room.js';
import { cloudServer, type Cloud } from '../helpers/cloud.js';
import { board } from '../helpers/goals.js';
import { beforeStep19, STEP_18 } from '../helpers/steps.js';
import { acme, type Acme } from '../helpers/threads.js';
import { tempDir } from '../helpers/tmp.js';

// The data of a team's board (0.36): what an older server's data gets, downloads, copies, and what an account stores.
let dir: { path: string; cleanup: () => Promise<void> };
beforeEach(async () => void (dir = await tempDir()));
afterEach(() => dir.cleanup());
const shape = (db: DatabaseSync) =>
  new Map(
    (
      db
        .prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'")
        .all() as {
        type: string;
        name: string;
        sql: string;
      }[]
    ).map((row) => [`${row.type} ${row.name}`, row.sql]),
  );

it('data of 0.35.8 gets new tables and a column and nothing else: 0.35.8 still runs on it', () => {
  const fixture = fileURLToPath(new URL('../fixtures/server-0.35.8.sqlite', import.meta.url));
  const data = join(dir.path, 'old');
  mkdirSync(data, { recursive: true });
  copyFileSync(fixture, join(data, 'server.sqlite'));
  copyFileSync(fixture, join(dir.path, 'as-it-was.sqlite'));
  const before = new DatabaseSync(join(dir.path, 'as-it-was.sqlite'), { readOnly: true });
  const was = shape(before);
  const records = before.prepare('SELECT * FROM records').all();
  before.close();
  const db = openDb(data);
  try {
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: SCHEMA_VERSION });
    const now = shape(db);
    expect([...now.keys()].filter((name) => !was.has(name)).sort()).toEqual(STEP_18);
    for (const [name, sql] of was) expect(beforeStep19(name, now.get(name)), name).toBe(sql);
    expect(now.get('table users')).toContain(', default_link TEXT)');
    expect(db.prepare('SELECT * FROM records').all()).toEqual(records);
    expect(SCHEMA_COMPAT).toBe(2);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(db.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
  } finally {
    db.close();
  }
});

describe('with a board', () => {
  let server: Cloud;
  let a: Acme;
  let open = true;
  beforeEach(async () => {
    server = await cloudServer(dir.path, { filesFrom: 0 });
    a = await acme(server);
    open = true;
  });
  const stop = async () => {
    if (open) await server.close();
    open = false;
  };
  afterEach(stop);

  it('a download has the goals of the projects that person reads, with what happened', async () => {
    await board(a.chen).add(a.api, 'Say why an import failed', { take: true });
    type Download = { projects: { project: { name: string }; goals: GoalDetail[] }[] };
    const goals = async (path: string, who = a.gus) =>
      (await who.app<Download>('GET', path)).body.projects.flatMap((project) => project.goals);
    expect(await goals('account/export')).toMatchObject([
      { text: 'Say why an import failed', events: [{ what: 'made' }, { what: 'take' }] },
    ]);
    expect(await goals(`teams/${a.slug}/export`, a.ben)).toHaveLength(1);
    expect(await goals('account/export', a.ann)).toEqual([]);
  });

  it('a team that moves to a server of its own takes its board along, and numbers go on', async () => {
    const { id } = (await board(a.chen).add(a.api, 'Say why an import failed', { take: true }))
      .body;
    await a.ben.v1('PUT', `goals/${id}/follow`, { on: true });
    await a.ben.v1('PUT', `projects/${a.api}/files/yes`, { on: true });
    const to = join(dir.path, 'own');
    mkdirSync(to);
    exportTeam(server.ctx.db, a.slug, to);
    const db = openDb(to);
    try {
      const n = (table: string) =>
        Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
      expect(
        ['goals', 'goal_events', 'goal_follows', 'goal_numbers', 'file_yes', 'file_touches'].map(n),
      ).toEqual([1, 2, 1, 1, 0, 0]);
      expect(db.prepare("SELECT value FROM meta WHERE key = 'goal_seq'").get()).toEqual(
        server.ctx.db.prepare("SELECT value FROM meta WHERE key = 'goal_seq'").get(),
      );
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('back to a copy: what was deleted since stays deleted, a yes taken back stays taken back, no name of a file', async () => {
    const [stays, goes] = [
      (await board(a.chen).add(a.api, 'Stays')).body.id,
      (await board(a.chen).add(a.api, 'Goes')).body.id,
    ];
    for (const who of [a.ben, a.chen])
      await who.v1('PUT', `projects/${a.api}/files/yes`, { on: true });
    await a.ben.v1('POST', `projects/${a.api}/files`, {
      files: [{ path: 'src/orders.ts', ago: 0 }],
    });
    const data = join(dir.path, 'server');
    const copy = await snapshot(server.ctx.db, join(dir.path, 'copies'));
    await a.chen.v1('DELETE', `goals/${goes}`);
    await a.ben.v1('PUT', `projects/${a.api}/files/yes`, { on: false });
    await stop();
    restoreFrom(data, copy);
    const db = openDb(data);
    try {
      const all = (sql: string) => db.prepare(sql).all();
      expect(all('SELECT id FROM goals')).toEqual([{ id: stays }]);
      expect(all('SELECT id FROM goal_gone')).toEqual([{ id: goes }]);
      expect(all('SELECT user FROM file_yes')).toEqual([{ user: a.chen.who.id }]);
      expect(all('SELECT * FROM file_touches')).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('goals and names of files count for what an account stores', async () => {
    const before = storedBy(server.ctx.db, a.chen.who.id);
    await board(a.chen).add(a.api, 'Say why an import failed');
    const goal = storedBy(server.ctx.db, a.chen.who.id);
    expect(goal).toBeGreaterThan(before + 200);
    await a.chen.v1('PUT', `projects/${a.api}/files/yes`, { on: true });
    await a.chen.v1('POST', `projects/${a.api}/files`, {
      files: [{ path: 'src/orders.ts', ago: 0 }],
    });
    expect(storedBy(server.ctx.db, a.chen.who.id)).toBe(goal + 200);
  });

  it('who left while an older server ran on this data has nothing on the board any more', async () => {
    const { id } = (await board(a.chen).add(a.api, 'Say why an import failed', { take: true }))
      .body;
    await a.chen.v1('PUT', `projects/${a.api}/files/yes`, { on: true });
    // As 0.35.8 removes someone from a project.
    server.ctx.db
      .prepare('DELETE FROM members WHERE project = ? AND user = ?')
      .run(a.api, a.chen.who.id);
    await stop();
    const again = await cloudServer(dir.path);
    try {
      expect(again.ctx.db.prepare('SELECT id, owner FROM goals').all()).toEqual([
        { id, owner: null },
      ]);
      expect(again.ctx.db.prepare('SELECT * FROM file_yes').all()).toEqual([]);
    } finally {
      await again.close();
    }
  });
});
