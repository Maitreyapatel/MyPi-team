// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Routes for remote use. `/v1` for the memory on a computer (its device token, plus a proof that
// it holds the memory's key); `/app/api` for the dashboard of the same person. Each counts
// against its own limits, apart from team sync.
import { REMOTE_LIMITS } from '@mypi/protocol';
import type { Route } from './ctx.js';

/**
 * A link's own counter. Anyone signed in can name links that are not there, so a sign-in has 16 of them at
 * most: else one person could fill the table of counters, and strangers would have to wait (0.35.4).
 */
const few = (name: string | undefined) => {
  let sum = 0;
  for (const ch of name ?? '') sum = (sum * 31 + ch.charCodeAt(0)) % 65_521;
  return sum % 16;
};
const link = ({ params, token }: { params: Record<string, string>; token: { id?: unknown } }) =>
  `link:${String(token.id)}:${few(params.link)}`;
const linkAuth = ({ token }: { token: { id?: unknown } }) => `link-auth:${String(token.id)}`;
const relay = ({ params, token }: { params: Record<string, string>; token: { id?: unknown } }) =>
  `relay:${String(token.id)}:${few(params.link)}`;
const pairing = ({ user }: { user: { id?: unknown } }) => `pair:${String(user.id)}`;

/** The computer's side (device token). */
export const LINK_ROUTES: Route[] = [
  {
    method: 'POST',
    path: 'links/challenge',
    auth: 'device',
    scope: 'self',
    remote: true,
    limitKey: linkAuth,
    limit: 60,
    run: (ctx, { token }) => ctx.links.challenge(String(token.id)),
  },
  {
    method: 'POST',
    path: 'links',
    auth: 'device',
    scope: 'self',
    remote: true,
    limitKey: linkAuth,
    limit: 60,
    run: (ctx, { user, token, body }) => ctx.links.register(user, token, body),
  },
  {
    method: 'GET',
    path: 'links/:link/stream',
    auth: 'device',
    scope: 'self',
    remote: true,
    limitKey: linkAuth,
    limit: 60,
    async run(ctx, { user, token, params, query, res }) {
      await ctx.links.attach(user, token, params.link!, query, res);
      return undefined;
    },
  },
  {
    method: 'POST',
    path: 'links/:link/results',
    auth: 'device',
    scope: 'self',
    remote: true,
    limitKey: link,
    limit: 1500,
    maxBody: REMOTE_LIMITS.result + 64 * 1024,
    run(ctx, { user, token, params, body }) {
      ctx.links.own(user, token, params.link!);
      return ctx.links.result(token, params.link!, body);
    },
  },
  {
    method: 'POST',
    path: 'links/:link/events',
    auth: 'device',
    scope: 'self',
    remote: true,
    limitKey: link,
    limit: 1500,
    maxBody: REMOTE_LIMITS.batch + 16 * 1024,
    run(ctx, { user, token, params, body }) {
      ctx.links.own(user, token, params.link!);
      return ctx.links.events(token, params.link!, body);
    },
  },
  {
    method: 'POST',
    path: 'links/:link/pairings',
    auth: 'device',
    scope: 'self',
    remote: true,
    limitKey: linkAuth,
    limit: 30,
    run(ctx, { user, token, params, body }) {
      ctx.links.own(user, token, params.link!);
      return ctx.links.announce(token, params.link!, body);
    },
  },
  {
    method: 'GET',
    path: 'links/:link/requests/:lookup',
    auth: 'device',
    scope: 'self',
    remote: true,
    limitKey: linkAuth,
    limit: 30,
    run: (ctx, { user, token, params }) =>
      ctx.links.findRequest(user, token, params.link!, params.lookup!),
  },
  {
    method: 'POST',
    path: 'links/:link/requests/:lookup',
    auth: 'device',
    scope: 'self',
    remote: true,
    limitKey: linkAuth,
    limit: 30,
    run: (ctx, { user, token, params, body }) =>
      ctx.links.confirm(user, token, params.link!, params.lookup!, body),
  },
  {
    method: 'DELETE',
    path: 'links/:link',
    auth: 'device',
    scope: 'self',
    remote: true,
    limitKey: linkAuth,
    limit: 30,
    run: (ctx, { user, token, params }) => ctx.links.remove(user, token, params.link!),
  },
];

/** The dashboard's side (session cookie; CSRF header for changes). */
export const APP_LINK_ROUTES: Route[] = [
  {
    method: 'GET',
    path: 'links',
    auth: 'web',
    scope: 'self',
    remote: true,
    run: (ctx, { user }) => ({ links: ctx.links.views(String(user.id)) }),
  },
  {
    method: 'GET',
    path: 'stream',
    auth: 'web',
    scope: 'self',
    remote: true,
    limitKey: ({ token }) => `app-stream:${String(token.id)}`,
    limit: 60,
    run(ctx, { user, token, res }) {
      ctx.links.browser(String(user.id), String(token.id), res);
      return undefined;
    },
  },
  {
    method: 'POST',
    path: 'links/:link/call',
    auth: 'web',
    scope: 'self',
    remote: true,
    limitKey: relay,
    limit: 1200,
    maxBody: REMOTE_LIMITS.launchEnvelope + 16 * 1024,
    run: (ctx, { user, params, body }) => ctx.links.call(user, params.link!, body),
  },
  {
    method: 'GET',
    path: 'links/:link/calls/:call',
    auth: 'web',
    scope: 'self',
    remote: true,
    limitKey: relay,
    limit: 1200,
    run: (ctx, { user, params }) => ctx.links.fetch(user, params.link!, params.call!),
  },
  {
    method: 'POST',
    path: 'links/:link/subscriptions',
    auth: 'web',
    scope: 'self',
    remote: true,
    limitKey: relay,
    limit: 1200,
    run: (ctx, { user, token, params, body }) =>
      ctx.links.subscribe(user, token, params.link!, body),
  },
  {
    method: 'DELETE',
    path: 'links/:link/subscriptions/:sub',
    auth: 'web',
    scope: 'self',
    remote: true,
    limitKey: relay,
    limit: 1200,
    run: (ctx, { user, params }) => ctx.links.unsubscribe(user, params.link!, params.sub!),
  },
  {
    method: 'POST',
    path: 'requests',
    auth: 'web',
    scope: 'self',
    remote: true,
    limitKey: pairing,
    limit: 30,
    run: (ctx, { user, body }) => ctx.links.request(user, body),
  },
  {
    method: 'GET',
    path: 'requests/:lookup',
    auth: 'web',
    scope: 'self',
    remote: true,
    limitKey: ({ token }) => `pair-poll:${String(token.id)}`,
    limit: 120,
    run: (ctx, { user, params }) => ctx.links.poll(user, params.lookup!),
  },
  {
    method: 'DELETE',
    path: 'requests/:lookup',
    auth: 'web',
    scope: 'self',
    remote: true,
    limitKey: pairing,
    limit: 30,
    run: (ctx, { user, params }) => ctx.links.cancel(user, params.lookup!),
  },
  {
    method: 'POST',
    path: 'requests/:lookup/answer',
    auth: 'web',
    scope: 'self',
    remote: true,
    limitKey: pairing,
    limit: 30,
    run: (ctx, { user, params, body }) => ctx.links.answer(user, params.lookup!, body),
  },
];
