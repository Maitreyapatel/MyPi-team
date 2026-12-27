// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { checkToken, issueToken } from './auth.js';
import { baseUrl, type Ctx } from './ctx.js';
import { settings, type Row } from './db.js';
import { ABOUT } from './about.js';
import { cookie, readBody, SECURITY_HEADERS } from './lib.js';
import { CSS, MARK } from './look.js';

/**
 * What the server's own pages may do: be shown, with this one style, the two fonts and the mark of
 * this server, and send forms here, to a waiting `mypi login` on the person's computer, or on to
 * GitHub. No script, no frame, nothing from another site.
 */
export const CSP = `default-src 'none'; style-src 'sha256-${createHash('sha256').update(CSS).digest('base64')}'; font-src 'self'; img-src 'self'; form-action 'self' http://127.0.0.1:* http://localhost:* https://github.com; frame-ancestors 'none'; base-uri 'none'`;
/**
 * What every page carries. Pages keep same-origin referrers: with no-referrer, browsers send
 * `Origin: null` on form posts. `no-transform` (0.35.2): whoever passes a page on may not change it. Else
 * Cloudflare takes the addresses off it and adds a script that puts them back, which `CSP` refuses.
 */
export const HEADERS = {
  ...SECURITY_HEADERS,
  'referrer-policy': 'same-origin',
  'cache-control': 'no-store, no-transform',
};
export const esc = (value: unknown) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

