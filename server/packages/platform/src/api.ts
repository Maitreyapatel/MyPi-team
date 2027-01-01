// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import type { IncomingMessage, ServerResponse } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  API_HEADER,
  CLIENT_HEADER,
  TEAM_API,
  UPDATE_REQUIRED,
  type InfoResponse,
  type MeResponse,
  type PushOp,
  switchesProblem,
  type SwitchesAnswer,
  type SwitchesBody,
} from '@mypi/protocol';
import {
  bearer,
  checkToken,
  endSignIns,
  findInvite,
  pollDevice,
  redeemGrant,
  startDevice,
} from './auth.js';
import {
  baseUrl,
  callerOf,
  clientIp,
  limitedCaller,
  dropToken,
  dropUser,
  fail,
  limited,
  loginCommand,
  offered,
  type Ctx,
  type Route,
} from './ctx.js';
import { getMeta, memberProjects, settings, type Row } from './db.js';
import { LINK_ROUTES } from './link-routes.js';
import { PROGRESS_ROUTES } from './progress.js';
import { TOPIC_ROUTES } from './memory.js';
import { forgetGoneDefault } from './default-computer.js';
import { EXPERT_ROUTES, expertsOpen } from './experts.js';
import { filesOpen } from './goal-files.js';
import { GOAL_ROUTES } from './goals.js';
import { NOTE_USE_ROUTES } from './note-use.js';
import { THREAD_ROUTES } from './threads.js';
import { readJson, sendJson } from './lib.js';
import { EVIDENCE_ROUTES } from './evidence-routes.js';
import { projectInfo, PROJECT_ROUTES } from './projects.js';
import { TEAM_ROUTES } from './team-routes.js';
import { setSwitches, switchesOf } from './switches.js';
import { ensureMe, ensurePersonal, teamsOf } from './teams.js';
import { pull } from './records.js';
import { pushWithin } from './room.js';
import { needShare, working } from './share.js';
import { SERVER_VERSION } from './version.js';

const userView = (u: Row) => ({
  id: String(u.id),
  name: String(u.name),
  email: String(u.email),
  admin: !!u.admin,
});
const requireMember = (ctx: Ctx, project: string, user: string) => {
  if (!projectInfo(ctx, project, user)?.role) fail(404, 'You are not a member of this project.');
};
const cursors = (text: string) =>
  Object.fromEntries(
    text
      .split(',')
      .filter(Boolean)
      .map((pair) => {
        const at = pair.lastIndexOf(':');
        return [pair.slice(0, at), Number(pair.slice(at + 1)) || 0];
      }),
  );

