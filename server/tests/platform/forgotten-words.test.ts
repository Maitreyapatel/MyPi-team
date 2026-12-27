// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDb } from '@mypi/platform';
import { sweepGithub } from '../../packages/platform/src/github-sweep.js';
import { cloudServer, note, op, signUp, v1, type Cloud, type Person } from '../helpers/cloud.js';
import { tempDir } from '../helpers/tmp.js';

// "What you delete is gone from this server at once", the privacy page says. Someone who read a copy with a plain
// text tool found the words of a deleted note in the search index, where every later copy takes them along (0.35.4).
const WORD = 'zebrafinch';
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
let project: string;
/** How often the word is in a file, as bytes. */
const inFile = (file: string) =>
  existsSync(file) ? readFileSync(file).toString('latin1').split(WORD).length - 1 : 0;
const inData = () => {
  const file = join(dir.path, 'server', 'server.sqlite');
  return inFile(file) + inFile(`${file}-wal`);
};
/** What the server does once an hour. */
const hour = () => sweepGithub(server.ctx)();
const push = async (uid: string, more: Record<string, unknown>) =>
  expect(
    (
      await v1(server.base, ann.token, 'POST', 'push', {
        ops: [op(project, { kind: 'note', uid, ...more })],
      })
    ).status,
  ).toBe(200);
beforeEach(async () => {
  dir = await tempDir();
  server = await cloudServer(dir.path);
  ann = await signUp(server, 'Ann');
  project = (
    await v1<{ id: string }>(server.base, ann.token, 'POST', 'projects', {
      name: 'api',
      remote: 'github.com/ann/api',
    })
  ).body.id;
});
afterEach(async () => {
  vi.restoreAllMocks();
  await server.close().catch(() => {});
  await dir.cleanup();
});

describe('a deleted note', () => {
  it('leaves no word behind, in the data or in a copy made after it', async () => {
    await push('n1', { patch: note(`The ${WORD} sings on port 4310`) });
    for (let i = 2; i < 60; i++) await push(`n${i}`, { patch: note(`Port ${4310 + i} is taken`) });
    expect(inData()).toBeGreaterThan(0);
    await push('n1', { deleted: true, base: 1 });
    // The records, and the index: no copy takes the words along.
    const copy = join(dir.path, 'copy.sqlite');
    server.ctx.db.exec(`VACUUM INTO '${copy}'`);
    expect(inFile(copy)).toBe(0);
    // The file that keeps each page from before a change is cut within the hour.
    hour();
    expect(inData()).toBe(0);
  });

  it('is gone too when a server from before 0.35.4 deleted it', async () => {
    const { db } = server.ctx;
    db.exec(
      "PRAGMA secure_delete=OFF; INSERT INTO notes_fts(notes_fts, rank) VALUES('secure-delete', 0)",
    );
    await push('n1', { patch: note(`The ${WORD} sings on port 4310`) });
    await push('n2', { patch: note('Staging runs on port 4311') });
    // A long one leaves whole pages behind, free and unwritten.
    await push('long', { patch: note(`${WORD} `.repeat(700)) });
    await push('n1', { deleted: true, base: 1 });
    await push('long', { deleted: true, base: 1 });
    const before = join(dir.path, 'before.sqlite');
    db.exec(`VACUUM INTO '${before}'`);
    expect(inFile(before)).toBeGreaterThan(0);
    await server.close();
    expect(inData()).toBeGreaterThan(0);
    // The next start writes the file and the index anew, once. The index finds what it found.
    server = await cloudServer(dir.path);
    expect(inData()).toBe(0);
    const after = join(dir.path, 'after.sqlite');
    server.ctx.db.exec(`VACUUM INTO '${after}'`);
    expect(inFile(after)).toBe(0);
    const hits = server.ctx.db
      .prepare(
        "SELECT r.uid FROM notes_fts JOIN records r ON r.rowid = notes_fts.rowid WHERE notes_fts MATCH 'staging'",
      )
      .all();
    expect(hits).toEqual([{ uid: 'n2' }]);
  });

  it('that could not be wiped yet does not keep the server from starting', async () => {
    const { db } = server.ctx;
    db.exec("INSERT INTO notes_fts(notes_fts, rank) VALUES('secure-delete', 0)");
    await push('n1', { patch: note('Staging runs on port 4311') });
    await server.close();
    const said: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((line) => (said.push(String(line)), true));
    const real = DatabaseSync.prototype.exec;
    const exec = vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (
      this: DatabaseSync,
      sql: string,
    ) {
      if (sql === 'VACUUM') throw new Error('database or disk is full');
      return real.call(this, sql);
    });
    server = await cloudServer(dir.path);
    exec.mockRestore();
    expect(said.join('')).toContain('is not wiped yet: database or disk is full');
    expect((await fetch(`${server.base}/health`)).status).toBe(200);
    // Nothing is half done: the index is the old one, and still finds the note.
    const n = (sql: string) => Number((server.ctx.db.prepare(sql).get() as { n: number }).n);
    expect(n("SELECT COUNT(*) AS n FROM notes_fts WHERE notes_fts MATCH 'staging'")).toBe(1);
    expect(n("SELECT v AS n FROM notes_fts_config WHERE k = 'secure-delete'")).toBe(0);
  });

  it('is deleted this way by every program that opens the data', async () => {
    const other = openDb(join(dir.path, 'server'));
    expect(other.prepare('PRAGMA secure_delete').get()).toEqual({ secure_delete: 1 });
    expect(other.prepare("SELECT v FROM notes_fts_config WHERE k = 'secure-delete'").get()).toEqual(
      { v: 1 },
    );
    other.close();
  });
});
