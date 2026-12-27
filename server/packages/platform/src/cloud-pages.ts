// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import {
  codeUsable,
  createGrant,
  emailProblem,
  findInvite,
  hashPassword,
  loopbackAllowed,
  makeAccount,
  nameProblem,
  NotMade,
  passwordProblem,
  redeemCode,
  TOO_MANY_COMPUTERS,
  tooManyComputers,
  typedEmailProblem,
  useInvite,
  welcomeBack,
} from './auth.js';
import { contactPage } from './contacts.js';
import { ApiError, baseUrl, callerOf, type Ctx, limitedCaller, loginCommand } from './ctx.js';
import { frontPage, githubForm, signUpPage } from './doors.js';
import { manifestTarget } from './github-app.js';
import { addWaitingRules } from './github-rules.js';
import { githubSignIn, SIGN_IN_CALLBACK, SIGN_IN_CALLS } from './github-signin.js';
import { audit, now, type Row, settings, userByEmail, userById } from './db.js';
import {
  esc,
  form,
  HEADERS,
  hidden,
  message,
  page,
  redirect,
  safeNext,
  session,
  sessionCookie,
} from './html.js';
import { cookie, SECURITY_HEADERS } from './lib.js';
import { privacyPage, termsPage } from './legal.js';
import { MARK } from './look.js';
import { cutName, plainName } from './names.js';
import { addressProblem, cameIn, signupNow, turnedAway } from './signup.js';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
};
const APP_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
/**
 * The dashboard's policy for one person. Forms go to this server only, with one exception: while
 * no GitHub App is set, an operator's page may post the App's manifest to GitHub's "new App"
 * address (GitHub takes it only as a form post). The dashboard's places live after the `#`, which
 * the server never sees, so the exception goes by who asks and when, not by the page.
 */
function appCsp(ctx: Ctx, user: Row) {
  const target = user.operator ? manifestTarget(ctx) : null;
  return target ? APP_CSP.replace("form-action 'self'", `form-action 'self' ${target}`) : APP_CSP;
}
/** Where someone goes who is in: the dashboard, where there is one. */
export const homeOf = (ctx: Ctx) => (ctx.assets ? '/app' : '/');

// Sign-in with GitHub keeps what it needs across the trip in a short-lived row; its id is the
// OAuth `state` and also sits in a cookie, so the answer must come back to the same browser.
// `prefix` starts the id: a page that comes back too late can still tell which kind it was.
export function startFlow(ctx: Ctx, data: Record<string, string>, prefix = '') {
  const id = prefix + randomBytes(18).toString('base64url');
  ctx.db.prepare('DELETE FROM flows WHERE expires < ?').run(now());
  ctx.db
    .prepare('INSERT INTO flows(id, data, expires) VALUES (?, ?, ?)')
    .run(id, JSON.stringify(data), now() + 600_000);
  return id;
}
/** The cookie that ties a flow to the browser that started it, for its ten minutes. */
export function flowCookie(ctx: Ctx, req: IncomingMessage, id: string) {
  const secure = baseUrl(ctx, req).startsWith('https:') ? '; Secure' : '';
  return `mypi_flow=${id}; HttpOnly; SameSite=Lax; Path=/; Max-Age=600${secure}`;
}
/** The cookie that ends a flow. */
export const FLOW_DONE = 'mypi_flow=; HttpOnly; Path=/; Max-Age=0';
export function takeFlow(ctx: Ctx, req: IncomingMessage, state: string) {
  if (!state || cookie(req, 'mypi_flow') !== state) return null;
  const row = ctx.db.prepare('DELETE FROM flows WHERE id = ? RETURNING *').get(state) as
    | Row
    | undefined;
  return row && Number(row.expires) > now()
    ? (JSON.parse(String(row.data)) as Record<string, string>)
    : null;
}
/**
 * The way out to "Sign in with GitHub" and back to /auth/github/callback: GitHub's address, and the
 * cookie that ties the trip to this browser. `data` is what the way back needs. It asks GitHub for
 * the person's email addresses only: their number, login and name are public there.
 */