/** Every JSON route under /v1. */
let release: { file: string; at: number; value: NonNullable<InfoResponse['client']> } | null = null;
/** The newest client release and the oldest to still run, from the signed list on this machine. */
function clientRelease(ctx: Ctx): InfoResponse['client'] | null {
  if (!ctx.clientRelease) return null;
  const { file, download } = ctx.clientRelease;
  try {
    const at = statSync(file).mtimeMs;
    if (release?.file !== file || release.at !== at) {
      const list = JSON.parse(String(JSON.parse(readFileSync(file, 'utf8')).payload)) as {
        version: string;
        minimum: string;
      };
      release = { file, at, value: { latest: list.version, minimum: list.minimum, download } };
    }
    return release.value;
  } catch {
    return null;
  }
}
export const ROUTES: Route[] = [
  {
    method: 'ANY',
    path: 'info',
    auth: 'none',
    scope: 'public',
    run: (ctx): InfoResponse => ({
      name: settings(ctx.db).name,
      version: SERVER_VERSION,
      api: TEAM_API,
      oldestApi: ctx.oldestApi,
      mode: ctx.mode,
      personal: ctx.mode === 'cloud',
      epoch: getMeta<string>(ctx.db, 'epoch') ?? '',
      ...(clientRelease(ctx) ? { client: clientRelease(ctx)! } : {}),
      features: [
        ...(ctx.assets && existsSync(join(ctx.assets, 'docs.html')) ? ['docs'] : []),
        // Remote use needs its pages, where a dashboard is served at all.
        ...(ctx.remote && (!ctx.assets || existsSync(join(ctx.assets, 'computer.html')))
          ? ['remote']
          : []),
        // 0.20: projects without a git remote and team handbooks; with private workspaces, your
        // own project (notes about you, kept notes, session summaries).
        'keys',
        'handbook',
        ...(ctx.mode === 'cloud' ? ['me'] : []),
        // 0.22: each computer's topic names for its notes (PUT /v1/topics/:project).
        'topics',
        // 0.23: run records may say which agent did the experiments (FIELDS.run.agent).
        'run-agent',
        // 0.25: a private project merges into another of yours (POST projects/:id/merge).
        ...(ctx.mode === 'cloud' ? ['merge'] : []),
        // 0.26: hand-offs to teammates (records of kind `handoff`, team projects only).
        'handoff',
        // 0.29: run records may say their kind (FIELDS.run.kind).
        'run-kind',
        // 0.30: run records may carry their measured attempts (FIELDS.run.tried, at most 40).
        'run-tried',
        // 0.33: run records may carry their evidence record (FIELDS.run.evidence).
        'run-evidence',
        // 0.33: evidence cards on pull requests (POST projects/:id/evidence), while there is an App.
        ...(ctx.githubApp ? ['evidence-post'] : []),
        // 0.34: a reviewer's `/mypi rule` lines become team rules (github-rules.ts), with an App.
        ...(ctx.githubApp ? ['review-rules'] : []),
        // 0.34: each computer's counts of use for shared notes, and their sums (note-use.ts).
        'note-use',
        // 0.34: a note may name where it applies (`paths`); only its author changes them.
        'note-paths',
        // 0.34: evidence may be version 2, with the team rules for the changed files and who
        // knows the area: on a card (POST projects/:id/evidence) and in a run record. A server
        // that does not list it gets version 1.
        'evidence-2',
        // 0.35: your MyPi's page and rules (records of kind `agent`), in your own project only.
        ...(ctx.mode === 'cloud' ? ['agent-page'] : []),
        // 0.35: threads between two people of a team, through their MyPis (threads.ts).
        'threads',
        // 0.35.7: notes that are out of use stay behind when a project goes to a team (`leaveBehind`).
        'left-behind',
        // 0.35.8: `mypi cloud off` holds on all of a person's computers (switches.ts).
        ...(ctx.mode === 'cloud' ? ['switches'] : []),
        // 0.36: a team's board (goals.ts), and names of files from the day they are taken (goal-files.ts).
        'goals',
        ...(filesOpen(ctx) ? ['files'] : []),
        // 0.37: the dashboard has a page of what a team finished (results.ts), where a dashboard is served at all.
        ...(ctx.assets ? ['results'] : []),
        // 0.39: your experts on all your computers (experts.ts), in your `me:` project, from the day they are kept.
        ...(ctx.mode === 'cloud' && expertsOpen(ctx) ? ['experts'] : []),
      ],
    }),
  },
  {
    // Lets `mypi team join` say at once that a link is used up, before opening the browser.
    method: 'GET',
    path: 'invite',
    auth: 'none',
    scope: 'public',
    run(ctx, { query }) {
      const found = findInvite(ctx.db, String(query.get('token')));
      if (typeof found === 'string') fail(410, found);
      return { team: settings(ctx.db).name };
    },
  },
  {
    method: 'POST',
    path: 'auth/device',
    auth: 'none',
    scope: 'public',
    run(ctx, { req, body }) {
      if (limitedCaller(ctx, 'device', callerOf(ctx, req), 10))
        fail(429, 'Too many sign-in attempts.');
      const started = startDevice(ctx.db, String(body.label ?? ''), clientIp(ctx, req));
      const base = baseUrl(ctx, req);
      return {
        ...started,
        verificationUri: `${base}/device`,
        verificationUriComplete: `${base}/device?code=${started.userCode}`,
      };
    },
  },
  {
    method: 'POST',
    path: 'auth/token',
    auth: 'none',
    scope: 'public',
    run(ctx, { req, res, body }) {
      // The last step of `mypi login`: a flood of strangers does not stop it.
      if (limitedCaller(ctx, 'token', callerOf(ctx, req), 60, true))
        fail(429, 'Too many requests.');
      const issued =
        body.grant === 'device'
          ? pollDevice(ctx.db, String(body.deviceCode ?? ''))
          : body.grant === 'code'
            ? (redeemGrant(ctx.db, String(body.code ?? ''), String(body.verifier ?? '')) ?? {
                error: 'invalid_grant',
              })
            : { error: 'unsupported_grant_type' };
      if ('error' in issued) return sendJson(res, 400, issued);
      const found = checkToken(ctx.db, issued.token)!;
      return { token: issued.token, user: userView(found.user), team: settings(ctx.db).name };
    },
  },
  {
    method: 'GET',
    path: 'me',
    auth: 'device',
    scope: 'self',
    run(ctx, { user, token, api, query }): MeResponse {
      if (ctx.mode === 'cloud') ensurePersonal(ctx.db, user);
      // Your own project, for a MyPi that knows about it (0.20 on).
      if (ctx.mode === 'cloud' && (api ?? 1) >= 3) ensureMe(ctx.db, user);
      // A MyPi that knows merges (0.25) also gets merged projects, to merge its copy the same way.
      const merged = query.get('merged') === '1';
      if (merged && !token.follows_merges)
        ctx.db.prepare('UPDATE tokens SET follows_merges = 1 WHERE id = ?').run(String(token.id));
      return {
        user: userView(user),
        team: settings(ctx.db).name,
        projects: memberProjects(ctx.db, String(user.id), api ?? 1, merged).map((project) =>
          projectInfo(ctx, project, String(user.id)),
        ) as MeResponse['projects'],
        version: SERVER_VERSION,
        teams: teamsOf(ctx.db, String(user.id)),
        ...(ctx.mode === 'cloud' ? { switches: switchesOf(ctx.db, String(user.id)) } : {}),
      };
    },
  },
  {
    // Projects of the caller's own private workspace, off or on again: `mypi cloud off` and `on` (0.35.8).
    method: 'POST',
    path: 'switches',
    auth: 'device',
    scope: 'self',
    modes: ['cloud'],
    run(ctx, { user, body }): SwitchesAnswer {
      const problem = switchesProblem(body);
      if (problem) fail(400, problem);
      const me = String(user.id);
      // A computer that does not say what it has read has read nothing.
      const said = { seen: {}, ...body } as unknown as SwitchesBody;
      const deleted = setSwitches(ctx, me, said);
      return { switches: switchesOf(ctx.db, me), deleted };
    },
  },
  {
    method: 'POST',
    path: 'auth/revoke',
    auth: 'device',
    scope: 'self',
    run(ctx, { user, token, body }) {
      const me = String(user.id);
      if (body.all) {
        endSignIns(ctx.db, me);
        dropUser(ctx, me);
        forgetGoneDefault(ctx.db, me);
        return { ok: true };
      }
      const id = String(body.id ?? token.id);
      // Only this person's own tokens: another person's streams stay open.
      const gone = ctx.db.prepare('DELETE FROM tokens WHERE user = ? AND id = ?').run(me, id);
      if (gone.changes) dropToken(ctx, id);
      // Its links went with it, and a default that named one of them (0.39).
      forgetGoneDefault(ctx.db, me);
      return { ok: true };
    },
  },
  {
    method: 'GET',
    path: 'devices',
    auth: 'device',
    scope: 'self',
    run: (ctx, { user, token }) =>
      (
        ctx.db
          .prepare(
            "SELECT id, label, created, used FROM tokens WHERE user = ? AND kind = 'device' ORDER BY used DESC",
          )
          .all(String(user.id)) as Row[]
      ).map((r) => ({ ...r, current: r.id === token.id })),
  },
  ...PROJECT_ROUTES,
  ...EVIDENCE_ROUTES,
  ...TEAM_ROUTES,
  ...LINK_ROUTES,
  ...PROGRESS_ROUTES,
  ...TOPIC_ROUTES,
  ...NOTE_USE_ROUTES,
  ...THREAD_ROUTES,
  ...GOAL_ROUTES,
  ...EXPERT_ROUTES,
  {
    method: 'POST',
    path: 'push',
    auth: 'device',
    scope: 'project',
    limit: 240,
    run(ctx, { user, body, token }) {
      // New records remember which computer sent them (shown only to their author).
      const device = String(token.label ?? '') || null;
      return { results: pushWithin(ctx, user, body.ops as PushOp[], device).results };
    },
  },
  {
    method: 'GET',
    path: 'pull',
    auth: 'device',
    scope: 'project',
    limit: 240,
    run(ctx, { user, query, api }) {
      const me = String(user.id);
      const page = pull(
        ctx.db,
        me,
        cursors(query.get('since') ?? ''),
        Number(query.get('limit') ?? 500),
        api ?? 1,
        query.get('times') === '1',
        query.get('experts') === '1' && expertsOpen(ctx),
      );
      return {
        ...page,
        projects: Object.keys(page.cursors).map((p) => projectInfo(ctx, p, me)),
        // Changes only when the data was restored from a copy (clients then pull everything).
        epoch: getMeta<string>(ctx.db, 'epoch') ?? '',
      };
    },
  },
  {
    method: 'GET',
    path: 'events',
    auth: 'device',
    scope: 'project',
    run(ctx, { user, token, res }) {
      ctx.live.listen(String(user.id), String(token.id), res);
      return undefined;
    },
  },
  {
    method: 'GET',
    path: 'live',
    auth: 'device',
    scope: 'project',
    run: (ctx, { user }) => ctx.live.list(String(user.id)),
  },
  {
    method: 'PUT',
    path: 'live',
    auth: 'device',
    scope: 'project',
    run(ctx, { user, body }) {
      const me = String(user.id);
      const project = String(body.project ?? '');
      requireMember(ctx, project, me);
      const problem = ctx.live.put(
        me,
        project,
        String(body.uid ?? ''),
        (body.card ?? {}) as Record<string, unknown>,
      );
      if (problem) fail(400, problem);
      return { ok: true };
    },
  },
  {
    method: 'DELETE',
    path: 'live',
    auth: 'device',
    scope: 'project',
    run(ctx, { user, body }) {
      const me = String(user.id);
      const project = String(body.project ?? '');
      requireMember(ctx, project, me);
      ctx.live.remove(me, project, String(body.uid ?? ''));
      return { ok: true };
    },
  },
  {
    method: 'GET',
    path: 'activity',
    auth: 'device',
    scope: 'project',
    run(ctx, { user, query }) {
      const project = query.get('project') ?? '';
      requireMember(ctx, project, String(user.id));
      return (
        ctx.db
          .prepare(
            `SELECT a.seq, a.at, a.action, a.target, a.detail, u.name AS actor FROM audit a
             LEFT JOIN users u ON u.id = a.actor WHERE a.project = ? AND a.action NOT LIKE 'vote.%'
             ORDER BY a.seq DESC LIMIT ?`,
          )
          .all(project, Math.min(200, Number(query.get('limit') ?? 50))) as Row[]
      ).map((r) => ({ ...r, detail: r.detail ? JSON.parse(String(r.detail)) : null }));
    },
  },
];

