// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDb } from '@mypi/platform';
import { SCHEMA_COMPAT, SCHEMA_VERSION } from '../../packages/platform/src/db.js';
import { beforeStep19, STEP_18 } from '../helpers/steps.js';
import { tempDir } from '../helpers/tmp.js';

// Schema step 15 (0.35.1) on data that 0.35.0 itself wrote: it only adds, so 0.35.0 still runs on it and
// a rollback needs no restore.
const FIXTURE = fileURLToPath(new URL('../fixtures/server-0.35.0.sqlite', import.meta.url));
let dir: { path: string; cleanup: () => Promise<void> };
let data: string;
/** A second copy, as 0.35.0 left it: the fixture itself is never opened. */
let old: string;
beforeEach(async () => {
  dir = await tempDir();
  data = join(dir.path, 'server');
  old = join(dir.path, 'old.sqlite');
  mkdirSync(data, { recursive: true });
  copyFileSync(FIXTURE, join(data, 'server.sqlite'));
  copyFileSync(FIXTURE, old);
});
afterEach(() => dir.cleanup());

type Rows = Record<string, unknown>[];
const tables = (db: DatabaseSync) =>
  (
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all() as { name: string }[]
  ).map((row) => row.name);
const rowsOf = (db: DatabaseSync, table: string) =>
  db.prepare(`SELECT * FROM "${table}"`).all() as Rows;
/** What each table, index and column is, as SQLite says it. */
const shape = (db: DatabaseSync) =>
  new Map(
    (
      db.prepare('SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL').all() as {
        type: string;
        name: string;
        sql: string;
      }[]
    ).map((row) => [`${row.type} ${row.name}`, row.sql]),
  );

describe('data made by 0.35.0', () => {
  it('keeps every row of every table, as it was', () => {
    const before = new DatabaseSync(old, { readOnly: true });
    const was = new Map(tables(before).map((table) => [table, rowsOf(before, table)]));
    before.close();
    const db = openDb(data);
    try {
      expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: SCHEMA_VERSION });
      for (const [table, rows] of was) {
        const now = rowsOf(db, table);
        expect(now.length, table).toBe(rows.length);
        // `meta` says who wrote the shape of the data; that is the one row that changes.
        if (table === 'meta') continue;
        // A new column is empty, and nothing else about a row is different.
        const known = now.map((row, i) =>
          Object.fromEntries(Object.keys(rows[i]!).map((key) => [key, row[key]])),
        );
        expect(known, table).toEqual(rows.map((row) => ({ ...row })));
      }
      expect(db.prepare('SELECT COUNT(*) AS n FROM users').get()).not.toEqual({ n: 0 });
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(db.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    } finally {
      db.close();
    }
  });

  it('only adds: whatever 0.35.0 knows is still there and the same', () => {
    const before = new DatabaseSync(old, { readOnly: true });
    const was = shape(before);
    before.close();
    const db = openDb(data);
    try {
      const now = shape(db);
      const gone = [...was.keys()].filter((name) => !now.has(name));
      expect(gone).toEqual([]);
      const changed = [...was].filter(([name, sql]) => now.get(name) !== sql).map(([name]) => name);
      // Three tables have a column more, which may be empty: 0.35.0 names the columns it writes. Step 19 (0.39) adds
      // `users.default_link`.
      expect(changed.sort()).toEqual(['table records', 'table teams', 'table users']);
      expect(beforeStep19('table users', now.get('table users'))).toBe(was.get('table users'));
      expect(now.get('table teams')).toContain('people_max INTEGER');
      // Step 17 (0.35.8).
      const records = now.get('table records')!;
      expect(records.replace(' times TEXT,', '')).toBe(was.get('table records'));
      expect([...now.keys()].filter((name) => !was.has(name)).sort()).toEqual(
        [
          'index applied_at',
          'index left_behind_at',
          'index left_behind_user',
          'index records_author',
          'index tokens_user',
          'table contacts',
          // Step 16 (0.35.7, what-a-team-gets.test.ts).
          'table left_behind',
          'table switches',
          ...STEP_18,
        ].sort(),
      );
      // So the release before still runs on this data (AGENTS.md).
      expect(SCHEMA_COMPAT).toBe(2);
      expect(db.prepare("SELECT value FROM meta WHERE key = 'compat'").get()).toEqual({
        value: '2',
      });
      // As 0.35.0 writes a team and a record.
      db.exec(`INSERT INTO teams(id, slug, name, personal, open, created_by, created)
          VALUES ('t_old', 'old', 'Old', 0, 1, NULL, 1);
        INSERT INTO records(kind, uid, project, author, updated_by, version, deleted, data, seq, created, updated, device)
          SELECT 'note', 'n_old', id, 'u_x', 'u_x', 1, 0, '{"text":"é"}', 9999, 1, 1, NULL FROM projects LIMIT 1`);
      expect(db.prepare("SELECT people_max FROM teams WHERE id = 't_old'").get()).toEqual({
        people_max: null,
      });
    } finally {
      db.close();
    }
  });

  it('finds what one person wrote, their sign-ins and old answers without reading everybody’s', () => {
    const db = openDb(data);
    const plan = (sql: string) =>
      (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all('x') as { detail: string }[])
        .map((row) => row.detail)
        .join('; ');
    try {
      // Sizes come from the index alone: no record is opened.
      expect(
        plan('SELECT sum(length(CAST(data AS BLOB))) AS bytes FROM records WHERE author = ?'),
      ).toContain('USING COVERING INDEX records_author');
      expect(
        plan("SELECT 1 FROM records WHERE author = ? AND kind = 'note' AND deleted = 0"),
      ).toContain('USING INDEX records_author');
      expect(plan('DELETE FROM tokens WHERE user = ?')).toContain('INDEX tokens_user');
      expect(plan('DELETE FROM applied WHERE at < ?')).toContain('INDEX applied_at');
    } finally {
      db.close();
    }
  });
});