export function signInTrip(ctx: Ctx, req: IncomingMessage, data: Record<string, string>) {
  const id = startFlow(ctx, data);
  const to = new URL('https://github.com/login/oauth/authorize');
  to.searchParams.set('client_id', ctx.github!.id);
  to.searchParams.set('redirect_uri', `${baseUrl(ctx, req)}${SIGN_IN_CALLBACK}`);
  to.searchParams.set('scope', 'user:email');
  to.searchParams.set('state', id);
  return { url: to.toString(), cookie: flowCookie(ctx, req, id) };
}
/** Why a link was refused: the GitHub account is another MyPi account's. */
export const LINKED_ELSEWHERE =
  'That GitHub account is linked to another MyPi account, so nothing changed.';
interface GitHubUser {
  id: string;
  /** The login, kept beside the link so Account → Security can name it (0.34). */
  login: string;
  name: string;
  /**
   * Their main address, once GitHub checked that it is theirs. `none`: it checked none. Null: nobody
   * asked (someone MyPi knows), or GitHub did not say.
   */
  email: { checked: string } | 'none' | null;
}
/**
 * Swap GitHub's code for who the person is. The access token is used here and never stored. Of
 * someone MyPi knows already, no address is asked: they sign in by their number.
 */
async function githubUser(
  ctx: Ctx,
  code: string,
  callback: string,
  known: (id: string) => boolean,
): Promise<GitHubUser | null> {
  const signal = AbortSignal.timeout(15_000);
  const json = { accept: 'application/json', 'content-type': 'application/json' };
  const token = (await ctx
    .fetch(SIGN_IN_CALLS.token, {
      method: 'POST',
      headers: json,
      body: JSON.stringify({
        client_id: ctx.github!.id,
        client_secret: ctx.github!.secret.reveal(),
        code,
        redirect_uri: callback,
      }),
      signal,
    })
    .then((r) => r.json())
    .catch(() => ({}))) as { access_token?: string };
  if (!token.access_token) return null;
  const headers = {
    authorization: `Bearer ${token.access_token}`,
    accept: 'application/vnd.github+json',
    'user-agent': 'mypi-cloud',
  };
  const user = (await ctx
    .fetch(SIGN_IN_CALLS.user, { headers, signal })
    .then((r) => r.json())
    .catch(() => ({}))) as { id?: number; login?: string; name?: string | null };
  if (!user.id || !user.login) return null;
  const id = String(user.id);
  let email: GitHubUser['email'] = null;
  if (!known(id)) {
    const emails = (await ctx
      .fetch(SIGN_IN_CALLS.emails, { headers, signal })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)) as { email: string; primary: boolean; verified: boolean }[] | null;
    const main = Array.isArray(emails) ? emails.find((e) => e.primary && e.verified) : null;
    if (main && !emailProblem(main.email)) email = { checked: main.email };
    else if (Array.isArray(emails)) email = 'none';
  }
  const login = user.login.slice(0, 60);
  // Nobody is there to type it again: what a name may not hold (`nameProblem`) is left out.
  const name = cutName(plainName(user.name ?? ''), 60);
  return { id, login: user.login.slice(0, 100), name: nameProblem(name) ? login : name, email };
}
/** A page with one or two lines about a sign-in that did not work out. `more`: HTML of our own. */
const say = (res: ServerResponse, title: string, status: number, text: string, more = '') => {
  message(res, title, `<p>${reachable(text)}</p>${more}`, status);
  return true;
};
/** Words of this server as HTML, with "reach out to us" as a link where they say it. */
export const reachable = (text: string) =>
  esc(text).replace('reach out to us', '<a href="/contact">reach out to us</a>');
const SIGN_IN = '<p><a href="/signin">Sign in</a></p>';
/**
 * Someone GitHub knows and MyPi does not: an account for them, when one may be made now, with their
 * GitHub account linked and their invite or code used, all in one step. Null: it answered why not.
 */