/** Match a path such as `projects/p1/invites` against a route's `projects/:id/invites`. */
export function matchRoute(routes: Route[], method: string, path: string) {
  const parts = path.split('/').filter(Boolean);
  for (const route of routes) {
    if (route.method !== 'ANY' && route.method !== method) continue;
    const want = route.path.split('/');
    if (want.length !== parts.length) continue;
    const params: Record<string, string> = {};
    const fits = want.every((segment, i) => {
      if (!segment.startsWith(':')) return segment === parts[i];
      try {
        params[segment.slice(1)] = decodeURIComponent(parts[i]!);
      } catch {
        fail(400, 'That address is not valid.');
      }
      return true;
    });
    if (fits) return { route, params };
  }
  return null;
}
/** Answer one /v1 request. Returns the JSON to send, or undefined when the route answered itself. */
export async function api(ctx: Ctx, req: IncomingMessage, res: ServerResponse, url: URL) {
  const method = req.method ?? 'GET';
  const found = matchRoute(ROUTES.filter(offered(ctx)), method, url.pathname.slice('/v1/'.length));
  // A client that speaks an older API than this server answers is told to update, in words.
  const speaks = Number(req.headers[API_HEADER] ?? ctx.oldestApi);
  if (speaks < ctx.oldestApi && found?.route.path !== 'info')
    return sendJson(res, UPDATE_REQUIRED, {
      error: { message: 'This server needs a newer MyPi. Update MyPi, then try again.' },
    });
  // Read a body only once the caller is known (except for the routes that sign people in).
  const readBody = async () =>
    method === 'GET' || found?.route.path === 'info'
      ? {}
      : await readJson(req, found?.route.maxBody);
  const base = { req, res, method, query: url.searchParams };
  if (found?.route.auth === 'none')
    return found.route.run(ctx, {
      ...base,
      body: await readBody(),
      params: found.params,
      user: {},
      token: {},
    });
  const signedIn = () => {
    const auth = checkToken(ctx.db, bearer(req.headers.authorization));
    return !auth || auth.token.kind === 'web'
      ? fail(401, `Sign in again: ${loginCommand(ctx)}`)
      : auth;
  };
  const { user, token } = signedIn();
  // Which MyPi this computer runs, so the operator knows when an old API can go.
  const client = String(req.headers[CLIENT_HEADER] ?? '');
  if (client !== String(token.client ?? '') && /^mypi\/\d+\.\d+\.\d+[\w.+-]{0,24}$/.test(client))
    ctx.db.prepare('UPDATE tokens SET client = ? WHERE id = ?').run(client, String(token.id));
  const counter = found?.route.limitKey
    ? found.route.limitKey({ params: found.params, token, user })
    : `api:${String(token.id)}`;
  if (limited(ctx, counter, found?.route.limit ?? 120, true))
    fail(429, 'Too many requests. Wait a minute.');
  if (!found) return fail(404, 'Not found.');
  needShare(ctx, user, found.route, res);
  const body = await readBody();
  // A body may take its time to arrive. Whoever signed this computer out meanwhile meant this call too.
  const auth = signedIn();
  return working(ctx, auth.user, () =>
    found.route.run(ctx, { ...base, body, params: found.params, ...auth, api: speaks }),
  );
}
