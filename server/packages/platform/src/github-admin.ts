// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// The operator's side of the MyPi GitHub App: what the Operator page shows, the one button that
// creates the App (GitHub's manifest flow), and `mypi-cloud github status|forget`. No secret
// passes through a person: GitHub hands the key to this server, which writes it to its own files.
import { existsSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { FLOW_DONE, flowCookie, startFlow, takeFlow } from './cloud-pages.js';
import { baseUrl, fail, limited, type Call, type Ctx, type Route } from './ctx.js';
import { audit, type Db } from './db.js';
import {
  appManifest,
  appSettingsLink,
  convertManifest,
  forgetGithubApp,
  GITHUB_APP_FOLDER,
  GithubError,
  githubLinks,
  isName,
  loadGithubApp,
  manifestTarget,
  saveGithubApp,
  seeApp,
  type GithubEnv,
  type NewApp,
} from './github-app.js';
import { githubEventsSeen } from './github-events.js';
import { startingPointCounts } from './github-start.js';
import { esc, message, redirect, session } from './html.js';
import { UserError } from './lib.js';

const operator = (call: Call) => {
  if (!call.user.operator) fail(404, 'Not found.');
};
/** An event that could not be handled is shown for this long: after it, it cannot be sent again. */
const FAILURE_SHOWN = 14 * 86_400_000;
/**
 * What the Operator page shows about the App. Names, addresses, times and counts only: nothing
 * of what an event said, and no repository's name.
 */
export async function githubStatus(ctx: Ctx) {
  const { githubApp: app, githubSetup: setup } = ctx;
  const host = new URL((app ?? setup.roots).web).host;
  if (!app)
    return {
      set: false,
      name: null,
      slug: null,
      source: setup.source,
      public: null,
      problem: setup.problem,
      warning: null,
      settings: null,
      install: null,
      host,
      events: null,
      starts: null,
    };
  // GitHub says the App's name and owner, and that its key works.
  const warning = await seeApp(ctx);
  const { settings, install } = githubLinks(app);
  const seen = githubEventsSeen(ctx);
  const failed = seen.failed !== null && seen.failed > Date.now() - FAILURE_SHOWN;
  const { reason, ...starts } = startingPointCounts(ctx);
  return {
    set: true,
    name: app.name,
    slug: app.slug,
    source: app.source,
    public: app.public,
    problem: null,
    warning,
    settings,
    install,
    host,
    // When GitHub was last heard from, and the last event that could not be handled.
    events: {
      last: seen.last,
      failed: failed ? seen.failed : null,
      failedEvent: failed ? seen.failedEvent : null,
    },
    // The 30 days read when a repository begins to count: how many are read, under way, failed.
    starts: { ...starts, reason: starts.failed ? reason : null },
  };
}
/** Why a new App cannot be created here now, or null. */
function cannotCreate(ctx: Ctx): string | null {
  if (ctx.githubApp) return 'A GitHub App is already set on this server.';
  if (ctx.githubSetup.problem)
    return `The GitHub App’s settings have a problem. Fix it first. ${ctx.githubSetup.problem}`;
  if (!ctx.githubSetup.dir) return 'This server has no data folder to keep the App’s key in.';
  return null;
}
export const GITHUB_ADMIN_ROUTES: Route[] = [
  {
    method: 'GET',
    path: 'admin/github',
    auth: 'web',
    scope: 'self',
    run(ctx, call) {
      operator(call);
      return githubStatus(ctx);
    },
  },
  {
    // Start creating the App. The page posts the manifest to GitHub as a form; GitHub sends the
    // operator back to /github/app/created with a code and this state.
    method: 'POST',
    path: 'admin/github/manifest',
    auth: 'web',
    scope: 'self',
    limit: 10,
    limitKey: ({ user }) => `github-app:${String(user.id)}`,
    run(ctx, call) {
      operator(call);
      const refused = cannotCreate(ctx);
      if (refused) fail(409, refused);
      const state = startFlow(ctx, { kind: 'github-app', user: String(call.user.id) });
      call.res.setHeader('set-cookie', flowCookie(ctx, call.req, state));
      return {
        action: `${manifestTarget(ctx)!}?state=${encodeURIComponent(state)}`,
        manifest: appManifest(baseUrl(ctx, call.req)),
      };
    },
  },
];

/**
 * GET /github/app/created: GitHub sends the operator back here once the App exists. It needs the
 * operator's own session and the state this browser started with. The code is swapped for the
 * App's key, which goes straight into the server's files. On any failure nothing is written.
 *
 * GitHub made the App before it sent the operator back. So when this server cannot keep it, the
 * App is still there on GitHub, with a key nobody holds. The page says to delete it there, and
 * links to it when GitHub got as far as naming it.
 */
export async function githubAppCreated(
  ctx: Ctx,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
): Promise<boolean> {
  const user = session(ctx, req);
  if (!user?.operator) {
    message(res, 'Not found', '<p>This page does not exist.</p>', 404);
    return true;
  }
  const back = ctx.assets ? '/app#/operator' : '/';
  /** `link`: where the operator deletes on GitHub an App this server did not keep. */
  const stop = (status: number, text: string, link?: string) => {
    res.setHeader('set-cookie', FLOW_DONE);
    const remove = link
      ? `<p><a class="button" href="${esc(link)}" rel="noreferrer">Open that App on GitHub</a></p>`
      : '';
    message(
      res,
      'GitHub App',
      `<p>${esc(text)}</p>${remove}<p><a href="${back}">Back to this server</a></p>`,
      status,
    );
    return true;
  };
  if (limited(ctx, `github-app:${String(user.id)}`, 10))
    return stop(429, 'Too many tries. Wait a minute, then start again.');
  const flow = takeFlow(ctx, req, url.searchParams.get('state') ?? '');
  if (!flow || flow.kind !== 'github-app' || flow.user !== String(user.id))
    return stop(
      400,
      'That took too long, or this link was used before. Start again from the Operator page.',
    );
  const refused = cannotCreate(ctx);
  if (refused) return stop(409, refused);
  const dir = ctx.githubSetup.dir!;
  const code = url.searchParams.get('code') ?? '';
  if (!isName(code)) return stop(400, 'GitHub sent no code. Start again from the Operator page.');
  let written = false;
  /** The App as GitHub named it, once GitHub handed it over. */
  let made: NewApp | null = null;
  try {
    made = await convertManifest(ctx, code);
    // Another try may have finished while GitHub answered. GitHub made this one all the same.
    if (ctx.githubApp)
      return stop(
        409,
        `A GitHub App is already set on this server. GitHub made one more just now, ${made.name}. Delete that one on GitHub.`,
        appSettingsLink(ctx.githubSetup.roots, made),
      );
    written = true;
    saveGithubApp(dir, made, ctx.githubSetup.roots);
    // Read back what was written: the running server uses exactly what a restart would.
    const loaded = loadGithubApp(dir);
    if (!loaded.app) throw new Error('The files that were written do not load.');
    audit(ctx.db, String(user.id), 'github.app.create', {
      detail: { id: loaded.app.id, slug: loaded.app.slug },
    });
    ctx.githubApp = loaded.app;
    ctx.githubSetup = { ...loaded.setup, roots: ctx.githubSetup.roots };
  } catch (error) {
    try {
      if (written) forgetGithubApp(dir);
    } catch {
      /* nothing more to undo */
    }
    // Only words this server wrote: an unknown failure's own words are not shown or logged.
    // GitHub named the App: the page links to where it is deleted.
    if (made)
      return stop(
        500,
        `GitHub made the App ${made.name}, but its key could not be kept here. Delete that App on GitHub, then start again.`,
        appSettingsLink(ctx.githubSetup.roots, made),
      );
    const DELETE_IT = 'If GitHub shows a new App, delete it there, then start again.';
    return error instanceof GithubError
      ? stop(502, `${error.message} Nothing was saved. ${DELETE_IT}`)
      : stop(500, `The App’s key could not be kept here. ${DELETE_IT}`);
  }
  if (ctx.assets) redirect(res, back, [FLOW_DONE]);
  else {
    res.setHeader('set-cookie', FLOW_DONE);
    message(res, 'GitHub App', `<p>The GitHub App ${esc(ctx.githubApp?.name)} is set.</p>`);
  }
  return true;
}

/** `mypi-cloud github status` and `mypi-cloud github forget`. Neither prints a secret. */
export async function githubCli(options: {
  db: Db;
  dir: string;
  action: string;
  program: string;
  env: GithubEnv;
  say: (text: string) => void;
  /** Ask the person at the terminal for a line. */
  ask: (question: string) => Promise<string>;
}) {
  const { db, dir, action, program, say } = options;
  const folder = join(dir, GITHUB_APP_FOLDER);
  if (action === 'status') {
    const { app, setup } = loadGithubApp(dir, options.env);
    if (app) {
      const from = app.source === 'env' ? 'the environment' : `the files in ${folder}`;
      say(`A GitHub App is set: ${app.name} (${app.slug}). Its settings come from ${from}.`);
      return say(`Teams install it from ${githubLinks(app).install}`);
    }
    if (setup.problem) return say(`The GitHub App is off. ${setup.problem}`);
    say(`No GitHub App is set in ${folder}.`);
    return say(
      'A server that gets the App from its environment shows it on the Operator page, not here.',
    );
  }
  if (action === 'forget') {
    // The files only: settings in the environment are the operator's to remove.
    const { app } = loadGithubApp(dir);
    if (!existsSync(folder)) return say(`There are no GitHub App files in ${folder}.`);
    const word = app?.slug ?? 'forget';
    const typed = await options.ask(
      `This removes the App’s key from this server. It cannot be read back from GitHub.\nType ${word} to go on: `,
    );
    if (typed.trim() !== word) return say('Nothing was removed.');
    forgetGithubApp(dir);
    audit(db, null, 'github.app.forget', app ? { detail: { id: app.id, slug: app.slug } } : {});
    say(`Removed the GitHub App’s files from ${folder}. Restart the server to stop using it.`);
    if (app) say(`The App still exists on GitHub. Delete it there: ${githubLinks(app).settings}`);
    return;
  }
  throw new UserError(`Unknown action "${action}".`, `Use \`${program} github status\` or forget.`);
}
