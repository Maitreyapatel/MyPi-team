// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// A team connects GitHub (0.33): its owner presses "Connect GitHub" once, and from then on the
// server knows which installation of the MyPi GitHub App serves that team, and for which
// repositories.
//
// The flow always starts with the person saying who they are to the App on GitHub. GitHub sends
// people to the App's callback after a fresh install, but nowhere when the App is installed
// already (a second team, a reconnect). So the server asks GitHub itself, with that person's own
// token, which installations are theirs, and connects only one from that list. An
// `installation_id` in an address is a hint and nothing more.
//
// A connection gives a team no more than the person who connected could reach on GitHub. GitHub
// lists an installation for anyone who can reach one repository it covers, so in the same
// request the server also asks which repositories of that installation this person can reach,
// and keeps for the team those this person can write to (`push`, `maintain` or `admin`): each
// one's name, and GitHub's own number for it. Only they count. Read access is not enough, or a
// read-only collaborator's team could post App-signed cards on another team's pull requests.
//
// The person's token is used for those calls and dropped: it is never stored or logged, it lives
// for one request, and no GitHub account is linked to a MyPi account here. So nothing can be
// connected or read again later without the person going through GitHub once more: choosing
// among several accounts, and "Refresh repositories", each start a new trip that names the
// installation.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { FLOW_DONE, flowCookie, startFlow, takeFlow } from './cloud-pages.js';
import { baseUrl, fail, limited, type Ctx, type Route } from './ctx.js';
import type { Row } from './db.js';
import { github, GithubError, githubLinks, isName, type GithubApp } from './github-app.js';
import {
  canWrite,
  connectInstallation,
  disconnectInstallation,
  dropForgottenTokens,
  githubNumber,
  installationId,
  NotAnOwner,
  reachesNothing,
  readInstallation,
  readListed,
  REPO_PAGES,
  teamGithub,
  type Installation,
  type Reached,
} from './github-installations.js';
import { trimHint } from './github-events.js';
import { startingPoints } from './github-start.js';
import { CSP, esc, form, hidden, page, redirect, session } from './html.js';
import { cookie } from './lib.js';
import { requireTeam } from './team-routes.js';
import { teamById, teamRole } from './teams.js';

/** The two kinds of flow: on the way to GitHub and back, and choosing among several accounts. */
const CONNECT = 'github-connect';
const CHOICE = 'github-choice';
const NO_APP = 'This server has no GitHub App yet. Its operator can set one up.';
const NO_CONNECTION = 'This team has no such GitHub connection.';
const AGAIN = 'Start again from your team’s Settings.';
const TITLE = 'Connect GitHub';
/** One counter for a person's tries, at the button and on each way back. */
const counter = (user: string) => `github-connect:${user}`;
const callbackOf = (ctx: Ctx, req: IncomingMessage) => `${baseUrl(ctx, req)}/github/connected`;
/** A person's installations are read a hundred at a time, up to this many pages. */
const MAX_PAGES = 5;
/** As many accounts as the page of choices shows. */
const MAX_CHOICES = 50;
/** More repositories than GitHub can hold for one account: a count beyond it is not believed. */
const MAX_TOTAL = 10_000_000;

