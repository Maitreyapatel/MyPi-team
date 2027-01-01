// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { copyFileSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDb, startServer } from '@mypi/platform';
import type { PullResponse } from '@mypi/protocol';
import {
  lastCopyBefore,
  restoreFrom,
  SCHEMA_COMPAT,
  SCHEMA_VERSION,
} from '../../packages/platform/src/db.js';
import { snapshot } from '../../packages/platform/src/lib.js';
import { tempDir } from '../helpers/tmp.js';

// The server's data never goes backwards silently, and a restore never confuses clients.
const fixture = (name: string) => fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url));
let dir: { path: string; cleanup: () => Promise<void> };
let data: string;
beforeEach(async () => {
  dir = await tempDir();
  data = join(dir.path, 'data');
  mkdirSync(data, { recursive: true });
});
afterEach(() => dir.cleanup());
const one = (db: DatabaseSync, sql: string) => Object.values(db.prepare(sql).get() as object)[0];
const meta = (db: DatabaseSync, key: string) => {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string };
  return row ? JSON.parse(row.value) : undefined;
};
const raw = () => new DatabaseSync(join(data, 'server.sqlite'));
const from = (name: string) => copyFileSync(fixture(name), join(data, 'server.sqlite'));
async function serve() {
  const server = await startServer({
    dir: data,
    port: 0,
    mode: 'cloud',
    url: 'http://127.0.0.1:1',
  });
  const base = `http://127.0.0.1:${server.port}`;
  return { server, base };
}
const ann = (db: DatabaseSync) =>
  String(
    (db.prepare("SELECT id FROM users WHERE email = 'ann@example.com'").get() as { id: string }).id,
  );

