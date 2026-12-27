// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { generateKeyPairSync, randomBytes, verify } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDb, serverCli, startServer } from '@mypi/platform';
import {
  appJwt,
  appManifest,
  dropInstallationToken,
  github,
  GITHUB_ACCEPT,
  GITHUB_CALLS,
  GITHUB_ENV,
  GithubError,
  githubUrl,
  heldInstallationTokens,
  installationToken,
  loadGithubApp,
  saveGithubApp,
  Secret,
  type GithubCall,
  type GithubCtx,
  type GithubEnv,
  type NewApp,
} from '../../packages/platform/src/github-app.js';
import {
  app,
  cloudServer,
  pressGitHub,
  signUp,
  type Cloud,
  type Person,
} from '../helpers/cloud.js';
import { invite, joinWithAccount } from '../helpers/team.js';
import { tempDir } from '../helpers/tmp.js';

// The MyPi GitHub App, with GitHub itself replaced by a stand-in: no network, and no real key.
// The key and the two secrets below are made here, for this run only.
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PEM = privateKey.export({ type: 'pkcs1', format: 'pem' }) as string;
const HOOK = `hook-${randomBytes(12).toString('hex')}`;
const CLIENT = `client-${randomBytes(12).toString('hex')}`;
const TOKEN = `ghs_${randomBytes(12).toString('hex')}`;
const PEM_LINES = PEM.trim().split('\n').slice(1, -1);
/** What must never show up anywhere but in the App's two files and in calls to GitHub. */
const SECRETS = [HOOK, CLIENT, TOKEN, PEM_LINES[1]!, PEM_LINES[7]!, PEM_LINES.at(-2)!];
const API = 'https://api.github.com';
const WEB = 'https://github.com';
const NEW_APP: NewApp = {
  id: '4242',
  slug: 'mypi-acme',
  name: 'MyPi Acme',
  pem: PEM,
  webhookSecret: HOOK,
  clientId: 'Iv1.abc123',
  clientSecret: CLIENT,
  owner: { login: 'acme', org: true },
};
const json = (value: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
interface Sent {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
  redirect: string | undefined;
}
/** The claims of an App token, and whether the test's public key verifies it. */
function readJwt(token: string) {
  const [head = '', body = '', signature = ''] = token.split('.');
  const part = (text: string) =>
    JSON.parse(Buffer.from(text, 'base64url').toString()) as Record<string, unknown>;
  return {
    ok: verify(
      'sha256',
      Buffer.from(`${head}.${body}`),
      publicKey,
      Buffer.from(signature, 'base64url'),
    ),
    head: part(head),
    claims: part(body),
  };
}
const bearer = (sent: Sent) => (sent.headers.authorization ?? '').replace(/^Bearer /, '');
/** A stand-in GitHub. `first` may answer a call itself; the rest get GitHub's usual answers. */
function standIn(first?: (sent: Sent) => Response | undefined | Promise<Response | undefined>) {
  const calls: Sent[] = [];
  let tokens = 0;
  const answer = (sent: Sent): Response => {
    const path = sent.url.replace(API, '');
    const asApp = () => !!bearer(sent) && readJwt(bearer(sent)).ok;
    if (sent.method === 'POST' && path === '/app-manifests/good-code/conversions')
      return json(
        {
          id: 4242,
          slug: 'mypi-acme',
          name: 'MyPi Acme',
          client_id: 'Iv1.abc123',
          client_secret: CLIENT,
          webhook_secret: HOOK,
          pem: PEM,
          owner: { login: 'acme', type: 'Organization' },
          html_url: 'https://github.com/apps/mypi-acme',
        },
        201,
      );
    if (sent.method === 'GET' && path === '/app')
      return asApp()
        ? json({
            id: 4242,
            slug: 'mypi-acme',
            name: 'MyPi Acme',
            owner: { login: 'acme', type: 'Organization' },
          })
        : json({ message: 'A JSON web token could not be decoded' }, 401);
    const install = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(path);
    if (sent.method === 'POST' && install)
      return asApp()
        ? json(
            {
              token: `${TOKEN}-${install[1]}-${++tokens}`,
              expires_at: new Date(Date.now() + 3_600_000).toISOString(),
            },
            201,
          )
        : json({ message: 'Bad credentials' }, 401);
    if (sent.method === 'GET' && path === '/repos/acme/api/pulls/7')
      return json({ number: 7, title: 'Faster parser' });
    return json({ message: 'Not Found' }, 404);
  };
  const stub = (async (input: string | URL | Request, init?: RequestInit) => {
    const sent: Sent = {
      url: String(input),
      method: init?.method ?? 'GET',
      headers: Object.fromEntries(new Headers(init?.headers)),
      body: typeof init?.body === 'string' ? init.body : '',
      redirect: init?.redirect,
    };
    calls.push(sent);
    return (await first?.(sent)) ?? answer(sent);
  }) as typeof fetch;
  return { fetch: stub, calls };
}
let dir: { path: string; cleanup: () => Promise<void> };
let kept: Record<string, string | undefined>;
beforeEach(async () => {
  dir = await tempDir('mypi-github-app-');
  // The settings come from what a test gives, never from the machine the tests run on.
  kept = Object.fromEntries(GITHUB_ENV.map((name) => [name, process.env[name]]));
  for (const name of GITHUB_ENV) delete process.env[name];
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const name of GITHUB_ENV)
    if (kept[name] === undefined) delete process.env[name];
    else process.env[name] = kept[name];
  await dir.cleanup();
});
/** A key file as an operator would keep it. */
function keyFile(mode = 0o600) {
  const file = join(dir.path, `key-${randomBytes(3).toString('hex')}.pem`);
  writeFileSync(file, PEM, { mode });
  chmodSync(file, mode);
  return file;
}
const envFor = (file: string, extra: GithubEnv = {}): GithubEnv => ({
  MYPI_GITHUB_APP_ID: '4242',
  MYPI_GITHUB_APP_SLUG: 'mypi-env',
  MYPI_GITHUB_APP_KEY_FILE: file,
  MYPI_GITHUB_APP_WEBHOOK_SECRET: HOOK,
  MYPI_GITHUB_APP_CLIENT_ID: 'Iv1.env',
  MYPI_GITHUB_APP_CLIENT_SECRET: CLIENT,
  ...extra,
});
/** What `github()` needs of a server, with an App from the environment. */
function unit(gh: { fetch: typeof fetch }, env?: GithubEnv): GithubCtx {
  const { app: loaded, setup } = loadGithubApp(null, env ?? envFor(keyFile()));
  return { fetch: gh.fetch, githubApp: loaded, githubSetup: setup };
}
/** Every file under a folder, as text, without the App's own two files. */
function everythingIn(folder: string): string {
  const out: string[] = [];
  const walk = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const full = join(at, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'github-app') walk(full);
      } else out.push(`${full}\n${readFileSync(full).toString('latin1')}`);
    }
  };
  walk(folder);
  return out.join('\n');
}
const mode = (path: string) => statSync(path).mode & 0o777;

describe('the App’s own token', () => {
  it('verifies with the public key, names the App, and lasts nine minutes', () => {
    const { githubApp } = unit(standIn());
    const now = Date.UTC(2026, 11, 19, 12, 0, 0);
    const read = readJwt(appJwt(githubApp!, now));
    expect(read.ok).toBe(true);
    expect(read.head).toEqual({ alg: 'RS256', typ: 'JWT' });
    expect(read.claims).toEqual({ iss: '4242', iat: now / 1000 - 60, exp: now / 1000 + 540 });
    // A token signed by another key does not verify.
    const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    expect(readJwt(appJwt({ id: '4242', key: other }, now)).ok).toBe(false);
  });
});

