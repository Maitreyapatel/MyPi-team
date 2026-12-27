// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { connect } from 'node:net';
import {
  browserProof,
  computerProof,
  newCallId,
  newKeyPair,
  newPairCode,
  pairLookup,
  verifyText,
} from '@mypi/protocol';
import { cloudServer, signInComputer, signUp, type Cloud, type Person } from '../helpers/cloud.js';
import { fakeBrowser, fakeLink, type Sse } from '../helpers/links.js';
import { tempDir } from '../helpers/tmp.js';

// The hub between a memory on someone's computer and the browsers they paired: it routes, and it
// never lets anyone else in, or keeps what passes.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
let eve: Person;
const open: Sse[] = [];
beforeAll(async () => {
  dir = await tempDir();
  // One of these tests waits until the server lets go of a connection whose stream has ended.
  server = await cloudServer(dir.path, { keepAlive: 2_000 });
  ann = await signUp(server, 'Ann');
  eve = await signUp(server, 'Eve');
}, 60_000);
afterEach(async () => {
  for (const sse of open.splice(0)) await sse.close();
  server.ctx.hits.clear();
});
afterAll(async () => {
  await server.close();
  await dir.cleanup();
});
const track = (sse: Sse) => (open.push(sse), sse);
const tokenId = (token: string) => /^mpt_([\w-]{12})_/.exec(token)![1]!;

describe('a memory registers only with its key', () => {
  it('needs a proof over a fresh challenge from this sign-in', async () => {
    const memory = await fakeLink(server.base, ann.token);
    expect(memory.link).toMatch(/^[\w-]{22}$/);
    // The same key again: the same link.
    expect((await memory.register()).body.link).toBe(memory.link);
    // Another key's signature: refused.
    const other = await newKeyPair();
    expect((await memory.register(ann.token, other.privateKey)).status).toBe(403);
    // A challenge is single use, and belongs to the sign-in that asked for it.
    const c = await memory.v1('POST', 'links/challenge');
    const challenge = String(c.body.challenge);
    const body = { challenge, key: memory.key, proof: 'x'.repeat(86), mode: 'full' };
    expect((await memory.v1('POST', 'links', body, eve.token)).status).toBe(400);
    expect((await memory.v1('POST', 'links', body)).status).toBe(403);
    expect((await memory.v1('POST', 'links', body)).status).toBe(400);
  });

  it("a device token without the memory's key can neither stream nor answer", async () => {
    const memory = await fakeLink(server.base, ann.token);
    const forged = await newKeyPair();
    // Another sign-in of the same person, but no key: no stream, no results, no requests.
    const second = await signInComputer(server.base, ann.cookie, 'another laptop');
    const noKey = await memory.open(newCallId(), ann.token, forged.privateKey);
    expect(noKey.status).toBe(403);
    expect((await memory.open(newCallId(), second.token)).status).toBe(409);
    const live = track(await memory.open());
    expect(live.status).toBe(200);
    expect((await memory.answer('nothing', { ok: true, value: 1 }, second.token)).status).toBe(409);
    expect((await memory.request('a'.repeat(43), second.token)).status).toBe(409);
    // Another person: as if the memory did not exist.
    expect(
      (await memory.v1('GET', `links/${memory.link}/stream`, undefined, eve.token)).status,
    ).toBe(404);
    expect((await memory.answer('nothing', { ok: true, value: 1 }, eve.token)).status).toBe(404);
    expect((await memory.request('a'.repeat(43), eve.token)).status).toBe(404);
    // With the key, the other sign-in can take the memory over (it registers again).
    expect((await memory.register(second.token)).status).toBe(200);
    expect((await memory.answer('nothing', { ok: true, value: 1 })).status).toBe(409);
  });
});

