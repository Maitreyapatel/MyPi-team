// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// The doors of MyPi Cloud (0.35.1): the front page, "Create your account" and "Sign in". One card with
// the form, beside a few lines on what this is. What the card offers follows who may sign up now
// (signup.ts): GitHub for everyone, a form for whoever has a code, or neither.
//
// "Continue with GitHub" is a form, never a link. The trip to GitHub starts only with a press on a page
// of this server (`sameOrigin` in pages.ts). A link could start it for whoever opens it: someone
// GitHub knows would come back with an account they never asked for, in a team they never chose.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { ABOUT } from './about.js';
import { callerOf, type Caller, type Ctx } from './ctx.js';
import { settings } from './db.js';
import { githubSignIn } from './github-signin.js';
import { errorLine, esc, field, hidden, page } from './html.js';
import { signupNow, turnedAway } from './signup.js';

const REACH_OUT = '<a href="/contact">Reach out to us</a>';
const FREE = `<p class="muted">${esc(ABOUT.front.free)}</p>`;
const ACCEPT =
  '<p class="muted">By creating an account you accept the <a href="/terms">terms</a> and the <a href="/privacy">privacy notes</a>.</p>';
const OR = '<p class="or">or</p>';

/**
 * "Continue with GitHub", where this server has it. `fresh`: pressed to make an account. Without it,
 * someone GitHub knows and MyPi does not is asked first (cloud-pages.ts).
 */
export function githubForm(
  ctx: Ctx,
  options: {
    next: string;
    invite?: string;
    code?: string;
    fresh?: boolean;
    /** Their address has an account that is not theirs: they come in without it (cloud-pages.ts). */
    apart?: boolean;
    /** The page's first button, not the second. */
    first?: boolean;
    label?: string;
  },
) {
  if (!githubSignIn(ctx)) return '';
  const { next, invite, code, fresh, apart, first, label = 'Continue with GitHub' } = options;
  const fields = {
    next,
    ...(invite ? { invite } : {}),
    ...(code ? { code } : {}),
    ...(fresh ? { new: '1' } : {}),
    ...(apart ? { apart: '1' } : {}),
  };
  return `<form method="post" action="/auth/github">${hidden(fields)}<button${first ? '' : ' class="quiet"'}>${esc(label)}</button></form>`;
}
/** What MyPi Cloud is, in the words of the front page. `as`: its title is the page's (`h1`) or not. */
function pitch(as: 'h1' | 'p') {
  const { title, strong, lines } = ABOUT.front;
  return `<div class="say alone"><${as} class="big">${esc(title)} <b>${esc(strong)}</b></${as}><ul class="ticks">${lines
    .map((line) => `<li>${esc(line)}</li>`)
    .join(
      '',
    )}</ul><p class="muted">More than 10 people? ${REACH_OUT}</p><p class="muted">Your own server? <a href="${ABOUT.team}">Run it yourself</a>, free for up to 10 people</p></div>`;
}
/** What someone typed at sign-up, for the page to show again: never the password. */
export interface Typed {
  name?: string | undefined;
  email?: string | undefined;
  code?: string | undefined;
}
/**
 * Name, email and password, for whoever has a code. `github`: a second button that uses the code with GitHub,
 * where the page has no first one that needs none.
 */
const codeForm = (ctx: Ctx, next: string, typed: Typed, github: boolean) =>
  `<form method="post" action="/signup?next=${encodeURIComponent(next)}">${hidden({ next, new: '1' })}` +
  field('name', 'Name', { value: typed.name ?? '', auto: 'name', most: 60 }) +
  field('email', 'Email', {
    type: 'email',
    value: typed.email ?? '',
    auto: 'username',
    most: 200,
  }) +
  field('password', 'Password (10 characters or more)', {
    type: 'password',
    auto: 'new-password',
  }) +
  field('code', 'Code', { value: typed.code ?? '', auto: 'off', most: 40 }) +
  '<button>Create account</button>' +
  // The second button sends the same code with them to GitHub. What else they typed is not needed.
  (github && githubSignIn(ctx)
    ? `${OR}<button class="quiet" formaction="/auth/github" formnovalidate>Continue with GitHub</button>`
    : '') +
  '</form>';