describe('installation tokens', () => {
  it('are fetched once, reused, and fetched again five minutes before they expire', async () => {
    const gh = standIn();
    const ctx = unit(gh);
    const asked = () => gh.calls.filter((c) => c.url.endsWith('/access_tokens'));
    const first = await installationToken(ctx, 77);
    expect(first).toContain(TOKEN);
    expect(await installationToken(ctx, '77')).toBe(first);
    expect(asked().length).toBe(1);
    // The request was signed with the App's own token, and asked for JSON only.
    expect(asked()[0]!.url).toBe(`${API}/app/installations/77/access_tokens`);
    expect(readJwt(bearer(asked()[0]!)).ok).toBe(true);
    expect(asked()[0]!.headers.accept).toBe(GITHUB_ACCEPT);
    // Two callers at once share one request; another installation has its own token.
    const [a, b] = await Promise.all([installationToken(ctx, 78), installationToken(ctx, 78)]);
    expect(a).toBe(b);
    expect(a).not.toBe(first);
    expect(asked().length).toBe(2);
    // GitHub's token lasts an hour: still used after 54 minutes, replaced after 56.
    expect(await installationToken(ctx, 77, Date.now() + 54 * 60_000)).toBe(first);
    expect(asked().length).toBe(2);
    const second = await installationToken(ctx, 77, Date.now() + 56 * 60_000);
    expect(second).not.toBe(first);
    expect(asked().length).toBe(3);
    expect(await installationToken(ctx, 77)).toBe(second);
  });

  it('are never kept past the hour, whatever GitHub says', async () => {
    const gh = standIn((sent) =>
      sent.url.endsWith('/access_tokens')
        ? json({ token: `${TOKEN}-long`, expires_at: '2099-01-01T00:00:00Z' }, 201)
        : undefined,
    );
    const ctx = unit(gh);
    await installationToken(ctx, 5);
    await installationToken(ctx, 5, Date.now() + 54 * 60_000);
    expect(gh.calls.length).toBe(1);
    await installationToken(ctx, 5, Date.now() + 56 * 60_000);
    expect(gh.calls.length).toBe(2);
  });

  it('are dropped from memory once found expired, and when dropped while GitHub answers', async () => {
    let fail = false;
    let release: (() => void) | null = null;
    let wait: Promise<void> | null = null;
    const gh = standIn(async (sent) => {
      if (!sent.url.endsWith('/access_tokens')) return undefined;
      if (wait) await wait;
      return fail ? json({ message: 'no' }, 500) : undefined;
    });
    const ctx = unit(gh);
    const first = await installationToken(ctx, 77);
    await installationToken(ctx, 78);
    expect(heldInstallationTokens(ctx)).toEqual(['77', '78']);
    // 77's token is found expired while GitHub cannot give a new one: it is not held any
    // longer, though no new one took its place. Another installation's token is untouched.
    fail = true;
    await expect(installationToken(ctx, 77, Date.now() + 56 * 60_000)).rejects.toThrow('500');
    expect(heldInstallationTokens(ctx)).toEqual(['78']);
    fail = false;
    expect(await installationToken(ctx, 77)).not.toBe(first);
    expect(heldInstallationTokens(ctx)).toEqual(['78', '77']);
    // Dropping removes it, and a drop for an installation with no token does nothing.
    dropInstallationToken(ctx, 77);
    dropInstallationToken(ctx, 79);
    expect(heldInstallationTokens(ctx)).toEqual(['78']);
    // Dropped while GitHub is answering the request for it: the caller that asked gets its
    // token for that one call, and it is not held afterwards.
    wait = new Promise((done) => (release = done));
    const asking = installationToken(ctx, 80);
    await new Promise((done) => setTimeout(done, 5));
    // One that is being asked for counts as held: whoever forgets installations finds it.
    expect(heldInstallationTokens(ctx)).toEqual(['78', '80']);
    dropInstallationToken(ctx, 80);
    expect(heldInstallationTokens(ctx)).toEqual(['78']);
    release!();
    wait = null;
    expect(await asking).toContain(TOKEN);
    expect(heldInstallationTokens(ctx)).toEqual(['78']);
    // The next caller asks GitHub again, and that one is held as usual.
    const calls = gh.calls.length;
    const next = await installationToken(ctx, 80);
    expect(gh.calls.length).toBe(calls + 1);
    expect(await installationToken(ctx, 80)).toBe(next);
    expect(heldInstallationTokens(ctx)).toEqual(['78', '80']);
    // No list of ids ever holds a token.
    expect(JSON.stringify(heldInstallationTokens(ctx))).not.toContain(TOKEN);
  });

  it('need an App, a plain number and a readable answer', async () => {
    const gh = standIn((sent) =>
      sent.url.includes('/installations/9/') ? json({ token: '' }, 201) : undefined,
    );
    const ctx = unit(gh);
    await expect(installationToken(ctx, '7/../8')).rejects.toThrow(GithubError);
    await expect(installationToken(ctx, 9)).rejects.toThrow('could not be read');
    await expect(installationToken({ ...ctx, githubApp: null }, 7)).rejects.toThrow(
      'No GitHub App is set',
    );
    expect(gh.calls.length).toBe(1);
  });
});