export const GITHUB_CONNECT_ROUTES: Route[] = [
  {
    // What a team's Settings show: whether this server has an App, the team's connections, and
    // which of its projects they serve. GitHub is not asked.
    method: 'GET',
    path: 'teams/:team/github',
    auth: 'web',
    scope: 'team',
    run(ctx, call) {
      const me = String(call.user.id);
      const { team } = requireTeam(ctx, call.params.team!, me);
      return teamGithub(ctx, String(team.id), me);
    },
  },
  {
    // Start connecting: the page then goes to GitHub, which sends the person back to
    // /github/connected with a code and this state. With `installation`, one of the team's
    // connections: read its list of repositories again ("Refresh repositories").
    method: 'POST',
    path: 'teams/:team/github/connect',
    auth: 'web',
    scope: 'team',
    limit: 10,
    limitKey: ({ user }) => counter(String(user.id)),
    run(ctx, call) {
      const me = String(call.user.id);
      const { team } = requireTeam(ctx, call.params.team!, me, 'owner');
      const app = ctx.githubApp ?? fail(409, NO_APP);
      const id = String(team.id);
      const flow: Record<string, string> = { kind: CONNECT, team: id, user: me };
      if (call.body.installation !== undefined) {
        const named = installationId(call.body.installation);
        const has =
          named &&
          ctx.db
            .prepare('SELECT 1 FROM team_github WHERE team = ? AND installation = ?')
            .get(id, named);
        if (!named || !has) return fail(404, NO_CONNECTION);
        flow.installation = named;
      }
      const state = startFlow(ctx, flow);
      call.res.setHeader('set-cookie', flowCookie(ctx, call.req, state));
      return { url: githubLinks(app).authorize(state, callbackOf(ctx, call.req)) };
    },
  },
  {
    // Take a connection away from this team, with its list of repositories. The App stays
    // installed on GitHub: the answer says where the account's owner removes it.
    method: 'POST',
    path: 'teams/:team/github/disconnect',
    auth: 'web',
    scope: 'team',
    run(ctx, call) {
      const me = String(call.user.id);
      const { team } = requireTeam(ctx, call.params.team!, me, 'owner');
      const id = installationId(call.body.installation);
      const gone = id ? disconnectInstallation(ctx, String(team.id), id, me) : null;
      if (!id || !gone) return fail(404, NO_CONNECTION);
      const uninstall = ctx.githubApp
        ? githubLinks(ctx.githubApp).installation(id, { name: gone.account, org: gone.org })
        : null;
      return { ok: true, account: gone.account, uninstall };
    },
  },
];

/** What GitHub said about one person, asked with their own token within one request. */
interface Asked {
  /** The installations of this App that are theirs to connect. */
  mine: Installation[];
  /** Whether that list was read to its end. */
  whole: boolean;
  /** The one to connect, as `pick` chose it from `mine`. */
  target: Installation | null;
  /** The repositories of `target` this person can reach. */
  reached: Reached | null;
}
/**
 * Swap GitHub's code for the person's own token, ask with it which installations of this App are
 * theirs and which repositories of the one to connect they can reach, and drop it. The token
 * never leaves this function. Null: GitHub gave no token. A call that fails throws, so a failure
 * part-way connects nothing.
 *
 * GitHub's list holds every installation the person can reach, which is more than the ones that
 * are theirs to connect: someone given one repository of another person's account sees that
 * account's installation too. So an installation on a personal account counts only for the
 * account's own owner. For an organisation the list of repositories is what keeps a connection
 * to what this person can reach.
 */
