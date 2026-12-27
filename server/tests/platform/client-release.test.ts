// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { generateKeyPairSync, sign } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tempDir } from '../helpers/tmp.js';
import { app, cloudServer, signUp, type Cloud } from '../helpers/cloud.js';

// What a server tells computers about client releases, and what it learns from them: which MyPi
// each computer runs, so the operator knows when an old API can go.
let dir: { path: string; cleanup: () => Promise<void> };
let cloud: Cloud;
beforeEach(async () => {
  dir = await tempDir();
  const pair = generateKeyPairSync('ed25519');
  const payload = JSON.stringify({
    format: 1,
    version: '0.16.0',
    minimum: '0.14.0',
    api: 2,
    oldestApi: 1,
    published: 'now',
    notes: [],
    platforms: {},
  });
  const list = join(dir.path, 'latest.json');
  writeFileSync(
    list,
    JSON.stringify({
      payload,
      signature: sign(null, Buffer.from(payload), pair.privateKey).toString('base64'),
    }),
  );
  cloud = await cloudServer(dir.path, {
    clientRelease: list,
    clientDownload: 'https://cloud.example/download/latest.json',
  });
});
afterEach(async () => {
  await cloud.close();
  await dir.cleanup();
});

describe('client releases', () => {
  it('/v1/info names the newest release, the oldest to run, and where the signed list is', async () => {
    const info = (await (await fetch(`${cloud.base}/v1/info`)).json()) as { client?: unknown };
    expect(info.client).toEqual({
      latest: '0.16.0',
      minimum: '0.14.0',
      download: 'https://cloud.example/download/latest.json',
    });
  });

  it('records which MyPi each computer runs; Account and the operator page show it', async () => {
    const ann = await signUp(cloud, 'Ann');
    const call = (client: string) =>
      fetch(`${cloud.base}/v1/me`, {
        headers: {
          authorization: `Bearer ${ann.token}`,
          'x-mypi-api': '2',
          'x-mypi-client': client,
        },
      });
    const version = () =>
      (
        cloud.ctx.db
          .prepare("SELECT client FROM tokens WHERE user = ? AND kind = 'device'")
          .get(ann.id) as { client: string | null }
      ).client;
    expect((await call('mypi/0.16.0')).status).toBe(200);
    expect(version()).toBe('mypi/0.16.0');
    // Anything that does not look like a MyPi version is not stored.
    await call('<script>');
    await call(`mypi/0.16.0${'x'.repeat(60)}`);
    expect(version()).toBe('mypi/0.16.0');
    const devices = await app<{ devices: { client: string | null }[] }>(
      cloud.base,
      ann.cookie,
      'GET',
      'devices',
    );
    expect(devices.body.devices[0]!.client).toBe('mypi/0.16.0');
    cloud.ctx.db.prepare('UPDATE users SET operator = 1 WHERE id = ?').run(ann.id);
    const overview = await app<{ clients: { client: string; computers: number }[] }>(
      cloud.base,
      ann.cookie,
      'GET',
      'admin/overview',
    );
    expect(overview.body.clients).toEqual([{ client: 'mypi/0.16.0', computers: 1 }]);
  });
});