describe('the fixed list of GitHub addresses', () => {
  // E11: the App's permission would let the server read changed lines, and MyPi promises not to.
  // This is the whole list. Adding to it is a decision about privacy.
  it('is exactly this', () => {
    const list = Object.fromEntries(
      Object.entries(GITHUB_CALLS).map(([name, call]) => [
        name,
        `${call.method} ${'root' in call ? '{web}' : ''}${call.path} [${call.auth}]`,
      ]),
    );
    expect(list).toEqual({
      manifest: 'POST /app-manifests/{code}/conversions [none]',
      app: 'GET /app [app]',
      installation: 'GET /app/installations/{installation_id} [app]',
      installationToken: 'POST /app/installations/{installation_id}/access_tokens [app]',
      oauthToken: 'POST {web}/login/oauth/access_token [client]',
      user: 'GET /user [user]',
      userInstallations: 'GET /user/installations [user]',
      userInstallationRepos: 'GET /user/installations/{installation_id}/repositories [user]',
      installationRepos: 'GET /installation/repositories [installation]',
      pulls: 'GET /repos/{owner}/{repo}/pulls [installation]',
      pull: 'GET /repos/{owner}/{repo}/pulls/{number} [installation]',
      pullCommits: 'GET /repos/{owner}/{repo}/pulls/{number}/commits [installation]',
      pullReviews: 'GET /repos/{owner}/{repo}/pulls/{number}/reviews [installation]',
      comments: 'GET /repos/{owner}/{repo}/issues/{number}/comments [installation]',
      comment: 'POST /repos/{owner}/{repo}/issues/{number}/comments [installation]',
      editComment: 'PATCH /repos/{owner}/{repo}/issues/comments/{comment_id} [installation]',
      // A card that showed notes as lines, deleted to be posted again with a count (E6).
      deleteComment: 'DELETE /repos/{owner}/{repo}/issues/comments/{comment_id} [installation]',
      checkRun: 'POST /repos/{owner}/{repo}/check-runs [installation]',
      editCheckRun: 'PATCH /repos/{owner}/{repo}/check-runs/{check_run_id} [installation]',
    });
    const queries = Object.fromEntries(
      Object.entries(GITHUB_CALLS).flatMap(([name, call]) =>
        'query' in call ? [[name, [...call.query]]] : [],
      ),
    );
    expect(queries).toEqual({
      userInstallations: ['per_page', 'page'],
      userInstallationRepos: ['per_page', 'page'],
      installationRepos: ['per_page', 'page'],
      pulls: ['head', 'state', 'sort', 'direction', 'per_page', 'page'],
      pullCommits: ['per_page', 'page'],
      pullReviews: ['per_page', 'page'],
      comments: ['per_page', 'page'],
    });
  });

  const roots = { api: API, web: 'https://github.com' };
  const GOOD: Record<string, string> = {
    code: 'a180b1a3d263',
    owner: 'acme',
    repo: 'api.v2',
    number: '7',
    installation_id: '77',
    comment_id: '901',
    check_run_id: '55',
  };
  const paramsOf = (name: GithubCall) =>
    [...GITHUB_CALLS[name].path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
  const CODE_PLACES = /\/files|\/contents|\/git\/|\/compare|\.diff|\.patch/;

  it('holds no address where code can be read', () => {
    for (const [name, call] of Object.entries(GITHUB_CALLS)) {
      expect(call.path, name).not.toMatch(CODE_PLACES);
      const params = Object.fromEntries(paramsOf(name as GithubCall).map((p) => [p, GOOD[p]!]));
      const url = githubUrl(roots, name as GithubCall, params);
      expect(url, name).not.toMatch(CODE_PLACES);
      // The address is the entry's own path under GitHub's API or website, and nothing more.
      const filled = call.path.replace(/\{(\w+)\}/g, (_, p: string) => GOOD[p]!);
      expect(url, name).toBe(`${'root' in call ? roots.web : roots.api}${filled}`);
    }
    // The module never names a diff or patch media type.
    const source = readFileSync(
      new URL('../../packages/platform/src/github-app.ts', import.meta.url),
      'utf8',
    );
    expect(source).not.toMatch(/vnd\.github[\w.+-]*(diff|patch)/);
    expect(GITHUB_ACCEPT).toBe('application/vnd.github+json');
  });

  it('lets no part of an address reach another path, a query or another host', () => {
    const names = [
      '',
      '.',
      '..',
      'a/b',
      'x/../y',
      '../files',
      'a%2Fb',
      '%2e%2e',
      'a?b',
      'a#b',
      'a b',
      'a\nb',
      'a\\b',
      '@evil.example',
      'a:b',
    ];
    const numbers = [...names, '7.diff', '7.patch', '7/files', '-1', '1e3', '7 ', 'seven'];
    let tried = 0;
    for (const name of Object.keys(GITHUB_CALLS) as GithubCall[]) {
      const good = Object.fromEntries(paramsOf(name).map((p) => [p, GOOD[p]!]));
      for (const param of paramsOf(name)) {
        const hostile = ['owner', 'repo', 'code'].includes(param) ? names : numbers;
        for (const value of hostile) {
          expect(
            () => githubUrl(roots, name, { ...good, [param]: value }),
            `${name} ${param}=${JSON.stringify(value)}`,
          ).toThrow(GithubError);
          tried++;
        }
        // A missing part is refused too.
        const { [param]: _, ...rest } = good;
        expect(() => githubUrl(roots, name, rest), `${name} without ${param}`).toThrow(GithubError);
      }
      // A part the entry does not have is refused, and so is a query it does not take.
      expect(() => githubUrl(roots, name, { ...good, path: 'files' }), name).toThrow(GithubError);
      expect(() => githubUrl(roots, name, good, { ref: 'main' }), name).toThrow(GithubError);
    }
    expect(tried).toBeGreaterThan(300);
    expect(() => githubUrl(roots, 'files' as GithubCall)).toThrow(GithubError);
    expect(() => githubUrl(roots, 'constructor' as GithubCall)).toThrow(GithubError);
    // A query's values are held to their shapes, and sent encoded.
    const pulls = { owner: 'acme', repo: 'api' };
    expect(
      githubUrl(roots, 'pulls', pulls, {
        head: 'acme:feat/a&b',
        state: 'open',
        sort: 'updated',
        direction: 'desc',
        per_page: 100,
        page: 2,
      }),
    ).toBe(
      `${API}/repos/acme/api/pulls?head=acme%3Afeat%2Fa%26b&state=open&sort=updated&direction=desc&per_page=100&page=2`,
    );
    for (const bad of [
      { state: 'merged' },
      { sort: 'stars' },
      { direction: 'up' },
      { per_page: 101 },
      { per_page: 0 },
      { page: '1&x=1' },
      { head: 'a b' },
      { head: '' },
    ])
      expect(() => githubUrl(roots, 'pulls', pulls, bad), JSON.stringify(bad)).toThrow(GithubError);
    expect(() => githubUrl(roots, 'pull', { ...pulls, number: 7 }, { page: 1 })).toThrow(
      GithubError,
    );
    // A company's own GitHub keeps its own two addresses.
    const own = { api: 'https://github.example.com/api/v3', web: 'https://github.example.com' };
    expect(githubUrl(own, 'pull', { ...pulls, number: 7 })).toBe(
      'https://github.example.com/api/v3/repos/acme/api/pulls/7',
    );
    expect(githubUrl(own, 'oauthToken')).toBe(
      'https://github.example.com/login/oauth/access_token',
    );
  });

  it('is the only place the server calls out from', () => {
    // A new outgoing call anywhere else must be a decision, so the count per file is held here.
    const src = new URL('../../packages/platform/src/', import.meta.url);
    const found: Record<string, number> = {};
    for (const file of readdirSync(src).filter((name) => name.endsWith('.ts'))) {
      const count = readFileSync(new URL(file, src), 'utf8').match(/\bfetch\(/g)?.length ?? 0;
      if (count) found[file] = count;
    }
    expect(found).toEqual({
      'github-app.ts': 1, // the one door to GitHub for the App
      'cloud-pages.ts': 3, // "Sign in with GitHub" (0.14): its own OAuth app, no App token
      'github-signin.ts': 1, // whether GitHub knows the keys an operator pasted (0.35.1)
      'main.ts': 1, // the operator's alert address
      'deploy.ts': 1, // this machine's own /health
      'links.ts': 1, // not a network call: a link's answer, by that name
      'link-routes.ts': 1, // the same
    });
  });
});

describe('the one door to GitHub', () => {
  it('signs each call as the list says, and asks for JSON only', async () => {
    const gh = standIn((sent) => {
      if (sent.url === `${API}/user`) return json({ id: 1, login: 'ann' });
      if (sent.url === 'https://github.com/login/oauth/access_token')
        return new Response('access_token=ghu_abc&scope=&token_type=bearer', {
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
        });
      return undefined;
    });
    const ctx = unit(gh);
    // An installation's call: the token is made on demand, then used as the bearer.
    const pull = await github<{ title: string }>(ctx, 'pull', {
      params: { owner: 'acme', repo: 'api', number: 7 },
      installation: 77,
    });
    expect(pull).toEqual({ status: 200, data: { number: 7, title: 'Faster parser' } });
    expect(gh.calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `POST ${API}/app/installations/77/access_tokens`,
      `GET ${API}/repos/acme/api/pulls/7`,
    ]);
    expect(bearer(gh.calls[1]!)).toBe(await installationToken(ctx, 77));
    // The person's own token is used for the call and goes nowhere else.
    await github(ctx, 'user', { userToken: 'ghu_person' });
    expect(gh.calls.at(-1)!.headers.authorization).toBe('Bearer ghu_person');
    await expect(github(ctx, 'user', { userToken: 'a\r\nx-evil: 1' })).rejects.toThrow(GithubError);
    await expect(github(ctx, 'user')).rejects.toThrow(GithubError);
    // The code swap carries the client's id and secret in its body, and reads a form answer.
    const swapped = await github<{ access_token: string }>(ctx, 'oauthToken', {
      body: { code: 'abc' },
    });
    expect(swapped.data.access_token).toBe('ghu_abc');
    const oauth = gh.calls.at(-1)!;
    expect(JSON.parse(oauth.body)).toEqual({
      code: 'abc',
      client_id: 'Iv1.env',
      client_secret: CLIENT,
    });
    expect(oauth.headers.authorization).toBeUndefined();
    for (const call of gh.calls) {
      expect(call.headers.accept, call.url).toBe('application/vnd.github+json');
      expect(call.redirect, call.url).toBe('manual');
      expect(JSON.stringify(call.headers)).not.toMatch(/diff|patch/);
    }
  });

  it('gives up after ten seconds', async () => {
    vi.useFakeTimers();
    const hang = ((_: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) =>
        init!.signal!.addEventListener('abort', () =>
          reject(new Error(`aborted ${String(init!.headers)}`)),
        ),
      )) as typeof fetch;
    const ctx = unit({ fetch: hang });
    let settled: unknown = null;
    void github(ctx, 'app').catch((error: unknown) => (settled = error));
    await vi.advanceTimersByTimeAsync(9_900);
    expect(settled).toBeNull();
    await vi.advanceTimersByTimeAsync(200);
    expect(settled).toBeInstanceOf(GithubError);
    expect((settled as GithubError).message).toBe('GitHub took more than ten seconds to answer.');
  });

  it('stops reading an answer that is too large', async () => {
    let cancelled = false;
    const endless = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull: (controller) => controller.enqueue(new Uint8Array(256 * 1024).fill(32)),
          cancel: () => void (cancelled = true),
        }),
      );
    const ctx = unit(standIn((sent) => (sent.url.endsWith('/app') ? endless() : undefined)));
    await expect(github(ctx, 'app')).rejects.toThrow('too large');
    expect(cancelled).toBe(true);
    // An answer that says up front it is too large is not read at all.
    const declared = unit(
      standIn(() => new Response('{}', { headers: { 'content-length': '99999999' } })),
    );
    await expect(github(declared, 'app')).rejects.toThrow('too large');
  });

  it('never follows a redirect to another host, or to where code is', async () => {
    const to = (location: string, status = 301) =>
      standIn((sent) =>
        sent.url.includes('/repos/acme/api/') || sent.url.endsWith('/app')
          ? new Response(null, { status, headers: { location } })
          : sent.url.includes('/repositories/99/')
            ? json({ moved: true })
            : undefined,
      );
    const pull = { params: { owner: 'acme', repo: 'api', number: 7 }, installation: 77 };
    // A renamed repository: the same host, followed, still signed.
    const moved = to(`${API}/repositories/99/pulls/7`);
    expect((await github(unit(moved), 'pull', pull)).data).toEqual({ moved: true });
    expect(moved.calls.map((c) => c.url)).toEqual([
      `${API}/app/installations/77/access_tokens`,
      `${API}/repos/acme/api/pulls/7`,
      `${API}/repositories/99/pulls/7`,
    ]);
    expect(moved.calls[2]!.headers.authorization).toBe(moved.calls[1]!.headers.authorization);
    for (const location of [
      'https://evil.example/repositories/99/pulls/7',
      'http://api.github.com/repositories/99/pulls/7',
      '//evil.example/x',
      `${API}/repositories/99/pulls/7/files`,
      `${API}/repositories/99/contents/src/a.ts`,
      `${API}/repositories/99/compare/a...b`,
      `${API}/repositories/99/git/blobs/abc`,
      `${API}/repositories/99/pulls/7.diff`,
      // Not the same call: another pull request, another kind of answer, the website's pages.
      `${API}/repositories/99/pulls/8`,
      `${API}/repositories/99/issues/7/comments`,
      `${API}/repositories/99/raw/main/pulls/7`,
      `${API}/repositories/99/x/pulls/7`,
      `${API}/repos/acme/../pulls/7`,
      `${API}/acme/api/raw/main/src/a.ts`,
      `${API}/pulls/7`,
      'https://user:pass@api.github.com/repositories/99/pulls/7',
      '',
    ]) {
      const gh = to(location);
      await expect(github(unit(gh), 'pull', pull), location).rejects.toThrow('did not follow');
      // The token call, then the one call that was redirected: nothing went anywhere else.
      expect(gh.calls.length, location).toBe(2);
    }
    // A repository under a new name is followed too, with its query.
    const renamed = standIn((sent) =>
      sent.url.includes('/repos/acme/api/')
        ? new Response(null, {
            status: 301,
            headers: { location: '/repos/acme-corp/api.v2/pulls?state=open' },
          })
        : sent.url.includes('/repos/acme-corp/')
          ? json([{ number: 7 }])
          : undefined,
    );
    const list = { ...pull, params: { owner: 'acme', repo: 'api' }, query: { state: 'open' } };
    expect((await github(unit(renamed), 'pulls', list)).data).toEqual([{ number: 7 }]);
    expect(renamed.calls.at(-1)!.url).toBe(`${API}/repos/acme-corp/api.v2/pulls?state=open`);
    // A company's own GitHub serves its API and its website from one host: only the API is followed.
    const own = {
      MYPI_GITHUB_API: 'https://github.example.com/api/v3',
      MYPI_GITHUB_WEB: 'https://github.example.com',
    };
    for (const [location, followed] of [
      ['https://github.example.com/api/v3/repositories/99/pulls/7', true],
      ['https://github.example.com/repositories/99/pulls/7', false],
      ['https://github.example.com/acme/api/pulls/7', false],
      ['https://github.example.com/api/v3/../../acme/api/raw/main/repositories/99/pulls/7', false],
    ] as const) {
      const gh = standIn((sent) =>
        sent.url.endsWith('/access_tokens')
          ? json(
              { token: `${TOKEN}-own`, expires_at: new Date(Date.now() + 3e6).toISOString() },
              201,
            )
          : sent.url.includes('/repos/acme/api/')
            ? new Response(null, { status: 301, headers: { location } })
            : json({ moved: true }),
      );
      const call = github(unit(gh, envFor(keyFile(), own)), 'pull', pull);
      if (followed) expect((await call).data, location).toEqual({ moved: true });
      else await expect(call, location).rejects.toThrow('did not follow');
      expect(gh.calls.length, location).toBe(followed ? 3 : 2);
    }
    // A POST is never turned into a GET; a 307 keeps the method and the body.
    const comment = { ...pull, body: { body: 'card' } };
    const turned = to(`${API}/repositories/99/issues/7/comments`, 302);
    await expect(github(unit(turned), 'comment', comment)).rejects.toThrow('did not follow');
    const keeps = to(`${API}/repositories/99/issues/7/comments`, 307);
    await github(unit(keeps), 'comment', comment);
    expect(keeps.calls.at(-1)).toMatchObject({ method: 'POST', body: '{"body":"card"}' });
    // A DELETE sends no body, and is followed only on a 307 or a 308, as a DELETE.
    const drop = { params: { owner: 'acme', repo: 'api', comment_id: 901 }, installation: 77 };
    const moved301 = to(`${API}/repositories/99/issues/comments/901`, 301);
    await expect(github(unit(moved301), 'deleteComment', drop)).rejects.toThrow('did not follow');
    const moved307 = to(`${API}/repositories/99/issues/comments/901`, 307);
    await github(unit(moved307), 'deleteComment', drop);
    expect(moved307.calls.slice(1).map((c) => [c.method, c.body])).toEqual([
      ['DELETE', ''],
      ['DELETE', ''],
    ]);
    expect(moved307.calls.at(-1)!.headers['content-type']).toBeUndefined();
    // GitHub answers a delete with 204 and no body.
    const gone = standIn((sent) =>
      sent.method === 'DELETE' ? new Response(null, { status: 204 }) : undefined,
    );
    expect(await github(unit(gone), 'deleteComment', drop)).toEqual({ status: 204, data: null });
    // Only a repository's calls are followed at all, and never in circles.
    await expect(github(unit(to(`${API}/app2`)), 'app')).rejects.toThrow('did not follow');
    const circle = standIn((sent) =>
      sent.url.includes('/access_tokens')
        ? undefined
        : new Response(null, { status: 301, headers: { location: sent.url } }),
    );
    await expect(github(unit(circle), 'pull', pull)).rejects.toThrow('did not follow');
    expect(circle.calls.length).toBe(4);
  });

  it('turns GitHub’s errors into plain words, without the token, the headers or the body', async () => {
    const said = (status: number) =>
      standIn((sent) =>
        sent.url.includes('/access_tokens')
          ? undefined
          : json({ message: `LEAKED-BODY ${sent.headers.authorization}` }, status, {
              'x-leaked': 'LEAKED-HEADER',
            }),
      );
    for (const status of [400, 401, 403, 404, 422, 429, 500, 503]) {
      const gh = said(status);
      const ctx = unit(gh);
      const error = (await github(ctx, 'pull', {
        params: { owner: 'acme', repo: 'api', number: 7 },
        installation: 77,
      }).catch((e: unknown) => e)) as GithubError;
      expect(error).toBeInstanceOf(GithubError);
      expect(error.status).toBe(status);
      expect(error.call).toBe('pull');
      const all = `${error.message}\n${error.stack}\n${inspect(error)}\n${JSON.stringify(error)}`;
      expect(all).not.toMatch(/LEAKED|Bearer|ghs_/);
      expect(all).not.toContain(await installationToken(ctx, 77));
      expect(all).toContain(String(status));
    }
    // A failure of the network says only that; its own words (they can hold the address) are dropped.
    const down = unit({
      fetch: (() =>
        Promise.reject(
          new TypeError(`fetch failed ${API}/app-manifests/CODE/conversions`),
        )) as typeof fetch,
    });
    const error = (await github(down, 'manifest', { params: { code: 'CODE' } }).catch(
      (e: unknown) => e,
    )) as GithubError;
    expect(error.message).toBe('GitHub could not be reached.');
    expect(`${error.stack}${inspect(error)}`).not.toContain('CODE');
    expect(error.cause).toBeUndefined();
    // An answer that is not JSON is not passed on either.
    const html = unit(standIn(() => new Response('<html>LEAKED</html>')));
    await expect(github(html, 'app')).rejects.toThrow('GitHub’s answer could not be read.');
  });

  it('holds its secrets in a wrapper that never prints', () => {
    const secret = new Secret(HOOK);
    expect(secret.reveal()).toBe(HOOK);
    const { githubApp } = unit(standIn());
    for (const shown of [
      JSON.stringify({ secret, githubApp }),
      `${secret}`,
      String(secret),
      inspect(secret),
      inspect(githubApp, { depth: 6, showHidden: true }),
    ])
      for (const value of SECRETS) expect(shown).not.toContain(value);
    expect(JSON.stringify(githubApp)).toContain('[secret]');
  });
});

