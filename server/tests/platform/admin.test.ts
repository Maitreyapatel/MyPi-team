// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDb, serverCli } from '@mypi/platform';
import { setMeta } from '../../packages/platform/src/lib.js';
import { tempDir } from '../helpers/tmp.js';

// The server's admin commands never create a database and never upgrade one; only `start` does.
// `help` opens nothing at all. (A stray `help` once upgraded an old server's data in place.)
const OLD = fileURLToPath(new URL('../fixtures/server-0.13.sqlite', import.meta.url));
let dir: { path: string; cleanup: () => Promise<void> };
let said: string[];
let before: string | undefined;
const run = (...args: string[]) => serverCli(args, { program: 'mypi-cloud' });
const sha = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
beforeEach(async () => {
  dir = await tempDir();
  said = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((text) => {
    said.push(String(text));
    return true;
  });
  // The folder used when no --dir is given.
  before = process.env.MYPI_SERVER_DIR;
  process.env.MYPI_SERVER_DIR = join(dir.path, 'default');
});
afterEach(async () => {
  vi.restoreAllMocks();
  if (before === undefined) delete process.env.MYPI_SERVER_DIR;
  else process.env.MYPI_SERVER_DIR = before;
  await dir.cleanup();
});
/** A data folder as MyPi 0.13's server left it. */
function oldServer(name: string) {
  const folder = join(dir.path, name);
  mkdirSync(folder, { recursive: true });
  copyFileSync(OLD, join(folder, 'server.sqlite'));
  return folder;
}

describe('the server program', () => {
  it('help, no command and an unknown word open no database', async () => {
    const old = oldServer('default');
    const hash = sha(join(old, 'server.sqlite'));
    for (const args of [['help'], [], ['hepl'], ['--help']]) await run(...args);
    expect(said.join('')).toContain('mypi-cloud start [--mode cloud|team]');
    expect(sha(join(old, 'server.sqlite'))).toBe(hash);
    expect(readdirSync(old)).toEqual(['server.sqlite']);
  });

  it('an admin command creates nothing where there is no server', async () => {
    for (const args of [['users'], ['codes', 'new'], ['teams'], ['invite'], ['backup']])
      await expect(run(...args)).rejects.toThrow(/There is no server data in/);
    expect(existsSync(join(dir.path, 'default'))).toBe(false);
    const named = join(dir.path, 'named');
    await expect(run('users', '--dir', named)).rejects.toThrow(/There is no server data in/);
    expect(existsSync(named)).toBe(false);
  });

  it('an admin command does not upgrade data from an older version', async () => {
    const old = oldServer('old');
    const hash = sha(join(old, 'server.sqlite'));
    for (const args of [
      ['users'],
      ['teams'],
      ['codes', 'new'],
      ['backup'],
      ['users', 'reset', 'a@example.com'],
    ])
      await expect(run(...args, '--dir', old)).rejects.toThrow(/from an older version/);
    expect(sha(join(old, 'server.sqlite'))).toBe(hash);
    expect(readdirSync(old)).toEqual(['server.sqlite']);
  });

  it('works on a server that exists', async () => {
    const live = join(dir.path, 'live');
    openDb(live).close();
    await run('codes', 'new', '--dir', live, '--label', 'wave 1');
    await run('codes', '--dir', live);
    expect(said.join('')).toMatch(/MYPI-[A-Z0-9]{4}-[A-Z0-9]{4}/);
    expect(said.join('')).toContain('used 0 of 1  wave 1');
  });
});

// The commands an operator needs once strangers come in (0.35.1).
describe('on a server that anyone may sign up to', () => {
  let live: string;
  let db: ReturnType<typeof openDb>;
  beforeEach(() => {
    live = join(dir.path, 'live');
    db = openDb(live);
    setMeta(db, 'mode', 'cloud');
    const add = db.prepare('INSERT INTO users(id, email, name, created) VALUES (?, ?, ?, 1)');
    add.run('u_ann', 'ann@example.com', 'Ann');
    add.run('u_ben', 'ben@example.com', 'Ben');
  });
  afterEach(() => db.close());
  const cli = async (...args: string[]) => {
    said.length = 0;
    await run(...args, '--dir', live);
    return said.join('');
  };
  const email = (id: string) => db.prepare('SELECT email FROM users WHERE id = ?').get(id)!.email;

  it('`users email` gives an account another address, and frees the one it had', async () => {
    expect(await cli('users', 'email', 'ben@example.com', 'ben2@example.com')).toBe(
      'Ben signs in as ben2@example.com from now on.\n',
    );
    expect(email('u_ben')).toBe('ben2@example.com');
    // Not onto somebody else's, whatever its case; not without one; not for nobody.
    for (const [args, words] of [
      [['ben2@example.com', 'ANN@example.com'], /is another account's already/],
      [['ben2@example.com', 'not an address'], /Give a valid email address/],
      [['ben2@example.com'], /Give a valid email address/],
      [['nobody@example.com', 'x@example.com'], /nobody@example\.com/],
    ] as const)
      await expect(cli('users', 'email', ...args)).rejects.toThrow(words);
    expect([email('u_ann'), email('u_ben')]).toEqual(['ann@example.com', 'ben2@example.com']);
    // The log says whose address changed, and neither address.
    const log = db.prepare("SELECT target, detail FROM audit WHERE action = 'user.email'").all();
    expect(log).toEqual([{ target: 'u_ben', detail: null }]);
  });

  it('`users` shows who stores a lot, and `codes new` says when the door is closed', async () => {
    db.exec(`INSERT INTO teams(id, slug, name, personal, open, created_by, created)
        VALUES ('t', 't', 'T', 1, 0, 'u_ben', 1);
      INSERT INTO projects(id, team, name, remote, created_by, created)
        VALUES ('p', 't', 'P', 'github.com/acme/api', 'u_ben', 1);
      INSERT INTO records(kind, uid, project, author, updated_by, version, deleted, data, seq, created, updated)
        VALUES ('run', 'r', 'p', 'u_ben', 'u_ben', 1, 0, '"${'x'.repeat(2_400_000)}"', 1, 1, 1);`);
    const users = await cli('users');
    expect(users).toMatch(/^Ann .*ann@example\.com *$/m);
    expect(users).toMatch(/^Ben .*stores 2 MB$/m);
    expect(await cli('codes', 'new')).not.toContain('closed');
    setMeta(db, 'signup', { who: 'closed', perDay: 200 });
    expect(await cli('codes', 'new')).toContain(
      'New accounts are closed, so a code works only once you change that on the Operator page.',
    );
  });
});
