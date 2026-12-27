// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// What one person may take of MyPi Cloud's day, minute and memory (0.35.1). The server does one thing at a
// time, so whatever it does for one person nobody else gets. Anyone may make an account, so there is
// an end to it, far past what people do. A server an organisation runs for itself has none of these
// limits, an operator is not held to them, and signing in never comes this way.
import type { ServerResponse } from 'node:http';
import { fail, limited, type Ctx, type Route } from './ctx.js';
import type { Row } from './db.js';

export const SHARE = {
  /** Lines one person may add to the activity log in a day. It is kept for good. */
  changes: 50_000,
  /** Bytes the server writes in a day to answer one person's pushes. */
  sent: 200_000_000,
  /** Calls a minute from all of one person's sign-ins together. */
  calls: 1_500,
  /** Once the server worked `busy` ms of a minute, whoever had `work` ms of it waits for the next one. */
  work: 10_000,
  busy: 30_000,
  /** Bytes of answers one person may leave unread before the next one is made. */
  unread: 40_000_000,
};
/** How long the server worked in the minute under way: in all, and for each person. */
export class Work {
  private minute = 0;
  private total = 0;
  private by = new Map<string, number>();
  private roll() {
    const minute = Math.floor(Date.now() / 60_000);
    if (minute === this.minute) return;
    this.minute = minute;
    this.total = 0;
    this.by.clear();
  }
  add(user: string, ms: number) {
    this.roll();
    this.total += ms;
    this.by.set(user, (this.by.get(user) ?? 0) + ms);
  }
  /** Whether this person had their share of a minute in which others wait too. */
  had(user: string): boolean {
    this.roll();
    return this.total > SHARE.busy && (this.by.get(user) ?? 0) > SHARE.work;
  }
}
/** Answers on their way to each person. */
const open = new WeakMap<Ctx, Map<string, Set<ServerResponse>>>();
function unread(ctx: Ctx, user: string, res: ServerResponse): number {
  const all = open.get(ctx) ?? new Map<string, Set<ServerResponse>>();
  open.set(ctx, all);
  const mine = all.get(user) ?? new Set<ServerResponse>();
  all.set(user, mine);
  let bytes = 0;
  for (const one of mine) bytes += one.writableLength;
  mine.add(res);
  res.once('close', () => {
    mine.delete(res);
    if (!mine.size && all.get(user) === mine) all.delete(user);
  });
  return bytes;
}
/** Whether a person is held to any of this. */
const held = (ctx: Ctx, user: Row) => ctx.mode === 'cloud' && !user.operator;
/**
 * What someone may do however much they changed today: take away, sign out, and look after their
 * account and their computers.
 */
const always = (route: Pick<Route, 'method' | 'path' | 'remote'>) =>
  route.method === 'GET' ||
  route.method === 'DELETE' ||
  !!route.remote ||
  /^(account|auth|signout)(\/|$)/.test(route.path);
/** Refuse a call of someone who had their share. */
export function needShare(ctx: Ctx, user: Row, route: Route, res: ServerResponse) {
  if (!held(ctx, user)) return;
  const me = String(user.id);
  const wait = (): never => fail(429, 'Too many requests. Wait a minute.');
  if (unread(ctx, me, res) > SHARE.unread) wait();
  // Remote use counts for itself, by memory (link-routes.ts). What it costs counts here all the same.
  if (!route.remote && limited(ctx, `person:${me}`, SHARE.calls, true)) wait();
  if (ctx.work.had(me)) wait();
  if (
    !always(route) &&
    (ctx.days.of(`changes:${me}`) >= SHARE.changes || ctx.days.of(`sent:${me}`) >= SHARE.sent)
  )
    fail(429, 'That is a lot for one day. The rest goes by itself tomorrow.');
}
/** Do something for a person, and count how long nobody else could be served meanwhile. */
export function working<T>(ctx: Ctx, user: Row, run: () => T): T {
  const began = performance.now();
  try {
    // What `run` waits for (GitHub, a password) is not counted: others are served then.
    return run();
  } finally {
    ctx.work.add(String(user.id), performance.now() - began);
  }
}