describe('calls and feeds', () => {
  it('relays a signed call and its answer, quick or slow', async () => {
    const memory = await fakeLink(server.base, ann.token);
    const nonce = newCallId();
    track(await memory.open(nonce));
    const browser = await fakeBrowser(server.base, ann.cookie);
    const page = track(await browser.stream());
    // The page sees the memory online, with its nonce and clock.
    const presence = await page.next(
      'presence',
      (d) => d.link === memory.link && d.online === true,
    );
    expect(presence.data.nonce).toBe(nonce);
    expect(Number(presence.data.clock)).toBeGreaterThan(Date.now() - 60_000);
    const quick = browser.call(memory.link, nonce, 'memory/list', { limit: 3 });
    const frame = await memory.stream.next('call');
    // The memory gets the exact bytes the browser signed, and the browser's key id.
    const envelope = String(frame.data.envelope);
    expect(await verifyText(browser.key, envelope, String(frame.data.sig))).toBe(true);
    expect(frame.data.key).toBe(browser.id);
    expect(JSON.parse(envelope)).toMatchObject({ op: 'memory/list', args: { limit: 3 } });
    await memory.answer(String(frame.data.call), { ok: true, value: { items: ['one'] } });
    expect((await quick).body).toEqual({ result: { ok: true, value: { items: ['one'] } } });
    // A slow one answers "pending"; the result is announced on the stream and fetched once.
    const slow = await browser.call(memory.link, nonce, 'memory/curate');
    const call = (await memory.stream.next('call', (d) => d.call !== frame.data.call)).data.call;
    expect(slow.body).toEqual({ pending: call });
    await memory.answer(String(call), { ok: false, error: { message: 'No model here.' } });
    await page.next('result', (d) => d.call === call);
    const fetched = await browser.app('GET', `links/${memory.link}/calls/${String(call)}`);
    expect(fetched.body).toEqual({ result: { ok: false, error: { message: 'No model here.' } } });
    expect((await browser.app('GET', `links/${memory.link}/calls/${String(call)}`)).status).toBe(
      404,
    );
  });

  it('fails calls in flight when the computer goes offline, and refuses new ones', async () => {
    const memory = await fakeLink(server.base, ann.token);
    const nonce = newCallId();
    const stream = await memory.open(nonce);
    const browser = await fakeBrowser(server.base, ann.cookie);
    const waiting = browser.call(memory.link, nonce, 'memory/list');
    await stream.next('call');
    await stream.close();
    expect((await waiting).body).toMatchObject({
      result: { ok: false, error: { code: 'OFFLINE' } },
    });
    const later = await browser.call(memory.link, nonce, 'memory/list');
    expect(later.status).toBe(409);
    expect(later.body.error?.message).toMatch(/offline/);
  });

  it('delivers a feed to the page that asked, and stops it when the page goes', async () => {
    const memory = await fakeLink(server.base, ann.token);
    const nonce = newCallId();
    track(await memory.open(nonce));
    const browser = await fakeBrowser(server.base, ann.cookie);
    const page = await browser.stream();
    const stream = String((await page.next('hello')).data.stream);
    const sub = await browser.app<{ sub: string }>('POST', `links/${memory.link}/subscriptions`, {
      stream,
      ...(await browser.sign(memory.link, nonce, 'subscribe', { topic: 'events' })),
    });
    expect(sub.status).toBe(200);
    const asked = await memory.stream.next('subscribe');
    expect(asked.data.sub).toBe(sub.body.sub);
    await memory.feed([{ sub: sub.body.sub, events: [{ type: 'memory.changed' }] }]);
    const fed = await page.next('feed');
    expect(fed.data).toEqual({ sub: sub.body.sub, events: [{ type: 'memory.changed' }] });
    await page.close();
    await memory.stream.next('unsubscribe', (d) => d.sub === sub.body.sub);
    // A feed on someone else's stream is refused.
    const eves = await fakeBrowser(server.base, eve.cookie);
    expect(
      (
        await eves.app('POST', `links/${memory.link}/subscriptions`, {
          stream,
          ...(await eves.sign(memory.link, nonce, 'subscribe', {})),
        })
      ).status,
    ).toBe(404);
  });

  it('a page that stops reading is told it fell behind, then closed', async () => {
    const memory = await fakeLink(server.base, ann.token);
    const nonce = newCallId();
    track(await memory.open(nonce));
    const browser = await fakeBrowser(server.base, ann.cookie);
    // A page stream read up to its hello, then not at all (a phone on a slow link): a raw
    // socket, so nothing reads on behind the test's back.
    const url = new URL(`${server.base}/app/api/stream`);
    const socket = connect(Number(url.port), url.hostname);
    let data = '';
    const closed = new Promise<void>((resolve) => socket.on('close', () => resolve()));
    socket.setEncoding('utf8');
    socket.write(
      `GET ${url.pathname} HTTP/1.1\r\nhost: ${url.host}\r\ncookie: ${ann.cookie}\r\nconnection: close\r\n\r\n`,
    );
    await new Promise<void>((resolve) => {
      const read = (chunk: string) => {
        data += chunk;
        if (/event: hello\ndata: .*\n/.test(data)) {
          socket.pause();
          socket.off('data', read);
          resolve();
        }
      };
      socket.on('data', read);
    });
    const stream = String(JSON.parse(/event: hello\ndata: (.*)/.exec(data)![1]!).stream);
    const sub = await browser.app<{ sub: string }>('POST', `links/${memory.link}/subscriptions`, {
      stream,
      ...(await browser.sign(memory.link, nonce, 'subscribe', { topic: 'session', session: 's1' })),
    });
    expect(sub.status).toBe(200);
    // Far more than the browser buffer and what the sockets hold.
    const text = 'x'.repeat(200 * 1024);
    for (let i = 0; i < 160; i++)
      await memory.feed([{ sub: sub.body.sub, events: [{ type: 's.live', n: i + 1, text }] }]);
    socket.on('data', (chunk: string) => (data += chunk));
    socket.resume();
    await closed;
    expect(data).toContain('event: behind\ndata: {}');
    expect(data.split('event: feed').length - 1).toBeLessThan(160);
  }, 60_000);

  it('another account sees and reaches none of it', async () => {
    const memory = await fakeLink(server.base, ann.token);
    const nonce = newCallId();
    track(await memory.open(nonce));
    const eves = await fakeBrowser(server.base, eve.cookie);
    expect((await eves.app<{ links: unknown[] }>('GET', 'links')).body.links).toEqual([]);
    expect((await eves.call(memory.link, nonce, 'memory/list')).status).toBe(404);
    expect((await eves.app('GET', `links/${memory.link}/calls/x`)).status).toBe(404);
    expect((await eves.app('DELETE', `links/${memory.link}/subscriptions/x`)).status).toBe(404);
    const page = track(await eves.stream());
    await page.next('hello');
    await new Promise((r) => setTimeout(r, 200));
    expect(page.frames.filter((f) => f.event === 'presence')).toEqual([]);
  });

  it('team sync keeps its own limits while remote use is busy', async () => {
    const memory = await fakeLink(server.base, ann.token);
    track(await memory.open());
    for (let i = 0; i < 150; i++) expect((await memory.feed([])).status).toBe(200);
    const me = await memory.v1('GET', 'me');
    expect(me.status).toBe(200);
  });
});

