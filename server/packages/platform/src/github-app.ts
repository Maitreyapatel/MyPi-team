// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// The MyPi GitHub App (0.33): who this server is on GitHub, and the only door through which it
// talks to GitHub. The App posts MyPi's evidence card and its check on pull requests.
//
// Its settings come from the environment, or from two files the manifest flow writes under the
// data folder. The key, the webhook secret and the client secret stay inside this module's
// objects: never the database, a log line, an audit row, an error, a response or a daily copy.
import { createPrivateKey, randomBytes, sign, type KeyObject } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import { inspect } from 'node:util';
import type { Ctx } from './ctx.js';

/** A value that must never be printed: JSON, logs and string building all show `[secret]`. */
export class Secret {
  readonly #value: string;
  constructor(value: string) {
    this.#value = value;
  }
  /** The value itself, for the one place that sends it or signs with it. */
  reveal(): string {
    return this.#value;
  }
  toJSON() {
    return '[secret]';
  }
  toString() {
    return '[secret]';
  }
  [inspect.custom]() {
    return '[secret]';
  }
}
/** GitHub's two addresses: the API and the website. A company's own GitHub has its own pair. */
export interface GithubRoots {
  api: string;
  web: string;
}
export interface GithubApp extends GithubRoots {
  /** The App's number on GitHub. */
  id: string;
  /** Its short name, as in `{web}/apps/<slug>`. */
  slug: string;
  name: string;
  key: KeyObject;
  webhookSecret: Secret;
  clientId: string;
  clientSecret: Secret;
  /** Where these settings came from. */
  source: 'env' | 'files';
  /** Whether other GitHub accounts may install it. The button makes a private one; null: not known. */
  public: boolean | null;
  /** The GitHub account that owns it, once known. */
  owner: { login: string; org: boolean } | null;
}
/** What is around the App: where its files go, and why it is off when it is. */
export interface GithubSetup {
  /** The server's data folder; the App's files live in its `github-app` folder. Null: none given. */
  dir: string | null;
  /** GitHub's addresses while no App is set (the manifest flow goes there). */
  roots: GithubRoots;
  /** Where the settings that are there came from, also when they are broken. */
  source: 'env' | 'files' | null;
  /** Why the App is off, in words for the operator. Never a secret. */
  problem: string | null;
}
/** The names read from the environment. */
export const GITHUB_ENV = [
  'MYPI_GITHUB_APP_ID',
  'MYPI_GITHUB_APP_SLUG',
  'MYPI_GITHUB_APP_KEY_FILE',
  'MYPI_GITHUB_APP_WEBHOOK_SECRET',
  'MYPI_GITHUB_APP_CLIENT_ID',
  'MYPI_GITHUB_APP_CLIENT_SECRET',
  'MYPI_GITHUB_API',
  'MYPI_GITHUB_WEB',
] as const;
export type GithubEnv = Partial<Record<(typeof GITHUB_ENV)[number], string | undefined>>;
/** The App's settings among a process's environment: these names and nothing else. */
export const githubEnv = (env: NodeJS.ProcessEnv): GithubEnv =>
  Object.fromEntries(GITHUB_ENV.map((name) => [name, env[name]]));
export const GITHUB_APP_FOLDER = 'github-app';
const APP_FILE = 'app.json';
const KEY_FILE = 'private-key.pem';
const GITHUB: GithubRoots = { api: 'https://api.github.com', web: 'https://github.com' };

const DIGITS = /^\d{1,20}$/;
/** One part of a path (a login, a repository, a slug, a code): never `.` or `..`, never a slash. */
const NAME = /^(?!\.{1,2}$)[\w.-]{1,200}$/;

/** Whether a value can be one part of a GitHub address (the code GitHub sends back, a login). */
export const isName = (value: string) => NAME.test(value);

