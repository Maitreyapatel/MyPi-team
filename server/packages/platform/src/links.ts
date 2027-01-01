// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Remote use: the hub between one memory on someone's computer (a link) and the browsers that
// person paired with it. Signed calls go one way and answers come back. What passes through is
// held in memory only, for as long as a call takes: never written to the database or a log.
// The browser and the memory check each other; this server only routes. It cannot sign a call,
// pose as a memory (that needs the memory's key), or learn a pairing secret.
import type { ServerResponse } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import {
  REMOTE_LIMITS,
  REMOTE_TIMES,
  registerProofText,
  streamProofText,
  verifyText,
  type LinkView,
  type PresenceFrame,
  type RemoteMode,
  type RemoteResult,
  type SignedCall,
} from '@mypi/protocol';
import { audit, now, type Db, type Row } from './db.js';
import { ApiError } from './ctx.js';
import { forgetGoneDefault } from './default-computer.js';
import { endStream, writeStream } from './streams.js';

const fresh = (bytes = 16) => randomBytes(bytes).toString('base64url');
/** A link's id: the same person and key always give the same id. */
export const linkId = (user: string, key: string) =>
  createHash('sha256').update(`${user}|${key}`).digest('base64url').slice(0, 22);
const fail = (status: number, message: string): never => {
  throw new ApiError(status, message);
};
const MODES: RemoteMode[] = ['off', 'view', 'full'];
/** Limits on what the hub holds at once. */
const CAPS = {
  linksPerUser: 20,
  pendingPerLink: 32,
  browserStreamsPerUser: 16,
  /**
   * A browser that does not read its stream is told it fell behind and closed past this; it
   * reconnects and resubscribes from what it has (a live session's page reloads what it missed).
   */
  browserBuffer: 2 * 1024 * 1024,
  /** A computer that does not read its stream is closed past this. */
  linkBuffer: 8 * 1024 * 1024,
  /** Everything relayed and not yet delivered (calls, results, and feeds browsers have not read), in bytes. */
  total: 64 * 1024 * 1024,
  /** Of that, one person's part (0.35.1): nobody's calls or unread feeds take the rest from others. */
  perUser: 16 * 1024 * 1024,
  challenges: 10_000,
  pairingsPerLink: 5,
  requestsPerUser: 5,
  subsPerStream: 32,
} as const;
/** How long the call route waits before answering "pending" (the answer then comes on the stream). */
const QUICK = 2_000;
/** A call the computer never answers fails after this (its own limit is 10 minutes at most). */
const CALL_LIMIT = 11 * 60_000;