function newFromGithub(
  ctx: Ctx,
  req: IncomingMessage,
  res: ServerResponse,
  flow: Record<string, string>,
  who: GitHubUser,
): Row | null {
  const no = (...about: [title: string, status: number, text: string, more?: string]) => (
    say(res, ...about),
    null
  );
  const invite = flow.invite ? findInvite(ctx.db, flow.invite) : null;
  if (typeof invite === 'string') return no('Invite link', 410, invite);
  const checked = who.email && who.email !== 'none' ? who.email.checked : null;
  const code = flow.code && codeUsable(ctx.db, flow.code) ? flow.code : null;
  // GitHub's own address for someone, by their number and login. No two people ever share one, and
  // nobody can type one here (`typedEmailProblem`).
  const own = `${who.id}+${who.login}@users.noreply.github.com`;
  const taken = !!checked && !!userByEmail(ctx.db, checked);
  // Whoever signed up with a code or an invite typed their address, and nobody could check it. So it may
  // be in the wrong hands. GitHub says whose it is, and that account is still not touched: it may be
  // this person's own, with a password. They sign in to it, or come in without the address.
  const email = checked && !(taken && flow.apart) ? checked : own;
  if (userByEmail(ctx.db, email)) {
    const apart = githubForm(ctx, {
      next: safeNext(flow.next, homeOf(ctx)),
      ...(flow.invite ? { invite: flow.invite } : {}),
      ...(code ? { code } : {}),
      ...{ fresh: true, apart: true, label: 'Create an account without this address' },
    });
    return no(
      'Sign in',
      409,
      'An account with this email already exists. Sign in with your password, then link GitHub under Account → Security.',
      `${SIGN_IN}${taken ? `<p class="or">or, if that account is not yours</p>${apart}` : ''}`,
    );
  }
  const ticket = invite ? 'invite' : code ? 'code' : null;
  // They pressed the button to sign in, not to make an account: they may have one with a password.
  if (!ticket && !flow.new && signupNow(ctx) === 'open') {
    const make = githubForm(ctx, {
      next: safeNext(flow.next, homeOf(ctx)),
      fresh: true,
      first: true,
      label: 'Create an account',
    });
    return no(
      'No account yet',
      403,
      `Your GitHub account ${who.login} has no account here.`,
      `${make}<p class="muted">By creating one you accept the <a href="/terms">terms</a> and the <a href="/privacy">privacy notes</a>.</p><p class="muted">Do you have one with a password? <a href="/signin">Sign in with it</a>, then link GitHub under Account → Security.</p>`,
    );
  }
  const from = callerOf(ctx, req);
  const away = turnedAway(ctx, from, ticket);
  if (away)
    return no(
      'Sign up',
      away.status,
      away.text,
      signupNow(ctx) === 'code' && !ticket ? '<p><a href="/signup">Enter a code</a></p>' : SIGN_IN,
    );
  // A stranger comes in by an address that is theirs. Whoever was invited, somebody here knows.
  if (!ticket && !checked)
    return no(
      'Sign up',
      403,
      who.email === 'none'
        ? 'GitHub has not checked your email address yet. Confirm it on GitHub, then try again.'
        : 'GitHub did not say your email address. Try again in a moment.',
      '<p><a href="/signup">Back to sign-up</a></p>',
    );
  try {
    const user = makeAccount(ctx, { email, name: who.name, hash: null }, (made) => {
      const id = String(made.id);
      const linked = linkGithub(ctx, who, id);
      if (!linked) throw new NotMade('That GitHub account was linked just now. Sign in with it.');
      if (invite && !useInvite(ctx.db, invite, id))
        throw new NotMade('This invite link was already used. Ask for a new one.');
      if (!invite && code && !redeemCode(ctx.db, code))
        throw new NotMade('That code was just used by someone else.');
    });
    if (ticket !== 'code') cameIn(ctx, from);
    return user;
  } catch (error) {
    // Nothing of it is there: no account, and the invite or the code is as it was.
    if (error instanceof NotMade || error instanceof ApiError)
      return no('Sign up', 409, error.message, SIGN_IN);
    throw error;
  }
}
/** Keep that this GitHub account is this person's. Whether it was free. */
const linkGithub = (ctx: Ctx, who: Pick<GitHubUser, 'id' | 'login'>, user: string) =>
  Number(
    ctx.db
      .prepare(
        "INSERT OR IGNORE INTO identities(provider, subject, user, created, login) VALUES ('github', ?, ?, ?, ?)",
      )
      .run(who.id, user, now(), who.login).changes,
  ) > 0;
