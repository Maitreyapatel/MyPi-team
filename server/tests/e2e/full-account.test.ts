// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { forgetStored, ROOM, storedBy } from '../../packages/platform/src/room.js';
import { SHARE } from '../../packages/platform/src/share.js';
import { haveClient, mypi, ROOT, testEnv, type Env } from '../helpers/cli.js';
import { cloudServer, signUp, type Cloud, type Person } from '../helpers/cloud.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

// A real client whose account on MyPi Cloud is full, or whose day is used up, or while the server's disk is
// short (0.35.1). What it could not send stays on the computer, and goes by itself once it can.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
let env: Env;
let repo: string;
const usual = { room: { ...ROOM }, share: { ...SHARE } };
const stored = () =>
  server.ctx.db
    .prepare("SELECT data FROM records WHERE kind = 'note' AND deleted = 0")
    .all()
    .map((row) => (JSON.parse(String(row.data)) as { text: string }).text);
/** Why each change still waits on Ann's computer. Null: it was not tried yet. */
function waiting() {
  const file = readdirSync(join(env.MYPI_CONFIG_DIR, 'contexts')).find((f) => f.endsWith('.json'))!;
  const { vault_path } = JSON.parse(
    readFileSync(join(env.MYPI_CONFIG_DIR, 'contexts', file), 'utf8'),
  ) as { vault_path: string };
  const db = new DatabaseSync(join(vault_path, 'mypi.sqlite'), { readOnly: true });
  try {
    return db
      .prepare('SELECT error FROM team_outbox')
      .all()
      .map((row) => row.error as string | null);
  } finally {
    db.close();
  }
}
async function until(what: () => boolean) {
  for (let i = 0; i < 150; i++) {
    if (what()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('it did not come to that');
}

describe.skipIf(!haveClient)('a real client that is told to wait', () => {
  beforeAll(async () => {
    dir = await tempDir('mypi-full-');
    server = await cloudServer(dir.path);
    ann = await signUp(server, 'Ann');
    env = testEnv(join(dir.path, 'ann'), {
      MYPI_TEAM_KEYRING: 'off',
      BROWSER: join(ROOT, 'tests', 'helpers', 'fake-browser.mjs'),
      FAKE_COOKIE: ann.cookie,
    });
    repo = await gitRepo(join(dir.path, 'api'), { 'README.md': '# api\n' });
    git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');
    await mypi(env, repo, 'login', server.base);
    await mypi(env, repo, 'settings', 'team-publish-delay', '0');
    await mypi(env, repo, 'remember', '--project', 'Run pnpm test:unit before pushing');
    await until(() => stored().length === 1);
  }, 90_000);
  afterEach(() => {
    Object.assign(ROOM, usual.room);
    Object.assign(SHARE, usual.share);
    server.ctx.free = () => Infinity;
  });
  afterAll(async () => {
    await mypi(env, repo, 'daemon', 'stop').catch(() => {});
    await server.close();
    await dir.cleanup();
  });

  const cases: [string, string, () => void, () => void, RegExp][] = [
    [
      'the account is full',
      'Deploy with make release, never by hand',
      () => {
        ROOM.account = storedBy(server.ctx.db, ann.id) + 50;
        forgetStored(server.ctx.db);
      },
      () => (ROOM.account = usual.room.account),
      /^Your account is full \(\d+ MB\)\. Delete notes or results you no longer need, or reach out to us: http\S+\/contact$/,
    ],
    [
      'the disk is short',
      'The staging server restarts every night at two',
      () => (server.ctx.free = () => ROOM.freeForAll - 1),
      () => (server.ctx.free = () => Infinity),
      /^MyPi Cloud is short of room\. Nothing is lost: this goes later\.$/,
    ],
    [
      'the day is used up',
      'Migrations run in the release job, not on start',
      () => (SHARE.changes = 0),
      () => (SHARE.changes = usual.share.changes),
      /^That is a lot for one day\. The rest goes by itself tomorrow\.$/,
    ],
  ];
  for (const [name, text, stop, go, words] of cases)
    it(`${name}: the note waits on the computer, and goes once it can`, async () => {
      stop();
      const before = stored();
      await mypi(env, repo, 'remember', '--project', text);
      // The computer keeps the change with what the server said, and shows that one waits.
      await until(() => waiting().some((reason) => reason !== null));
      expect(waiting()).toHaveLength(1);
      expect(waiting()[0]).toMatch(words);
      expect(await mypi(env, repo, 'team', 'status')).toContain('1 change waiting to go out');
      expect(stored()).toEqual(before);
      expect(await mypi(env, repo, 'memory', 'list')).toContain(text);
      // Nobody has to do anything on the computer: it tries again by itself.
      go();
      await until(() => stored().includes(text));
      expect(stored().filter((one) => one === text)).toHaveLength(1);
      await until(() => waiting().length === 0);
    }, 90_000);
});
