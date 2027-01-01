// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import type { IncomingMessage, ServerResponse } from 'node:http';
import { TEAM_API_OLDEST } from '@mypi/protocol';
import { ABOUT } from './about.js';
import { api } from './api.js';
import { appApi } from './app-api.js';
import { ApiError, DayCounts, type Ctx, type Mode } from './ctx.js';
import { getMeta, onLine, transaction, unnameGone, type Db } from './db.js';
import { loadGithubApp, type GithubEnv } from './github-app.js';
import { cleanCards } from './card-clean.js';
import { listenForPulls } from './github-cards.js';
import { githubWebhook, stopInstallationHints } from './github-events.js';
import { loadSignIn } from './github-signin.js';
import { resumeStartingPoints, stopStartingPoints } from './github-start.js';
import { sweepGithub } from './github-sweep.js';
import { esc, message } from './html.js';
import { sendJson, UserError } from './lib.js';
import { Links } from './links.js';
import { Live } from './live.js';
import { handlePage } from './pages.js';
import { expertsFrom } from './experts.js';
import { filesFrom } from './goal-files.js';
import { goalsFollowPulls } from './goal-pulls.js';
import { forgetLeftGoals } from './goal-store.js';
import { forgetAnswered, Refused, takeBackAlong } from './records.js';
import { freeOn } from './room.js';
import { Work } from './share.js';
import { startSignup } from './signup.js';
import { nameOrg } from './teams.js';
import { forgetRestored } from './accounts.js';
import { clearOff } from './switches.js';
import { forgetLeft } from './thread-store.js';
import { SERVER_VERSION } from './version.js';