async function githubCallback(ctx: Ctx, req: IncomingMessage, res: ServerResponse, url: URL) {
  const flow = takeFlow(ctx, req, url.searchParams.get('state') ?? '');
  // A flow of another kind (creating the GitHub App) is no sign-in.
  if (!flow || flow.kind)
    return say(res, 'Sign in', 400, 'That sign-in took too long. Start again.', SIGN_IN);
  if (url.searchParams.get('error'))
    return say(res, 'Sign in', 400, 'GitHub says you did not allow it. Nothing changed.', SIGN_IN);
  const identity = (id: string) =>
    ctx.db
      .prepare("SELECT user FROM identities WHERE provider = 'github' AND subject = ?")
      .get(id) as Row | undefined;
  const who = await githubUser(
    ctx,
    url.searchParams.get('code') ?? '',
    `${baseUrl(ctx, req)}${SIGN_IN_CALLBACK}`,
    (id) => !!identity(id),
  );
  if (!who)
    return say(res, 'Sign in', 400, 'GitHub did not confirm who you are. Try again.', SIGN_IN);
  const known = identity(who.id);
  const signedIn = session(ctx, req);
  // A trip that Account → Security began for one person (`link`) links GitHub to that person, in
  // their own browser, or does nothing: it signs nobody else in.
  if (flow.link && String(signedIn?.id) !== flow.link)
    return say(
      res,
      'GitHub',
      400,
      'Sign in to MyPi first. Then link GitHub under Account → Security.',
    );
  if (flow.link && known && String(known.user) !== flow.link)
    return say(res, 'GitHub', 409, LINKED_ELSEWHERE);
  let user = known ? (userById(ctx.db, String(known.user)) ?? null) : null;
  // A sign-in keeps the login of a link up to date, and fills it for a link made before 0.34.
  if (known)
    ctx.db
      .prepare("UPDATE identities SET login = ? WHERE provider = 'github' AND subject = ?")
      .run(who.login, who.id);
  // GitHub is connected to an account only from that account's own signed-in browser, never by
  // matching an email address (sign-up emails are not verified). A link is a way to sign in, so an
  // account with a password is asked for it first, and only Account → Security asks.
  if (!user && signedIn) {
    // A person holds one GitHub link (0.34): another replaces it only from Account → Security.
    const holds = ctx.db
      .prepare("SELECT 1 FROM identities WHERE provider = 'github' AND user = ?")
      .get(String(signedIn.id));
    if (holds)
      return say(
        res,
        'GitHub',
        409,
        'This MyPi account is linked to another GitHub account. Change it under Account → Security.',
      );
    if (signedIn.password && !flow.link)
      return say(
        res,
        'GitHub',
        409,
        'You are signed in to MyPi already. To add this GitHub account, link it under Account → Security, which asks for your password.',
        '<p>To sign in as someone else, sign out first.</p>',
      );
    linkGithub(ctx, who, String(signedIn.id));
    audit(ctx.db, String(signedIn.id), 'user.github.link');
    user = signedIn;
  }
  /** Why their invite was not used, when they are in all the same. */
  let left = '';
  if (user) {
    if (user.disabled) return say(res, 'Sign in', 403, 'This account is turned off.');
    // Someone MyPi knows signs in, whatever holds for new people, and whatever becomes of an invite.
    const invite = flow.invite ? findInvite(ctx.db, flow.invite) : null;
    try {
      if (invite && typeof invite !== 'string') useInvite(ctx.db, invite, String(user.id));
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      left = error.message;
    }
    welcomeBack(ctx, user);
  } else {
    user = newFromGithub(ctx, req, res, flow, who);
    if (!user) return true;
  }
  // Rules this person wrote in reviews before GitHub was linked (github-rules.ts).
  addWaitingRules(ctx, who.id);
  audit(ctx.db, String(user.id), 'user.signin', { detail: { with: 'github' } });
  const cookies = [sessionCookie(ctx, req, String(user.id)), FLOW_DONE];
  const next = safeNext(flow.next, homeOf(ctx));
  if (left) {
    page(
      res,
      'Invite link',
      `<h1>You are signed in</h1><div class="card"><p>${reachable(left)}</p><p><a class="button" href="${esc(next)}">Go on</a></p></div>`,
      409,
      { 'set-cookie': cookies },
    );
    return true;
  }
  redirect(res, next, cookies);
  return true;
}
/**
 * `/auth/github`: the start of the trip. Only a form of this server's own pages starts one (`handlePage`
 * refuses any other POST). A link leads to the page that has the button.
 */