describe('the App’s settings', () => {
  it('come from the environment, which wins over the files', () => {
    const data = join(dir.path, 'server');
    mkdirSync(data);
    saveGithubApp(data, NEW_APP, { api: API, web: 'https://github.com' });
    const files = loadGithubApp(data, {});
    expect(files.app).toMatchObject({ id: '4242', slug: 'mypi-acme', source: 'files' });
    expect(files.setup).toMatchObject({ source: 'files', problem: null });
    const env = loadGithubApp(
      data,
      envFor(keyFile(), {
        MYPI_GITHUB_APP_ID: '777',
        MYPI_GITHUB_API: 'https://github.example.com/api/v3/',
        MYPI_GITHUB_WEB: 'https://github.example.com',
      }),
    );
    expect(env.app).toMatchObject({
      id: '777',
      slug: 'mypi-env',
      // The environment has no name: the slug stands in until GitHub is asked.
      name: 'mypi-env',
      clientId: 'Iv1.env',
      source: 'env',
      public: null,
      api: 'https://github.example.com/api/v3',
      web: 'https://github.example.com',
    });
    expect(env.app!.webhookSecret.reveal()).toBe(HOOK);
    expect(env.app!.clientSecret.reveal()).toBe(CLIENT);
    expect(readJwt(appJwt(env.app!)).ok).toBe(true);
    // The addresses are GitHub's own unless the environment names a company's.
    expect(files.app).toMatchObject({ api: API, web: 'https://github.com', public: false });
  });

  it('refuse a key file, or a settings file, that others can read', () => {
    for (const bits of [0o644, 0o640, 0o604, 0o660]) {
      const file = keyFile(bits);
      const { app: loaded, setup } = loadGithubApp(null, envFor(file));
      expect(loaded, bits.toString(8)).toBeNull();
      expect(setup.problem).toBe(
        `Other users of this machine can read the GitHub App’s key file, ${file}. Run \`chmod 600 ${file}\`, then restart the server.`,
      );
    }
    const data = join(dir.path, 'server');
    mkdirSync(data);
    saveGithubApp(data, NEW_APP, { api: API, web: 'https://github.com' });
    const folder = join(data, 'github-app');
    chmodSync(join(folder, 'private-key.pem'), 0o644);
    expect(loadGithubApp(data).setup.problem).toContain('chmod 600');
    expect(loadGithubApp(data).app).toBeNull();
    chmodSync(join(folder, 'private-key.pem'), 0o600);
    expect(loadGithubApp(data).app).not.toBeNull();
    chmodSync(join(folder, 'app.json'), 0o640);
    expect(loadGithubApp(data).setup.problem).toContain('settings file');
    expect(loadGithubApp(data).app).toBeNull();
  });

  it('say what is wrong in plain words, never with a secret', () => {
    const file = keyFile();
    const notKey = join(dir.path, 'not-a-key.pem');
    writeFileSync(notKey, `-----BEGIN NOTHING-----\n${HOOK}\n`, { mode: 0o600 });
    const cases: [GithubEnv, RegExp][] = [
      [envFor(file, { MYPI_GITHUB_APP_SLUG: '' }), /MYPI_GITHUB_APP_SLUG is missing/],
      [
        envFor(file, { MYPI_GITHUB_APP_WEBHOOK_SECRET: ' ', MYPI_GITHUB_APP_CLIENT_SECRET: '' }),
        /MYPI_GITHUB_APP_WEBHOOK_SECRET, MYPI_GITHUB_APP_CLIENT_SECRET are missing/,
      ],
      [envFor(file, { MYPI_GITHUB_APP_ID: 'mypi' }), /must be the App’s number/],
      [envFor(file, { MYPI_GITHUB_APP_SLUG: '../x' }), /short name/],
      [envFor(join(dir.path, 'missing.pem')), /cannot read the GitHub App’s key file/],
      [envFor(dir.path), /cannot read the GitHub App’s key file/],
      [envFor(notKey), /does not hold an RSA private key/],
      [envFor(file, { MYPI_GITHUB_API: 'http://github.example.com' }), /MYPI_GITHUB_API must be/],
      [envFor(file, { MYPI_GITHUB_WEB: 'https://u:p@github.example.com' }), /MYPI_GITHUB_WEB/],
      [envFor(file, { MYPI_GITHUB_WEB: 'https://github.example.com/?x=1' }), /MYPI_GITHUB_WEB/],
      [{ MYPI_GITHUB_WEB: 'not an address' }, /MYPI_GITHUB_WEB must be a plain https address/],
    ];
    for (const [env, why] of cases) {
      const { app: loaded, setup } = loadGithubApp(null, env);
      expect(loaded, String(why)).toBeNull();
      expect(setup.problem).toMatch(why);
      for (const secret of SECRETS) expect(setup.problem).not.toContain(secret);
    }
    // A damaged settings file is named, and its content is not quoted.
    const data = join(dir.path, 'server');
    mkdirSync(join(data, 'github-app'), { recursive: true });
    writeFileSync(join(data, 'github-app', 'app.json'), `{"clientSecret": "${CLIENT}`, {
      mode: 0o600,
    });
    const broken = loadGithubApp(data);
    expect(broken.app).toBeNull();
    expect(broken.setup).toMatchObject({ source: 'files' });
    expect(broken.setup.problem).toMatch(/is damaged/);
    expect(broken.setup.problem).not.toContain(CLIENT);
  });

  it('never stop the server from starting: the App is off, and the operator sees why', async () => {
    const gh = standIn();
    const file = keyFile(0o644);
    const server = await cloudServer(dir.path, { fetch: gh.fetch, githubEnv: envFor(file) });
    try {
      expect((await fetch(`${server.base}/health`)).status).toBe(200);
      expect(server.ctx.githubApp).toBeNull();
      const ann = await signUp(server, 'Ann');
      server.ctx.db.prepare('UPDATE users SET operator = 1 WHERE id = ?').run(ann.id);
      const status = await app<Record<string, unknown>>(
        server.base,
        ann.cookie,
        'GET',
        'admin/github',
      );
      expect(status.body).toMatchObject({ set: false, source: 'env', name: null });
      expect(status.body.problem).toContain('chmod 600');
      // No second App beside settings that are there, even broken ones.
      const made = await app(server.base, ann.cookie, 'POST', 'admin/github/manifest', {});
      expect(made.status).toBe(409);
      expect(made.text).toContain('Fix it first');
      expect(gh.calls).toEqual([]);
      expect(existsSync(join(dir.path, 'server', 'github-app'))).toBe(false);
    } finally {
      await server.close();
    }
  });

  it('from the environment show on the operator page, with the name GitHub gives', async () => {
    const gh = standIn();
    const server = await cloudServer(dir.path, { fetch: gh.fetch, githubEnv: envFor(keyFile()) });
    try {
      const ann = await signUp(server, 'Ann');
      server.ctx.db.prepare('UPDATE users SET operator = 1 WHERE id = ?').run(ann.id);
      const status = await app(server.base, ann.cookie, 'GET', 'admin/github');
      expect(status.body).toEqual({
        set: true,
        name: 'MyPi Acme',
        slug: 'mypi-acme',
        source: 'env',
        public: null,
        problem: null,
        warning: null,
        install: 'https://github.com/apps/mypi-acme/installations/new',
        settings: 'https://github.com/organizations/acme/settings/apps/mypi-acme',
        host: 'github.com',
        // What GitHub told the server so far (github-events.test.ts): nothing yet.
        events: { last: null, failed: null, failedEvent: null },
        starts: { done: 0, reading: 0, failed: 0, reason: null },
      });
      for (const secret of SECRETS) expect(status.text).not.toContain(secret);
      // GitHub is asked who the App is once, not on every look.
      await app(server.base, ann.cookie, 'GET', 'admin/github');
      expect(gh.calls.map((c) => c.url)).toEqual([`${API}/app`]);
      const again = await app(server.base, ann.cookie, 'POST', 'admin/github/manifest', {});
      expect(again.status).toBe(409);
      expect(again.text).toContain('already set');
    } finally {
      await server.close();
    }
  });

  it('with a key GitHub does not accept still show, with a warning', async () => {
    const other = join(dir.path, 'other.pem');
    const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    writeFileSync(other, key.export({ type: 'pkcs1', format: 'pem' }), { mode: 0o600 });
    const server = await cloudServer(dir.path, {
      fetch: standIn().fetch,
      githubEnv: envFor(other),
    });
    try {
      const ann = await signUp(server, 'Ann');
      server.ctx.db.prepare('UPDATE users SET operator = 1 WHERE id = ?').run(ann.id);
      const status = await app<{ warning: string }>(server.base, ann.cookie, 'GET', 'admin/github');
      expect(status.body).toMatchObject({ set: true, name: 'mypi-env', slug: 'mypi-env' });
      expect(status.body.warning).toBe('GitHub did not accept the App’s key or the token (401).');
    } finally {
      await server.close();
    }
  });
});

