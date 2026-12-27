// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  createGrant,
  decideDevice,
  deviceByCode,
  endSignIns,
  findInvite,
  hashPassword,
  loopbackAllowed,
  makeAccount,
  nameProblem,
  NotMade,
  passwordProblem,
  provision,
  signIn,
  TOO_MANY_COMPUTERS,
  tooManyComputers,
  typedEmailProblem,
  useInvite,
  welcomeBack,
} from './auth.js';
import { audit, ORG, settings, userById, type Row } from './db.js';
import { hasOwner } from './teams.js';
import {
  ApiError,
  baseUrl,
  callerOf,
  dropUser,
  limitedCaller,
  loginCommand,
  type Ctx,
} from './ctx.js';
import {
  aboutMyPi,
  errorLine,
  esc,
  field,
  form,
  frame,
  hasGuides,
  HEADERS,
  hidden,
  message,
  page,
  redirect,
  safeNext,
  sameOrigin,
  session,
  sessionCookie,
} from './html.js';
import { cookie, sha256 } from './lib.js';
import { handleCloudPage, homeOf, reachable } from './cloud-pages.js';
import { githubForm, signInPage } from './doors.js';
import { githubAppCreated } from './github-admin.js';
import { githubConnected } from './github-connect.js';
import { githubLinked, linkReturn, unlinkAccount } from './github-link.js';
import { addressProblem, cameIn, turnedAway } from './signup.js';

/** What to do next, for someone who may have come by a link and never have seen MyPi. */
const loginHint = (ctx: Ctx, req: IncomingMessage) =>
  `${ctx.install ? `<p>Install MyPi on your computer, if it is not there yet:</p><p><code>curl -fsSL ${esc(ctx.install)} | sh</code></p><p>Then sign it in:</p>` : '<p>On your computer, run:</p>'}` +
  `<p><code>${loginCommand(ctx)} ${esc(baseUrl(ctx, req))}</code></p>`;

