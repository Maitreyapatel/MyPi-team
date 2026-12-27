// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// A person links their GitHub account (0.34), so the server knows which GitHub reviews are theirs.
// It works on both kinds of server wherever a GitHub App is set, through the App's own sign-in
// keys: a company's own server has no "Sign in with GitHub".
//
// The trip goes out from Account → Security and comes back to the App's one callback,
// /github/connected, which connecting a team uses too. A link's flow has its own kind and its own
// start to its state, and it is bound to the person who pressed the button, in that browser. On
// the way back the server swaps GitHub's code for the person's token, asks GitHub who they are,
// and drops the token: it is used for that one call, never stored, logged or sent anywhere.
//
// What is kept is a row of `identities`: GitHub's number for the account, and its login. On MyPi
// Cloud that row is also how "Sign in with GitHub" finds a person, so a link made here is a way to
// sign in there, as one made by signing in is. A GitHub account links to one MyPi account, and a
// person holds one link: linking another replaces it, after the page asked.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { passwordIs } from './auth.js';
import {
  FLOW_DONE,
  flowCookie,
  LINKED_ELSEWHERE,
  signInTrip,
  startFlow,
  takeFlow,
} from './cloud-pages.js';
import { baseUrl, fail, limited, type Ctx, type Route } from './ctx.js';
import { audit, now, transaction, type Db, type Row } from './db.js';
import { github, GithubError, githubLinks, isName } from './github-app.js';
import { githubSignIn } from './github-signin.js';
import { githubNumber } from './github-installations.js';
import { addWaitingRules } from './github-rules.js';
import { esc, page, redirect, session } from './html.js';
import { cookie } from './lib.js';

/** The kind of a link's flow, and how its state starts. */
const LINK = 'github-link';
const LINK_STATE = 'link.';
const TITLE = 'Link GitHub';
const NO_APP = 'This server has no GitHub App yet. Its operator can set one up.';
const AGAIN = 'Start again from Account → Security.';
/** Why an unlink was refused on MyPi Cloud: GitHub is the only way this person signs in. */
export const SET_PASSWORD_FIRST =
  'GitHub is how you sign in. Set a password above first, then unlink GitHub.';
/** Asked for before linking where a link is a way to sign in, of an account that has a password. */
export const ASK_PASSWORD = 'Give your MyPi password to link a GitHub account.';
/** One counter for a person's tries, at the button and on the way back. */
const counter = (user: string) => `github-link:${user}`;
const callbackOf = (ctx: Ctx, req: IncomingMessage) => `${baseUrl(ctx, req)}/github/connected`;
/** A GitHub login: letters, digits, dashes; a company's GitHub may add dots and underscores. */
const LOGIN = /^[A-Za-z0-9][\w.-]{0,99}$/;

/** Whether this answer at /github/connected belongs to a link, not to connecting a team. */
export const linkReturn = (req: IncomingMessage, url: URL) =>
  req.method === 'GET' && (url.searchParams.get('state') ?? '').startsWith(LINK_STATE);

/** The GitHub account a person linked, newest first when a row from before 0.34 left two. */
export function githubLinkOf(
  db: Db,
  user: string,
): { subject: string; login: string | null } | null {
  const row = db
    .prepare(
      "SELECT subject, login FROM identities WHERE provider = 'github' AND user = ? ORDER BY created DESC, subject LIMIT 1",
    )
    .get(user) as Row | undefined;
  return row ? { subject: String(row.subject), login: row.login ? String(row.login) : null } : null;
}

/** What `GET /app/api/me` says about GitHub for this person. */
export function githubOfMe(ctx: Ctx, user: string) {
  const linked = githubLinkOf(ctx.db, user);
  return {
    // Sign-in with GitHub, where this server has it (MyPi Cloud only).
    enabled: githubSignIn(ctx),
    connected: !!linked,
    // Linking through the App (0.34): offered wherever an App is set.
    link: !!ctx.githubApp,
    ...(linked?.login ? { login: linked.login } : {}),
  };
}

/**
 * Keep the link GitHub just confirmed: its number and login, for this person. Refused when that
 * GitHub account is another MyPi account's, and when this person holds another link and did not
 * say to replace it. Either way nothing changes.
 */
