// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isIPv6 } from 'node:net';
import type { TLSSocket } from 'node:tls';
import { settings, type Db, type Row } from './db.js';
import type { GithubApp, GithubSetup } from './github-app.js';
import type { SignInKeys } from './github-signin.js';
import type { Links } from './links.js';
import type { Live } from './live.js';
import type { Work } from './share.js';

/** `cloud`: people sign up and get a private workspace. `team`: one organisation, invite-only. */
export type Mode = 'team' | 'cloud';
/** What every request handler gets: the database, live streams and how the server is reached. */
export interface Ctx {
  db: Db;
  live: Live;
  /** Remote use: memories on people's computers and the browsers they paired. */
  links: Links;
  /** Whether this server offers remote use (MyPi Cloud: yes; a team server only when asked). */
  remote: boolean;
  mode: Mode;
  /** The server's data folder. Null: none was named (a host that brings its own database). */
  dir: string | null;
  /** The public address, when it is fixed (always in cloud mode). */
  url: string;
  /** "Sign in with GitHub": its two keys, when they are set (github-signin.ts). */
  github: SignInKeys | null;
  /** Why the keys that are there cannot be used, in words for the operator. Never a key. */
  githubProblem: string | null;
  /** Outgoing requests (GitHub); tests replace it. */
  fetch: typeof fetch;
  /**
   * The MyPi GitHub App that posts evidence on pull requests (github-app.ts). Null when none is
   * set, or when its settings are broken: `githubSetup.problem` then says why.
   */
  githubApp: GithubApp | null;
  /** Where the App's files go, and GitHub's addresses while none is set. */
  githubSetup: GithubSetup;
  /** The folder with the built dashboard, when it is served from here. */
  assets: string | null;
  /** The address of the client's one-line installer, when this server offers one. */
  install: string | null;
  /**
   * The signed list of client releases this server tells clients about: the file on this machine
   * (its version numbers go into /v1/info) and the address clients download it from.
   */
  clientRelease: { file: string; download: string } | null;
  trustProxy: boolean;
  tls: boolean;
  /** A header set by the proxy in front (for example `cf-connecting-ip`) that names the caller. */
  ipHeader: string | null;
  /** The oldest sync API this server answers. */
  oldestApi: number;
  hits: Map<string, { at: number; n: number }>;
  /** Wrong sign-in tries per address and email. */
  tries: Map<string, { n: number; until: number }>;
  /** What is counted for a day: new accounts and requests by network, changes by person. */
  days: DayCounts;
  /** How long the server worked for each person in the minute under way (share.ts). */
  work: Work;
  /** From when on names of files may come here (goal-files.ts). */
  filesFrom: number;
  /** From when on this server keeps people's experts (0.39, experts.ts). */
  expertsFrom: number;
  /** Bytes still free where the data is (room.ts). */
  free: () => number;
}
export interface Call {
  req: IncomingMessage;
  res: ServerResponse;
  user: Row;
  token: Row;
  method: string;
  /** Values of the `:name` parts of the route's path. */
  params: Record<string, string>;
  body: Record<string, unknown>;
  query: URLSearchParams;
  /** The sync API the caller speaks (its header; older clients send less). */
  api?: number;
}
/** One JSON route under /v1. The table of these is also what the isolation test walks. */
export interface Route {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'ANY';
  /** The path under /v1, for example `projects/:id/invites`. */
  path: string;
  /** `none`: no sign-in. `device`: a signed-in computer. `web`: a signed-in browser. */
  auth: 'none' | 'device' | 'web';
  /** What it reads or changes: nothing private, the caller's own things, one project, or one team. */
  scope: 'public' | 'self' | 'project' | 'team';
  /** The modes it exists in (default: both). */
  modes?: Mode[];
  /** Calls per minute (per address without sign-in, per token with). */
  limit?: number;
  /**
   * The counter `limit` counts against. Default: one per sign-in, shared by its routes. Remote
   * use counts apart (per memory), so it never slows team sync down.
   */
  limitKey?: (call: { params: Record<string, string>; token: Row; user: Row }) => string;
  /** The largest body it reads, in bytes (default 1 MB). */
  maxBody?: number;
  /** Only where remote use is on. */
  remote?: boolean;
  run(ctx: Ctx, call: Call): unknown;
}
/** Whether a route exists on this server (its mode, and remote use). */
export const offered = (ctx: Ctx) => (route: Route) =>
  (!route.modes || route.modes.includes(ctx.mode)) && (!route.remote || ctx.remote);
/** End every stream of one person: their computers' and their browsers'. */
export function dropUser(ctx: Ctx, user: string) {
  ctx.live.drop(user);
  ctx.links.drop(user);
}
/** End the streams of one sign-in. */
export function dropToken(ctx: Ctx, token: string) {
  ctx.live.dropToken(token);
  ctx.links.dropToken(token);
}
/** The command that signs a computer in. Clients of the cloud all know `mypi login`; a team server
 * may still be answering MyPi 0.13, which only has `mypi team login`. */
