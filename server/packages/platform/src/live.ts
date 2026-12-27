// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import type { ServerResponse } from 'node:http';
import { findSecret, LIMITS, type LiveCard } from '@mypi/protocol';
import { memberProjects, readersOf, type Db } from './db.js';
import { endStream, writeStream } from './streams.js';

interface Listener {
  user: string;
  token: string;
  res: ServerResponse;
}
const MAX_STREAMS = 8;
const MAX_CARDS = 30;
/**
 * Bytes a stream may be behind before it is cut (0.35.1). Whoever reads is never this far behind. What a
 * sleeping computer, or a program that never reads, leaves here is kept in memory, and teammates
 * could fill it for each other. A computer that is cut comes back by itself, and pulls.
 */
export const MAX_BEHIND = 256_000;
/** Server-sent events to signed-in clients, and live cards for research runs (kept in memory). */
export class Live {
  private listeners = new Set<Listener>();
  private cards = new Map<string, LiveCard>();
  private timer = setInterval(() => this.tick(), 25_000);
  constructor(private db: Db) {
    this.timer.unref();
  }
  listen(user: string, token: string, res: ServerResponse) {
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-store',
      'x-accel-buffering': 'no',
      connection: 'keep-alive',
    });
    res.write(': hello\n\n');
    const listener = { user, token, res };
    // One person keeps a few streams (their computers); the oldest closes when there are more.
    const mine = [...this.listeners].filter((l) => l.user === user);
    for (const old of mine.slice(0, Math.max(0, mine.length - MAX_STREAMS + 1))) endStream(old.res);
    this.listeners.add(listener);
    res.on('close', () => this.listeners.delete(listener));
  }
  /**
   * Tell members of a project that something changed. A team's handbook has no member rows: its
   * readers are the people `role` gives one (0.34), so a new team rule reaches each of them.
   */
  send(project: string, event: string, data: unknown = {}) {
    if (!this.listeners.size) return;
    const readers = readersOf(this.db, project);
    const frame = `event: ${event}\ndata: ${JSON.stringify({ project, ...(data as object) })}\n\n`;
    for (const l of this.listeners) if (readers.has(l.user)) this.write(l, frame);
  }
  private write(l: Listener, frame: string) {
    if (l.res.writableLength > MAX_BEHIND) l.res.destroy();
    else writeStream(l.res, frame);
  }
  /**
   * Tell one person's own computers something that is only theirs (0.35): a thread they are one of
   * the two people of. Nobody else hears that there was anything to tell.
   */
  tell(user: string, event: string, data: unknown = {}) {
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const l of this.listeners) if (l.user === user) this.write(l, frame);
  }
  /** Close one person's streams (after sign-out everywhere or removal). */
  drop(user: string) {
    for (const l of this.listeners) if (l.user === user) endStream(l.res);
  }
  /** Close the stream of one sign-in. */
  dropToken(token: string) {
    for (const l of this.listeners) if (l.token === token) endStream(l.res);
  }
  put(user: string, project: string, uid: string, card: Record<string, unknown>) {
    const json = JSON.stringify(card);
    if (json.length > LIMITS.liveCard) return 'The card is too large.';
    if (findSecret(json)) return 'The card seems to contain a secret.';
    const key = `${project}/${uid}`;
    const old = this.cards.get(key);
    if (old && old.author !== user) return 'Only its author can change this card.';
    if (!old && [...this.cards.values()].filter((c) => c.author === user).length >= MAX_CARDS)
      return 'Too many runs at once.';
    this.cards.set(key, { project, uid, author: user, card, at: Date.now() });
    this.send(project, 'live', { uid, author: user, card });
    return null;
  }
  remove(user: string, project: string, uid: string) {
    const key = `${project}/${uid}`;
    if (this.cards.get(key)?.author !== user) return;
    this.cards.delete(key);
    this.send(project, 'live', { uid, author: user, card: null });
  }
  list(user: string) {
    const mine = new Set(memberProjects(this.db, user));
    return [...this.cards.values()].filter((c) => mine.has(c.project));
  }
  close() {
    clearInterval(this.timer);
    for (const l of this.listeners) endStream(l.res);
  }
  private tick() {
    // A stream ends when its sign-in is gone (revoked, expired, or the account is disabled).
    const alive = this.db.prepare(
      `SELECT 1 FROM tokens t JOIN users u ON u.id = t.user
       WHERE t.id = ? AND u.disabled = 0 AND (t.expires IS NULL OR t.expires > ?)`,
    );
    for (const l of this.listeners) {
      if (alive.get(l.token, Date.now())) this.write(l, ': ping\n\n');
      else endStream(l.res);
    }
    // A card without an update for 10 minutes belongs to a run that stopped without saying so.
    for (const [key, card] of this.cards)
      if (Date.now() - card.at > 600_000) {
        this.cards.delete(key);
        this.send(card.project, 'live', { uid: card.uid, author: card.author, card: null });
      }
  }
}
