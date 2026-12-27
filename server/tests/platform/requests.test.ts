// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cloudServer, signUp, type Cloud, type Person } from '../helpers/cloud.js';
import { tempDir } from '../helpers/tmp.js';

// How the server checks a request before it does anything with it.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
let eve: Person;
beforeAll(async () => {
  dir = await tempDir();
  server = await cloudServer(dir.path);
  ann = await signUp(server, 'Ann');
  eve = await signUp(server, 'Eve');
}, 60_000);
afterAll(async () => {
  await server.close();
  await dir.cleanup();
});
const tokenId = (token: string) => /^mpt_([\w-]{12})_/.exec(token)![1]!;

describe('requests', () => {
  it("revoking another person's token by its id ends none of their streams", async () => {
    const stream = await fetch(`${server.base}/v1/events`, {
      headers: { authorization: `Bearer ${ann.token}`, 'x-mypi-api': '2' },
    });
    const reader = stream.body!.getReader();
    await reader.read();
    const revoke = await fetch(`${server.base}/v1/auth/revoke`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${eve.token}`,
        'content-type': 'application/json',
        'x-mypi-api': '2',
      },
      body: JSON.stringify({ id: tokenId(ann.token) }),
    });
    expect(revoke.status).toBe(200);
    // Ann's token still works and her stream is still open.
    const me = await fetch(`${server.base}/v1/me`, {
      headers: { authorization: `Bearer ${ann.token}`, 'x-mypi-api': '2' },
    });
    expect(me.status).toBe(200);
    const next = await Promise.race([
      reader.read().then((r) => (r.done ? 'ended' : 'data')),
      new Promise((resolve) => setTimeout(() => resolve('open'), 500)),
    ]);
    expect(next).toBe('open');
    await reader.cancel();
  });

  it('a device token used as the page cookie signs no one in', async () => {
    const challenge = 'c'.repeat(43);
    const cli = `${server.base}/cli?cb=${encodeURIComponent('http://127.0.0.1:9/callback')}&state=s&challenge=${challenge}&label=x`;
    const asDevice = await fetch(cli, {
      headers: { cookie: `mypi_s=${ann.token}` },
      redirect: 'manual',
    });
    expect(asDevice.status).toBe(303);
    expect(asDevice.headers.get('location')).toMatch(/^\/signin/);
    const asBrowser = await fetch(cli, { headers: { cookie: ann.cookie }, redirect: 'manual' });
    expect(asBrowser.status).toBe(200);
  });

  it('an address with a broken escape is a plain 400', async () => {
    const v1 = await fetch(`${server.base}/v1/projects/%E0%A4%A`, {
      headers: { authorization: `Bearer ${ann.token}`, 'x-mypi-api': '2' },
    });
    expect(v1.status).toBe(400);
    const app = await fetch(`${server.base}/app/api/projects/%E0%A4%A`, {
      headers: { cookie: ann.cookie },
    });
    expect(app.status).toBe(400);
  });

  it('a request without a valid token is refused before its body is read', async () => {
    const res = await fetch(`${server.base}/v1/push`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-mypi-api': '2' },
      body: JSON.stringify({ ops: [{ text: 'x'.repeat(2_000_000) }] }),
    }).then(
      (r) => r.status,
      () => 'closed',
    );
    expect(res).toBe(401);
  });
});
