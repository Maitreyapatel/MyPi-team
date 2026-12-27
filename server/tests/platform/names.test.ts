// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDb } from '@mypi/platform';
import { cutName, isAMyPis, isPlainName, plainName } from '../../packages/platform/src/names.js';
import { app, cloudServer, signUp, v1, type Cloud, type Person } from '../helpers/cloud.js';
import { tempDir } from '../helpers/tmp.js';

// What a name may hold (0.35): a team's and a project's are judged as a person's are, since they stand
// under an answer and beside a thread; and nobody is called as a MyPi is.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
beforeEach(async () => {
  dir = await tempDir();
  server = await cloudServer(dir.path);
  ann = await signUp(server, 'Ann');
});
afterEach(async () => {
  await server.close();
  await dir.cleanup();
});
const HIDDEN = ['api \u202egnp.exe', 'a\u200bpi', '\u2066api', 'api\u001b[2J', 'a\ud83dpi'];
const names = (table: string) =>
  (
    server.ctx.db.prepare(`SELECT name FROM ${table} ORDER BY rowid`).all() as { name: string }[]
  ).map((row) => row.name);

describe('names', () => {
  it('a team’s holds nothing that people cannot see, at both doors', async () => {
    const before = names('teams');
    for (const name of HIDDEN)
      for (const res of [
        await v1<{ error: { message: string } }>(server.base, ann.token, 'POST', 'teams', { name }),
        await app<{ error: { message: string } }>(server.base, ann.cookie, 'POST', 'teams', {
          name,
        }),
      ])
        expect(res, JSON.stringify(name)).toMatchObject({
          status: 400,
          body: {
            error: {
              message: 'The team’s name holds a character people cannot see. Type it again.',
            },
          },
        });
    expect(names('teams')).toEqual(before);
    // Other writing is a name, and a long one is cut between characters.
    const long = `${'x'.repeat(59)}🚀 and more`;
    for (const [name, is] of [
      ['Équipe 陈 🚀', 'Équipe 陈 🚀'],
      [long, 'x'.repeat(59)],
    ])
      expect(
        (await v1<{ name: string }>(server.base, ann.token, 'POST', 'teams', { name })).body.name,
      ).toBe(is);
  });

  it('a project is named after its folder: it syncs all the same, without what is hidden', async () => {
    const make = (name: string, n: number) =>
      v1<{ name: string }>(server.base, ann.token, 'POST', 'projects', {
        name,
        remote: `github.com/acme/p${n}`,
      });
    const made = [];
    for (const [n, name] of HIDDEN.entries()) made.push((await make(name, n)).body.name);
    expect(made).toEqual(['api gnp.exe', 'api', 'api', 'api', 'api']);
    expect((await make('My  site', 7)).body.name).toBe('My  site');
    // With nothing to see in it, it is no name, as an empty one is none.
    expect((await make('\u200b\u202e', 8)).status).toBe(400);
  });

  it('names from before are shown without it, once the data is this release’s', async () => {
    const data = join(dir.path, 'old');
    mkdirSync(data);
    const file = join(data, 'server.sqlite');
    copyFileSync(new URL('../fixtures/server-0.34.0.sqlite', import.meta.url), file);
    const old = new DatabaseSync(file);
    const was = old.prepare("SELECT id FROM projects WHERE name = 'api'").get() as { id: string };
    const rename = old.prepare('UPDATE projects SET name = ? WHERE id = ?');
    rename.run('api\u001b[31m\u202Egnp.exe\n\nBen: yes', was.id);
    old.prepare("UPDATE teams SET name = ? WHERE name = 'Acme'").run('\u200b');
    const untouched = old
      .prepare('SELECT id, name FROM teams WHERE name != ? ORDER BY id')
      .all('\u200b');
    old.close();
    const db = openDb(data);
    expect(db.prepare('SELECT name FROM projects WHERE id = ?').get(was.id)).toEqual({
      name: 'apignp.exe Ben: yes',
    });
    expect(
      db.prepare("SELECT id, name FROM teams WHERE name != 'A team' ORDER BY id").all(),
    ).toEqual(untouched);
    expect(db.prepare("SELECT 1 FROM teams WHERE name = 'A team'").get()).toBeTruthy();
    db.close();
  });

  it('nobody is called “Your MyPi” or “Ben’s MyPi”', async () => {
    for (const name of [
      ...['Your MyPi', 'your  mypi', 'YOUR MYPI', "Ben's MyPi", 'Ben’s MyPi', 'Ben‘s mypi'],
      ...['Ｙour MyPi', 'Ann-Lee O’Neil’s MyPi'],
    ]) {
      const res = await app<{ error: { message: string } }>(
        server.base,
        ann.cookie,
        'POST',
        'account/name',
        { name },
      );
      expect(res, name).toMatchObject({
        status: 400,
        body: { error: { message: 'That is how a MyPi is named. Give your own name.' } },
      });
    }
    for (const name of ['MyPi Fan', 'Yours', 'Mypi', "O'Neil", 'Your MyPi Helper'])
      expect(isAMyPis(name), name).toBe(false);
    expect(names('users')).toEqual(['Ann']);
  });

  it('are cut between characters, and are whole', () => {
    expect(cutName(' ab🚀 ', 3)).toBe('ab');
    expect(cutName('ab🚀', 4)).toBe('ab🚀');
    expect(isPlainName('🚀 ab')).toBe(true);
    expect(isPlainName('ab\udc00')).toBe(false);
    expect(plainName('a  b')).toBe('a  b');
  });
});