/** Everything a test server sent back, to search for secrets afterwards. */
function recorder(base: string) {
  const seen: string[] = [];
  const ask = async (
    method: string,
    path: string,
    options: { cookie?: string; body?: unknown } = {},
  ) => {
    const res = await fetch(`${base}${path}`, {
      method,
      redirect: 'manual',
      headers: {
        ...(options.cookie ? { cookie: options.cookie } : {}),
        ...(method === 'GET'
          ? {}
          : { origin: base, 'x-mypi-csrf': '1', 'content-type': 'application/json' }),
      },
      ...(method === 'GET' ? {} : { body: JSON.stringify(options.body ?? {}) }),
    });
    const text = await res.text();
    seen.push(`${res.status} ${JSON.stringify([...res.headers])}\n${text}`);
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      /* a page */
    }
    return { status: res.status, text, body, headers: res.headers };
  };
  return { seen, ask };
}
const flowOf = (headers: Headers) =>
  headers
    .getSetCookie()
    .find((c) => c.startsWith('mypi_flow='))
    ?.split(';')[0] ?? '';
const dataFiles = (data: string) => {
  const folder = join(data, 'github-app');
  return existsSync(folder) ? readdirSync(folder).sort() : null;
};

describe('creating the App with one button', () => {
  let server: Cloud;
  let ann: Person;
  let bob: Person;
  let gh: ReturnType<typeof standIn>;
  let web: ReturnType<typeof recorder>;
  let data: string;
  let logs: string[];
  beforeEach(async () => {
    gh = standIn();
    // A stand-in for the built dashboard, so the way back to the Operator page shows.
    const assets = join(dir.path, 'assets');
    mkdirSync(assets);
    writeFileSync(join(assets, 'index.html'), '<!doctype html><title>app</title>');
    logs = [];
    for (const stream of [process.stdout, process.stderr])
      vi.spyOn(stream, 'write').mockImplementation((text) => {
        logs.push(String(text));
        return true;
      });
    server = await cloudServer(dir.path, {
      fetch: gh.fetch,
      assets,
      // "Sign in with GitHub" is on too: its flows must not mix with this one.
      github: { id: 'client-id', secret: 'shh' },
    });
    data = join(dir.path, 'server');
    ann = await signUp(server, 'Ann');
    bob = await signUp(server, 'Bob');
    server.ctx.db.prepare('UPDATE users SET operator = 1 WHERE id = ?').run(ann.id);
    web = recorder(server.base);
  });
  afterEach(async () => {
    await server.close().catch(() => {});
  });
  /** Press the button as the operator: the address to post to, the manifest and the flow's cookie. */
  async function start(who = ann) {
    const made = await web.ask('POST', '/app/api/admin/github/manifest', { cookie: who.cookie });
    const action = new URL(String(made.body.action));
    return { made, action, state: action.searchParams.get('state')!, flow: flowOf(made.headers) };
  }
  const comeBack = (state: string, cookies: string[], code = 'good-code') =>
    web.ask('GET', `/github/app/created?code=${code}&state=${encodeURIComponent(state)}`, {
      cookie: cookies.join('; '),
    });

  it('is invisible to anyone who is not the operator', async () => {
    for (const who of [bob.cookie, '']) {
      const options = who ? { cookie: who } : {};
      const status = await web.ask('GET', '/app/api/admin/github', options);
      const made = await web.ask('POST', '/app/api/admin/github/manifest', options);
      expect([status.status, made.status]).toEqual(who ? [404, 404] : [401, 401]);
      const back = await web.ask('GET', '/github/app/created?code=good-code&state=x', options);
      expect(back.status).toBe(404);
    }
    // Bob cannot finish a flow the operator started, even with its state and cookie.
    const { state, flow } = await start();
    expect((await comeBack(state, [bob.cookie, flow])).status).toBe(404);
    expect(gh.calls).toEqual([]);
    expect(dataFiles(data)).toBeNull();
    expect(server.ctx.githubApp).toBeNull();
  });

  it('hands the operator the manifest, and GitHub’s answer goes straight into the server’s files', async () => {
    const before = await web.ask('GET', '/app/api/admin/github', { cookie: ann.cookie });
    expect(before.body).toEqual({
      set: false,
      name: null,
      slug: null,
      source: null,
      public: null,
      problem: null,
      warning: null,
      settings: null,
      install: null,
      host: 'github.com',
      events: null,
      starts: null,
    });
    const { made, action, state, flow } = await start();
    expect(made.status).toBe(200);
    expect(`${action.origin}${action.pathname}`).toBe('https://github.com/settings/apps/new');
    expect(state).toMatch(/^[\w-]{24}$/);
    expect(flow).toBe(`mypi_flow=${state}`);
    expect(made.headers.getSetCookie().join()).toMatch(
      /HttpOnly; SameSite=Lax; Path=\/; Max-Age=600/,
    );
    // The manifest: what the App may do, and no more.
    expect(made.body.manifest).toEqual({
      name: 'MyPi',
      url: server.base,
      hook_attributes: { url: `${server.base}/github/webhook` },
      redirect_url: `${server.base}/github/app/created`,
      callback_urls: [`${server.base}/github/connected`],
      request_oauth_on_install: true,
      public: false,
      default_permissions: { pull_requests: 'write', checks: 'write', metadata: 'read' },
      // `repository` says when a repository is made public (Metadata, read, is enough for it).
      default_events: ['pull_request', 'pull_request_review', 'repository'],
    });
    expect(made.body.manifest).toEqual(appManifest(server.base));

    // A wrong state, or the right one from a browser without the flow's cookie, does nothing.
    for (const [tried, cookies] of [
      ['wrong', [ann.cookie, flow]],
      [state, [ann.cookie]],
      [state, [ann.cookie, 'mypi_flow=other']],
      ['', [ann.cookie, flow]],
    ] as const) {
      const refused = await comeBack(tried, [...cookies]);
      expect(refused.status).toBe(400);
      expect(refused.text).toContain('Start again from the Operator page.');
    }
    expect(gh.calls).toEqual([]);
    expect(dataFiles(data)).toBeNull();

    // The real way back: the code is swapped, the files are written, the App is in use at once.
    const back = await comeBack(state, [ann.cookie, flow]);
    expect(back.status).toBe(303);
    expect(back.headers.get('location')).toBe('/app#/operator');
    expect(back.headers.getSetCookie().join()).toContain('mypi_flow=; HttpOnly; Path=/; Max-Age=0');
    expect(gh.calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `POST ${API}/app-manifests/good-code/conversions`,
    ]);
    // The swap carries no credentials: the code is the proof.
    expect(gh.calls[0]!.headers.authorization).toBeUndefined();
    expect(dataFiles(data)).toEqual(['app.json', 'private-key.pem']);
    const folder = join(data, 'github-app');
    expect(mode(folder)).toBe(0o700);
    expect(mode(join(folder, 'app.json'))).toBe(0o600);
    expect(mode(join(folder, 'private-key.pem'))).toBe(0o600);
    expect(readFileSync(join(folder, 'private-key.pem'), 'utf8')).toBe(PEM);
    expect(server.ctx.githubApp).toMatchObject({
      id: '4242',
      slug: 'mypi-acme',
      name: 'MyPi Acme',
      source: 'files',
      public: false,
      owner: { login: 'acme', org: true },
    });
    expect(server.ctx.githubSetup).toMatchObject({ source: 'files', problem: null });
    // The audit row names the App and nothing else.
    const rows = server.ctx.db
      .prepare("SELECT actor, project, target, detail FROM audit WHERE action LIKE 'github.%'")
      .all();
    expect(rows).toEqual([
      { actor: ann.id, project: null, target: null, detail: '{"id":"4242","slug":"mypi-acme"}' },
    ]);

    // The same answer again does nothing: the state was single use.
    const replay = await comeBack(state, [ann.cookie, flow]);
    expect(replay.status).toBe(400);
    // A second App is refused, at the button and at the way back.
    const second = await web.ask('POST', '/app/api/admin/github/manifest', { cookie: ann.cookie });
    expect(second.status).toBe(409);
    expect(second.text).toContain('A GitHub App is already set on this server.');
    expect(gh.calls.length).toBe(1);

    // The operator page now shows it, and GitHub confirmed the key by answering as the App.
    const after = await web.ask('GET', '/app/api/admin/github', { cookie: ann.cookie });
    expect(after.body).toEqual({
      set: true,
      name: 'MyPi Acme',
      slug: 'mypi-acme',
      source: 'files',
      public: false,
      problem: null,
      warning: null,
      install: 'https://github.com/apps/mypi-acme/installations/new',
      settings: 'https://github.com/organizations/acme/settings/apps/mypi-acme',
      host: 'github.com',
      events: { last: null, failed: null, failedEvent: null },
      starts: { done: 0, reading: 0, failed: 0, reason: null },
    });
    expect(readJwt(bearer(gh.calls.at(-1)!)).claims.iss).toBe('4242');
    // A token for an installation is made and used, and is kept in memory only.
    const token = await installationToken(server.ctx, 77);
    expect(token).toContain(TOKEN);
    await web.ask('GET', '/app/api/me', { cookie: ann.cookie });
    await web.ask('GET', '/app/api/admin/overview', { cookie: ann.cookie });
    await web.ask('GET', '/app', { cookie: ann.cookie });
    await web.ask('GET', '/health');
    await web.ask('GET', '/v1/info');
    await server.backup();

    // No secret in any response, any table, any file of the data folder (the database, its
    // journal, the daily copy), or anything the server printed.
    const tables = (
      server.ctx.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
        name: string;
      }[]
    ).map((t) => t.name);
    expect(tables).toContain('audit');
    const rowsOf = (table: string) =>
      JSON.stringify(server.ctx.db.prepare(`SELECT * FROM "${table}"`).all());
    const places: Record<string, string> = {
      responses: web.seen.join('\n'),
      logs: logs.join(''),
      files: everythingIn(data),
      ...Object.fromEntries(tables.map((table) => [`table ${table}`, rowsOf(table)])),
    };
    expect(places.files).toContain('backups');
    expect(web.seen.length).toBeGreaterThan(12);
    for (const [place, content] of Object.entries(places))
      for (const secret of [...SECRETS, token, HOOK, CLIENT, bearer(gh.calls.at(-1)!)])
        expect(content.includes(secret), `${place} holds a secret`).toBe(false);
    // They are where they belong: the two files, and nowhere else.
    expect(readFileSync(join(folder, 'app.json'), 'utf8')).toContain(HOOK);
  });

  it('binds the way back to the operator who pressed the button', async () => {
    const chen = await signUp(server, 'Chen');
    server.ctx.db.prepare('UPDATE users SET operator = 1 WHERE id = ?').run(chen.id);
    const { state, flow } = await start();
    // Another operator's browser with Ann's state and cookie: refused, and the state is spent.
    expect((await comeBack(state, [chen.cookie, flow])).status).toBe(400);
    expect((await comeBack(state, [ann.cookie, flow])).status).toBe(400);
    expect(gh.calls).toEqual([]);
    // A sign-in flow's state is not a state for creating the App, and the other way round.
    const mine = await start();
    const asSignIn = await fetch(
      `${server.base}/auth/github/callback?code=good-code&state=${mine.state}`,
      { redirect: 'manual', headers: { cookie: mine.flow } },
    );
    expect(asSignIn.status).toBe(400);
    expect(asSignIn.headers.getSetCookie().join()).not.toContain('mypi_s=');
    const signIn = await pressGitHub(server.base);
    expect(signIn.state).toBeTruthy();
    expect((await comeBack(signIn.state, [ann.cookie, signIn.flow])).status).toBe(400);
    expect(gh.calls).toEqual([]);
    expect(dataFiles(data)).toBeNull();
    expect(server.ctx.githubApp).toBeNull();
  });

  it('writes nothing when GitHub does not hand over a complete App', async () => {
    const partial = (drop: string) =>
      standIn((sent) => {
        if (!sent.url.includes('/app-manifests/')) return undefined;
        const full: Record<string, unknown> = {
          id: 4242,
          slug: 'mypi-acme',
          name: 'MyPi Acme',
          client_id: 'Iv1.abc123',
          client_secret: CLIENT,
          webhook_secret: HOOK,
          pem: PEM,
        };
        // Half a key is no key.
        if (drop === 'pem') full.pem = PEM.slice(0, PEM.length / 2);
        else if (drop === 'slug') full.slug = '../../etc';
        else delete full[drop];
        return json(full, 201);
      });
    const tries: [string, typeof fetch, number, string][] = [
      ['bad-code', gh.fetch, 502, 'GitHub did not find it'],
      ['a/b', gh.fetch, 400, 'GitHub sent no code'],
      ['', gh.fetch, 400, 'GitHub sent no code'],
      ['good-code', partial('pem').fetch, 502, 'did not hold a complete App'],
      ['good-code', partial('slug').fetch, 502, 'did not hold a complete App'],
      ['good-code', partial('webhook_secret').fetch, 502, 'did not hold a complete App'],
      ['good-code', partial('client_secret').fetch, 502, 'did not hold a complete App'],
      ['good-code', partial('id').fetch, 502, 'did not hold a complete App'],
      [
        'good-code',
        (() => Promise.reject(new Error(`socket ${CLIENT}`))) as typeof fetch,
        502,
        'GitHub could not be reached. Nothing was saved.',
      ],
    ];
    for (const [code, stub, status, words] of tries) {
      server.ctx.fetch = stub;
      server.ctx.hits.clear();
      const { state, flow } = await start();
      const back = await comeBack(state, [ann.cookie, flow], encodeURIComponent(code));
      expect(back.status, `${code} ${words}`).toBe(status);
      expect(back.text).toContain(words);
      expect(back.text).toContain('href="/app#/operator"');
      expect(dataFiles(data)).toBeNull();
      expect(server.ctx.githubApp).toBeNull();
      // The state is spent either way.
      expect((await comeBack(state, [ann.cookie, flow])).status).toBe(400);
    }
    expect(
      server.ctx.db.prepare("SELECT COUNT(*) AS n FROM audit WHERE action LIKE 'github.%'").get(),
    ).toEqual({ n: 0 });
    for (const secret of SECRETS) {
      expect(web.seen.join('\n')).not.toContain(secret);
      expect(logs.join('')).not.toContain(secret);
    }
    // When the files cannot be written, nothing is left half done.
    server.ctx.fetch = gh.fetch;
    server.ctx.hits.clear();
    server.ctx.githubSetup.dir = join(dir.path, 'assets', 'index.html');
    const { state, flow } = await start();
    const back = await comeBack(state, [ann.cookie, flow]);
    expect(back.status).toBe(500);
    // GitHub made the App before it sent the operator back, so it is still there. The page
    // names it, says to delete it on GitHub, and links to where that is done.
    expect(back.text).toContain(
      'GitHub made the App MyPi Acme, but its key could not be kept here. Delete that App on GitHub, then start again.',
    );
    expect(back.text).toContain(
      `href="${WEB}/organizations/acme/settings/apps/mypi-acme" rel="noreferrer">Open that App on GitHub</a>`,
    );
    expect(back.text).toContain('href="/app#/operator"');
    expect(server.ctx.githubApp).toBeNull();
    expect(dataFiles(data)).toBeNull();
    for (const secret of SECRETS) expect(back.text).not.toContain(secret);
  });

  it('says to delete on GitHub an App this server did not keep, with the link when GitHub named it', async () => {
    const DELETE_IT = 'If GitHub shows a new App, delete it there, then start again.';
    // GitHub did not hand the App over: its name is not known, so there is no link.
    for (const stub of [
      standIn((sent) =>
        sent.url.includes('/app-manifests/')
          ? json({ id: 4242, slug: 'mypi-acme' }, 201)
          : undefined,
      ).fetch,
      (() => Promise.reject(new Error('socket'))) as typeof fetch,
    ]) {
      server.ctx.fetch = stub;
      server.ctx.hits.clear();
      const { state, flow } = await start();
      const back = await comeBack(state, [ann.cookie, flow]);
      expect(back.status).toBe(502);
      expect(back.text).toContain(`Nothing was saved. ${DELETE_IT}`);
      expect(back.text).not.toContain('Open that App on GitHub');
      expect(back.text).not.toContain(`${WEB}/`);
    }
    // An App on a person's own account has its settings under that person's settings.
    server.ctx.fetch = standIn((sent) =>
      sent.url.includes('/app-manifests/')
        ? json(
            {
              id: 4243,
              slug: 'mypi-own',
              name: 'MyPi <Own>',
              owner: { login: 'ann-dev', type: 'User' },
              client_id: 'Iv1.own',
              client_secret: CLIENT,
              webhook_secret: HOOK,
              pem: PEM,
            },
            201,
          )
        : undefined,
    ).fetch;
    server.ctx.hits.clear();
    const kept = server.ctx.githubSetup.dir;
    server.ctx.githubSetup.dir = join(dir.path, 'assets', 'index.html');
    const own = await start();
    const failed = await comeBack(own.state, [ann.cookie, own.flow]);
    expect(failed.status).toBe(500);
    expect(failed.text).toContain(
      'GitHub made the App MyPi &lt;Own&gt;, but its key could not be kept here.',
    );
    expect(failed.text).toContain(`href="${WEB}/settings/apps/mypi-own" rel="noreferrer"`);
    server.ctx.githubSetup.dir = kept;

    // Two tries at once. The second comes back after the first set its App: GitHub made a
    // second App, which this server does not use. The page says to delete that one, with its link.
    server.ctx.hits.clear();
    const one = await start();
    const two = await start();
    let release: (() => void) | null = null;
    const held = new Promise<void>((done) => (release = done));
    const gh = standIn();
    let calls = 0;
    server.ctx.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const mine = ++calls;
      // The first conversion waits until the second has finished and set its App.
      if (mine === 1 && String(input).includes('/app-manifests/')) await held;
      return gh.fetch(input, init);
    }) as typeof fetch;
    const slow = comeBack(one.state, [ann.cookie, one.flow]);
    await new Promise((done) => setTimeout(done, 20));
    expect((await comeBack(two.state, [ann.cookie, two.flow])).status).toBe(303);
    expect(server.ctx.githubApp?.slug).toBe('mypi-acme');
    release!();
    const late = await slow;
    expect(late.status).toBe(409);
    expect(late.text).toContain(
      'A GitHub App is already set on this server. GitHub made one more just now, MyPi Acme. Delete that one on GitHub.',
    );
    expect(late.text).toContain(
      `href="${WEB}/organizations/acme/settings/apps/mypi-acme" rel="noreferrer">Open that App on GitHub</a>`,
    );
    // The App that was set stays set, with its files.
    expect(dataFiles(data)).toEqual(['app.json', 'private-key.pem']);
    for (const secret of SECRETS) expect(web.seen.join('\n')).not.toContain(secret);
  });

  it('lets only an operator’s page post a form to GitHub, and only until the App is set', async () => {
    const policy = async (cookie: string) =>
      (await web.ask('GET', '/app', { cookie })).headers.get('content-security-policy') ?? '';
    const strict = /form-action 'self'$/;
    expect(await policy(bob.cookie)).toMatch(strict);
    expect(await policy(ann.cookie)).toMatch(
      /form-action 'self' https:\/\/github\.com\/settings\/apps\/new$/,
    );
    const { state, flow } = await start();
    expect((await comeBack(state, [ann.cookie, flow])).status).toBe(303);
    expect(await policy(ann.cookie)).toMatch(strict);
    expect(await policy(bob.cookie)).toMatch(strict);
  });
});