/** The card of the front page and of /signup. */
function signUpCard(
  ctx: Ctx,
  from: Caller,
  as: 'h1' | 'h2',
  { next, typed = {}, error = '' }: { next: string; typed?: Typed; error?: string },
) {
  const title = (text: string) => `<${as} id="create">${text}</${as}>`;
  const card = (inside: string) =>
    `<section class="card" aria-labelledby="create">${inside}</section>`;
  const who = signupNow(ctx);
  if (who === 'closed')
    return card(
      `${title('New accounts are closed')}${errorLine(error)}<p>MyPi Cloud takes in nobody new for now. If you have an account, sign in as always.</p><p><a class="button" href="/signin?next=${encodeURIComponent(next)}">Sign in</a></p>`,
    );
  if (who === 'code')
    return card(
      `${title('Create your account')}${errorLine(error)}<p class="muted">New here? For now you need a code, or an invite from a teammate.</p>${codeForm(ctx, next, typed, true)}${FREE}${ACCEPT}`,
    );
  const away = turnedAway(ctx, from, null);
  const coded = typed.code || typed.name || typed.email;
  return card(
    title('Create your account') +
      errorLine(error || (away?.text ?? '')) +
      (away
        ? ''
        : `${githubForm(ctx, { next, fresh: true, first: true })}<p class="muted">MyPi gets your name and email address from GitHub, and nothing of your repositories.</p>`) +
      `<details${coded ? ' open' : ''}><summary>I have an invite code</summary>${codeForm(ctx, next, typed, !!away)}</details>${FREE}${ACCEPT}`,
  );
}
/** `/`: what this is, and the way in. */
export function frontPage(ctx: Ctx, req: IncomingMessage, res: ServerResponse, next: string) {
  page(
    res,
    settings(ctx.db).name,
    pitch('h1') + signUpCard(ctx, callerOf(ctx, req), 'h2', { next }),
    200,
    {},
    'front',
  );
}
/** `/signup`, also with what went wrong. */
export function signUpPage(
  ctx: Ctx,
  req: IncomingMessage,
  res: ServerResponse,
  options: { next: string; typed?: Typed; error?: string; status?: number },
) {
  page(
    res,
    `Sign up · ${settings(ctx.db).name}`,
    signUpCard(ctx, callerOf(ctx, req), 'h1', options) + pitch('p'),
    options.status ?? (options.error ? 400 : 200),
    {},
    'front door',
  );
}
/** `/signin`. A server for one organisation has the form alone: nobody signs up there. */
export function signInPage(ctx: Ctx, res: ServerResponse, next: string, error = '') {
  const team = settings(ctx.db).name;
  const email = field('email', 'Email', { type: 'email', auto: 'username' });
  const password = field('password', 'Password', { type: 'password', auto: 'current-password' });
  const inside = `${errorLine(error)}<form method="post">${email}${password}<button>Sign in</button></form>`;
  const title = `Sign in · ${team}`;
  const status = error ? 401 : 200;
  if (ctx.mode !== 'cloud')
    return page(
      res,
      title,
      `<h1>Sign in</h1><p class="muted">${esc(team)}</p><div class="card">${inside}</div>`,
      status,
    );
  const github = githubForm(ctx, { next });
  const create =
    signupNow(ctx) === 'closed'
      ? ''
      : `<p class="muted">New here? <a href="/signup?next=${encodeURIComponent(next)}">Create an account</a></p>`;
  page(
    res,
    title,
    `<section class="card" aria-labelledby="signin"><h1 id="signin">Sign in</h1>${inside}${github ? OR + github : ''}${create}</section>${pitch('p')}`,
    status,
    {},
    'front door',
  );
}
