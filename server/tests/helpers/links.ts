// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Stand-ins for remote use: a memory on a computer (a link) and a paired browser, in Node, built
// on the protocol's own signing code. They talk to a real platform over HTTP.
import {
  exportPublicKey,
  keyId,
  newCallId,
  newKeyPair,
  registerProofText,
  signText,
  streamProofText,
  type RemoteResult,
} from '@mypi/protocol';

export interface Frame {
  event: string;
  data: Record<string, unknown>;
}
/** Read a server-sent event stream; frames collect in order and can be waited for. */
export async function openSse(url: string, headers: Record<string, string>) {
  const abort = new AbortController();
  const res = await fetch(url, { headers, signal: abort.signal });
  const frames: Frame[] = [];
  const waiters: { want: (f: Frame) => boolean; resolve: (f: Frame) => void }[] = [];
  let ended = false;
  const done = (async () => {
    if (!res.ok || !res.body) return;
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        buffer += decoder.decode(chunk, { stream: true });
        let end: number;
        while ((end = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const event = /^event: (.*)$/m.exec(block)?.[1];
          const data = /^data: (.*)$/m.exec(block)?.[1];
          if (!event || !data) continue;
          const frame = { event, data: JSON.parse(data) as Record<string, unknown> };
          frames.push(frame);
          for (const w of waiters.splice(0)) {
            if (w.want(frame)) w.resolve(frame);
            else waiters.push(w);
          }
        }
      }
    } catch {
      /* aborted */
    }
    ended = true;
  })();
  return {
    status: res.status,
    res,
    frames,
    get ended() {
      return ended;
    },
    /** The first frame (seen or coming) that matches, within `ms`. */
    next(event: string, match: (data: Record<string, unknown>) => boolean = () => true, ms = 5000) {
      const want = (f: Frame) => f.event === event && match(f.data);
      const seen = frames.find(want);
      if (seen) return Promise.resolve(seen);
      return new Promise<Frame>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`no ${event} frame within ${ms} ms`)), ms);
        waiters.push({
          want,
          resolve: (f) => {
            clearTimeout(timer);
            resolve(f);
          },
        });
      });
    },
    async close() {
      abort.abort();
      await done;
    },
    done,
  };
}
export type Sse = Awaited<ReturnType<typeof openSse>>;

const device = (token: string) => ({
  authorization: `Bearer ${token}`,
  'content-type': 'application/json',
  'x-mypi-api': '2',
});
async function v1<T = Record<string, unknown>>(
  base: string,
  token: string,
  method: string,
  path: string,
  body?: unknown,
) {
  const res = await fetch(`${base}/v1/${path}`, {
    method,
    headers: device(token),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as T };
}
/** A memory on a computer: its own key, registered and (once opened) streaming. */
export async function fakeLink(
  base: string,
  token: string,
  options: { memory?: string; mode?: string; ops?: string[] } = {},
) {
  const keys = await newKeyPair();
  const key = await exportPublicKey(keys.publicKey);
  const challenge = async (as = token) =>
    String((await v1<{ challenge: string }>(base, as, 'POST', 'links/challenge')).body.challenge);
  const register = async (as = token, signer = keys.privateKey, mode = options.mode ?? 'full') => {
    const c = await challenge(as);
    return v1<{ link: string; error?: { message: string } }>(base, as, 'POST', 'links', {
      challenge: c,
      key,
      proof: await signText(signer, registerProofText(c)),
      memory: options.memory ?? 'Work',
      version: '0.17.0',
      ops: options.ops ?? ['memory/list', 'memory/edit', 'research/launch'],
      mode,
    });
  };
  const first = await register();
  if (first.status !== 200)
    throw new Error(`register: ${first.status} ${JSON.stringify(first.body)}`);
  const link = first.body.link;
  let session = '';
  let stream: Sse | undefined;
  /** Open the stream for one daemon process (its nonce). */
  const open = async (nonce = newCallId(), as = token, signer = keys.privateKey) => {
    const c = await challenge(as);
    const proof = await signText(signer, streamProofText(c, link, nonce));
    const query = new URLSearchParams({ challenge: c, nonce, proof, clock: String(Date.now()) });
    const sse = await openSse(`${base}/v1/links/${link}/stream?${query}`, device(as));
    if (sse.status === 200) {
      stream = sse;
      session = String((await sse.next('hello')).data.session);
    }
    return sse;
  };
  return {
    key,
    keys,
    link,
    register,
    open,
    get stream() {
      return stream!;
    },
    get session() {
      return session;
    },
    /** Answer a call frame. */
    answer: (call: string, result: RemoteResult, as = token) =>
      v1(base, as, 'POST', `links/${link}/results`, { session, call, result }),
    feed: (batches: { sub: string; events?: unknown[]; ended?: string }[], as = token) =>
      v1(base, as, 'POST', `links/${link}/events`, { session, batches }),
    announce: (lookup: string) =>
      v1(base, token, 'POST', `links/${link}/pairings`, { session, lookup }),
    request: (lookup: string, as = token) =>
      v1(base, as, 'GET', `links/${link}/requests/${lookup}`),
    confirm: (lookup: string, body: Record<string, unknown>, as = token) =>
      v1(base, as, 'POST', `links/${link}/requests/${lookup}`, { session, ...body }),
    v1: (method: string, path: string, body?: unknown, as = token) =>
      v1(base, as, method, path, body),
  };
}
export type FakeLink = Awaited<ReturnType<typeof fakeLink>>;

/** A browser signed in to the dashboard, with its own pairing key. */
export async function fakeBrowser(base: string, cookie: string) {
  const keys = await newKeyPair();
  const key = await exportPublicKey(keys.publicKey);
  const id = await keyId(key);
  const app = async <T = Record<string, unknown>>(method: string, path: string, body?: unknown) => {
    const res = await fetch(`${base}/app/api/${path}`, {
      method,
      headers: {
        cookie,
        'content-type': 'application/json',
        ...(method === 'GET' ? {} : { origin: base, 'x-mypi-csrf': '1' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as T };
  };
  /** A signed envelope for `op`. */
  const sign = async (
    link: string,
    nonce: string,
    op: string,
    args: Record<string, unknown> = {},
  ) => {
    const envelope = JSON.stringify({
      v: 1,
      link,
      nonce,
      id: newCallId(),
      op,
      args,
      at: Date.now(),
    });
    return { key: id, envelope, sig: await signText(keys.privateKey, envelope) };
  };
  return {
    key,
    id,
    keys,
    app,
    sign,
    stream: () => openSse(`${base}/app/api/stream`, { cookie }),
    call: async (link: string, nonce: string, op: string, args: Record<string, unknown> = {}) =>
      app<{ result?: RemoteResult; pending?: string; error?: { message: string } }>(
        'POST',
        `links/${link}/call`,
        await sign(link, nonce, op, args),
      ),
  };
}
export type FakeBrowser = Awaited<ReturnType<typeof fakeBrowser>>;
