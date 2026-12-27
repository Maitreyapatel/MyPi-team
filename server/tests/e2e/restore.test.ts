// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { startServer } from '@mypi/platform';
import { contextDirs, ipc, mypiPaths, pickContext } from '@mypi/shared';
import { restoreFrom } from '../../packages/platform/src/db.js';
import { snapshot } from '../../packages/platform/src/lib.js';
import { haveClient, mypi, ROOT, testEnv, type Env } from '../helpers/cli.js';
import { cloudServer, signUp, type Cloud } from '../helpers/cloud.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

// The server is restored from a copy and loses changes a computer already sent. The computer (MyPi
// 0.16 or newer) sees the new data epoch, pulls everything and sends what the server lost.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud | Awaited<ReturnType<typeof startServer>>;
let env: Env;
let repo: string;
const browser = join(ROOT, 'tests', 'helpers', 'fake-browser.mjs');
/** Ask the computer's background service to sync now. */
const syncNow = () => {
  const paths = mypiPaths(env);
  const socket = contextDirs(paths, pickContext(paths)!.id, env).socket;
  return ipc(socket, '/team/sync', {}, { timeout: 30_000 });
};
const notes = () =>
  (
    server.ctx.db.prepare("SELECT data FROM records WHERE kind = 'note' AND deleted = 0").all() as {
      data: string;
    }[]
  )
    .map((r) => String((JSON.parse(r.data) as { text: string }).text))
    .sort();

describe.skipIf(!haveClient)('a server restored from a copy', () => {
  beforeAll(async () => {
    dir = await tempDir('mypi-restore-e2e-');
    server = await cloudServer(dir.path);
    const ann = await signUp(server as Cloud, 'Ann');
    env = testEnv(join(dir.path, 'ann'), {
      MYPI_TEAM_KEYRING: 'off',
      BROWSER: browser,
      FAKE_COOKIE: ann.cookie,
    });
    repo = await gitRepo(join(dir.path, 'api'), { 'README.md': '# api\n' });
    git(repo, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');
  }, 60_000);
  afterAll(async () => {
    await mypi(env, repo, 'daemon', 'stop').catch(() => {});
    await server.close();
    await dir.cleanup();
  });

  it('gets back what the server lost', async () => {
    const base = (server as Cloud).base;
    await mypi(env, repo, 'login', base);
    await mypi(env, repo, 'settings', 'team-publish-delay', '0');
    await mypi(env, repo, 'remember', '--project', 'The cache lives in Redis');
    await mypi(env, repo, 'cloud', 'on');
    const copy = await snapshot(server.ctx.db, join(dir.path, 'copies'), 5, 'server');
    await mypi(env, repo, 'remember', '--project', 'Deploys go out on Tuesdays');
    await syncNow();
    expect(notes()).toEqual(['Deploys go out on Tuesdays', 'The cache lives in Redis']);
    // Restore: stop, put the copy back, start again at the same address.
    const port = server.port;
    await server.close();
    restoreFrom(join(dir.path, 'server'), copy!);
    server = await startServer({ dir: join(dir.path, 'server'), port, mode: 'cloud', url: base });
    expect(notes()).toEqual(['The cache lives in Redis']);
    // The computer syncs, notices the restore, and sends the note again.
    for (let i = 0; i < 20 && notes().length < 2; i++) {
      await syncNow().catch(() => null);
      await new Promise((r) => setTimeout(r, 500));
    }
    expect(notes()).toEqual(['Deploys go out on Tuesdays', 'The cache lives in Redis']);
  }, 180_000);
});