/** A problem with the settings, in this module's own words (a parser's words can quote a file). */
export class Problem extends Error {}
const problem = (text: string): never => {
  throw new Problem(text);
};
/** An https address without a query, or plain http on this machine only (a stand-in in tests). */
function rootOf(value: string | undefined, fallback: string, name: string): string {
  if (!value?.trim()) return fallback;
  let url: URL | null = null;
  try {
    url = new URL(value.trim());
  } catch {
    /* not an address */
  }
  const local = !!url && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (
    !url ||
    !(url.protocol === 'https:' || (url.protocol === 'http:' && local)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !/^[\w./~-]*$/.test(url.pathname)
  )
    return problem(`${name} must be a plain https address, like https://github.example.com.`);
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}
/** Read a file that holds a secret. Refused when other users of the machine can get at it. */
export function readPrivate(file: string, what: string): string {
  let text = '';
  try {
    const stats = statSync(file);
    if (!stats.isFile() || stats.size > 64 * 1024) throw new Error('not a small file');
    if (process.platform !== 'win32' && stats.mode & 0o077)
      problem(
        `Other users of this machine can read ${what}, ${file}. Run \`chmod 600 ${file}\`, then restart the server.`,
      );
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if (error instanceof Problem) throw error;
    problem(`The server cannot read ${what}, ${file}.`);
  }
  return text;
}
function readKey(file: string): KeyObject {
  const pem = readPrivate(file, 'the GitHub App’s key file');
  return keyOf(pem) ?? problem(`The file ${file} does not hold an RSA private key.`);
}
/** The private key in a PEM, or null when it is not an RSA key. */
function keyOf(pem: string): KeyObject | null {
  try {
    const key = createPrivateKey(pem);
    return key.asymmetricKeyType === 'rsa' ? key : null;
  } catch {
    return null;
  }
}
const ENV_NEEDED = [
  'MYPI_GITHUB_APP_SLUG',
  'MYPI_GITHUB_APP_KEY_FILE',
  'MYPI_GITHUB_APP_WEBHOOK_SECRET',
  'MYPI_GITHUB_APP_CLIENT_ID',
  'MYPI_GITHUB_APP_CLIENT_SECRET',
] as const;
function fromEnv(env: GithubEnv, roots: GithubRoots): GithubApp {
  const get = (name: keyof GithubEnv) => env[name] ?? '';
  const missing = ENV_NEEDED.filter((name) => !get(name).trim());
  if (missing.length)
    problem(
      `MYPI_GITHUB_APP_ID is set, but ${missing.join(', ')} ${missing.length > 1 ? 'are' : 'is'} missing.`,
    );
  const id = get('MYPI_GITHUB_APP_ID').trim();
  const slug = get('MYPI_GITHUB_APP_SLUG').trim();
  const clientId = get('MYPI_GITHUB_APP_CLIENT_ID').trim();
  if (!DIGITS.test(id)) problem('MYPI_GITHUB_APP_ID must be the App’s number on GitHub.');
  if (!NAME.test(slug))
    problem('MYPI_GITHUB_APP_SLUG must be the App’s short name, as in its address on GitHub.');
  if (!NAME.test(clientId))
    problem('MYPI_GITHUB_APP_CLIENT_ID does not look like a client ID from GitHub.');
  return {
    id,
    slug,
    // The environment has no name; GitHub is asked for it when the operator looks (`seeApp`).
    name: slug,
    key: readKey(get('MYPI_GITHUB_APP_KEY_FILE').trim()),
    webhookSecret: new Secret(get('MYPI_GITHUB_APP_WEBHOOK_SECRET')),
    clientId,
    clientSecret: new Secret(get('MYPI_GITHUB_APP_CLIENT_SECRET')),
    ...roots,
    source: 'env',
    public: null,
    owner: null,
  };
}
/** `app.json`, as `saveGithubApp` writes it. */
interface AppFile {
  v: 1;
  id: string;
  slug: string;
  name: string;
  clientId: string;
  clientSecret: string;
  webhookSecret: string;
  api: string;
  web: string;
  public: boolean;
  owner: { login: string; org: boolean } | null;
  created: number;
}
const text = (value: unknown, max = 200): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;
/** An App's name as people see it: one line, no control characters, at most 100 characters. */
const nameOf = (value: unknown) =>
  text(value, 1000)
    ? value
        .replace(/\p{Cc}+/gu, ' ')
        .trim()
        .slice(0, 100)
    : '';
const ownerOf = (value: unknown): GithubApp['owner'] => {
  const owner = value as { login?: unknown; org?: unknown; type?: unknown } | null;
  return owner && typeof owner.login === 'string' && NAME.test(owner.login)
    ? { login: owner.login, org: owner.org === true || owner.type === 'Organization' }
    : null;
};
const filesOf = (dir: string) => {
  const folder = join(dir, GITHUB_APP_FOLDER);
  return { folder, app: join(folder, APP_FILE), key: join(folder, KEY_FILE) };
};
function fromFiles(dir: string): GithubApp {
  const files = filesOf(dir);
  const broken = () =>
    problem(`The settings file ${files.app} is damaged. Remove it with \`github forget\`.`);
  let saved: Partial<AppFile> = {};
  const raw = readPrivate(files.app, 'the GitHub App’s settings file');
  try {
    saved = (JSON.parse(raw) ?? {}) as Partial<AppFile>;
  } catch {
    broken();
  }
  const { id, slug, clientId, clientSecret, webhookSecret } = saved;
  const name = nameOf(saved.name);
  if (
    saved.v !== 1 ||
    !text(id) ||
    !DIGITS.test(id) ||
    !text(slug) ||
    !NAME.test(slug) ||
    !name ||
    !text(clientId) ||
    !text(clientSecret, 1000) ||
    !text(webhookSecret, 1000)
  )
    return broken();
  return {
    id,
    slug,
    name,
    key: readKey(files.key),
    webhookSecret: new Secret(webhookSecret),
    clientId,
    clientSecret: new Secret(clientSecret),
    // The addresses the App was made at stay with its key: it is never sent anywhere else.
    api: rootOf(saved.api, GITHUB.api, `"api" in ${files.app}`),
    web: rootOf(saved.web, GITHUB.web, `"web" in ${files.app}`),
    source: 'files',
    public: typeof saved.public === 'boolean' ? saved.public : null,
    owner: ownerOf(saved.owner),
  };
}
/**
 * The App's settings: from the environment when MYPI_GITHUB_APP_ID is set, else from the files in
 * the data folder. Never throws: with a missing or broken setting the App is off, and `problem`
 * says why.
 */
export function loadGithubApp(
  dir: string | null,
  env: GithubEnv = {},
): { app: GithubApp | null; setup: GithubSetup } {
  let roots = GITHUB;
  let source: GithubSetup['source'] = null;
  try {
    roots = {
      api: rootOf(env.MYPI_GITHUB_API, GITHUB.api, 'MYPI_GITHUB_API'),
      web: rootOf(env.MYPI_GITHUB_WEB, GITHUB.web, 'MYPI_GITHUB_WEB'),
    };
    let app: GithubApp | null = null;
    if (env.MYPI_GITHUB_APP_ID?.trim()) {
      source = 'env';
      app = fromEnv(env, roots);
    } else if (dir && existsSync(filesOf(dir).app)) {
      source = 'files';
      app = fromFiles(dir);
    }
    return { app, setup: { dir, roots, source, problem: null } };
  } catch (error) {
    const why =
      error instanceof Problem ? error.message : 'The GitHub App’s settings could not be read.';
    return { app: null, setup: { dir, roots, source, problem: why } };
  }
}
/** What GitHub hands over when a manifest becomes an App. Never logged, never in an error. */
export interface NewApp {
  id: string;
  slug: string;
  name: string;
  pem: string;
  webhookSecret: string;
  clientId: string;
  clientSecret: string;
  owner: GithubApp['owner'];
}
/** Write under a temporary name, flush, then rename: a file that is there is complete. */
export function writePrivate(file: string, content: string) {
  const tmp = `${file}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`;
  try {
    const fd = openSync(tmp, 'wx', 0o600);
    try {
      writeSync(fd, content);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}
/**
 * Keep a new App's settings and key: the folder 0700, each file 0600. On a failure nothing of
 * this try is left behind.
 */
export function saveGithubApp(dir: string, made: NewApp, roots: GithubRoots): void {
  const files = filesOf(dir);
  const saved: AppFile = {
    v: 1,
    id: made.id,
    slug: made.slug,
    name: made.name,
    clientId: made.clientId,
    clientSecret: made.clientSecret,
    webhookSecret: made.webhookSecret,
    api: roots.api,
    web: roots.web,
    // As the manifest asks. GitHub's API does not say when the owner makes it public later.
    public: false,
    owner: made.owner,
    created: Date.now(),
  };
  try {
    mkdirSync(files.folder, { recursive: true, mode: 0o700 });
    chmodSync(files.folder, 0o700);
    // The key first: the settings file is what says "an App is set".
    writePrivate(files.key, made.pem);
    writePrivate(files.app, `${JSON.stringify(saved, null, 2)}\n`);
  } catch {
    try {
      forgetGithubApp(dir);
    } catch {
      /* what could not be written can stay unwritten */
    }
    throw new Problem(`The server could not write the App’s files in ${files.folder}.`);
  }
}
/** Remove the App's files from the data folder. Returns how many files went. */
export function forgetGithubApp(dir: string): number {
  const files = filesOf(dir);
  if (!existsSync(files.folder)) return 0;
  let removed = 0;
  // The settings file first: what is left after a failure reads as "no App", never as half of one.
  const names = readdirSync(files.folder).filter(
    (name) => name === KEY_FILE || name.endsWith('.tmp'),
  );
  for (const name of [...(existsSync(files.app) ? [APP_FILE] : []), ...names]) {
    rmSync(join(files.folder, name), { force: true });
    removed++;
  }
  try {
    rmdirSync(files.folder);
  } catch {
    /* something else is in it: left alone */
  }
  return removed;
}
/**
 * Where an App's owner changes or deletes it on GitHub. Also for an App GitHub just made that
 * this server could not keep: its owner deletes it there.
 */
export const appSettingsLink = (
  roots: Pick<GithubRoots, 'web'>,
  app: Pick<GithubApp, 'slug' | 'owner'>,
) =>
  app.owner?.org
    ? `${roots.web}/organizations/${app.owner.login}/settings/apps/${app.slug}`
    : `${roots.web}/settings/apps/${app.slug}`;
/** Where people go on GitHub for this App. Built here, so no other file knows GitHub's paths. */
export const githubLinks = (app: GithubApp) => ({
  /** A team installs the App from here. */
  install: `${app.web}/apps/${app.slug}/installations/new`,
  /** The owner changes the App here: its name, a new key, who may install it. */
  settings: appSettingsLink(app, app),
  /**
   * A person says who they are to the App, so the server can ask which installations are theirs.
   * GitHub sends them back to `redirect` with a code and this `state`.
   */
  authorize: (state: string, redirect: string) =>
    `${app.web}/login/oauth/authorize?${new URLSearchParams({ client_id: app.clientId, state, redirect_uri: redirect }).toString()}`,
  /** Install the App as part of connecting: GitHub sends the person back with this `state`. */
  installFor: (state: string) =>
    `${app.web}/apps/${app.slug}/installations/new?${new URLSearchParams({ state }).toString()}`,
  /** Where an account's owner changes or removes one installation of the App. */
  installation: (id: string, account: { name: string; org: boolean }) =>
    DIGITS.test(id) && NAME.test(account.name)
      ? account.org
        ? `${app.web}/organizations/${account.name}/settings/installations/${id}`
        : `${app.web}/settings/installations/${id}`
      : null,
});

/** The App's own token: a JWT signed with its key (RS256), good for nine minutes. */
export function appJwt(app: Pick<GithubApp, 'id' | 'key'>, now = Date.now()): string {
  const seconds = Math.floor(now / 1000);
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  // Issued a minute back: GitHub refuses a token from the future, and clocks differ a little.
  const body = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iat: seconds - 60, exp: seconds + 540, iss: app.id })}`;
  return `${body}.${sign('sha256', Buffer.from(body), app.key).toString('base64url')}`;
}

// ─── The fixed list ─────────────────────────────────────────────────────────────────────────────
//
// Why the list is fixed: the App's "Pull requests" permission would let it read a pull request's
// changed lines (its files, a diff or patch media type, a comparison). MyPi promises that code
// stays on people's computers. So the server can call only the addresses below, `github()` builds
// every one of them itself, and no caller passes a path or a URL. There is no entry for a pull
// request's files, a repository's contents, git objects or comparisons, and `Accept` never asks
// for a diff or a patch. tests/platform/github-app.test.ts holds this list: changing it is a
// decision about privacy, not a refactor.
interface CallShape {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  /** `web`: under the website's address, not the API's. */
  root?: 'web';
  path: string;
  /** What signs the call. */
  auth: 'none' | 'app' | 'client' | 'user' | 'installation';
  /** The query fields it takes. */
  query?: readonly (keyof typeof QUERY)[];
  /** The largest answer it reads, in bytes (default 1 MB). */
  max?: number;
}
const PAGES = ['per_page', 'page'] as const;
/** A page of a list can be large: a hundred pull requests are a few megabytes. */
const LIST_MAX = 8 * 1024 * 1024;
export const GITHUB_CALLS = {
  manifest: { method: 'POST', path: '/app-manifests/{code}/conversions', auth: 'none' },
  app: { method: 'GET', path: '/app', auth: 'app' },
  installation: { method: 'GET', path: '/app/installations/{installation_id}', auth: 'app' },
  installationToken: {
    method: 'POST',
    path: '/app/installations/{installation_id}/access_tokens',
    auth: 'app',
  },
  oauthToken: { method: 'POST', root: 'web', path: '/login/oauth/access_token', auth: 'client' },
  user: { method: 'GET', path: '/user', auth: 'user' },
  userInstallations: {
    method: 'GET',
    path: '/user/installations',
    auth: 'user',
    query: PAGES,
    max: LIST_MAX,
  },
  // Which repositories of one installation a person can reach: their names are all that is
  // read from it (github-connect.ts).
  userInstallationRepos: {
    method: 'GET',
    path: '/user/installations/{installation_id}/repositories',
    auth: 'user',
    query: PAGES,
    max: LIST_MAX,
  },
  // Which repositories an installation that covers only selected ones still reaches: their
  // numbers are all that is read, to take the others off the lists (github-installations.ts).
  installationRepos: {
    method: 'GET',
    path: '/installation/repositories',
    auth: 'installation',
    query: PAGES,
    max: LIST_MAX,
  },
  pulls: {
    method: 'GET',
    path: '/repos/{owner}/{repo}/pulls',
    auth: 'installation',
    query: ['head', 'state', 'sort', 'direction', ...PAGES],
    max: LIST_MAX,
  },
  pull: { method: 'GET', path: '/repos/{owner}/{repo}/pulls/{number}', auth: 'installation' },
  pullCommits: {
    method: 'GET',
    path: '/repos/{owner}/{repo}/pulls/{number}/commits',
    auth: 'installation',
    query: PAGES,
    max: LIST_MAX,
  },
  pullReviews: {
    method: 'GET',
    path: '/repos/{owner}/{repo}/pulls/{number}/reviews',
    auth: 'installation',
    query: PAGES,
    max: LIST_MAX,
  },
  comments: {
    method: 'GET',
    path: '/repos/{owner}/{repo}/issues/{number}/comments',
    auth: 'installation',
    query: PAGES,
    max: LIST_MAX,
  },
  comment: {
    method: 'POST',
    path: '/repos/{owner}/{repo}/issues/{number}/comments',
    auth: 'installation',
  },
  editComment: {
    method: 'PATCH',
    path: '/repos/{owner}/{repo}/issues/comments/{comment_id}',
    auth: 'installation',
  },
  // A card that showed notes as lines, when its repository is made public. GitHub keeps an edited
  // comment's earlier versions for anyone who can read it, so the card is deleted and posted again
  // with a count, never edited (github-cards.ts). Only a comment the card's table names.
  deleteComment: {
    method: 'DELETE',
    path: '/repos/{owner}/{repo}/issues/comments/{comment_id}',
    auth: 'installation',
  },
  checkRun: { method: 'POST', path: '/repos/{owner}/{repo}/check-runs', auth: 'installation' },
  editCheckRun: {
    method: 'PATCH',
    path: '/repos/{owner}/{repo}/check-runs/{check_run_id}',
    auth: 'installation',
  },
} as const satisfies Record<string, CallShape>;
export type GithubCall = keyof typeof GITHUB_CALLS;
/** The one media type ever asked for. Never a diff, never a patch. */
export const GITHUB_ACCEPT = 'application/vnd.github+json';
const API_VERSION = '2022-11-28';
const TIMEOUT_MS = 10_000;
const DEFAULT_MAX = 1024 * 1024;
/** Where a redirect may never lead: changed lines, file contents, git objects, comparisons. */
const FORBIDDEN = /\/(files|contents|compare|git)(\/|$)|\.(diff|patch)$/i;
/** A repository under its new name, or by its number: where GitHub sends a renamed one's calls. */
const MOVED =
  /^\/(?:repositories\/\d{1,20}|repos\/(?!\.{1,2}\/)[\w.-]{1,200}\/(?!\.{1,2}$)[\w.-]{1,200})$/;
/**
 * Whether a redirect is the same call on the same repository after a rename: the same host, the
 * API's own root, and exactly the path's end that was asked for. Anything else is not followed.
 */
function sameCallMoved(from: URL, to: URL, root: string): boolean {
  const base = new URL(root).pathname.replace(/\/$/, '');
  const end = /^\/repos\/[^/]+\/[^/]+(\/.*)$/.exec(from.pathname.slice(base.length))?.[1];
  if (!end || to.origin !== from.origin || to.username || to.password) return false;
  if (!to.pathname.startsWith(`${base}/`) || !to.pathname.endsWith(end)) return false;
  const repository = to.pathname.slice(base.length, to.pathname.length - end.length);
  return MOVED.test(repository) && !FORBIDDEN.test(to.pathname);
}

/** The shape of each query field. Anything else is refused before a call is made. */
const QUERY = {
  // `owner:branch`. It is sent encoded, so it cannot change the address.
  head: (value: string) => /^[^\s\p{Cc}]{1,300}$/u.test(value),
  state: (value: string) => ['open', 'closed', 'all'].includes(value),
  sort: (value: string) => ['created', 'updated', 'popularity', 'long-running'].includes(value),
  direction: (value: string) => ['asc', 'desc'].includes(value),
  per_page: (value: string) =>
    /^\d{1,3}$/.test(value) && Number(value) >= 1 && Number(value) <= 100,
  page: (value: string) => /^\d{1,6}$/.test(value) && Number(value) >= 1,
} as const;

/** A call that did not work, in plain words: never the token, the request's headers or the answer. */
export class GithubError extends Error {
  constructor(
    readonly call: GithubCall,
    /** GitHub's status, or 0 when there was no usable answer. */
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'GithubError';
  }
}
function words(status: number): string {
  if (status === 401) return 'GitHub did not accept the App’s key or the token (401).';
  if (status === 403 || status === 429)
    return `GitHub refused the call, or asks to slow down (${status}).`;
  if (status === 404) return 'GitHub did not find it, or the App may not see it (404).';
  if (status === 422) return 'GitHub could not use what was sent (422).';
  if (status >= 500) return `GitHub had a problem (${status}). Try again in a moment.`;
  return `GitHub answered ${status}.`;
}
const NOT_ALLOWED = 'That is not an address MyPi may call on GitHub.';

/**
 * The address of one call from the list. Each `{name}` part is checked (an owner or a repository
 * is letters, digits, dots, dashes and underscores; a number is digits), so nothing a caller
 * passes can add a path part, a query or another host.
 */
export function githubUrl(
  roots: GithubRoots,
  name: GithubCall,
  params: Record<string, string | number> = {},
  query: Record<string, string | number> = {},
): string {
  const shape: CallShape | undefined = Object.hasOwn(GITHUB_CALLS, name)
    ? GITHUB_CALLS[name]
    : undefined;
  const refuse = (): never => {
    throw new GithubError(name, 0, NOT_ALLOWED);
  };
  if (!shape) return refuse();
  const used = new Set<string>();
  const path = shape.path.replace(/\{(\w+)\}/g, (_, key: string) => {
    used.add(key);
    const value = Object.hasOwn(params, key) ? String(params[key]) : '';
    const fits = ['owner', 'repo', 'code'].includes(key) ? NAME.test(value) : DIGITS.test(value);
    return fits ? value : refuse();
  });
  if (Object.keys(params).some((key) => !used.has(key))) refuse();
  const search = new URLSearchParams();
  for (const [key, raw] of Object.entries(query)) {
    const allowed = (shape.query as readonly string[] | undefined)?.includes(key);
    if (!allowed || !QUERY[key as keyof typeof QUERY](String(raw))) refuse();
    search.set(key, String(raw));
  }
  const root = shape.root === 'web' ? roots.web : roots.api;
  const url = `${root}${path}${search.size ? `?${search.toString()}` : ''}`;
  // What was built is what is called: the same host, and exactly the path of the list's entry.
  const made = new URL(url);
  const base = new URL(root);
  if (made.origin !== base.origin || made.pathname !== `${base.pathname.replace(/\/$/, '')}${path}`)
    refuse();
  return url;
}

export interface GithubRequest {
  /** The `{name}` parts of the call's path. */
  params?: Record<string, string | number>;
  query?: Record<string, string | number>;
  /** A JSON body, for a POST or a PATCH. A GET or a DELETE sends none. */
  body?: Record<string, unknown>;
  /** The person's own token, for the three `user` calls. Used for the call, never kept. */
  userToken?: string;
  /** The installation whose token signs a repository call. */
  installation?: string | number;
}
/** What the functions here need of the server: tests give just these. */
export type GithubCtx = Pick<Ctx, 'fetch' | 'githubApp' | 'githubSetup'>;

/** Read an answer's body, giving up once it is larger than `max`. */
async function readAnswer(res: Response, max: number): Promise<string | null> {
  if (Number(res.headers.get('content-length') ?? 0) > max) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    parts.push(value);
  }
  return Buffer.concat(parts).toString('utf8');
}
/**
 * Make one call from the fixed list. Every call to GitHub goes through here: it builds the
 * address, signs the call, waits at most ten seconds, reads an answer of limited size, and never
 * follows a redirect to another host. A failure is a `GithubError` in plain words.
 */
export async function github<T = unknown>(
  ctx: GithubCtx,
  name: GithubCall,
  request: GithubRequest = {},
): Promise<{ status: number; data: T }> {
  const app = ctx.githubApp;
  const shape: CallShape = GITHUB_CALLS[name];
  const roots: GithubRoots = app ?? ctx.githubSetup.roots;
  let url = githubUrl(roots, name, request.params, request.query);
  const first = new URL(url);
  const noApp = (): never => {
    throw new GithubError(name, 0, 'No GitHub App is set on this server.');
  };
  const headers: Record<string, string> = {
    accept: GITHUB_ACCEPT,
    'user-agent': 'mypi-cloud',
    'x-github-api-version': API_VERSION,
  };
  let body = request.body;
  if (shape.auth === 'app') headers.authorization = `Bearer ${appJwt(app ?? noApp())}`;
  else if (shape.auth === 'client') {
    const { clientId, clientSecret } = app ?? noApp();
    body = { ...body, client_id: clientId, client_secret: clientSecret.reveal() };
  } else if (shape.auth === 'user') {
    const token = request.userToken ?? '';
    if (!/^[\x21-\x7e]{1,4096}$/.test(token)) throw new GithubError(name, 0, NOT_ALLOWED);
    headers.authorization = `Bearer ${token}`;
  } else if (shape.auth === 'installation')
    headers.authorization = `Bearer ${await installationToken(ctx, request.installation ?? '')}`;
  const sent =
    shape.method === 'GET' || shape.method === 'DELETE' ? undefined : JSON.stringify(body ?? {});
  if (sent !== undefined) headers['content-type'] = 'application/json';
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), TIMEOUT_MS);
  try {
    for (let hop = 0; ; hop++) {
      const res = await ctx.fetch(url, {
        method: shape.method,
        headers,
        ...(sent === undefined ? {} : { body: sent }),
        redirect: 'manual',
        signal: stop.signal,
      });
      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel().catch(() => {});
        // Only a repository's calls are followed, and only to the same call on that repository
        // under its new name or its number. A POST is never turned into a GET.
        const location = res.headers.get('location');
        const next = location ? URL.parse(location, url) : null;
        const follows =
          !!next &&
          hop < 2 &&
          shape.path.startsWith('/repos/') &&
          sameCallMoved(first, next, roots.api) &&
          (res.status === 307 || res.status === 308 || shape.method === 'GET');
        if (!follows)
          throw new GithubError(
            name,
            res.status,
            'GitHub sent the call to another address. MyPi did not follow it.',
          );
        url = next.toString();
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new GithubError(name, res.status, words(res.status));
      }
      const answer = await readAnswer(res, shape.max ?? DEFAULT_MAX);
      if (answer === null)
        throw new GithubError(name, res.status, 'GitHub’s answer was too large to read.');
      return { status: res.status, data: parse(name, res, answer) as T };
    }
  } catch (error) {
    if (error instanceof GithubError) throw error;
    // Nothing of the failure itself goes on: its words can hold the address, and so a code.
    throw new GithubError(
      name,
      0,
      stop.signal.aborted
        ? 'GitHub took more than ten seconds to answer.'
        : 'GitHub could not be reached.',
    );
  } finally {
    clearTimeout(timer);
  }
}
function parse(name: GithubCall, res: Response, answer: string): unknown {
  if (!answer.trim()) return null;
  try {
    return JSON.parse(answer) as unknown;
  } catch {
    // The website answers the token exchange as a form unless it takes our media type as JSON.
    if (name === 'oauthToken' && /^[\w%.~+-]+=/.test(answer))
      return Object.fromEntries(new URLSearchParams(answer));
    throw new GithubError(name, res.status, 'GitHub’s answer could not be read.');
  }
}

// ─── Installation tokens ────────────────────────────────────────────────────────────────────────
//
// Made on demand and kept in memory only, per App: when the App goes, so do its tokens.
interface Kept {
  token: string;
  /** Use it until then: five minutes before it expires, and never an hour after it was made. */
  until: number;
}
const kept = new WeakMap<GithubApp, Map<string, Kept>>();
const asking = new WeakMap<GithubApp, Map<string, Promise<Kept>>>();
const MARGIN = 5 * 60_000;
const HOUR = 60 * 60_000;
function mapOf<V>(store: WeakMap<GithubApp, Map<string, V>>, app: GithubApp) {
  let map = store.get(app);
  if (!map) store.set(app, (map = new Map()));
  return map;
}
/** A token to act as one installation of the App. Reused until five minutes before it expires. */
export async function installationToken(
  ctx: GithubCtx,
  installationId: string | number,
  now = Date.now(),
): Promise<string> {
  const app = ctx.githubApp;
  const id = String(installationId);
  if (!app) throw new GithubError('installationToken', 0, 'No GitHub App is set on this server.');
  if (!DIGITS.test(id)) throw new GithubError('installationToken', 0, NOT_ALLOWED);
  const tokens = mapOf(kept, app);
  const have = tokens.get(id);
  if (have && now < have.until) return have.token;
  // Found expired: it is not held a moment longer, whether or not a new one comes.
  if (have) tokens.delete(id);
  // Two callers at once share one request.
  const pending = mapOf(asking, app);
  let request = pending.get(id);
  if (!request) {
    const mine: Promise<Kept> = github<{ token?: unknown; expires_at?: unknown }>(
      ctx,
      'installationToken',
      { params: { installation_id: id } },
    )
      .then(({ data }) => {
        const expires = Date.parse(String(data?.expires_at ?? ''));
        if (!text(data?.token, 4096) || !Number.isFinite(expires))
          throw new GithubError('installationToken', 0, 'GitHub’s answer could not be read.');
        const made = Date.now();
        const fresh = { token: data.token, until: Math.min(expires, made + HOUR) - MARGIN };
        for (const [key, value] of tokens) if (value.until <= made) tokens.delete(key);
        // Dropped while GitHub answered: this caller uses it once, and it is not held.
        if (pending.get(id) === mine) tokens.set(id, fresh);
        return fresh;
      })
      .finally(() => {
        if (pending.get(id) === mine) pending.delete(id);
      });
    pending.set(id, mine);
    request = mine;
  }
  return (await request).token;
}
/**
 * Drop an installation's token: the App was removed from that account, or no team is connected
 * to it any more. One that GitHub is being asked for at this moment is not held either.
 */
export function dropInstallationToken(
  ctx: Pick<GithubCtx, 'githubApp'>,
  installationId: string | number,
) {
  if (!ctx.githubApp) return;
  kept.get(ctx.githubApp)?.delete(String(installationId));
  asking.get(ctx.githubApp)?.delete(String(installationId));
}
/**
 * The installations whose tokens are held in memory now, or are being asked for at this moment.
 * Ids only: never a token.
 */
export function heldInstallationTokens(ctx: Pick<GithubCtx, 'githubApp'>): string[] {
  const app = ctx.githubApp;
  if (!app) return [];
  return [...new Set([...(kept.get(app)?.keys() ?? []), ...(asking.get(app)?.keys() ?? [])])];
}

// ─── Creating the App: GitHub's manifest flow ───────────────────────────────────────────────────

/**
 * What the App asks for, and no more: pull requests and checks to write the card and the check,
 * and metadata, which GitHub always adds. No "Contents": the App cannot read a repository's files.
 * The `repository` event needs only metadata: it says when a repository is made public, so the
 * cards there stop quoting team notes.
 */
export function appManifest(base: string) {
  return {
    name: 'MyPi',
    url: base,
    hook_attributes: { url: `${base}/github/webhook` },
    redirect_url: `${base}/github/app/created`,
    callback_urls: [`${base}/github/connected`],
    request_oauth_on_install: true,
    public: false,
    default_permissions: { pull_requests: 'write', checks: 'write', metadata: 'read' },
    default_events: ['pull_request', 'pull_request_review', 'repository'],
  };
}
/** Where the manifest's form is posted, or null while no App can be created here. */
export function manifestTarget(ctx: Pick<Ctx, 'githubApp' | 'githubSetup'>): string | null {
  const { dir, problem: why, roots } = ctx.githubSetup;
  return ctx.githubApp || why || !dir ? null : `${roots.web}/settings/apps/new`;
}
/** Swap the code GitHub sent back for the new App: its number, names, key and secrets. */
export async function convertManifest(ctx: GithubCtx, code: string): Promise<NewApp> {
  const { data } = await github<Record<string, unknown> | null>(ctx, 'manifest', {
    params: { code },
  });
  const id = String(data?.id ?? '');
  const {
    slug,
    pem,
    webhook_secret: webhookSecret,
    client_id: clientId,
    client_secret: clientSecret,
  } = data ?? {};
  const name = nameOf(data?.name);
  if (
    !DIGITS.test(id) ||
    !text(slug) ||
    !NAME.test(slug) ||
    !name ||
    !text(pem, 16_384) ||
    !keyOf(pem) ||
    !text(webhookSecret, 1000) ||
    !text(clientId) ||
    !text(clientSecret, 1000)
  )
    throw new GithubError('manifest', 0, 'GitHub’s answer did not hold a complete App.');
  return {
    id,
    slug,
    name,
    pem,
    webhookSecret,
    clientId,
    clientSecret,
    owner: ownerOf(data?.owner),
  };
}
const seen = new WeakMap<GithubApp, { at: number; warning: string | null }>();
/**
 * Ask GitHub who the App is (`GET /app`), at most every ten minutes: its name and its owner, and
 * a proof that the key works. Returns what is wrong in words, or null.
 */
export async function seeApp(ctx: GithubCtx, now = Date.now()): Promise<string | null> {
  const app = ctx.githubApp;
  if (!app) return null;
  const last = seen.get(app);
  if (last && now - last.at < (last.warning ? 60_000 : 600_000)) return last.warning;
  let warning: string | null = null;
  try {
    const { data } = await github<Record<string, unknown> | null>(ctx, 'app');
    if (String(data?.id ?? '') !== app.id)
      warning = 'The key belongs to another App than the one the settings name.';
    else {
      app.name = nameOf(data?.name) || app.name;
      if (text(data?.slug) && NAME.test(data.slug)) app.slug = data.slug;
      app.owner = ownerOf(data?.owner) ?? app.owner;
    }
  } catch (error) {
    warning = error instanceof GithubError ? error.message : 'GitHub could not be reached.';
  }
  seen.set(app, { at: now, warning });
  return warning;
}
