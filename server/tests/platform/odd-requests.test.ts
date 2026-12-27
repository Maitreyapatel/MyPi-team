// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { spawn } from 'node:child_process';
import { connect } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cloudServer, freePort, type Cloud } from '../helpers/cloud.js';
import { tempDir } from '../helpers/tmp.js';

// What programs send and no browser does. A review before the source became public found that `GET //` stopped
// the whole server: its address was read before anything caught a failure (0.35.3).
const ODD = [
  'GET // HTTP/1.1',
  'GET /// HTTP/1.1',
  'GET //[ HTTP/1.1',
  'GET /\\ HTTP/1.1',
  'GET //a:b/health HTTP/1.1',
  'GET http:// HTTP/1.1',
  'GET http://[ HTTP/1.1',
  'GET http://a:99999/ HTTP/1.1',
  'HEAD // HTTP/1.1',
  'POST // HTTP/1.1',
];
/** Send a request as it is written here, and read the first line of the answer. */
const raw = (port: number, line: string) =>
  new Promise<string>((resolve) => {
    let got = '';
    const socket = connect(port, '127.0.0.1', () =>
      socket.write(`${line}\r\nHost: x\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`),
    );
    socket.on('data', (data) => (got += String(data)));
    socket.on('error', () => {});
    socket.on('close', () => resolve(got.split('\r\n')[0]!));
    socket.setTimeout(3_000, () => socket.destroy());
  });

let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
const healthy = async () => (await fetch(`${server.base}/health`)).status;
beforeEach(async () => {
  dir = await tempDir();
  server = await cloudServer(dir.path);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await server.close();
  await dir.cleanup();
});

describe('a request no browser makes', () => {
  it('is refused, and the server goes on', async () => {
    const port = Number(new URL(server.base).port);
    for (const line of ODD) {
      expect(await raw(port, line), line).toBe('HTTP/1.1 400 Bad Request');
      expect(await healthy(), line).toBe(200);
    }
    // An address of another host in full is an ordinary request to this one.
    expect(await raw(port, 'GET http://other.example/health HTTP/1.1')).toBe('HTTP/1.1 200 OK');
  });

  it('ends alone when something fails that nobody caught', async () => {
    const said: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((text) => {
      said.push(String(text));
      return true;
    });
    const { url } = server.ctx;
    // Read for each request, before anything that catches a failure.
    Object.defineProperty(server.ctx, 'url', {
      configurable: true,
      get: () => {
        throw new Error('nobody expected this');
      },
    });
    await expect(fetch(`${server.base}/health`)).rejects.toThrow();
    expect(said.join('')).toContain('nobody expected this');
    Object.defineProperty(server.ctx, 'url', { configurable: true, writable: true, value: url });
    expect(await healthy()).toBe(200);
  });
});

describe('the program', () => {
  it('still runs after every one of them', async () => {
    const port = await freePort();
    const bin = fileURLToPath(new URL('../../apps/cloud/src/bin.ts', import.meta.url));
    const base = `http://127.0.0.1:${port}`;
    const child = spawn(process.execPath, [
      ...['--conditions=development', '--import', 'tsx', bin, 'start', '--mode', 'cloud'],
      ...['--dir', join(dir.path, 'program'), '--port', String(port), '--url', base],
    ]);
    let ended: number | null | undefined;
    child.once('exit', (code) => (ended = code));
    try {
      await vi.waitFor(async () => expect((await fetch(`${base}/health`)).status).toBe(200), {
        timeout: 15_000,
        interval: 100,
      });
      for (const line of ODD) expect(await raw(port, line), line).toBe('HTTP/1.1 400 Bad Request');
      expect((await fetch(`${base}/health`)).status).toBe(200);
      expect(ended).toBeUndefined();
    } finally {
      child.kill('SIGTERM');
    }
  }, 30_000);
});