async function startGithub(ctx: Ctx, req: IncomingMessage, res: ServerResponse, url: URL) {
  const home = homeOf(ctx);
  if (req.method !== 'POST') {
    const get = (name: string) => url.searchParams.get(name) ?? '';
    const next = safeNext(get('next'), home);
    const invite = get('invite');
    const door = /^mpi_[\w-]{32}$/.test(invite)
      ? `/i/${invite}`
      : get('code')
        ? `/signup?${new URLSearchParams({ next, code: get('code').slice(0, 40) }).toString()}`
        : `/signin?next=${encodeURIComponent(next)}`;
    redirect(res, door);
    return true;
  }
  const input = await form(req);
  const next = safeNext(input.next, home);
  const code = (input.code ?? '').trim().slice(0, 40);
  const invite = input.invite && /^mpi_[\w-]{32}$/.test(input.invite) ? input.invite : '';
  const fresh = input.new === '1';
  // Where a code is needed, it is looked at before the person leaves for GitHub.
  if (fresh && !invite && (code || signupNow(ctx) === 'code')) {
    const { name, email } = input;
    const again = (error: string, status = 400) => {
      signUpPage(ctx, req, res, { next, typed: { name, email, code }, error, status });
      return true;
    };
    if (limitedCaller(ctx, 'signup', callerOf(ctx, req), 10))
      return again('Too many tries. Wait a minute.', 429);
    if (!code) return again('Give your code first. It goes with you to GitHub.');
    if (!codeUsable(ctx.db, code)) return again(BAD_CODE);
  }
  const trip = signInTrip(ctx, req, {
    ...{ next, code, invite },
    ...(fresh ? { new: '1' } : {}),
    ...(input.apart === '1' ? { apart: '1' } : {}),
  });
  redirect(res, trip.url, [trip.cookie]);
  return true;
}
const BAD_CODE = 'That code is not valid, or it was already used.';