describe('data made by earlier releases', () => {
  it.each([
    ['server-0.15.1.sqlite', 2, 0],
    ['server-0.15.2.sqlite', 2, 0],
    ['server-0.16.0.sqlite', 3, 0],
    ['server-0.17.3.sqlite', 4, 0],
    ['server-0.20.1.sqlite', 5, 0],
    ['server-0.23.0.sqlite', 6, 4],
    ['server-0.32.1.sqlite', 7, 4],
    ['server-0.33.0.sqlite', 10, 4],
    ['server-0.34.0.sqlite', 13, 4],
    ['server-0.35.0.sqlite', 14, 4],
    ['server-0.35.5.sqlite', 15, 4],
    ['server-0.35.8.sqlite', 17, 4],
  ])(
    '%s opens with every record, a clean check, compat, the writer and an epoch',
    (name, schema, withComputer) => {
      from(name);
      const db = openDb(data);
      expect(one(db, 'PRAGMA user_version')).toBe(SCHEMA_VERSION);
      expect(one(db, 'PRAGMA synchronous')).toBe(2); // FULL
      expect(one(db, 'SELECT COUNT(*) FROM records')).toBe(4);
      expect(one(db, "SELECT data FROM records WHERE uid = 'n2'")).toBe('{}');
      expect(one(db, 'PRAGMA integrity_check')).toBe('ok');
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      db.exec("INSERT INTO notes_fts(notes_fts) VALUES('integrity-check')");
      expect(meta(db, 'compat')).toBe(SCHEMA_COMPAT);
      expect(meta(db, 'schema_by').release).toMatch(/^MyPi server /);
      expect(meta(db, 'epoch')).toMatch(/^[0-9a-f]{16}$/);
      // 0.16 added a column (additive: compat stays), after a copy of the data from before.
      expect(
        db.prepare("SELECT 1 FROM pragma_table_info('tokens') WHERE name = 'client'").get(),
      ).toBeTruthy();
      // 0.17 added a table (additive too): memories people use from the dashboard.
      expect(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'links'").get()).toBeTruthy();
      // 0.17.4 added a table (additive too): Get started's steps each computer saw.
      expect(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'progress'").get()).toBeTruthy();
      // 0.22 added a column and a table (additive too): which computer created a record, and each
      // computer's topic names. Records from before have no computer; the 0.23 ones all have one.
      expect(
        db.prepare("SELECT 1 FROM pragma_table_info('records') WHERE name = 'device'").get(),
      ).toBeTruthy();
      expect(
        db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'note_topics'").get(),
      ).toBeTruthy();
      expect(one(db, 'SELECT COUNT(*) FROM records WHERE device IS NOT NULL')).toBe(withComputer);
      // 0.26 added two columns (additive too): no project was merged, no computer follows merges.
      expect(one(db, 'SELECT COUNT(*) FROM projects WHERE merged_into IS NOT NULL')).toBe(0);
      expect(one(db, 'SELECT COUNT(*) FROM tokens WHERE follows_merges != 0')).toBe(0);
      // 0.33 added three tables (additive too): no team is connected to GitHub.
      expect(one(db, 'SELECT COUNT(*) FROM github_installations')).toBe(0);
      expect(one(db, 'SELECT COUNT(*) FROM team_github')).toBe(0);
      expect(one(db, 'SELECT COUNT(*) FROM team_github_repos')).toBe(0);
      // 0.34 added a column (additive too): the login of a linked GitHub account.
      expect(
        db.prepare("SELECT 1 FROM pragma_table_info('identities') WHERE name = 'login'").get(),
      ).toBeTruthy();
      // 0.34 added two tables (additive too): rules from reviews that wait for a link, and rules
      // said again on a pull request. Both start empty.
      expect(one(db, 'SELECT COUNT(*) FROM github_rule_waits')).toBe(0);
      expect(one(db, 'SELECT COUNT(*) FROM github_said_again')).toBe(0);
      // 0.34 added a table (additive too): each computer's counts of use for shared notes.
      expect(one(db, 'SELECT COUNT(*) FROM note_use')).toBe(0);
      // 0.35 added eleven tables (additive too): threads between two people, and what goes with them.
      // Nobody's MyPi is on in a team until they turn it on.
      for (const table of [
        'threads',
        'thread_messages',
        'thread_taken',
        'thread_claims',
        'team_agents',
        'thread_gone',
        'thread_weeks',
        'thread_counts',
        'thread_numbers',
        'thread_log',
        'thread_shown',
      ])
        expect(one(db, `SELECT COUNT(*) FROM ${table}`), table).toBe(0);
      // 0.35.1 added a table and a column (additive too): nobody reached out yet, and no team has a
      // size of its own.
      expect(one(db, 'SELECT COUNT(*) FROM contacts')).toBe(0);
      expect(one(db, 'SELECT COUNT(*) FROM teams WHERE people_max IS NOT NULL')).toBe(0);
      // 0.39 added a column (additive too): nobody has a default computer yet.
      expect(one(db, 'SELECT COUNT(*) FROM users WHERE default_link IS NOT NULL')).toBe(0);
      db.close();
      expect(lastCopyBefore(data)).toMatch(new RegExp(`server-before-v${schema}-`));
    },
  );

  it('does not migrate older data when the copy cannot be made', () => {
    from('server-0.13.sqlite');
    writeFileSync(join(data, 'backups'), 'a file where the backups folder should be');
    expect(() => openDb(data)).toThrow();
    const db = raw();
    expect(one(db, 'PRAGMA user_version')).toBe(1);
    db.close();
  });

  it('refuses data a newer server made unusable, and opens one that only added things', () => {
    from('server-0.15.1.sqlite');
    openDb(data).close();
    const db = raw();
    db.exec(`UPDATE meta SET value = '${SCHEMA_VERSION + 1}' WHERE key = 'compat'`);
    db.exec(
      `UPDATE meta SET value = '{"release":"MyPi server 9.9.9","schema":3}' WHERE key = 'schema_by'`,
    );
    db.close();
    expect(() => openDb(data)).toThrow(
      /^This server's data was upgraded by MyPi server 9\.9\.9\. This server \(MyPi server .+\) cannot use it\.$/,
    );
    const back = raw();
    back.exec(`UPDATE meta SET value = '${SCHEMA_VERSION}' WHERE key = 'compat'`);
    back.exec('CREATE TABLE added_later(id INTEGER PRIMARY KEY)');
    back.exec(`PRAGMA user_version=${SCHEMA_VERSION + 1}`);
    back.close();
    const again = openDb(data);
    expect(one(again, 'SELECT COUNT(*) FROM records')).toBe(4);
    again.close();
  });
});

describe('one server per data folder, and restore', () => {
  it('a second server and a restore are refused while one runs', async () => {
    from('server-0.15.1.sqlite');
    const { server } = await serve();
    try {
      await expect(
        startServer({ dir: data, port: 0, mode: 'cloud', url: 'http://127.0.0.1:1' }),
      ).rejects.toThrow('Another server is using this data folder.');
      expect(() => restoreFrom(data, fixture('server-0.15.1.sqlite'))).toThrow(
        'A server is using this data folder.',
      );
    } finally {
      await server.close();
    }
  });

  it('a restore keeps clients in step: numbers jump ahead and the epoch changes', async () => {
    from('server-0.15.1.sqlite');
    let { server, base } = await serve();
    const token = (await import('@mypi/platform')).issueToken(
      server.ctx.db,
      ann(server.ctx.db),
      'device',
      't',
    ).token;
    const project = String(
      (server.ctx.db.prepare('SELECT id FROM projects').get() as { id: string }).id,
    );
    const call = async <T>(method: string, path: string, body?: unknown) =>
      (await (
        await fetch(`${base}/v1/${path}`, {
          method,
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/json',
            'x-mypi-api': '2',
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        })
      ).json()) as T;
    const push = (uid: string, text: string) =>
      call('POST', 'push', {
        ops: [
          {
            opId: `op-${uid}-${Date.now()}`,
            project,
            kind: 'note',
            uid,
            patch: { text, type: 'fact', status: 'active', source: 'session', learned: 1 },
          },
        ],
      });
    const epochBefore = (await call<{ epoch: string }>('GET', 'info')).epoch;
    // The copy, then a change the copy will not have.
    const copy = await snapshot(server.ctx.db, join(data, 'backups'), 14, 'server');
    await push('after-copy', 'Written after the copy');
    const seen = (await call<PullResponse>('GET', 'pull?since=')).cursors[project]!;
    await server.close();
    const restored = restoreFrom(data, copy);
    expect(restored.aside).toMatch(/server-before-restore-.*\.sqlite$/);
    expect(restored.epoch).not.toBe(epochBefore);
    ({ server, base } = await serve());
    try {
      const pulled = await call<PullResponse>('GET', 'pull?since=');
      expect(pulled.epoch).toBe(restored.epoch);
      expect((await call<{ epoch: string }>('GET', 'info')).epoch).toBe(restored.epoch);
      expect(pulled.records.map((r) => r.uid)).not.toContain('after-copy');
      // A client that saw higher numbers before still receives what comes next.
      await push('after-restore', 'Written after the restore');
      const next = await call<PullResponse>('GET', `pull?since=${project}:${seen}`);
      expect(next.records.map((r) => r.uid)).toEqual(['after-restore']);
      expect(next.records[0]!.seq).toBeGreaterThan(1_000_000_000);
    } finally {
      await server.close();
    }
    // The data from before the restore was kept.
    expect(
      readdirSync(join(data, 'backups')).some((n) => n.startsWith('server-before-restore-')),
    ).toBe(true);
  });
});