export function linkAccount(
  db: Db,
  user: string,
  who: { id: string; login: string },
  replace: boolean,
): { ok: true } | { problem: string } {
  return transaction(db, () => {
    const holder = db
      .prepare("SELECT user FROM identities WHERE provider = 'github' AND subject = ?")
      .get(who.id) as Row | undefined;
    if (holder && String(holder.user) !== user) return { problem: LINKED_ELSEWHERE };
    const others = db
      .prepare(
        "SELECT COUNT(*) AS n FROM identities WHERE provider = 'github' AND user = ? AND subject != ?",
      )
      .get(user, who.id) as Row;
    const replaced = Number(others.n) > 0;
    if (replaced && !replace)
      return {
        problem: `Your MyPi account is linked to another GitHub account, so nothing changed. ${AGAIN}`,
      };
    db.prepare(
      "DELETE FROM identities WHERE provider = 'github' AND user = ? AND subject != ?",
    ).run(user, who.id);
    if (holder)
      db.prepare("UPDATE identities SET login = ? WHERE provider = 'github' AND subject = ?").run(
        who.login,
        who.id,
      );
    else
      db.prepare(
        "INSERT INTO identities(provider, subject, user, created, login) VALUES ('github', ?, ?, ?, ?)",
      ).run(who.id, user, now(), who.login);
    // Who linked and when, never which GitHub account.
    audit(db, user, 'user.github.link', replaced ? { detail: { replaced: true } } : {});
    return { ok: true as const };
  });
}

/** Take away a person's GitHub link. Null: there was none. */
export function unlinkAccount(db: Db, user: string): { ok: true } | null {
  return transaction(db, () => {
    const gone = db
      .prepare("DELETE FROM identities WHERE provider = 'github' AND user = ?")
      .run(user).changes;
    if (!Number(gone)) return null;
    audit(db, user, 'user.github.unlink');
    return { ok: true as const };
  });
}

export const GITHUB_LINK_ROUTES: Route[] = [
  {
    // Start linking: the page then goes to GitHub, which sends the person back to
    // /github/connected with a code and this state. `replace`: the page asked, and the person
    // said the new account replaces the one linked now. Where a linked account is a way to sign in
    // (MyPi Cloud), it asks for the account's password when it has one, as changing the password
    // does: whoever finds an open browser cannot add a way in that outlives it. Without an App,
    // the way goes through "Sign in with GitHub" and its own callback.
    method: 'POST',
    path: 'account/github/link',
    auth: 'web',
    scope: 'self',
    limit: 10,
    limitKey: ({ user }) => counter(String(user.id)),
    async run(ctx, call) {
      const me = String(call.user.id);
      const app = ctx.githubApp;
      if (!app && !githubSignIn(ctx)) return fail(404, NO_APP);
      const replace = call.body.replace === true;
      const linked = !!githubLinkOf(ctx.db, me);
      if (linked && !app) return fail(409, 'A GitHub account is linked already. Unlink it first.');
      if (linked && !replace)
        fail(409, 'A GitHub account is linked already. Say that the new one replaces it.');
      if (githubSignIn(ctx) && call.user.password) {
        const password = String(call.body.password ?? '');
        if (!password) fail(400, ASK_PASSWORD);
        // One count with changing the password: the two are no two ways to guess it.
        if (limited(ctx, `password:${me}`, 5, true)) fail(429, 'Too many tries. Wait a minute.');
        if (!(await passwordIs(call.user, password))) fail(400, 'The password is wrong.');
      }
      if (!app) {
        const trip = signInTrip(ctx, call.req, { next: ctx.assets ? '/app' : '/', link: me });
        call.res.setHeader('set-cookie', trip.cookie);
        return { url: trip.url };
      }
      const flow: Record<string, string> = { kind: LINK, user: me };
      if (replace) flow.replace = '1';
      const state = startFlow(ctx, flow, LINK_STATE);
      call.res.setHeader('set-cookie', flowCookie(ctx, call.req, state));
      return { url: githubLinks(app).authorize(state, callbackOf(ctx, call.req)) };
    },
  },
  {
    // Unlink: the person's own GitHub row goes, whether or not this server has an App or GitHub
    // sign-in now: what it kept is theirs to take away. On MyPi Cloud a person without a password
    // signs in with GitHub only, so they set a password first.
    method: 'DELETE',
    path: 'account/github',
    auth: 'web',
    scope: 'self',
    run(ctx, call) {
      const me = String(call.user.id);
      if (!githubLinkOf(ctx.db, me)) return fail(404, 'No GitHub account is linked.');
      if (ctx.mode === 'cloud' && !call.user.password) return fail(409, SET_PASSWORD_FIRST);
      return unlinkAccount(ctx.db, me) ?? fail(404, 'No GitHub account is linked.');
    },
  },
];