describe('creating the App on a team server', () => {
  it('works the same, on the address the server is reached at', async () => {
    const gh = standIn();
    const server = await startServer({
      dir: join(dir.path, 'server'),
      port: 0,
      name: 'Acme',
      fetch: gh.fetch,
    });
    try {
      const base = `http://127.0.0.1:${server.port}`;
      const owner = await joinWithAccount(invite(dir.path, base), {
        name: 'Ann',
        email: 'ann@example.com',
      });
      const web = recorder(base);
      expect((await web.ask('GET', '/app/api/admin/github', { cookie: owner.cookie })).status).toBe(
        404,
      );
      server.ctx.db.prepare("UPDATE users SET operator = 1 WHERE email = 'ann@example.com'").run();
      const made = await web.ask('POST', '/app/api/admin/github/manifest', {
        cookie: owner.cookie,
      });
      expect(made.status).toBe(200);
      expect(made.body.manifest).toEqual(appManifest(base));
      const state = new URL(String(made.body.action)).searchParams.get('state')!;
      const back = await web.ask('GET', `/github/app/created?code=good-code&state=${state}`, {
        cookie: `${owner.cookie}; ${flowOf(made.headers)}`,
      });
      // No dashboard is served here, so the answer is a plain page.
      expect(back.status).toBe(200);
      expect(back.text).toContain('The GitHub App MyPi Acme is set.');
      expect(server.ctx.githubApp).toMatchObject({ slug: 'mypi-acme', source: 'files' });
      expect(dataFiles(join(dir.path, 'server'))).toEqual(['app.json', 'private-key.pem']);
      const status = await web.ask('GET', '/app/api/admin/github', { cookie: owner.cookie });
      expect(status.body).toMatchObject({ set: true, name: 'MyPi Acme', source: 'files' });
      for (const secret of SECRETS) expect(web.seen.join('\n')).not.toContain(secret);
      // A restart finds the same App in its files.
      await server.close();
      const again = await startServer({ dir: join(dir.path, 'server'), port: 0, fetch: gh.fetch });
      expect(again.ctx.githubApp).toMatchObject({ id: '4242', slug: 'mypi-acme' });
      await again.close();
    } finally {
      await server.close().catch(() => {});
    }
  });
});