describe('pairing', () => {
  it('a code: the browser files its key, the computer the code was typed at confirms', async () => {
    const memory = await fakeLink(server.base, ann.token);
    track(await memory.open());
    const browser = await fakeBrowser(server.base, ann.cookie);
    const code = newPairCode();
    const lookup = await pairLookup(code);
    const mac = await browserProof(code, lookup, browser.key);
    expect(
      (await browser.app('POST', 'requests', { lookup, key: browser.key, label: 'Phone', mac }))
        .status,
    ).toBe(200);
    expect((await browser.app('GET', `requests/${lookup}`)).body).toEqual({ waiting: true });
    // Nothing can be listed: without the code there is no lookup to ask for.
    expect((await memory.request(await pairLookup(newPairCode()))).status).toBe(404);
    // Another person's computer cannot fetch it even with the lookup.
    const eves = await fakeLink(server.base, eve.token);
    track(await eves.open());
    expect((await eves.request(lookup)).status).toBe(404);
    // The computer the code was typed at fetches it, checks it, and answers with its own proof.
    const filed = await memory.request(lookup);
    expect(filed.body).toEqual({ key: browser.key, label: 'Phone', mac });
    const mac2 = await computerProof(code, lookup, browser.key, memory.key, memory.link);
    expect((await memory.confirm(lookup, { mac: mac2 })).status).toBe(200);
    const paired = await browser.app<{ paired: Record<string, string> }>(
      'GET',
      `requests/${lookup}`,
    );
    expect(paired.body.paired).toMatchObject({
      link: memory.link,
      computerKey: memory.key,
      mac: mac2,
    });
    // The browser checks it with the code: the server could not have made it up.
    expect(
      await computerProof(
        code,
        lookup,
        browser.key,
        paired.body.paired.computerKey!,
        paired.body.paired.link!,
      ),
    ).toBe(paired.body.paired.mac);
    expect((await browser.app('GET', `requests/${lookup}`)).status).toBe(404);
  });

  it('one click: the computer announces, the browser answers, the computer accepts or refuses', async () => {
    const memory = await fakeLink(server.base, ann.token);
    track(await memory.open());
    const browser = await fakeBrowser(server.base, ann.cookie);
    const secret = 'a-secret-only-the-computer-and-the-browser-know';
    const lookup = await pairLookup(secret);
    expect((await memory.announce(lookup)).status).toBe(200);
    const mac = await browserProof(secret, lookup, browser.key);
    const answer = browser.app<{ link: string; computerKey: string; mac: string }>(
      'POST',
      `requests/${lookup}/answer`,
      { key: browser.key, label: 'This laptop', mac },
    );
    const frame = await memory.stream.next('pair');
    expect(frame.data).toEqual({ lookup, key: browser.key, label: 'This laptop', mac });
    const mac2 = await computerProof(secret, lookup, browser.key, memory.key, memory.link);
    await memory.confirm(lookup, { mac: mac2 });
    expect((await answer).body).toMatchObject({
      link: memory.link,
      computerKey: memory.key,
      mac: mac2,
    });
    // Another person cannot answer someone's pairing.
    const again = await pairLookup('second');
    await memory.announce(again);
    const eves = await fakeBrowser(server.base, eve.cookie);
    expect(
      (await eves.app('POST', `requests/${again}/answer`, { key: eves.key, mac: 'x'.repeat(43) }))
        .status,
    ).toBe(404);
    // Three refusals close a pairing.
    for (let i = 0; i < 3; i++) {
      const refused = browser.app('POST', `requests/${again}/answer`, {
        key: browser.key,
        mac: 'y'.repeat(43),
      });
      await memory.stream.next(
        'pair',
        (d) =>
          d.mac === 'y'.repeat(43) &&
          memory.stream.frames.filter((f) => f.event === 'pair').length >= 2 + i,
      );
      await memory.confirm(again, { refused: true });
      expect((await refused).status).toBe(403);
    }
    expect(
      (await browser.app('POST', `requests/${again}/answer`, { key: browser.key, mac })).status,
    ).toBe(404);
  });
});

