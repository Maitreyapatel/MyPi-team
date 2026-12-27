// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import type { ServerResponse } from 'node:http';
import { connect, type Socket } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cloudServer, signUp, v1, type Cloud, type Person } from '../helpers/cloud.js';
import { tempDir } from '../helpers/tmp.js';

// A computer's stream that the server has ended stays open while its reader takes nothing: a sleeping laptop, or a
// program made for it. Writing to it then is an error that Node hands to nobody, and one of them stopped the
// whole server. Any account could do it (found before the source became public, 0.35.4).
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
let reader: Socket;
const streams = () =>
  [...(server.ctx.live as unknown as { listeners: Set<{ res: ServerResponse }> }).listeners].map(
    (one) => one.res,
  );
/** Ann's stream, with more in it than the system takes, and nobody who reads. */
async function stalled(): Promise<ServerResponse> {
  reader = connect(Number(new URL(server.base).port), '127.0.0.1');
  reader.on('error', () => {});
  reader.pause();
  reader.write(
    `GET /v1/events HTTP/1.1\r\nhost: x\r\nauthorization: Bearer ${ann.token}\r\nx-mypi-api: 3\r\n\r\n`,
  );
  await vi.waitFor(() => expect(streams()).toHaveLength(1));
  const res = streams()[0]!;
  for (let i = 0; i < 400 && !res.writableLength; i++) {
    server.ctx.live.tell(ann.id, 'x', { fill: 'x'.repeat(60_000) });
    await new Promise((next) => setImmediate(next));
  }
  expect(res.writableLength).toBeGreaterThan(0);
  expect(res.destroyed).toBe(false);
  return res;
}
const healthy = async () => (await fetch(`${server.base}/health`)).status;
beforeEach(async () => {
  dir = await tempDir();
  server = await cloudServer(dir.path);
  ann = await signUp(server, 'Ann');
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  reader?.destroy();
  await server.close();
  await dir.cleanup();
});

describe('a stream that was ended while nobody reads it', () => {
  it('gets nothing more, whatever happens meanwhile', async () => {
    const res = await stalled();
    const failed = vi.fn();
    res.on('error', failed);
    // Signed out everywhere. The stream is ended, and still there.
    server.ctx.live.drop(ann.id);
    expect(res.writableEnded).toBe(true);
    expect(res.writableFinished).toBe(false);
    // A thread of theirs moves, and a run of theirs.
    server.ctx.live.tell(ann.id, 'thread', {});
    const project = (
      await v1<{ id: string }>(server.base, ann.token, 'POST', 'projects', {
        name: 'api',
        remote: 'github.com/ann/api',
      })
    ).body.id;
    expect(server.ctx.live.put(ann.id, project, 'u1', { n: 1 })).toBeNull();
    await new Promise((next) => setTimeout(next, 50));
    expect(failed).not.toHaveBeenCalled();
    expect(await healthy()).toBe(200);
  });

  it('is cut half a minute later, and what it held is free', async () => {
    const res = await stalled();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    server.ctx.live.drop(ann.id);
    vi.advanceTimersByTime(29_000);
    expect(res.destroyed).toBe(false);
    vi.advanceTimersByTime(1_000);
    expect(res.destroyed).toBe(true);
    vi.useRealTimers();
    await vi.waitFor(() => expect(streams()).toHaveLength(0));
  });
});

describe('any answer that is written to after its end', () => {
  it('is a line in the log, and the server goes on', async () => {
    const res = await stalled();
    const said: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((line) => (said.push(String(line)), true));
    expect(res.listenerCount('error')).toBe(1);
    res.end();
    res.write('too late');
    await vi.waitFor(() => expect(said.join('')).toContain('write after end'));
    expect(await healthy()).toBe(200);
  });
});
