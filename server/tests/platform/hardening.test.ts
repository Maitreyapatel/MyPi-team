// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { copyFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { startServer } from '@mypi/platform';
import { tempDir } from '../helpers/tmp.js';
import { api, invite, joinWithAccount, testServer } from '../helpers/team.js';

let dir: { path: string; cleanup: () => Promise<void> };
let server: Awaited<ReturnType<typeof testServer>>;
let token: string;
beforeEach(async () => {
  dir = await tempDir();
  server = await testServer(dir.path);
  token = (
    await joinWithAccount(invite(dir.path, server.base), { name: 'Alice', email: 'a@example.com' })
  ).token;
});
afterEach(async () => {
  await server.close().catch(() => {});
  await dir.cleanup();
});

describe('team server limits', () => {
  it('rate-limits a token and refuses oversized or malformed pushes', async () => {
    const statuses = [];
    // The limit counts per clock minute: start well inside one, so all 125 land in the same.
    const into = Date.now() % 60_000;
    if (into > 50_000) await new Promise((r) => setTimeout(r, 60_000 - into + 100));
    for (let i = 0; i < 125; i++)
      statuses.push((await api(server.base, token, 'GET', 'me')).status);
    expect(statuses.filter((s) => s === 429).length).toBeGreaterThan(0);
    expect(statuses.slice(0, 120).every((s) => s === 200)).toBe(true);

    server.ctx.hits.clear();
    const many = Array.from({ length: 201 }, (_, i) => ({
      opId: `op-${i}-xxxxxx`,
      kind: 'note',
      uid: `n_${i}`,
      project: 'p',
    }));
    expect((await api(server.base, token, 'POST', 'push', { ops: many })).status).toBe(400);
    // Over 1 MB: refused while it uploads (a status, or the connection closed under it).
    const big = await fetch(`${server.base}/v1/push`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        ops: [{ opId: 'x'.repeat(10), patch: { text: 'y'.repeat(2_000_000) } }],
      }),
    }).then(
      (r) => r.status,
      () => 'closed',
    );
    expect([400, 'closed']).toContain(big);
    const bad = await api<{ results: { ok: boolean; error: string }[] }>(
      server.base,
      token,
      'POST',
      'push',
      {
        ops: [
          { opId: 'short', kind: 'note', uid: 'n_1', project: 'p' },
          { opId: 'long-enough-id', kind: 'spell', uid: 'n_1', project: 'p' },
        ],
      },
    );
    expect(bad.body.results.map((r) => r.error)).toEqual([
      'Missing op id.',
      'Unknown record kind.',
    ]);
    expect((await api(server.base, 'mpt_nope', 'GET', 'me')).status).toBe(401);
  }, 40_000);

  it('restores from a backup: accounts, tokens and notes come back', async () => {
    const project = (
      await api<{ id: string }>(server.base, token, 'POST', 'projects', {
        name: 'api',
        remote: 'github.com/acme/api',
      })
    ).body.id;
    await api(server.base, token, 'POST', 'push', {
      ops: [
        {
          opId: 'op-backup-1',
          kind: 'note',
          uid: 'n_b',
          project,
          patch: { text: 'Deploys go out on Tuesdays', type: 'fact' },
        },
      ],
    });
    const backup = (await server.backup())!;
    await server.close();
    const data = join(dir.path, 'server');
    for (const f of ['server.sqlite', 'server.sqlite-wal', 'server.sqlite-shm'])
      rmSync(join(data, f), { force: true });
    copyFileSync(backup, join(data, 'server.sqlite'));
    const restored = await startServer({ dir: data, port: 0 });
    server = { ...restored, base: `http://127.0.0.1:${restored.port}` };
    const pulled = await api<{ records: { data: { text: string } }[] }>(
      server.base,
      token,
      'GET',
      'pull',
    );
    expect(pulled.body.records.map((r) => r.data.text)).toEqual(['Deploys go out on Tuesdays']);
  });
});