describe('ending', () => {
  it('signing the computer out in the dashboard ends its stream at once and unlinks it', async () => {
    const laptop = await signInComputer(server.base, ann.cookie, 'old laptop');
    const memory = await fakeLink(server.base, laptop.token);
    const stream = await memory.open();
    const browser = await fakeBrowser(server.base, ann.cookie);
    const before = (await browser.app<{ links: { id: string }[] }>('GET', 'links')).body.links;
    expect(before.map((l) => l.id)).toContain(memory.link);
    expect((await browser.app('DELETE', `devices/${tokenId(laptop.token)}`)).status).toBe(200);
    await stream.done;
    expect(stream.ended).toBe(true);
    const after = (await browser.app<{ links: { id: string }[] }>('GET', 'links')).body.links;
    expect(after.map((l) => l.id)).not.toContain(memory.link);
  });

  it('a second daemon replaces the first; the first coming back is a second copy', async () => {
    const memory = await fakeLink(server.base, ann.token);
    const first = await memory.open('first-daemon');
    const second = track(await memory.open('second-daemon'));
    await first.next('replaced');
    const back = await memory.open('first-daemon');
    expect(back.status).toBe(409);
    await second.next('conflict');
    // Reconnecting as the same daemon is fine.
    const again = track(await memory.open('second-daemon'));
    expect(again.status).toBe(200);
  });

  it('remote use turned off at the computer closes its stream', async () => {
    const memory = await fakeLink(server.base, ann.token);
    const stream = await memory.open();
    expect((await memory.register(ann.token, undefined, 'off')).status).toBe(200);
    await stream.next('ended');
    expect((await memory.open()).status).toBe(409);
  });
});

