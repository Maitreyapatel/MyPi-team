// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterEach, expect, it } from 'vitest';
import { mkdirSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { COPY_DAYS, forgetOldCopies } from '../../packages/platform/src/lib.js';
import { privacy } from '../../packages/platform/src/legal.js';
import { app, cloudServer, signUp, type Cloud } from '../helpers/cloud.js';
import { tempDir } from '../helpers/tmp.js';

// 2026-11-22 to 11-30: the disk behind --backup-to was mounted elsewhere, and the second daily copy
// failed for eight days with a line in the journal only.
let dir: Awaited<ReturnType<typeof tempDir>>;
let server: Cloud | null = null;
let listener: Server | null = null;
afterEach(async () => {
  await server?.close();
  listener?.close();
  server = listener = null;
  await dir.cleanup();
});

it('a failing daily copy shows on the operator page and is sent to the alert address', async () => {
  dir = await tempDir();
  const alerts: string[] = [];
  listener = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString()));
    req.on('end', () => {
      alerts.push(body);
      res.end('ok');
    });
  });
  await new Promise<void>((resolve) => listener!.listen(0, '127.0.0.1', resolve));
  const other = join(dir.path, 'other-disk');
  server = await cloudServer(dir.path, {
    backupTo: [other],
    alertUrl: `http://127.0.0.1:${(listener.address() as AddressInfo).port}/topic`,
  });
  const ann = await signUp(server, 'Ann');
  server.ctx.db.prepare('UPDATE users SET operator = 1 WHERE id = ?').run(ann.id);
  type Backups = { backups: { target: string; ok: boolean; error?: string; lastCopy?: number }[] };
  const overview = async () =>
    (await app<Backups>(server!.base, ann.cookie, 'GET', 'admin/overview')).body.backups;

  expect(await overview()).toEqual([]);
  expect(await server.backup()).toBeTruthy(); // the copy next to the data still works
  const failed = await overview();
  expect(failed).toEqual([
    expect.objectContaining({ target: join(dir.path, 'server', 'backups'), ok: true }),
    expect.objectContaining({
      target: other,
      ok: false,
      error: expect.stringContaining('is missing (is its disk mounted?)'),
    }),
  ]);
  await expect.poll(() => alerts.length).toBe(1);
  expect(alerts[0]).toContain(`the daily copy to ${other} failed`);

  // Mounted again: the next copy works, and the page says so.
  mkdirSync(other);
  await server.backup();
  expect((await overview()).map((b) => b.ok)).toEqual([true, true]);
  // It failed once more after working: the page says when the last good copy was.
  rmSync(other, { recursive: true });
  await server.backup();
  const again = (await overview()).find((b) => b.target === other)!;
  expect(again.ok).toBe(false);
  expect(again.lastCopy).toBeGreaterThan(0);
  await expect.poll(() => alerts.length).toBe(2);

  // A disk that gets short is said once a day, before anybody's changes have to wait (0.35.1).
  mkdirSync(other);
  server.ctx.free = () => 2_000_000_000;
  await server.backup();
  await expect.poll(() => alerts.length).toBe(3);
  expect(alerts[2]).toBe(
    'MyPi Cloud: 2000 MB are free on the disk of the data. New accounts wait until there is more.',
  );
  server.ctx.free = () => 9_000_000_000;
  await server.backup();
  expect(alerts).toHaveLength(3);
}, 30_000);

it('no copy stays longer than the privacy page says', async () => {
  dir = await tempDir();
  const now = Date.parse('2026-12-24T12:00:00Z');
  const make = (name: string, days: number) => {
    const path = join(dir.path, name);
    writeFileSync(path, 'x');
    utimesSync(path, new Date(now - days * 86_400_000), new Date(now - days * 86_400_000));
  };
  make('server-2026-12-24.sqlite', 0);
  make('server-2026-12-11.sqlite', 13);
  make('server-2026-12-09.sqlite', 15);
  make('server-before-v13-2026-12-20T00-00-00-000Z-1.sqlite', 4);
  make('server-before-v5-2026-11-19T00-00-00-000Z-1.sqlite', 35);
  make('server-before-restore-2026-11-01T00-00-00-000Z.sqlite', 53);
  make('something-else.sqlite', 90);
  expect(forgetOldCopies(dir.path, now).sort()).toEqual([
    'server-2026-12-09.sqlite',
    'server-before-restore-2026-11-01T00-00-00-000Z.sqlite',
    'server-before-v5-2026-11-19T00-00-00-000Z-1.sqlite',
  ]);
  expect(readdirSync(dir.path)).toContain('something-else.sqlite');
  // The only daily copy there is stays, however old.
  rmSync(join(dir.path, 'server-2026-12-24.sqlite'));
  rmSync(join(dir.path, 'server-2026-12-11.sqlite'));
  make('server-2026-10-01.sqlite', 84);
  expect(forgetOldCopies(dir.path, now)).toEqual([]);
  expect(forgetOldCopies(join(dir.path, 'nowhere'), now)).toEqual([]);
  expect(privacy({ cloud: true, name: '', write: null })).toContain(
    `Daily copies keep deleted data for up to ${COPY_DAYS.daily} days. A copy from before an update or a restore keeps it for up to ${COPY_DAYS.before}.`,
  );
});