describe('a server with no App', () => {
  it('starts and answers as before, and never calls GitHub', async () => {
    const gh = standIn();
    const server = await cloudServer(dir.path, { fetch: gh.fetch });
    try {
      expect(server.ctx.githubApp).toBeNull();
      expect(server.ctx.githubSetup).toEqual({
        dir: join(dir.path, 'server'),
        roots: { api: API, web: 'https://github.com' },
        source: null,
        problem: null,
      });
      const health = (await (await fetch(`${server.base}/health`)).json()) as { ok: boolean };
      expect(health.ok).toBe(true);
      const ann = await signUp(server, 'Ann');
      const me = await app<{ github: unknown }>(server.base, ann.cookie, 'GET', 'me');
      expect(me.body.github).toEqual({ enabled: false, connected: false, link: false });
      expect((await app(server.base, ann.cookie, 'GET', 'admin/github')).status).toBe(404);
      // No GitHub account can be linked without an App (0.34, github-link.test.ts).
      expect((await app(server.base, ann.cookie, 'POST', 'account/github/link', {})).status).toBe(
        404,
      );
      expect((await fetch(`${server.base}/github/app/created`)).status).toBe(404);
      // The webhook route does not exist yet, and nothing is connected without an App
      // (github-connect.test.ts).
      for (const path of ['/github/webhook', '/github/connected'])
        expect((await fetch(`${server.base}${path}`, { method: 'POST' })).status).not.toBe(200);
      expect(gh.calls).toEqual([]);
      expect(existsSync(join(dir.path, 'server', 'github-app'))).toBe(false);
    } finally {
      await server.close();
    }
  });
});