export interface PlatformOptions {
  db: Db;
  /** `team` (default): one organisation. `cloud`: sign-up, private workspaces, teams. */
  mode?: Mode | undefined;
  /** The public address. Required in cloud mode, where links must never follow request headers. */
  url?: string | undefined;
  /** Who may sign up on a new server (cloud mode). After that an operator says it (signup.ts). */
  signup?: 'code' | 'open' | undefined;
  /** The environment's keys for "Sign in with GitHub". They win over the file (github-signin.ts). */
  github?: { id: string; secret: string } | undefined;
  fetch?: typeof fetch | undefined;
  /**
   * The server's data folder: the GitHub App's settings and key live in its `github-app` folder, and
   * the keys for signing in with GitHub in a file beside it.
   */
  dir?: string | undefined;
  /** The environment's settings for the GitHub App (MYPI_GITHUB_*); they win over the files. */
  githubEnv?: GithubEnv | undefined;
  /** The folder with the built dashboard. */
  assets?: string | undefined;
  /** The address of the client's one-line installer (https://…/install.sh), shown in the dashboard. */
  installUrl?: string | undefined;
  /** The signed client release list on this machine (latest.json), and its public address. */
  clientRelease?: string | undefined;
  clientDownload?: string | undefined;
  /** Trust X-Forwarded-* headers (the server sits behind a reverse proxy). */
  trustProxy?: boolean | undefined;
  /** The server itself speaks TLS. */
  tls?: boolean | undefined;
  /** A request header the proxy sets with the caller's address, for example `cf-connecting-ip`. */
  ipHeader?: string | undefined;
  /** The oldest sync API to answer (default: the oldest this code understands). */
  oldestApi?: number | undefined;
  /**
   * Offer remote use: people use their own computer's MyPi from the dashboard (default: on in
   * cloud mode, off for a team server, whose operator could otherwise act through paired browsers).
   */
  remote?: boolean | undefined;
  /** From when on names of files may come here, in ms (default: the day the privacy page names, on MyPi Cloud). */
  filesFrom?: number | undefined;
  /** From when on people's experts are kept here, in ms (default: the day the privacy page names, on MyPi Cloud). */
  expertsFrom?: number | undefined;
}
/** An https address made of letters, digits, dots, dashes and slashes: nothing a shell reads. */
export const installUrlOk = (url: string) =>
  /^https:\/\/[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?(\/[A-Za-z0-9._-]+)*$/.test(url);
/**
 * The oldest sync API MyPi Cloud answers. Raised only on purpose, never with TEAM_API: the cloud
 * keeps serving the two previous minor versions of MyPi, and warns them a release before.
 */
export const CLOUD_OLDEST_API = 2;
/**
 * The server without a socket: give it a database, get a request handler. `startServer` puts it
 * on a port; a host can also mount it behind its own listener.
 */
export function createPlatform(options: PlatformOptions) {
  const mode = options.mode ?? 'team';
  const url = (options.url ?? '').replace(/\/+$/, '');
  if (mode === 'cloud' && !/^https?:\/\//.test(url))
    throw new UserError(
      'Cloud mode needs its public address.',
      'Start it with --url https://NAME.',
    );
  // People paste the install line into a terminal, so the address is held to a plain shape.
  if (options.installUrl && !installUrlOk(options.installUrl))
    throw new UserError(
      `"${options.installUrl}" cannot be the install address.`,
      'Use a plain https address, like https://NAME/install.sh.',
    );
  if (mode === 'team') nameOrg(options.db);
  else startSignup(options.db, options.signup ?? 'code');
  transaction(options.db, () => {
    // Accounts that were deleted since the copy, after a restore.
    forgetRestored(options.db);
    // Threads of people who left while a release from before 0.35 ran on this data (a rollback), or
    // since the copy.
    forgetLeft(options.db);
    // What a release from before 0.35.1 kept of what was deleted: words in old answers, names in the log.
    forgetAnswered(options.db);
    unnameGone(options.db);
    // What a release from before 0.35.7 took along into a team, though its person had not read it on a list.
    takeBackAlong(options.db);
    // What somebody switched off, and a release from before 0.35.7 let back in.
    clearOff(options.db);
    // Goals of people who left while a release from before 0.36 ran on this data (a rollback).
    forgetLeftGoals(options.db);
  });
  // A missing or broken setting never stops the server: the App is off and the operator sees why.
  const github = loadGithubApp(options.dir ?? null, options.githubEnv);
  const signIn = loadSignIn(options.dir ?? null, options.github);
  const ctx: Ctx = {
    db: options.db,
    live: new Live(options.db),
    links: new Links(options.db),
    remote: options.remote ?? mode === 'cloud',
    mode,
    dir: options.dir ?? null,
    url,
    github: signIn.keys,
    githubProblem: signIn.problem,
    fetch: options.fetch ?? fetch,
    githubApp: github.app,
    githubSetup: github.setup,
    assets: options.assets ?? null,
    // Where nobody says otherwise, a team's own server names the app's public installer. It only shows the line.
    install: options.installUrl ?? (mode === 'team' ? ABOUT.app : null),
    clientRelease: options.clientRelease
      ? {
          file: options.clientRelease,
          download: options.clientDownload ?? `${url.replace(/\/$/, '')}/download/latest.json`,
        }
      : null,
    trustProxy: !!options.trustProxy,
    tls: !!options.tls,
    ipHeader: options.ipHeader?.toLowerCase() || null,
    // The cloud needs clients that know about workspaces; a team server still answers older ones.
    oldestApi: options.oldestApi ?? (mode === 'cloud' ? CLOUD_OLDEST_API : TEAM_API_OLDEST),
    hits: new Map(),
    tries: new Map(),
    days: new DayCounts(),
    work: new Work(),
    filesFrom: options.filesFrom ?? filesFrom(mode),
    expertsFrom: options.expertsFrom ?? expertsFrom(mode),
    free: freeOn(options.dir ?? null),
  };
  // What a person changes in a day is counted as it is logged (share.ts).
  onLine(options.db, (actor) => ctx.days.add(`changes:${actor}`));
  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    // Node hands on what no browser sends as an address, such as `//`. Reading it fails, and out here a
    // failure once stopped the whole server (0.35.3). So it is refused before anything else.
    const url = URL.parse(req.url ?? '/', 'http://x');
    if (!url) {
      res.setHeader('connection', 'close');
      return sendJson(res, 400, { error: { message: 'This is not an address.' } });
    }
    let onPage = false;
    // Served over https: tell browsers never to try plain http for this address.
    if (ctx.url.startsWith('https:'))
      res.setHeader('strict-transport-security', 'max-age=15552000');
    try {
      // Health reads the database, so a server whose data is gone or locked does not look fine.
      if (url.pathname === '/health') {
        const epoch = getMeta<string>(ctx.db, 'epoch') ?? '';
        const schema = Number(
          (ctx.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version,
        );
        return sendJson(res, 200, { ok: true, version: SERVER_VERSION, schema, epoch });
      }
      // What GitHub tells the server. It is here, not in a route table: a table's dispatcher
      // parses the body first, and GitHub's signature covers the exact bytes that arrived.
      // Without an App it answers 404. Anything but a POST is answered like any unknown address.
      if (url.pathname === '/github/webhook' && req.method === 'POST')
        return await githubWebhook(ctx, req, res);
      if (url.pathname.startsWith('/v1/')) {
        const result = await api(ctx, req, res, url);
        if (!res.headersSent) sendJson(res, 200, result ?? { ok: true });
        return;
      }
      if (url.pathname.startsWith('/app/api/')) return await appApi(ctx, req, res, url);
      onPage = true;
      if (await handlePage(ctx, req, res)) return;
      // A browser gets a page to go on from, and a program what it always got.
      if (req.method === 'GET' && String(req.headers.accept ?? '').includes('text/html'))
        return message(res, 'Not here', '<p>There is no page at this address.</p>', 404);
      sendJson(res, 404, { error: { message: 'Not found.' } });
    } catch (error) {
      if (res.headersSent) return void res.end();
      // Lists in lists, tens of thousands deep: only a program made for it sends that.
      const tooDeep = error instanceof RangeError && /call stack/i.test(error.message);
      const status =
        error instanceof ApiError
          ? error.status
          : error instanceof Refused || error instanceof UserError || tooDeep
            ? 400
            : 500;
      if (status === 500)
        process.stderr.write(`mypi server: ${String((error as Error)?.stack ?? error)}\n`);
      const code = error instanceof ApiError ? error.code : undefined;
      const words =
        status === 500
          ? 'Internal error.'
          : tooDeep
            ? 'This is nested too deeply.'
            : (error as Error).message;
      // A body we stopped reading (too large) leaves the connection unusable: close it.
      if (!req.complete) res.setHeader('connection', 'close');
      if (onPage) return message(res, 'That did not work', `<p>${esc(words)}</p>`, status);
      sendJson(res, status, { error: { message: words, ...(code ? { code } : {}) } });
    }
  };
  // A starting point the last run was stopped in is read again (github-start.ts).
  resumeStartingPoints(ctx);
  // Evidence cards follow their pull requests (github-cards.ts): one handler for the process.
  listenForPulls();
  // So do the goals on a team's board (goal-pulls.ts).
  goalsFollowPulls();
  // What GitHub left that is kept only for a time goes once an hour, with or without an App.
  const stopSweep = sweepGithub(ctx);
  // Cards from before 0.34.2 that show notes their team does not have are made anew, once.
  const stopCleaning = cleanCards(ctx);
  return {
    ctx,
    handler,
    close: () => {
      stopSweep();
      stopCleaning();
      stopStartingPoints(ctx);
      stopInstallationHints(ctx);
      ctx.live.close();
      ctx.links.close();
    },
  };
}