/** HTML pages: invites (/i/TOKEN), sign-in, device approval, sign-out. Returns false if not a page. */
export async function handlePage(ctx: Ctx, req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://x');
  const team = settings(ctx.db).name;
  frame(ctx, req, res);
  if (req.method === 'POST' && !sameOrigin(ctx, req)) {
    message(res, 'Not allowed', 'This form must be sent from this page.', 403);
    return true;
  }
  const from = callerOf(ctx, req);
  // Whoever signs in, or is signed in, is never turned away because strangers send too much.
  const always = url.pathname === '/signin' || !!session(ctx, req);
  if (req.method === 'POST' && limitedCaller(ctx, 'page', from, 30, always)) {
    message(res, 'Slow down', 'Too many tries. Wait a minute and try again.', 429);
    return true;
  }
  // GitHub sends the operator back here after "Create the GitHub App". Cloud and team servers.
  if (url.pathname === '/github/app/created')
    return req.method === 'GET' ? githubAppCreated(ctx, req, res, url) : false;
  // GitHub sends a team's owner back here after "Connect GitHub"; the page of choices posts here.
  // A person who pressed "Link GitHub" under Account → Security comes back here too (0.34).
  if (url.pathname === '/github/connected')
    return linkReturn(req, url)
      ? githubLinked(ctx, req, res, url)
      : req.method === 'GET' || req.method === 'POST'
        ? githubConnected(ctx, req, res, url)
        : false;
  if (await handleCloudPage(ctx, req, res)) return true;
  const invite = /^\/i\/([\w-]+)$/.exec(url.pathname);
  if (invite) return invitePage(ctx, req, res, invite[1]!, team, url);
  if (url.pathname === '/' && req.method === 'GET') {
    const user = session(ctx, req);
    message(
      res,
      team,
      user
        ? `<p>Signed in as ${esc(user.name)} (${esc(user.email)}).</p><form method="post" action="/signout"><button class="quiet">Sign out of this browser</button></form>`
        : `<p>This is the MyPi team server for ${esc(team)}. To join, open the invite link you were sent.</p><p><a href="/signin">Sign in</a></p>`,
    );
    return true;
  }
  if (url.pathname === '/signin') {
    const next = safeNext(url.searchParams.get('next'), homeOf(ctx));
    if (req.method === 'GET' && session(ctx, req)) return (redirect(res, next), true);
    let error = '';
    if (req.method === 'POST') {
      const input = await form(req);
      const user = await signIn(ctx, input.email ?? '', input.password ?? '', from.near);
      if (typeof user !== 'string') {
        welcomeBack(ctx, user);
        redirect(res, next, [sessionCookie(ctx, req, String(user.id))]);
        return true;
      }
      error = user;
    }
    signInPage(ctx, res, next, error);
    return true;
  }
  if (url.pathname === '/device') {
    // The whole form first, then who asks: a slow form must not count for a browser that was signed out
    // meanwhile (0.35.4).
    const input = req.method === 'POST' ? await form(req) : {};
    const user = session(ctx, req);
    const code = url.searchParams.get('code') ?? '';
    if (!user) {
      res.writeHead(303, {
        ...HEADERS,
        location: `/signin?next=${encodeURIComponent(`/device?code=${code}`)}`,
      });
      res.end();
      return true;
    }
    if (req.method === 'POST') {
      if (input.action === 'approve' && tooManyComputers(ctx, user)) {
        message(res, 'Not signed in', `<p>${esc(TOO_MANY_COMPUTERS)}</p>`, 409);
        return true;
      }
      const ok = decideDevice(
        ctx.db,
        input.code ?? '',
        String(user.id),
        input.action === 'approve',
      );
      if (ok && input.action === 'approve')
        message(res, 'Signed in', '<p>The computer is signed in. You can close this page.</p>');
      else if (ok) message(res, 'Not signed in', '<p>The request was turned down.</p>');
      else message(res, 'Code not found', '<p>That code is wrong or expired. Try again.</p>', 404);
      return true;
    }
    const device = code ? deviceByCode(ctx.db, code) : undefined;
    const when = device ? new Date(Number(device.created)).toLocaleString('en-GB') : '';
    page(
      res,
      `Sign in a computer · ${team}`,
      device
        ? `<h1>Sign in this computer?</h1><div class="card"><p><b>${esc(device.label)}</b><br><span class="muted">from ${esc(device.ip)} · ${esc(when)}</span></p><p>It gets access to ${esc(team)} as ${esc(user.name)}. Only approve if you just started <code>${loginCommand(ctx)}</code> yourself.</p><form method="post">${hidden({ code: String(device.code) })}<button name="action" value="approve">Approve</button> <button class="quiet" name="action" value="deny">Deny</button></form></div>`
        : `<h1>Sign in a computer</h1><form class="card" method="get">${errorLine(code ? 'That code is wrong or expired.' : '')}${field('code', 'The code your terminal shows', { value: code, auto: 'off' })}<button>Continue</button></form>`,
    );
    return true;
  }
  if (url.pathname === '/signout' && req.method === 'POST') {
    const token = cookie(req, 'mypi_s');
    if (token) ctx.db.prepare('DELETE FROM tokens WHERE hash = ?').run(sha256(token));
    message(res, 'Signed out', '<p>This browser is signed out.</p>', 200);
    return true;
  }
  return false;
}
const HAS_ACCOUNT = 'There is already an account with this email. Sign in below instead.';
async function invitePage(
  ctx: Ctx,
  req: IncomingMessage,
  res: ServerResponse,
  token: string,
  team: string,
  url: URL,
) {
  const found = findInvite(ctx.db, token);
  if (typeof found === 'string') {
    message(res, 'Invite link', `<p>${esc(found)}</p>`, 410);
    return true;
  }
  const project = found.project
    ? (ctx.db.prepare('SELECT name FROM projects WHERE id = ?').get(String(found.project)) as Row)
    : null;
  const input = req.method === 'POST' ? await form(req) : {};
  // Set by `mypi team join` so the browser can hand the sign-in back to the terminal.
  const pass = {
    cb: input.cb ?? url.searchParams.get('cb') ?? '',
    state: input.state ?? url.searchParams.get('state') ?? '',
    challenge: input.challenge ?? url.searchParams.get('challenge') ?? '',
    label: input.label ?? url.searchParams.get('label') ?? '',
  };
  const from = callerOf(ctx, req);
  let error = '';
  let user: Row | null = null;
  /** The invite is used for someone who has an account. False: somebody else was first. */
  const accept = (who: Row) => {
    try {
      if (!useInvite(ctx.db, found, String(who.id))) return false;
      user = who;
    } catch (failure) {
      // The team is full. The invite is as it was, and so is their account.
      if (!(failure instanceof ApiError)) throw failure;
      error = failure.message;
    }
    return true;
  };
  if (req.method === 'POST') {
    let fresh = true;
    let unlinked = false;
    if (found.kind === 'reset') {
      error = passwordProblem(input.password ?? '') ?? '';
      if (!error && !useInvite(ctx.db, found, String(found.user)))
        error = 'This link was already used.';
      if (!error) {
        user = userById(ctx.db, String(found.user)) ?? null;
        ctx.db
          .prepare('UPDATE users SET password = ?, failures = 0, locked_until = 0 WHERE id = ?')
          .run(await hashPassword(input.password!), String(found.user));
        // A new password signs every browser and computer out: whoever knew the old one is gone. So is a
        // GitHub account they may have linked meanwhile (0.35.4).
        endSignIns(ctx.db, String(found.user));
        unlinked = !!unlinkAccount(ctx.db, String(found.user));
        dropUser(ctx, String(found.user));
        audit(ctx.db, String(found.user), 'user.password');
      }
    } else if (input.action === 'create') {
      const email = (input.email ?? '').trim();
      const name = input.name ?? '';
      const away = turnedAway(ctx, from, 'invite');
      error =
        away?.text ??
        nameProblem(name) ??
        typedEmailProblem(email) ??
        passwordProblem(input.password ?? '') ??
        addressProblem(ctx, from, email, HAS_ACCOUNT)?.text ??
        '';
      if (!error) {
        const hash = await hashPassword(input.password!);
        try {
          user = makeAccount(ctx, { email, name, hash, admin: !!found.admin }, (made) => {
            if (!useInvite(ctx.db, found, String(made.id))) {
              fresh = false;
              throw new NotMade();
            }
          });
          cameIn(ctx, from);
        } catch (failure) {
          // Nothing of the account is there, and the invite is as it was.
          if (!(failure instanceof NotMade || failure instanceof ApiError)) throw failure;
          error = failure.message;
        }
      }
    } else if (input.action === 'signin') {
      const result = await signIn(ctx, input.email ?? '', input.password ?? '', from.near);
      if (typeof result === 'string') error = result;
      else fresh = accept(result);
    } else if (input.action === 'join') {
      const who = session(ctx, req);
      if (who) fresh = accept(who);
    }
    if (!fresh) {
      message(
        res,
        'Invite link',
        '<p>This invite link was already used. Ask for a new one.</p>',
        410,
      );
      return true;
    }
    if (user) {
      const me = String((user as Row).id);
      // Whoever comes by an invite is let in again. A new password alone does not do that.
      if (found.kind === 'reset') welcomeBack(ctx, user);
      else provision(ctx, user);
      if (found.project) ctx.live.send(String(found.project), 'member');
      const headers = {
        ...HEADERS,
        'set-cookie': sessionCookie(ctx, req, me),
      };
      if (loopbackAllowed(pass.cb) && /^[\w-]{43}$/.test(pass.challenge)) {
        const code = createGrant(ctx.db, me, pass.challenge, pass.label || 'A computer');
        const back = new URL(pass.cb);
        back.searchParams.set('code', code);
        back.searchParams.set('state', pass.state);
        res.writeHead(303, { ...headers, location: back.toString() });
        res.end();
        return true;
      }
      const home = ctx.assets ? '<p><a class="button" href="/app">Open the dashboard</a></p>' : '';
      page(
        res,
        `Welcome · ${team}`,
        `<h1>You're in</h1><div class="card"><p>${found.kind === 'reset' ? `Your password is changed, and every browser and computer is signed out.${unlinked ? ' GitHub is no longer linked. You can link it again under Account → Security.' : ''}` : `You joined ${esc(project?.name ?? team)}.`}</p>${loginHint(ctx, req)}${home}</div>`,
        200,
        headers,
      );
      return true;
    }
  }
  const signedIn = session(ctx, req);
  const group = found.team
    ? (ctx.db.prepare('SELECT name FROM teams WHERE id = ?').get(String(found.team)) as Row)
    : null;
  const what = project
    ? `the project <b>${esc(project.name)}</b> in ${esc(team)}`
    : group
      ? `the team <b>${esc(group.name)}</b>`
      : found.admin
        ? `${esc(team)} as ${hasOwner(ctx.db, ORG) ? 'an admin' : 'its owner'}`
        : esc(team);
  // Who made the link, as teammates know them. A team server's first link is made by nobody.
  const maker = found.created_by ? userById(ctx.db, String(found.created_by)) : null;
  const by = maker && !maker.disabled ? String(maker.name) : '';
  // GitHub can finish an invite too; a waiting terminal gets its answer through /cli afterwards.
  const after =
    loopbackAllowed(pass.cb) && pass.challenge
      ? `/cli?${new URLSearchParams(pass).toString()}`
      : homeOf(ctx);
  // "reach out to us" is a link where a full team's refusal says it.
  const wrong = error ? `<p class="error" role="alert">${reachable(error)}</p>` : '';
  if (found.kind === 'reset') {
    const who = userById(ctx.db, String(found.user));
    page(
      res,
      `New password · ${team}`,
      `<h1>Set a new password</h1><form class="card" method="post">${wrong}<p>For ${esc(who?.email)}</p>${field('password', 'New password (10 characters or more)', { type: 'password', auto: 'new-password' })}${hidden(pass)}<button>Save</button></form>`,
      error ? 400 : 200,
    );
    return true;
  }
  const typed = (action: string, name: string) =>
    input.action === action ? (input[name] ?? '') : '';
  // One press for most people, so it comes first. Then the form, for those who would rather have a password.
  const trip = { next: after, invite: token, fresh: true };
  const github = githubForm(ctx, { ...trip, first: true });
  const orPassword = github ? `${github}<p class="or">or with a password</p>` : '';
  const quietly = githubForm(ctx, trip);
  const orGithub = quietly ? `<p class="or">or</p>${quietly}` : '';
  const signForm = (look: string) =>
    `<form method="post">${hidden({ ...pass, action: 'signin' })}` +
    field('email', 'Email', {
      type: 'email',
      id: 'my-email',
      value: typed('signin', 'email'),
      auto: 'username',
    }) +
    field('password', 'Password', {
      type: 'password',
      id: 'my-password',
      auto: 'current-password',
    }) +
    `<button${look}>Sign in and join</button></form>`;
  const away = turnedAway(ctx, from, 'invite');
  const other = away
    ? // Nobody new comes in now. Whoever has an account joins with it.
      `<h2>Sign in and join</h2><p>${esc(away.text)} If you have an account, join with it.</p>${signForm('')}${orGithub}`
    : `<h2>New here</h2>${orPassword}<form method="post">${hidden({ ...pass, action: 'create' })}` +
      field('name', 'Your name', { value: typed('create', 'name'), auto: 'name', most: 60 }) +
      field('email', 'Email', {
        type: 'email',
        value: typed('create', 'email'),
        auto: 'username',
        most: 200,
      }) +
      field('password', 'Password (10 characters or more)', {
        type: 'password',
        auto: 'new-password',
      }) +
      `<button${github ? ' class="quiet"' : ''}>Create account and join</button></form>` +
      `<details${input.action === 'signin' ? ' open' : ''}><summary>I have an account</summary>${signForm(' class="quiet"')}</details>`;
  page(
    res,
    `Join ${team}`,
    `<div class="say"><h1>Join ${what}</h1><p>${by ? `${esc(by)} invites you. ` : ''}After you join, install MyPi and sign your computer in. The dashboard shows you how.</p></div>` +
      `<section class="card">${wrong}${
        signedIn
          ? `<h2>Join as ${esc(signedIn.name)}</h2><form method="post">${hidden({ ...pass, action: 'join' })}<button>Join</button></form><details${input.action && input.action !== 'join' ? ' open' : ''}><summary>Join as someone else</summary>${other}</details>`
          : other
      }</section><div class="more">${aboutMyPi(hasGuides(ctx), ctx.mode === 'team')}</div>`,
    error ? 400 : 200,
    {},
    'front',
  );
  return true;
}