interface LinkStream {
  link: string;
  user: string;
  token: string;
  nonce: string;
  session: string;
  /** The computer's clock when it connected, and when that was here. */
  clock: number;
  at: number;
  res: ServerResponse;
}
interface BrowserStream {
  id: string;
  user: string;
  token: string;
  res: ServerResponse;
  subs: Set<string>;
}
interface Pending {
  link: string;
  user: string;
  size: number;
  timer: ReturnType<typeof setTimeout>;
  /** Set while the browser's request still waits for a quick answer. */
  quick?: ((result: RemoteResult) => void) | undefined;
}
interface Done {
  link: string;
  user: string;
  result: RemoteResult;
  size: number;
  until: number;
}
interface Pairing {
  link: string;
  user: string;
  until: number;
  tries: number;
  answer?: ((reply: { mac: string } | { refused: true }) => void) | undefined;
}
interface Request {
  user: string;
  key: string;
  label: string;
  mac: string;
  until: number;
  paired?: { link: string; computerKey: string; label: string; mac: string };
}
/** One server-sent event. */
const sse = (res: ServerResponse, event: string, data: unknown) =>
  writeStream(res, `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
const ping = (res: ServerResponse) => writeStream(res, ': ping\n\n');
const openStream = (res: ServerResponse) => {
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-store',
    'x-accel-buffering': 'no',
    connection: 'keep-alive',
  });
};
const str = (body: Record<string, unknown>, key: string, max: number, pattern = /^[\w-]+$/) => {
  const value = body[key];
  if (typeof value !== 'string' || !value || value.length > max || !pattern.test(value))
    fail(400, `Missing or bad "${key}".`);
  return value as string;
};
const label = (value: unknown) =>
  typeof value === 'string'
    ? value
        .replace(/[\p{C}]/gu, '')
        .slice(0, REMOTE_LIMITS.label)
        .trim()
    : '';

export class Links {
  private links = new Map<string, LinkStream>();
  private browsers = new Map<string, BrowserStream>();
  private pending = new Map<string, Pending>();
  private done = new Map<string, Done>();
  private subs = new Map<string, { link: string; stream: string }>();
  private challenges = new Map<string, { token: string; until: number }>();
  private pairings = new Map<string, Pairing>();
  private requests = new Map<string, Request>();
  /** Nonces replaced by another daemon of the same link, and when: a second copy shows up again. */
  private replaced = new Map<string, number>();
  private bytes = 0;
  private timer = setInterval(() => this.tick(), 25_000);
  constructor(private db: Db) {
    this.timer.unref();
  }

  // The computer's side.
  /** A single-use challenge for this sign-in, valid two minutes. */
  challenge(token: string) {
    if (this.challenges.size >= CAPS.challenges) this.expire();
    if (this.challenges.size >= CAPS.challenges) fail(503, 'Too busy. Try again in a minute.');
    const challenge = fresh(24);
    this.challenges.set(challenge, { token, until: now() + 120_000 });
    return { challenge };
  }
  private take(challenge: unknown, token: string) {
    const found = typeof challenge === 'string' ? this.challenges.get(challenge) : undefined;
    // Only the sign-in that asked for a challenge can use it (up), and only once.
    if (!found || found.token !== token || found.until < now())
      return fail(400, 'That challenge is unknown or expired. Ask for a new one.');
    this.challenges.delete(challenge as string);
    return challenge as string;
  }
  /** Register a memory, or update it, with a proof that the caller holds its key. */
  async register(user: Row, token: Row, body: Record<string, unknown>) {
    const challenge = this.take(body.challenge, String(token.id));
    const key = str(body, 'key', 200);
    const proof = str(body, 'proof', 200);
    if (!(await verifyText(key, registerProofText(challenge), proof)))
      fail(403, 'The proof does not match that key.');
    const mode = MODES.includes(body.mode as RemoteMode) ? (body.mode as RemoteMode) : 'off';
    const ops = Array.isArray(body.ops)
      ? body.ops
          .filter(
            (op): op is string => typeof op === 'string' && /^[a-z][a-z0-9/-]{0,80}$/.test(op),
          )
          .slice(0, 400)
      : [];
    const version = /^\d{1,4}\.\d{1,4}\.\d{1,4}[\w.+-]{0,24}$/.test(String(body.version))
      ? String(body.version)
      : '0.0.0';
    const memory = label(body.memory) || 'MyPi';
    const me = String(user.id);
    const id = linkId(me, key);
    const known = this.db.prepare('SELECT id FROM links WHERE id = ?').get(id);
    if (!known) {
      const count = this.db
        .prepare('SELECT COUNT(*) AS n FROM links WHERE user = ?')
        .get(me) as Row;
      if (Number(count.n) >= CAPS.linksPerUser)
        fail(409, 'This account has too many memories linked. Sign out an old computer first.');
    }
    this.db
      .prepare(
        `INSERT INTO links(id, user, token, key, computer, memory, version, ops, mode, created, last_seen)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET token = excluded.token, computer = excluded.computer,
           memory = excluded.memory, version = excluded.version, ops = excluded.ops,
           mode = excluded.mode, last_seen = excluded.last_seen`,
      )
      .run(
        id,
        me,
        String(token.id),
        key,
        label(token.label) || 'A computer',
        memory,
        version,
        JSON.stringify(ops),
        mode,
        now(),
        now(),
      );
    if (!known) audit(this.db, me, 'link.add', { target: id });
    // A mode or op change reaches open dashboards at once.
    const stream = this.links.get(id);
    if (stream) this.presence(me, id);
    if (mode === 'off') this.endLink(id, 'Remote use was turned off on this computer.');
    return { link: id };
  }
  /** The link row of this caller, or 404; and it must be registered by this very sign-in. */
  own(user: Row, token: Row, link: string) {
    const row = this.db
      .prepare('SELECT * FROM links WHERE id = ? AND user = ?')
      .get(link, String(user.id)) as Row | undefined;
    if (!row) return fail(404, 'No such memory.');
    if (row.token !== token.id) fail(409, 'Register this memory again with this sign-in.');
    return row;
  }
  /** Open the computer's stream, with a fresh proof for this daemon process. */
  async attach(user: Row, token: Row, link: string, query: URLSearchParams, res: ServerResponse) {
    const row = this.own(user, token, link);
    if (row.mode === 'off') fail(409, 'Remote use is off for this memory.');
    const challenge = this.take(query.get('challenge'), String(token.id));
    const nonce = query.get('nonce') ?? '';
    if (!/^[\w-]{8,64}$/.test(nonce)) fail(400, 'Missing or bad "nonce".');
    const proof = query.get('proof') ?? '';
    if (!(await verifyText(String(row.key), streamProofText(challenge, link, nonce), proof)))
      fail(403, 'The proof does not match this memory.');
    const clock = Number(query.get('clock'));
    // A daemon this one replaced comes back: two copies of the memory run (a copied data folder).
    const was = this.replaced.get(`${link}|${nonce}`);
    const current = this.links.get(link);
    if (was && now() - was < 600_000 && current && current.nonce !== nonce) {
      sse(current.res, 'conflict', { message: 'Another copy of this memory tried to connect.' });
      fail(409, 'Another copy of this memory is connected. Use one copy, or set this one up anew.');
    }
    if (current) {
      if (current.nonce !== nonce) {
        this.replaced.set(`${link}|${current.nonce}`, now());
        sse(current.res, 'replaced', {});
      }
      this.detach(current, 'replaced');
    }
    const stream: LinkStream = {
      link,
      user: String(user.id),
      token: String(token.id),
      nonce,
      session: fresh(),
      clock: Number.isFinite(clock) && clock > 0 ? clock : now(),
      at: now(),
      res,
    };
    openStream(res);
    sse(res, 'hello', { session: stream.session });
    this.links.set(link, stream);
    res.on('close', () => {
      if (this.links.get(link) === stream) this.detach(stream, 'offline');
    });
    this.seen(link);
    this.presence(stream.user, link);
  }
  /** The stream this request belongs to: the current one of this link, from this sign-in. */
  private session(token: Row, link: string, session: unknown) {
    const stream = this.links.get(link);
    if (!stream || stream.session !== session || stream.token !== token.id)
      fail(409, 'This stream is not the current one. Reconnect.');
    return stream!;
  }
  /** The computer's answer to a call. */
  result(token: Row, link: string, body: Record<string, unknown>) {
    this.session(token, link, body.session);
    const call = typeof body.call === 'string' ? body.call : '';
    const pending = this.pending.get(call);
    if (!pending || pending.link !== link) return { ok: false };
    const result = readResult(body.result);
    this.settle(call, pending, result);
    return { ok: true };
  }
  /** Events for the browsers that subscribed. */
  events(token: Row, link: string, body: Record<string, unknown>) {
    this.session(token, link, body.session);
    const batches = Array.isArray(body.batches) ? body.batches : [];
    for (const batch of batches as { sub?: unknown; events?: unknown; ended?: unknown }[]) {
      const sub = typeof batch.sub === 'string' ? this.subs.get(batch.sub) : undefined;
      if (!sub || sub.link !== link) continue;
      const browser = this.browsers.get(sub.stream);
      if (!browser) continue;
      if (typeof batch.ended === 'string') {
        sse(browser.res, 'ended', { sub: batch.sub, message: batch.ended.slice(0, 300) });
        this.forgetSub(String(batch.sub));
        continue;
      }
      if (Array.isArray(batch.events))
        this.toBrowser(browser, 'feed', { sub: batch.sub, events: batch.events });
    }
    return { ok: true };
  }
  /** The computer opened a one-click pairing (only its `lookup`; the secret stays there). */
  announce(token: Row, link: string, body: Record<string, unknown>) {
    const stream = this.session(token, link, body.session);
    const lookup = str(body, 'lookup', 64);
    const open = [...this.pairings.values()].filter((p) => p.link === link && p.until > now());
    if (open.length >= CAPS.pairingsPerLink) fail(429, 'Too many pairings open at once.');
    if (this.pairings.has(lookup)) fail(409, 'That pairing exists already.');
    this.pairings.set(lookup, {
      link,
      user: stream.user,
      until: now() + REMOTE_TIMES.pairing,
      tries: 0,
    });
    return { ok: true };
  }
  /** Code pairing: the request a browser filed under this lookup, for the same person only. */
  findRequest(user: Row, token: Row, link: string, lookup: string) {
    this.own(user, token, link);
    const request = this.requests.get(lookup);
    if (!request || request.user !== user.id || request.until < now() || request.paired)
      return fail(404, 'No browser is waiting with that code. Check the code, or start again.');
    return { key: request.key, label: request.label, mac: request.mac };
  }
  /** The computer's reply to a pairing: its proof, or a refusal (the browser's proof was wrong). */
  confirm(user: Row, token: Row, link: string, lookup: string, body: Record<string, unknown>) {
    const row = this.own(user, token, link);
    this.session(token, link, body.session);
    const refused = body.refused === true;
    const mac = refused ? '' : str(body, 'mac', 100);
    const pairing = this.pairings.get(lookup);
    if (pairing && pairing.link === link) {
      if (refused) {
        pairing.tries++;
        if (pairing.tries >= 3) this.pairings.delete(lookup);
      } else this.pairings.delete(lookup);
      pairing.answer?.(refused ? { refused: true } : { mac });
      pairing.answer = undefined;
      return { ok: true };
    }
    const request = this.requests.get(lookup);
    if (!request || request.user !== user.id) return fail(404, 'No such pairing.');
    if (refused) this.requests.delete(lookup);
    else {
      request.paired = {
        link,
        computerKey: String(row.key),
        label: `${String(row.computer)} · ${String(row.memory)}`,
        mac,
      };
      audit(this.db, String(user.id), 'link.pair', { target: link });
    }
    return { ok: true };
  }
  /** Unregister a memory (remote use off, sign-out). */
  remove(user: Row, token: Row, link: string) {
    this.own(user, token, link);
    this.db.prepare('DELETE FROM links WHERE id = ?').run(link);
    forgetGoneDefault(this.db, String(user.id));
    this.endLink(link, 'This memory was unlinked.');
    return { ok: true };
  }

  // The browser's side.
  /** The person's memories, as the dashboard lists them. */
  views(user: string): LinkView[] {
    const rows = this.db
      .prepare('SELECT * FROM links WHERE user = ? ORDER BY computer, memory')
      .all(user) as Row[];
    return rows.map((row) => this.view(row));
  }
  private view(row: Row): LinkView {
    const stream = this.links.get(String(row.id));
    return {
      id: String(row.id),
      computer: String(row.computer),
      memory: String(row.memory),
      online: !!stream,
      lastSeen: Number(row.last_seen) || null,
      version: String(row.version),
      mode: row.mode as RemoteMode,
      ops: JSON.parse(String(row.ops)) as string[],
      nonce: stream?.nonce ?? null,
      clock: stream ? stream.clock + (now() - stream.at) : null,
      key: String(row.key),
    };
  }
  /** The browser's stream: presence of each memory, feed events, results that took long. */
  browser(user: string, token: string, res: ServerResponse) {
    const mine = [...this.browsers.values()].filter((b) => b.user === user);
    for (const old of mine.slice(0, Math.max(0, mine.length - CAPS.browserStreamsPerUser + 1)))
      endStream(old.res);
    const stream: BrowserStream = { id: fresh(), user, token, res, subs: new Set() };
    openStream(res);
    sse(res, 'hello', { stream: stream.id });
    for (const view of this.views(user)) sse(res, 'presence', presenceOf(view));
    this.browsers.set(stream.id, stream);
    res.on('close', () => {
      this.browsers.delete(stream.id);
      for (const sub of stream.subs) this.unsubscribeAt(sub);
    });
  }
  /** Relay a signed call; answers at once when the computer is quick, else "pending". */
  call(user: Row, link: string, body: Record<string, unknown>) {
    const stream = this.reach(user, link);
    const signed = readSigned(body);
    const pendingHere = [...this.pending.values()].filter((p) => p.link === link).length;
    if (pendingHere >= CAPS.pendingPerLink) fail(429, 'Too many calls waiting for this computer.');
    const size = signed.envelope.length;
    const call = fresh();
    this.hold(size, String(user.id));
    try {
      this.toLink(stream, 'call', { call, ...signed });
    } catch (error) {
      this.release(size);
      throw error;
    }
    const pending: Pending = {
      link,
      user: String(user.id),
      size,
      timer: setTimeout(
        () => this.settle(call, pending, offline('The computer did not answer in time.')),
        CALL_LIMIT,
      ),
    };
    pending.timer.unref?.();
    this.pending.set(call, pending);
    return new Promise<{ result: RemoteResult } | { pending: string }>((resolve) => {
      const quick = setTimeout(() => {
        pending.quick = undefined;
        resolve({ pending: call });
      }, QUICK);
      pending.quick = (result) => {
        clearTimeout(quick);
        resolve({ result });
      };
    });
  }
  /** A result that took longer than the call route waited: given once, then forgotten. */
  fetch(user: Row, link: string, call: string) {
    const done = this.done.get(call);
    if (!done || done.user !== user.id || done.link !== link) {
      const still = this.pending.get(call);
      if (still && still.user === user.id && still.link === link) return { pending: call };
      return fail(404, 'No such call, or it was fetched already.');
    }
    this.done.delete(call);
    this.release(done.size);
    return { result: done.result };
  }
  /** Start a signed feed, delivered on one of this person's browser streams. */
  subscribe(user: Row, token: Row, link: string, body: Record<string, unknown>) {
    const stream = this.reach(user, link);
    const signed = readSigned(body);
    const browser = this.browsers.get(String(body.stream ?? ''));
    if (!browser || browser.token !== token.id) return fail(409, 'Open the event stream first.');
    if (browser.subs.size >= CAPS.subsPerStream) fail(429, 'Too many feeds on one page.');
    const sub = fresh();
    this.subs.set(sub, { link, stream: browser.id });
    browser.subs.add(sub);
    this.toLink(stream, 'subscribe', { sub, ...signed });
    return { sub };
  }
  unsubscribe(user: Row, link: string, sub: string) {
    const found = this.subs.get(sub);
    const browser = found && this.browsers.get(found.stream);
    if (!found || found.link !== link || browser?.user !== user.id)
      return fail(404, 'No such feed.');
    this.unsubscribeAt(sub);
    return { ok: true };
  }
  /** Code pairing: a browser files its key under the lookup of the code it shows. */
  request(user: Row, body: Record<string, unknown>) {
    const lookup = str(body, 'lookup', 64);
    const key = str(body, 'key', 200);
    const mac = str(body, 'mac', 100);
    const mine = [...this.requests.values()].filter((r) => r.user === user.id && r.until > now());
    if (mine.length >= CAPS.requestsPerUser)
      fail(429, 'Too many pairings waiting. Wait a few minutes.');
    if (this.requests.has(lookup) || this.pairings.has(lookup)) fail(409, 'Make a new code.');
    this.requests.set(lookup, {
      user: String(user.id),
      key,
      label: label(body.label) || 'A browser',
      mac,
      until: now() + REMOTE_TIMES.pairing,
    });
    return { ok: true, until: now() + REMOTE_TIMES.pairing };
  }
  /** Whether the code was typed at a computer yet (the page asks every few seconds). */
  poll(user: Row, lookup: string) {
    const request = this.requests.get(lookup);
    if (!request || request.user !== user.id || request.until < now())
      return fail(404, 'This code expired. Make a new one.');
    if (!request.paired) return { waiting: true };
    this.requests.delete(lookup);
    return { paired: request.paired };
  }
  cancel(user: Row, lookup: string) {
    const request = this.requests.get(lookup);
    if (request?.user !== user.id) return fail(404, 'No such pairing.');
    this.requests.delete(lookup);
    return { ok: true };
  }
  /** One-click pairing: the browser's key and proof, passed to the computer, and its answer back. */
  async answer(user: Row, lookup: string, body: Record<string, unknown>) {
    const pairing = this.pairings.get(lookup);
    if (!pairing || pairing.user !== user.id || pairing.until < now())
      return fail(404, 'This pairing expired. Start it again at the computer.');
    if (pairing.answer) fail(409, 'This pairing is being answered already.');
    const key = str(body, 'key', 200);
    const mac = str(body, 'mac', 100);
    const stream = this.reach(user, pairing.link);
    const reply = new Promise<{ mac: string } | { refused: true }>((resolve) => {
      pairing.answer = resolve;
      setTimeout(() => resolve({ refused: true }), 20_000).unref();
    });
    this.toLink(stream, 'pair', { lookup, key, label: label(body.label) || 'A browser', mac });
    const answer = await reply;
    pairing.answer = undefined;
    if ('refused' in answer) fail(403, 'The computer did not accept this browser.');
    const row = this.db.prepare('SELECT * FROM links WHERE id = ?').get(pairing.link) as Row;
    audit(this.db, String(user.id), 'link.pair', { target: pairing.link });
    return {
      link: pairing.link,
      computerKey: String(row.key),
      label: `${String(row.computer)} · ${String(row.memory)}`,
      mac: (answer as { mac: string }).mac,
    };
  }

  // Ending things.
  /** Close one person's streams (signed out everywhere, disabled, deleted). */
  drop(user: string) {
    for (const stream of this.links.values()) if (stream.user === user) endStream(stream.res);
    for (const browser of this.browsers.values()) if (browser.user === user) endStream(browser.res);
  }
  /** Close the streams of one sign-in (a computer signed out, a browser signed out). */
  dropToken(token: string) {
    for (const stream of this.links.values()) if (stream.token === token) endStream(stream.res);
    for (const browser of this.browsers.values())
      if (browser.token === token) endStream(browser.res);
  }
  close() {
    clearInterval(this.timer);
    for (const stream of this.links.values()) endStream(stream.res);
    for (const browser of this.browsers.values()) endStream(browser.res);
  }
  /** How many streams are open (for tests and the operator). */
  counts() {
    return {
      links: this.links.size,
      browsers: this.browsers.size,
      pending: this.pending.size,
      bytes: this.bytes,
    };
  }

  private reach(user: Row, link: string) {
    const row = this.db
      .prepare('SELECT mode FROM links WHERE id = ? AND user = ?')
      .get(link, String(user.id)) as Row | undefined;
    if (!row) return fail(404, 'No such memory.');
    const stream = this.links.get(link);
    if (!stream) return fail(409, 'This computer is offline.');
    return stream;
  }
  private toLink(stream: LinkStream, event: string, data: unknown) {
    if (stream.res.writableLength > CAPS.linkBuffer) {
      endStream(stream.res);
      fail(503, 'The computer is not keeping up. Try again soon.');
    }
    sse(stream.res, event, data);
  }
  private toBrowser(browser: BrowserStream, event: string, data: unknown) {
    if (browser.res.writableEnded) return;
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    const size = Buffer.byteLength(frame);
    if (
      browser.res.writableLength + size > CAPS.browserBuffer ||
      this.bytes + this.unread() + size > CAPS.total ||
      this.heldFor(browser.user) + size > CAPS.perUser
    ) {
      // Say so (a few bytes), then close: the page reconnects and resubscribes, never a silent gap.
      endStream(browser.res, 'event: behind\ndata: {}\n\n');
      return;
    }
    browser.res.write(frame);
  }
  /** What browsers were sent and have not read yet. */
  private unread() {
    let bytes = 0;
    for (const browser of this.browsers.values()) bytes += browser.res.writableLength;
    return bytes;
  }
  /** What is held for one person: their calls, results nobody fetched, and feeds they have not read. */
  private heldFor(user: string) {
    let bytes = 0;
    for (const list of [this.pending, this.done])
      for (const one of list.values()) if (one.user === user) bytes += one.size;
    for (const browser of this.browsers.values())
      if (browser.user === user) bytes += browser.res.writableLength;
    return bytes;
  }
  private hold(size: number, user: string) {
    if (this.bytes + size > CAPS.total || this.heldFor(user) + size > CAPS.perUser)
      fail(503, 'Too busy. Try again in a minute.');
    this.bytes += size;
  }
  private release(size: number) {
    this.bytes = Math.max(0, this.bytes - size);
  }
  private settle(call: string, pending: Pending, result: RemoteResult) {
    if (this.pending.get(call) !== pending) return;
    this.pending.delete(call);
    clearTimeout(pending.timer);
    this.release(pending.size);
    if (pending.quick) return pending.quick(result);
    // The browser's request already answered "pending": keep the result for it to fetch.
    const size = JSON.stringify(result).length;
    try {
      this.hold(size, pending.user);
    } catch {
      return;
    }
    this.done.set(call, {
      link: pending.link,
      user: pending.user,
      result,
      size,
      until: now() + REMOTE_TIMES.resultKept,
    });
    for (const browser of this.browsers.values())
      if (browser.user === pending.user)
        this.toBrowser(browser, 'result', { link: pending.link, call });
  }
  private detach(stream: LinkStream, why: 'offline' | 'replaced') {
    if (this.links.get(stream.link) === stream) this.links.delete(stream.link);
    endStream(stream.res);
    // Calls in flight fail. A computer that stops on purpose answers them first; after a crash
    // nobody knows whether they ran, and the page says so. The same envelope sent again to the
    // same daemon gets its first answer (it remembers ids); another daemon refuses it unrun.
    for (const [call, pending] of this.pending)
      if (pending.link === stream.link)
        this.settle(call, pending, offline('The computer went offline before it answered.'));
    // Feeds were for that daemon: the page subscribes again, signed for the next one.
    for (const [sub, found] of this.subs)
      if (found.link === stream.link) {
        const browser = this.browsers.get(found.stream);
        if (browser) sse(browser.res, 'ended', { sub, message: 'The computer went offline.' });
        this.forgetSub(sub);
      }
    if (why === 'offline') {
      this.seen(stream.link);
      this.presence(stream.user, stream.link);
    }
  }
  private endLink(link: string, message: string) {
    const stream = this.links.get(link);
    if (!stream) return;
    sse(stream.res, 'ended', { message });
    this.detach(stream, 'offline');
  }
  private unsubscribeAt(sub: string) {
    const found = this.subs.get(sub);
    if (!found) return;
    const stream = this.links.get(found.link);
    if (stream) sse(stream.res, 'unsubscribe', { sub });
    this.forgetSub(sub);
  }
  private forgetSub(sub: string) {
    const found = this.subs.get(sub);
    if (found) this.browsers.get(found.stream)?.subs.delete(sub);
    this.subs.delete(sub);
  }
  private presence(user: string, link: string) {
    const row = this.db.prepare('SELECT * FROM links WHERE id = ?').get(link) as Row | undefined;
    if (!row) return;
    const frame = presenceOf(this.view(row));
    for (const browser of this.browsers.values())
      if (browser.user === user) this.toBrowser(browser, 'presence', frame);
  }
  private lastSeen = new Map<string, number>();
  /** Note that a link was seen, at most once a minute. */
  private seen(link: string) {
    if (now() - (this.lastSeen.get(link) ?? 0) < 60_000) return;
    this.lastSeen.set(link, now());
    this.db.prepare('UPDATE links SET last_seen = ? WHERE id = ?').run(now(), link);
  }
  private expire() {
    const t = now();
    for (const [k, v] of this.challenges) if (v.until < t) this.challenges.delete(k);
    for (const [k, v] of this.pairings) if (v.until < t) this.pairings.delete(k);
    for (const [k, v] of this.requests) if (v.until < t) this.requests.delete(k);
    for (const [k, v] of this.done)
      if (v.until < t) {
        this.done.delete(k);
        this.release(v.size);
      }
    for (const [k, v] of this.replaced) if (t - v > 600_000) this.replaced.delete(k);
  }
  private tick() {
    this.expire();
    // A stream ends when its sign-in is gone (revoked, expired, or the account is disabled).
    const alive = this.db.prepare(
      `SELECT 1 FROM tokens t JOIN users u ON u.id = t.user
       WHERE t.id = ? AND u.disabled = 0 AND (t.expires IS NULL OR t.expires > ?)`,
    );
    for (const stream of this.links.values()) {
      if (!alive.get(stream.token, now())) endStream(stream.res);
      else {
        ping(stream.res);
        this.seen(stream.link);
      }
    }
    for (const browser of this.browsers.values()) {
      if (alive.get(browser.token, now())) ping(browser.res);
      else endStream(browser.res);
    }
  }
}
const presenceOf = (view: LinkView): PresenceFrame => ({
  link: view.id,
  online: view.online,
  nonce: view.nonce,
  clock: view.clock,
  mode: view.mode,
  version: view.version,
  ops: view.ops,
});
const offline = (message: string): RemoteResult => ({
  ok: false,
  error: { message, code: 'OFFLINE' },
});
/** A signed call as a browser sends it; the envelope stays opaque here. */
function readSigned(body: Record<string, unknown>): SignedCall {
  const key = str(body, 'key', 40);
  const sig = str(body, 'sig', 100);
  const envelope = body.envelope;
  if (typeof envelope !== 'string' || !envelope || envelope.length > REMOTE_LIMITS.launchEnvelope)
    fail(400, 'Missing or bad "envelope".');
  return { key, envelope: envelope as string, sig };
}
/** The computer's result, shaped as a result (its contents stay opaque). */
function readResult(value: unknown): RemoteResult {
  const result = value as Partial<RemoteResult> | null;
  if (result && result.ok === true)
    return { ok: true, value: (result as { value?: unknown }).value ?? null };
  const error = (result as { error?: { message?: unknown; code?: unknown; fix?: unknown } } | null)
    ?.error;
  return {
    ok: false,
    error: {
      message:
        typeof error?.message === 'string'
          ? error.message.slice(0, 2000)
          : 'The computer could not do that.',
      ...(typeof error?.code === 'string' ? { code: error.code.slice(0, 40) } : {}),
      ...(typeof error?.fix === 'string' ? { fix: error.fix.slice(0, 2000) } : {}),
    },
  };
}