async function askGithub(
  ctx: Ctx,
  app: GithubApp,
  code: string,
  callback: string,
  pick: (mine: Installation[]) => Installation | null,
): Promise<Asked | null> {
  const swapped = await github<{ access_token?: unknown } | null>(ctx, 'oauthToken', {
    body: { code, redirect_uri: callback },
  });
  const token = swapped.data?.access_token;
  if (typeof token !== 'string' || !/^[\x21-\x7e]{1,4096}$/.test(token)) return null;
  const found = new Map<string, Installation>();
  /** Installations on a personal account: their id, and that account's number on GitHub. */
  const personal = new Map<string, string | null>();
  let whole = false;
  for (let at = 1; at <= MAX_PAGES; at++) {
    const { data } = await github<{ installations?: unknown } | null>(ctx, 'userInstallations', {
      userToken: token,
      query: { per_page: 100, page: at },
    });
    const list: unknown[] = Array.isArray(data?.installations) ? data.installations : [];
    for (const entry of list) {
      const one = readInstallation(entry, app.id);
      if (!one) continue;
      found.set(one.id, one);
      if (one.kind === 'user')
        personal.set(one.id, githubNumber((entry as { account: { id?: unknown } }).account.id));
    }
    whole = list.length < 100;
    if (whole) break;
  }
  if (personal.size) {
    const who = await github<{ id?: unknown } | null>(ctx, 'user', { userToken: token });
    const me = githubNumber(who.data?.id);
    for (const [id, account] of personal) if (!me || account !== me) found.delete(id);
  }
  const mine = [...found.values()];
  const target = pick(mine);
  if (!target) return { mine, whole, target: null, reached: null };
  // Which repositories of that installation this person can write to. Only a name, GitHub's
  // number and the person's permissions are read from each entry. One under another account,
  // without a number, or that this person may only read, is not kept: a team posts only where its
  // connecting person could write.
  const under = `${target.account.toLowerCase()}/`;
  const repos = new Map<string, string>();
  let seen = 0;
  let total = 0;
  for (let at = 1; at <= REPO_PAGES; at++) {
    const { data } = await github<{ total_count?: unknown; repositories?: unknown } | null>(
      ctx,
      'userInstallationRepos',
      {
        userToken: token,
        params: { installation_id: target.id },
        query: { per_page: 100, page: at },
      },
    );
    const list: unknown[] = Array.isArray(data?.repositories) ? data.repositories : [];
    const said = data?.total_count;
    if (typeof said === 'number' && Number.isInteger(said) && said >= 0 && said <= MAX_TOTAL)
      total = Math.max(total, said);
    seen += list.length;
    for (const entry of list) {
      const one = readListed(entry);
      if (one?.repo.startsWith(under) && canWrite(entry)) repos.set(one.repo, one.id);
    }
    if (list.length < 100 || (total > 0 && seen >= total)) break;
  }
  const listed = [...repos].map(([repo, id]) => ({ repo, id }));
  return { mine, whole, target, reached: { repos: listed, total: Math.max(total, seen) } };
}
/** The team's Settings tab in the dashboard, or the nearest place there is. */
function settingsOf(ctx: Ctx, team: Row | null) {
  if (!ctx.assets) return '/';
  const slug = team ? String(team.slug) : ctx.mode === 'team' ? 'org' : '';
  return slug ? `/app#/t/${encodeURIComponent(slug)}/settings` : '/app#/teams';
}
const card = (res: ServerResponse, body: string, status = 200) =>
  page(res, TITLE, `<h1>${TITLE}</h1><div class="card">${body}</div>`, status);
/**
 * The page of choices posts to this server, which answers by sending the person to GitHub. A
 * browser holds a form to the page's policy all the way, so that page names the App's GitHub.
 */
const choiceCsp = (app: GithubApp) =>
  CSP.replace("form-action 'self'", `form-action 'self' ${new URL(app.web).origin}`);
const count = (n: number) => `${n} ${n === 1 ? 'repository' : 'repositories'}`;

/**
 * /github/connected: where GitHub sends a person back, and where the page of choices posts to.
 * It needs the signed-in person who started the flow, in the browser that started it. On any
 * failure nothing is connected and no list changes, and the page says what to do next.
 */