describe('mypi-cloud github', () => {
  let said: string[];
  let live: string;
  const run = (args: string[], typed = '') =>
    serverCli([...args, '--dir', live], {
      program: 'mypi-cloud',
      ask: (question) => {
        said.push(question);
        return Promise.resolve(typed);
      },
    });
  beforeEach(() => {
    said = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((text) => {
      said.push(String(text));
      return true;
    });
    live = join(dir.path, 'live');
    openDb(live).close();
  });

  it('status says whether an App is set, its name and where its settings came from', async () => {
    await run(['github']);
    expect(said.join('')).toContain(`No GitHub App is set in ${join(live, 'github-app')}.`);
    saveGithubApp(live, NEW_APP, { api: API, web: 'https://github.com' });
    said.length = 0;
    await run(['github', 'status']);
    expect(said.join('')).toContain(
      `A GitHub App is set: MyPi Acme (mypi-acme). Its settings come from the files in ${join(live, 'github-app')}.`,
    );
    expect(said.join('')).toContain('https://github.com/apps/mypi-acme/installations/new');
    // The environment's settings win, as in the server.
    Object.assign(process.env, envFor(keyFile()));
    said.length = 0;
    await run(['github', 'status']);
    expect(said.join('')).toContain(
      'A GitHub App is set: mypi-env (mypi-env). Its settings come from the environment.',
    );
    // A problem is said in words.
    process.env.MYPI_GITHUB_APP_KEY_FILE = join(dir.path, 'gone.pem');
    said.length = 0;
    await run(['github', 'status']);
    expect(said.join('')).toContain('The GitHub App is off. The server cannot read');
    for (const secret of SECRETS) expect(said.join('')).not.toContain(secret);
    await expect(run(['github', 'rotate'])).rejects.toThrow('Unknown action "rotate".');
  });

  it('forget removes the files only after the App’s short name is typed', async () => {
    await run(['github', 'forget'], 'mypi-acme');
    expect(said.join('')).toContain('There are no GitHub App files');
    saveGithubApp(live, NEW_APP, { api: API, web: 'https://github.com' });
    // The environment's settings are not this command's to remove, and do not change the word.
    Object.assign(process.env, envFor(keyFile()));
    for (const typed of ['', 'yes', 'mypi-env', 'forget']) {
      said.length = 0;
      await run(['github', 'forget'], typed);
      expect(said.join('')).toContain('Type mypi-acme to go on');
      expect(said.join('')).toContain('Nothing was removed.');
      expect(dataFiles(live)).toEqual(['app.json', 'private-key.pem']);
    }
    said.length = 0;
    await run(['github', 'forget'], ' mypi-acme\n');
    expect(said.join('')).toContain('Removed the GitHub App’s files');
    expect(said.join('')).toContain('Restart the server');
    expect(said.join('')).toContain(
      'https://github.com/organizations/acme/settings/apps/mypi-acme',
    );
    expect(dataFiles(live)).toBeNull();
    const db = openDb(live);
    expect(
      db.prepare("SELECT actor, detail FROM audit WHERE action = 'github.app.forget'").all(),
    ).toEqual([{ actor: null, detail: '{"id":"4242","slug":"mypi-acme"}' }]);
    db.close();
    for (const secret of SECRETS) expect(said.join('')).not.toContain(secret);
    // Damaged files can still be removed, by typing the word itself.
    mkdirSync(join(live, 'github-app'));
    writeFileSync(join(live, 'github-app', 'app.json'), '{', { mode: 0o600 });
    said.length = 0;
    await run(['github', 'forget'], 'forget');
    expect(said.join('')).toContain('Type forget to go on');
    expect(dataFiles(live)).toBeNull();
  });
});