/**
 * Ask GitHub who the person is: swap the code for their token, read their number and login with
 * it, and drop it. The token never leaves this function. Null: GitHub gave no token, or no person.
 */
async function whoOnGithub(
  ctx: Ctx,
  code: string,
  callback: string,
): Promise<{ id: string; login: string } | null> {
  const swapped = await github<{ access_token?: unknown } | null>(ctx, 'oauthToken', {
    body: { code, redirect_uri: callback },
  });
  const token = swapped.data?.access_token;
  if (typeof token !== 'string' || !/^[\x21-\x7e]{1,4096}$/.test(token)) return null;
  const { data } = await github<{ id?: unknown; login?: unknown } | null>(ctx, 'user', {
    userToken: token,
  });
  const id = githubNumber(data?.id);
  const login = typeof data?.login === 'string' && LOGIN.test(data.login) ? data.login : null;
  return id && login ? { id, login } : null;
}

const card = (res: ServerResponse, body: string, status = 200) => {
  page(res, TITLE, `<h1>${TITLE}</h1><div class="card">${body}</div>`, status);
  return true;
};

/**
 * /github/connected, on the way back from linking. It needs the signed-in person who started the
 * flow, in the browser that started it. On any failure nothing changes, and the page says what to
 * do next.
 */
export async function githubLinked(
  ctx: Ctx,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
): Promise<boolean> {
  const back = `<p class="muted"><a href="${ctx.assets ? '/app#/account/security' : '/'}">${ctx.assets ? 'Back to Account' : 'Back to this server'}</a></p>`;
  const user = session(ctx, req);
  if (!user)
    return card(
      res,
      '<p>Sign in to MyPi first. Then press Link GitHub under Account → Security.</p><p><a class="button" href="/signin">Sign in</a></p>',
      401,
    );
  const me = String(user.id);
  /** Say why nothing changed. `done`: this browser's flow is over. */
  const stop = (status: number, text: string, done = true) => {
    if (done) res.setHeader('set-cookie', FLOW_DONE);
    return card(res, `<p>${esc(text)}</p>${back}`, status);
  };
  if (!ctx.githubApp) return stop(404, NO_APP, false);
  if (limited(ctx, counter(me), 10))
    return stop(429, `Too many tries. Wait a minute. ${AGAIN}`, false);
  const params = url.searchParams;
  const state = params.get('state') ?? '';
  // A state that is not this browser's flow ends nothing: a link from elsewhere cannot stop a
  // flow that is under way. One that another person started ends, and links nothing.
  const own = cookie(req, 'mypi_flow') === state;
  const flow = takeFlow(ctx, req, state);
  if (!flow || flow.kind !== LINK || flow.user !== me)
    return stop(
      400,
      `That took too long, or this link was used before. Nothing was linked. ${AGAIN}`,
      own,
    );
  if (params.get('error'))
    return stop(400, `GitHub says you did not allow it, so nothing was linked. ${AGAIN}`);
  const code = params.get('code') ?? '';
  if (!isName(code)) return stop(400, `GitHub sent no code. Nothing was linked. ${AGAIN}`);
  try {
    const who = await whoOnGithub(ctx, code, callbackOf(ctx, req));
    if (!who) return stop(400, `GitHub did not accept the code. Nothing was linked. ${AGAIN}`);
    // GitHub took a moment. A browser that was signed out meanwhile links nothing: a link can be a way
    // to sign in, and would outlive the new password that signed it out (0.35.4).
    if (String(session(ctx, req)?.id ?? '') !== me)
      return stop(401, `You are signed out. Nothing was linked. ${AGAIN}`);
    const done = linkAccount(ctx.db, me, who, flow.replace === '1');
    if ('problem' in done) return stop(409, done.problem);
    // Rules this person wrote in reviews before they linked (github-rules.ts).
    addWaitingRules(ctx, who.id);
    if (ctx.assets) redirect(res, '/app#/account/security', [FLOW_DONE]);
    else {
      res.setHeader('set-cookie', FLOW_DONE);
      card(res, `<p>Linked to GitHub as @${esc(who.login)}.</p>${back}`);
    }
    return true;
  } catch (error) {
    if (res.headersSent) return (res.end(), true);
    // Only words this server wrote: an unknown failure's own words are not shown or logged.
    if (!(error instanceof GithubError))
      return stop(500, `Something went wrong here, and nothing was linked. ${AGAIN}`);
    return stop(502, `${error.message} Nothing was linked. ${AGAIN}`);
  }
}