export const loginCommand = (ctx: Ctx) => (ctx.mode === 'cloud' ? 'mypi login' : 'mypi team login');
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** What a client may do about it (0.33, `ErrorBody.error.code`), such as `not-pushed`. */
    readonly code?: string,
  ) {
    super(message);
  }
}
export const fail = (status: number, message: string, code?: string): never => {
  throw new ApiError(status, message, code);
};
/** The address people use for this server: --url, else what the request was sent to. */
export function baseUrl(ctx: Ctx, req: IncomingMessage) {
  const saved = ctx.url || settings(ctx.db).url;
  if (saved) return saved.replace(/\/+$/, '');
  const proto =
    (ctx.trustProxy && String(req.headers['x-forwarded-proto'] ?? '').split(',')[0]) ||
    ((req.socket as TLSSocket).encrypted ? 'https' : 'http');
  const host =
    (ctx.trustProxy && req.headers['x-forwarded-host']) || req.headers.host || 'localhost';
  return `${proto}://${String(host)}`;
}
/**
 * The caller's address. Behind a proxy it is the header the proxy sets, or the last entry of
 * X-Forwarded-For (the one the proxy added; earlier entries come from the caller).
 */
export function clientIp(ctx: Ctx, req: IncomingMessage) {
  const named = ctx.ipHeader ? String(req.headers[ctx.ipHeader] ?? '').trim() : '';
  if (named) return named;
  const forwarded = ctx.trustProxy
    ? String(req.headers['x-forwarded-for'] ?? '')
        .split(',')
        .at(-1)
        ?.trim()
    : '';
  return forwarded || req.socket.remoteAddress || '?';
}
/**
 * What counts as one caller for a limit: an IPv4 address, or an IPv6 network of 64 bits. One home or one
 * rented server has a whole such network, so its addresses are not told apart: each would be a new
 * caller with limits of its own. `groups`: how much of an IPv6 address counts, 16 bits each.
 */
export function network(ip: string, groups = 4): string {
  const [address = ''] = ip.toLowerCase().split('%');
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(address)?.[1];
  if (mapped) return mapped;
  if (!isIPv6(address)) return ip;
  const [front = '', back] = address.split('::') as [string, string?];
  const start = front ? front.split(':') : [];
  const end = back ? back.split(':') : [];
  // `::` stands for as many zeros as make eight groups. An IPv4 tail takes the place of two of them.
  const length = (list: string[]) => list.length + (list.at(-1)?.includes('.') ? 1 : 0);
  const zeros = back === undefined ? 0 : 8 - length(start) - length(end);
  const all = [...start, ...Array.from({ length: Math.max(0, zeros) }, () => '0'), ...end];
  return `${all
    .slice(0, groups)
    .map((group) => group.replace(/^0+(?=.)/, ''))
    .join(':')}::/${groups * 16}`;
}
/** Who a caller without a sign-in is, for a limit. */
export interface Caller {
  /** Their network: one home, or one rented server. */
  near: string;
  /** For IPv6 the 48 bits it is in, since one customer can have all of those. Else the same. */
  wide: string;
}
export function callerOf(ctx: Ctx, req: IncomingMessage): Caller {
  const ip = clientIp(ctx, req);
  return { near: network(ip), wide: network(ip, 3) };
}
/**
 * Counts that last a day, by key, in memory only: what they count of (a network, a person) is written
 * nowhere, and a restart begins them anew. A key's day begins with its first count.
 */
export class DayCounts {
  private counts = new Map<string, { from: number; n: number }>();
  private live(key: string) {
    const count = this.counts.get(key);
    if (count && Date.now() - count.from < 86_400_000) return count;
    this.counts.delete(key);
    return null;
  }
  of(key: string): number {
    return this.live(key)?.n ?? 0;
  }
  add(key: string, n = 1) {
    const count = this.live(key);
    if (count) count.n += n;
    else this.counts.set(key, { from: Date.now(), n });
  }
  /** Drop the counts whose day is over. */
  sweep() {
    for (const key of [...this.counts.keys()]) this.live(key);
  }
  get size() {
    return this.counts.size;
  }
}
const MAX_KEYS = 20_000;
/** Whether a per-minute counter has passed `max`, without counting this look. */
export function overLimit(ctx: Pick<Ctx, 'hits'>, key: string, max: number) {
  const hit = ctx.hits.get(key);
  return !!hit && hit.at === Math.floor(Date.now() / 60_000) && hit.n > max;
}
/** The minute in which a full table was last cleared of the counters before it. */
const cleared = new WeakMap<Ctx['hits'], number>();
/**
 * A per-minute counter; true once `max` is passed. When a flood of callers fills the table, new ones wait.
 * `always`: not this one, who is signed in, or is signing in. They are counted all the same.
 */
export function limited(ctx: Ctx, key: string, max: number, always = false) {
  const minute = Math.floor(Date.now() / 60_000);
  const hit = ctx.hits.get(key);
  if (hit && hit.at === minute) return ++hit.n > max;
  if (ctx.hits.size >= MAX_KEYS) {
    // Drop last minute's counters, once a minute: it takes a walk over all of them. A flood of new keys
    // is slowed down, never a reset for everyone.
    if (cleared.get(ctx.hits) !== minute) {
      cleared.set(ctx.hits, minute);
      for (const [k, v] of ctx.hits) if (v.at !== minute) ctx.hits.delete(k);
    }
    if (!always && ctx.hits.size >= MAX_KEYS) return true;
  }
  ctx.hits.set(key, { at: minute, n: 1 });
  return false;
}
/** How many times a limit the wider network of an IPv6 caller has. */
const WIDE = 10;
/** The same for a caller without a sign-in: for their network, and for the wider one it is in. */
export const limitedCaller = (
  ctx: Ctx,
  what: string,
  { near, wide }: Caller,
  max: number,
  always = false,
) =>
  // The wider one first, so that its many networks do not each take a place in the table.
  (wide !== near && limited(ctx, `${what}:${wide}`, max * WIDE, always)) ||
  limited(ctx, `${what}:${near}`, max, always);