/** What stands around a page: whose server it is, and where it leads. */
interface Frame {
  name: string;
  cloud: boolean;
  /** The public guides are here. */
  guides: boolean;
  /** Where someone signed in goes: the dashboard, where there is one. */
  inside: string | null;
}
const frames = new WeakMap<ServerResponse, Frame>();
/** Whether this server has the public guides. */
export const hasGuides = (ctx: Ctx) => !!ctx.assets && existsSync(join(ctx.assets, 'docs.html'));
/** Said once a request, before any page is drawn (pages.ts). */
export function frame(ctx: Ctx, req: IncomingMessage, res: ServerResponse) {
  frames.set(res, {
    name: settings(ctx.db).name,
    cloud: ctx.mode === 'cloud',
    guides: hasGuides(ctx),
    inside: session(ctx, req) && ctx.assets ? '/app' : null,
  });
}
const link = (href: string, text: string) => `<a href="${href}">${esc(text)}</a>`;
function around(res: ServerResponse) {
  const { name, cloud, guides, inside } = frames.get(res) ?? {
    ...{ name: 'MyPi', cloud: false, guides: false, inside: null },
  };
  const about = guides
    ? `<nav aria-label="About MyPi">${cloud ? link(ABOUT.guide, 'What is MyPi?') + link(ABOUT.start, 'Guides') : link(ABOUT.guide, 'Guides')}</nav>`
    : '';
  const way = inside ? link(inside, 'Dashboard') : link('/signin', 'Sign in');
  return {
    top: `<a class="skip" href="#main">Skip to the page</a><header><div class="bar"><a class="brand" href="/">${MARK}${esc(name)}</a>${about}<span class="in">${way}</span></div></header>`,
    foot: `<footer><div class="bar">${link('/privacy', 'Privacy')}${link('/terms', 'Terms')}${guides ? link('/docs', 'Guides') : ''}${cloud ? link('/contact', 'Reach out') : ''}</div></footer>`,
  };
}
/** How a page is laid out: one column, a text to read (`text`), or two halves (`front`, `front door`). */
export type Layout = '' | 'text' | 'front' | 'front door';
export function page(
  res: ServerResponse,
  title: string,
  body: string,
  status = 200,
  headers = {},
  layout: Layout = '',
) {
  const { top, foot } = around(res);
  res.writeHead(status, {
    ...HEADERS,
    'content-security-policy': CSP,
    'content-type': 'text/html; charset=utf-8',
    ...headers,
  });
  res.end(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="description" content="${esc(ABOUT.lead)}"><link rel="icon" href="/favicon.svg" type="image/svg+xml"><title>${esc(title)}</title><style>${CSS}</style></head><body>${top}<main id="main"${layout ? ` class="${layout}"` : ''}>${body}</main>${foot}</body></html>`,
  );
}
/** What MyPi is: one line, what works today, and what is kept where, with a link to the welcome guide. */
export function aboutMyPi(guides: boolean, own: boolean) {
  const points = ABOUT.points
    .map((p) => `<div><dt>${esc(p.title)}</dt><dd>${esc(p.text)}</dd></div>`)
    .join('');
  const more = guides ? ` ${link(ABOUT.guide, 'How MyPi works')}` : '';
  return `<p>${esc(ABOUT.lead)}</p><dl>${points}</dl><p class="muted">${esc(own ? ABOUT.privacyOwn : ABOUT.privacy)}${more}</p>`;
}
export interface FieldOptions {
  type?: 'text' | 'email' | 'password';
  value?: string;
  /** The field's id, when a page has two of one name. */
  id?: string;
  /** What a browser may fill in (`autocomplete`). */
  auto?: string;
  optional?: boolean;
  most?: number;
}
/** A label with its field. A password has 10 characters or more. */
export function field(name: string, label: string, options: FieldOptions = {}) {
  const { type = 'text', value = '', id = name, auto, optional, most } = options;
  const more = [
    auto ? ` autocomplete="${auto}"` : '',
    most ? ` maxlength="${most}"` : '',
    type === 'password' ? ' minlength="10"' : '',
    optional ? '' : ' required',
  ].join('');
  return `<label for="${id}">${esc(label)}${optional ? ' <span class="opt">(optional)</span>' : ''}</label><input id="${id}" name="${name}" type="${type}" value="${esc(value)}"${more}>`;
}
/** What went wrong, at the top of the form it is about. `more` is HTML of this server's own. */
export const errorLine = (text: string, more = '') =>
  text ? `<p class="error" role="alert">${esc(text)}${more}</p>` : '';
export const hidden = (values: Record<string, string>) =>
  Object.entries(values)
    .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`)
    .join('');
export const message = (res: ServerResponse, title: string, text: string, status = 200) =>
  page(res, title, `<h1>${esc(title)}</h1><div class="card">${text}</div>`, status);

/** The person signed in to these pages (a cookie holding a web token, never a device token). */
export function session(ctx: Ctx, req: IncomingMessage): Row | null {
  const token = cookie(req, 'mypi_s');
  const found = token ? checkToken(ctx.db, token) : null;
  return found && found.token.kind === 'web' ? found.user : null;
}
/** How long a browser stays signed in. */
export const SESSION_DAYS = 14;
export function sessionCookie(ctx: Ctx, req: IncomingMessage, user: string) {
  const { token } = issueToken(ctx.db, user, 'web', 'Browser');
  const secure = baseUrl(ctx, req).startsWith('https:') ? '; Secure' : '';
  // Lax: the cookie must survive the way back from GitHub and a link opened from a chat.
  return `mypi_s=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86_400}${secure}`;
}
/** A path on this server to go to next (never another site). */
export const safeNext = (value: string | null | undefined, fallback = '/') =>
  value && value.length <= 2_000 && /^\/(?!\/)[\w/?=&%.!~*'()+-]*$/.test(value) ? value : fallback;
/** Answer with a redirect, optionally signing the browser in. */
export function redirect(res: ServerResponse, location: string, cookies: string[] = []) {
  res.writeHead(303, {
    ...HEADERS,
    location,
    ...(cookies.length ? { 'set-cookie': cookies } : {}),
  });
  res.end();
}
/** Forms only count when posted from this server's own pages. */
export function sameOrigin(ctx: Ctx, req: IncomingMessage) {
  const from = String(req.headers.origin ?? req.headers.referer ?? '');
  try {
    return new URL(from).origin === new URL(baseUrl(ctx, req)).origin;
  } catch {
    return false;
  }
}
export async function form(req: IncomingMessage) {
  return Object.fromEntries(new URLSearchParams(await readBody(req, 64 * 1024))) as Record<
    string,
    string
  >;
}