async function signUp(ctx: Ctx, req: IncomingMessage, res: ServerResponse, url: URL) {
  const next = safeNext(url.searchParams.get('next'), homeOf(ctx));
  if (req.method !== 'POST') {
    const code = url.searchParams.get('code')?.slice(0, 40);
    signUpPage(ctx, req, res, { next, typed: { code } });
    return true;
  }
  const input = await form(req);
  const [name, email, code] = [input.name, input.email, input.code].map((v) =>
    (v ?? '').trim(),
  ) as [string, string, string];
  const again = (error: string, status = 400) => {
    signUpPage(ctx, req, res, { next, typed: { name, email, code }, error, status });
    return true;
  };
  const from = callerOf(ctx, req);
  if (limitedCaller(ctx, 'signup', from, 10)) return again('Too many tries. Wait a minute.', 429);
  const wrong =
    nameProblem(name) ?? typedEmailProblem(email) ?? passwordProblem(input.password ?? '');
  if (wrong) return again(wrong);
  // Nobody can check a typed address here, so this form is for whoever was given a code.
  if (!code)
    return again(
      signupNow(ctx) === 'open' ? 'Continue with GitHub, or give your code.' : 'Give your code.',
    );
  const away = turnedAway(ctx, from, 'code');
  if (away) return again(away.text, away.status);
  if (!codeUsable(ctx.db, code)) return again(BAD_CODE);
  const taken = 'There is already an account with this email. Sign in instead.';
  const problem = addressProblem(ctx, from, email, taken);
  if (problem) return again(problem.text, problem.status);
  const hash = await hashPassword(input.password!);
  try {
    // The code is used and the account made together: a code never pays for half a sign-up.
    const user = makeAccount(ctx, { email, name, hash }, () => {
      if (!redeemCode(ctx.db, code)) throw new NotMade('That code was just used by someone else.');
    });
    redirect(res, next, [sessionCookie(ctx, req, String(user.id))]);
    return true;
  } catch (error) {
    if (error instanceof NotMade) return again(error.message);
    throw error;
  }
}
/** `mypi login`: the terminal waits on this computer while the browser confirms who you are. */
async function cliPage(ctx: Ctx, req: IncomingMessage, res: ServerResponse, url: URL) {
  const input = req.method === 'POST' ? await form(req) : {};
  const get = (key: string) => input[key] ?? url.searchParams.get(key) ?? '';
  const pass = {
    cb: get('cb'),
    state: get('state'),
    challenge: get('challenge'),
    label: get('label'),
  };
  if (!loopbackAllowed(pass.cb) || !/^[\w-]{43}$/.test(pass.challenge))
    return (
      message(
        res,
        'Sign in a computer',
        `<p>Start again from your terminal: <code>${loginCommand(ctx)}</code>.</p>`,
        400,
      ),
      true
    );
  const user = session(ctx, req);
  if (!user) {
    const back = `/cli?${new URLSearchParams(pass).toString()}`;
    return (redirect(res, `/signin?next=${encodeURIComponent(back)}`), true);
  }
  if (req.method === 'POST') {
    if (input.action !== 'approve')
      return (message(res, 'Not signed in', '<p>The request was turned down.</p>'), true);
    if (tooManyComputers(ctx, user))
      return (message(res, 'Not signed in', `<p>${esc(TOO_MANY_COMPUTERS)}</p>`, 409), true);
    // A grant is made only by this form, sent from this page by a signed-in person.
    const code = createGrant(ctx.db, String(user.id), pass.challenge, pass.label || 'A computer');
    const back = new URL(pass.cb);
    back.searchParams.set('code', code);
    back.searchParams.set('state', pass.state);
    return (redirect(res, back.toString()), true);
  }
  page(
    res,
    'Sign in a computer',
    `<h1>Sign in this computer?</h1><div class="card"><p><b>${esc(pass.label || 'A computer')}</b></p>` +
      `<p>It will sync as ${esc(user.name)} (${esc(user.email)}). Only approve if you just ran <code>${loginCommand(ctx)}</code> yourself.</p>` +
      `<form method="post">${hidden(pass)}<button name="action" value="approve">Approve</button> <button class="quiet" name="action" value="deny">Deny</button></form></div>`,
  );
  return true;
}
/** Files of the built dashboard; anything else under /app is the app itself. */
function dashboard(ctx: Ctx, req: IncomingMessage, res: ServerResponse, url: URL) {
  const root = ctx.assets!;
  const asset = /^\/app\/(assets\/[\w.@/-]+|favicon\.svg)$/.exec(url.pathname)?.[1];
  if (asset) {
    const file = normalize(join(root, asset));
    if (!file.startsWith(root + sep) || !existsSync(file) || !MIME[extname(file)]) return false;
    res.writeHead(200, {
      'content-type': MIME[extname(file)]!,
      'x-content-type-options': 'nosniff',
      'cache-control': 'public, max-age=31536000, immutable',
    });
    res.end(readFileSync(file));
    return true;
  }
  // Pairing a browser: served without a session, so it can keep its address's # part (which
  // holds the pairing secret) before it signs in. It holds no data.
  if (url.pathname === '/app/pair' || url.pathname === '/app/pair/')
    return entry(res, join(root, 'pair.html'));
  const user = session(ctx, req);
  if (!user) {
    redirect(res, `/signin?next=${encodeURIComponent(url.pathname)}`);
    return true;
  }
  // A computer's page (remote use), where this server offers it.
  if (/^\/app\/computer\/[\w-]{1,64}\/?$/.test(url.pathname) && ctx.remote)
    return entry(res, join(root, 'computer.html'));
  return entry(res, join(root, 'index.html'), appCsp(ctx, user));
}
/** One of the built pages, under the dashboard's policy. */
function entry(res: ServerResponse, file: string, policy = APP_CSP) {
  if (!existsSync(file)) return false;
  res.writeHead(200, {
    ...HEADERS,
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': policy,
  });
  res.end(readFileSync(file));
  return true;
}

/**
 * The guides page (built beside the dashboard); every /docs/NAME is the same page. On a team's own server it says
 * whose server this is: the guides speak of MyPi Cloud too, and nobody may send their team's notes there by mistake.
 */