export async function githubConnected(
  ctx: Ctx,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
): Promise<boolean> {
  const user = session(ctx, req);
  if (!user) {
    card(
      res,
      '<p>Sign in to MyPi first. Then open your team’s Settings and press Connect GitHub.</p><p><a class="button" href="/signin">Sign in</a></p>',
      401,
    );
    return true;
  }
  const me = String(user.id);
  let team: Row | null = null;
  const back = () =>
    `<p class="muted"><a href="${esc(settingsOf(ctx, team))}">${ctx.assets ? 'Back to Settings' : 'Back to this server'}</a></p>`;
  /** Say why nothing was connected. `done`: this browser's flow is over. */
  const stop = (status: number, text: string, done = true) => {
    if (done) res.setHeader('set-cookie', FLOW_DONE);
    card(res, `<p>${esc(text)}</p>${back()}`, status);
    return true;
  };
  const app = ctx.githubApp;
  if (!app) return stop(404, NO_APP, false);
  if (limited(ctx, counter(me), 10))
    return stop(429, `Too many tries. Wait a minute. ${AGAIN}`, false);
  try {
    const input = req.method === 'POST' ? await form(req) : null;
    /** A form may be slow, and GitHub too. A browser that was signed out meanwhile connects nothing (0.35.4). */
    const signedOut = () => String(session(ctx, req)?.id ?? '') !== me;
    const SIGNED_OUT = `You are signed out. Nothing was connected. ${AGAIN}`;
    if (signedOut()) return stop(401, SIGNED_OUT);
    const params = url.searchParams;
    const state = input ? (input.state ?? '') : (params.get('state') ?? '');
    // No state: the person installed the App from GitHub's own pages. Nothing is known about
    // which team they mean, so nothing is connected.
    if (!state)
      return stop(
        200,
        'Nothing is connected yet. Open your team’s Settings in MyPi and press Connect GitHub.',
        false,
      );
    // A state that is not this browser's flow ends nothing: a link from elsewhere cannot stop a
    // flow that is under way.
    const own = cookie(req, 'mypi_flow') === state;
    const flow = takeFlow(ctx, req, state);
    if (!flow || flow.kind !== (input ? CHOICE : CONNECT) || flow.user !== me)
      return stop(
        400,
        `That took too long, or this link was used before. Nothing was connected. ${AGAIN}`,
        own,
      );
    // The team may have changed hands, or gone, in the minutes since.
    const found = teamById(ctx.db, flow.team ?? '');
    if (!found || teamRole(ctx.db, String(found.id), me) !== 'owner')
      return stop(403, 'Only a team owner can connect GitHub. Nothing was connected.');
    team = found;
    const id = String(team.id);
    if (input) {
      // The person chose an account. Nothing can be connected here: their token is gone, and
      // with it the way to ask which repositories they can reach. So the choice starts a new
      // trip through GitHub that names the installation, and GitHub (which sends a person who
      // already agreed straight back) is asked again on the way back. An id the browser made up
      // is not on GitHub's list then, and connects nothing.
      const chosen = installationId(input.installation);
      if (!chosen)
        return stop(
          400,
          `That is not an account GitHub listed for you. Nothing was connected. ${AGAIN}`,
        );
      const next = startFlow(ctx, { kind: CONNECT, team: id, user: me, installation: chosen });
      redirect(res, githubLinks(app).authorize(next, callbackOf(ctx, req)), [
        flowCookie(ctx, req, next),
      ]);
      return true;
    }
    if (params.get('error'))
      return stop(400, `GitHub says you did not allow it, so nothing was connected. ${AGAIN}`);
    if (params.get('setup_action') === 'request')
      return stop(
        200,
        'GitHub asked the account’s owner to approve MyPi. Once they have, press Connect GitHub again.',
      );
    const code = params.get('code') ?? '';
    if (!isName(code)) return stop(400, `GitHub sent no code. Nothing was connected. ${AGAIN}`);
    const connected = new Set(
      (
        ctx.db
          .prepare(
            `SELECT t.installation FROM team_github t JOIN github_installations g ON g.id = t.installation
             WHERE t.team = ? AND g.removed IS NULL`,
          )
          .all(id) as Row[]
      ).map((row) => String(row.installation)),
    );
    // The flow may name the installation: the person chose it, or is reading its list again.
    // Otherwise the address may name one (GitHub adds it after an install). Either counts only
    // when GitHub lists it for this person; without a name, a single one not yet connected is
    // the one meant. Nothing else is connected without the person's choice.
    const named = flow.installation === undefined ? null : installationId(flow.installation);
    const hint = params.get('installation_id');
    const open = (mine: Installation[]) => mine.filter((one) => !connected.has(one.id));
    const asked = await askGithub(ctx, app, code, callbackOf(ctx, req), (mine) => {
      if (flow.installation !== undefined) return mine.find((one) => one.id === named) ?? null;
      const hinted = mine.find((one) => one.id === installationId(hint));
      const rest = open(mine);
      return hinted ?? (hint === null && rest.length === 1 ? rest[0]! : null);
    });
    if (!asked) return stop(400, `GitHub did not accept the code. Nothing was connected. ${AGAIN}`);
    if (signedOut()) return stop(401, SIGNED_OUT);
    const { mine, target, reached } = asked;
    if (target && reached) {
      const done = connectInstallation(ctx.db, id, target, me, reached);
      // An App that covers only selected repositories is asked which ones it reaches: what it
      // does not reach leaves every team's list of it, another owner's rows included. GitHub's
      // event names none as removed when an owner narrows the App. After this answer, and as an
      // event's question: once a minute for one installation at most (the fourth review).
      trimHint(ctx, target.id);
      // A removed installation that gave way to this one is forgotten: so is its token.
      dropForgottenTokens(ctx);
      // What the team's list covers now may count for the first time: the 30 days before are
      // read for it, after this answer. A reading that failed earlier is tried again.
      startingPoints(ctx, id, { again: true });
      if (ctx.assets) redirect(res, settingsOf(ctx, team), [FLOW_DONE]);
      else {
        res.setHeader('set-cookie', FLOW_DONE);
        card(
          res,
          done.connected
            ? `<p>GitHub is connected: ${esc(target.account)}. It covers ${count(done.added)}.</p>`
            : `<p>The list for ${esc(target.account)} was read again: ${done.added} added, ${done.removed} removed.</p>`,
        );
      }
      return true;
    }
    if (flow.installation !== undefined) {
      // GitHub does not list the named installation for this person. If the team has it, they
      // reach nothing of it now, so what they showed before is taken off the list. (Only when
      // GitHub's list was read to its end: a list cut short proves nothing.)
      const removed = named && asked.whole ? reachesNothing(ctx.db, id, named, me) : null;
      return stop(
        403,
        removed
          ? `GitHub does not list that account for you any more. What you had shown of it left this team’s list: ${count(removed)}.`
          : `GitHub does not list that account for you. Nothing was connected or changed. ${AGAIN}`,
      );
    }
    const rest = open(mine);
    const unlisted =
      hint === null ? '' : '<p>GitHub does not list that installation among yours yet.</p>';
    if (rest.length) {
      const options = rest.slice(0, MAX_CHOICES);
      const next = startFlow(ctx, { kind: CHOICE, team: id, user: me });
      res.setHeader('set-cookie', flowCookie(ctx, req, next));
      const buttons = options
        .map(
          (option) =>
            `<div><button class="quiet" name="installation" value="${esc(option.id)}">${esc(option.account)}</button></div>`,
        )
        .join('');
      page(
        res,
        TITLE,
        `<h1>${TITLE}</h1><form class="card" method="post" action="/github/connected">${hidden({ state: next })}${unlisted}<p>Choose the GitHub account to connect. GitHub then confirms it once more.</p>${buttons}</form>${back()}`,
        200,
        { 'content-security-policy': choiceCsp(app) },
      );
      return true;
    }
    // Nothing to connect: the App is installed nowhere for this person, or everywhere it is
    // installed is connected already. Installing brings them back here, in a new flow.
    const next = startFlow(ctx, { kind: CONNECT, team: id, user: me });
    res.setHeader('set-cookie', flowCookie(ctx, req, next));
    const lead = mine.length
      ? 'MyPi is already connected to every GitHub account where you installed it. Install it on another account to connect that one.'
      : 'MyPi is not installed on a GitHub account of yours yet. After you install it, GitHub sends you back here.';
    card(
      res,
      `${unlisted}<p>${lead}</p><p class="muted">MyPi can see pull requests and checks, never a repository’s files.</p><p><a class="button" href="${esc(githubLinks(app).installFor(next))}">Install MyPi on GitHub</a></p>${back()}`,
    );
    return true;
  } catch (error) {
    if (res.headersSent) return (res.end(), true);
    // The team changed hands while GitHub was answering: nothing was written.
    if (error instanceof NotAnOwner) return stop(403, error.message);
    // Only words this server wrote: an unknown failure's own words are not shown or logged.
    if (!(error instanceof GithubError))
      return stop(500, `Something went wrong here, and nothing was connected. ${AGAIN}`);
    return stop(
      502,
      error.call === 'userInstallationRepos' && error.status
        ? `GitHub did not say which repositories you can reach there (${error.status}). Nothing was connected or changed. ${AGAIN}`
        : `${error.message} Nothing was connected or changed. ${AGAIN}`,
    );
  }
}