describe('nothing relayed is kept', () => {
  it('a canary passed both ways is in no file of the server and in no log', async () => {
    const canary = `canary-${newCallId()}`;
    const written: string[] = [];
    const write = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
      written.push(String(chunk));
      return (write as (...a: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof process.stderr.write;
    try {
      const memory = await fakeLink(server.base, ann.token);
      const nonce = newCallId();
      track(await memory.open(nonce));
      const browser = await fakeBrowser(server.base, ann.cookie);
      const text = `${canary} <script>alert(1)</script> ' OR 1=1; -- rm -rf /`;
      const call = browser.call(memory.link, nonce, 'memory/edit', { id: 1, text });
      const frame = await memory.stream.next('call');
      await memory.answer(String(frame.data.call), { ok: true, value: { text } });
      expect(JSON.stringify((await call).body)).toContain(canary);
      // Malformed requests carrying it.
      await fetch(`${server.base}/app/api/links/${memory.link}/call`, {
        method: 'POST',
        headers: {
          cookie: ann.cookie,
          origin: server.base,
          'x-mypi-csrf': '1',
          'content-type': 'application/json',
        },
        body: `{"envelope": "${canary}`,
      });
      await memory.v1('POST', `links/${memory.link}/results`, {
        session: memory.session,
        call: canary,
        result: canary,
      });
      await fetch(`${server.base}/v1/links/${canary}%E0%A4%A/results`, {
        method: 'POST',
        headers: { authorization: `Bearer ${ann.token}` },
        body: canary,
      });
      server.ctx.db.exec('PRAGMA wal_checkpoint(PASSIVE)');
      const folder = join(dir.path, 'server');
      const files = readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => join(e.parentPath, e.name));
      expect(files.length).toBeGreaterThan(0);
      for (const file of files) expect(readFileSync(file).includes(canary)).toBe(false);
    } finally {
      process.stderr.write = write;
    }
    expect(written.join('')).not.toContain(canary);
  });
});

describe('where it is offered', () => {
  it('a team server has no remote use unless asked for', async () => {
    const team = await tempDir();
    const { startServer } = await import('@mypi/platform');
    const { freePort } = await import('../helpers/cloud.js');
    const port = await freePort();
    const off = await startServer({ dir: join(team.path, 'off'), port, name: 'Acme' });
    try {
      const info = (await (await fetch(`http://127.0.0.1:${port}/v1/info`)).json()) as {
        features: string[];
      };
      expect(info.features).not.toContain('remote');
      const res = await fetch(`http://127.0.0.1:${port}/v1/links/challenge`, {
        method: 'POST',
        headers: { authorization: `Bearer ${ann.token}` },
      });
      expect([401, 404]).toContain(res.status);
    } finally {
      await off.close();
    }
    const port2 = await freePort();
    const on = await startServer({
      dir: join(team.path, 'on'),
      port: port2,
      name: 'Acme',
      remote: true,
    });
    try {
      const info = (await (await fetch(`http://127.0.0.1:${port2}/v1/info`)).json()) as {
        features: string[];
      };
      expect(info.features).toContain('remote');
    } finally {
      await on.close();
      await team.cleanup();
    }
  });
  it('MyPi Cloud offers it', async () => {
    const info = (await (await fetch(`${server.base}/v1/info`)).json()) as { features: string[] };
    expect(info.features).toContain('remote');
  });
});