function docsPage(ctx: Ctx, req: IncomingMessage, res: ServerResponse) {
  const file = ctx.assets ? join(ctx.assets, 'docs.html') : null;
  if (!file || !existsSync(file)) return false;
  res.writeHead(200, {
    ...HEADERS,
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': APP_CSP,
  });
  const own = { name: settings(ctx.db).name, url: baseUrl(ctx, req), install: ctx.install };
  const mark = `<head><meta name="mypi-own-server" content="${esc(JSON.stringify(own))}">`;
  const html = readFileSync(file, 'utf8');
  res.end(ctx.mode === 'team' ? html.replace('<head>', () => mark) : html);
  return true;
}
/** The two fonts of the pages, from the dashboard's build, whose file names hold a hash. */
const FONTS: Record<string, RegExp> = {
  '/fonts/text.woff2': /^bricolage-grotesque-[\w-]+\.woff2$/,
  '/fonts/code.woff2': /^jetbrains-mono-[\w-]+\.woff2$/,
};
const fontFiles = new Map<string, string | null>();
/** What the pages load beside themselves: a font, or the mark for the browser's tab. */
function pageFile(ctx: Ctx, res: ServerResponse, path: string): boolean {
  const send = (type: string, body: string | Buffer) => {
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'content-type': type,
      'cache-control': 'public, max-age=604800',
    });
    res.end(body);
    return true;
  };
  if (path === '/favicon.svg') return send(MIME['.svg']!, MARK);
  const folder = ctx.assets && join(ctx.assets, 'assets');
  const wanted = FONTS[path];
  if (!folder || !wanted) return false;
  const key = `${folder} ${path}`;
  if (!fontFiles.has(key)) {
    const name = existsSync(folder) ? readdirSync(folder).find((file) => wanted.test(file)) : null;
    fontFiles.set(key, name ? join(folder, name) : null);
  }
  const file = fontFiles.get(key);
  return file ? send(MIME['.woff2']!, readFileSync(file)) : false;
}
/** Pages that exist beside the shared ones: sign-up, GitHub, the CLI hand-off, the dashboard. */
export async function handleCloudPage(ctx: Ctx, req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://x');
  const path = url.pathname;
  const get = req.method === 'GET';
  if (get && (path === '/favicon.svg' || path in FONTS)) return pageFile(ctx, res, path);
  if (path === '/cli') return cliPage(ctx, req, res, url);
  if (ctx.assets && (path === '/app' || path.startsWith('/app/')) && !path.startsWith('/app/api/'))
    return get ? dashboard(ctx, req, res, url) : false;
  // The public guides: no sign-in, the same strict policy as the dashboard. Team servers too.
  if (path === '/docs' || /^\/docs\/[\w-]+\/?$/.test(path))
    return get ? docsPage(ctx, req, res) : false;
  if (path === '/privacy' || path === '/terms') {
    if (!get) return false;
    const privacy = path === '/privacy';
    page(
      res,
      privacy ? 'Privacy' : 'Terms',
      privacy ? privacyPage(ctx) : termsPage(ctx),
      200,
      {},
      'text',
    );
    return true;
  }
  if (ctx.mode !== 'cloud') return false;
  if (path === '/signup') return signUp(ctx, req, res, url);
  // Where the dashboard leads after an account was deleted (0.35.1): a word that it is done.
  if (path === '/deleted' && get) {
    message(
      res,
      'Your account is deleted',
      '<p>What you shared with a team stays there, as “Former member”. Your notes are still on your computers.</p><p>Copies of this server keep the rest for up to 30 days.</p>',
    );
    return true;
  }
  if (path === '/contact') return contactPage(ctx, req, res, url);
  if (path === '/' && get) {
    if (session(ctx, req) && ctx.assets) return (redirect(res, '/app'), true);
    frontPage(ctx, req, res, homeOf(ctx));
    return true;
  }
  if (path === '/auth/github' && githubSignIn(ctx)) return startGithub(ctx, req, res, url);
  if (path === SIGN_IN_CALLBACK && get && githubSignIn(ctx))
    return githubCallback(ctx, req, res, url);
  return false;
}
