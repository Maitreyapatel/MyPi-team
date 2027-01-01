// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ABOUT } from '../../packages/platform/src/about.js';
import { setMeta, WHO_RUNS } from '../../packages/platform/src/lib.js';
import { app, cloudServer, note, op, signUp, v1, type Cloud } from '../helpers/cloud.js';
import { tempDir } from '../helpers/tmp.js';
import { ORDER, pageFor, PAGES } from '../../apps/dashboard/src/docs-pages.js';

// A new person: what MyPi is on every first page, guides without signing in, and a setup
// checklist that ticks itself from what the server already holds.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
beforeEach(async () => {
  dir = await tempDir();
  // A stand-in for the built dashboard: the two pages the server hands out.
  const assets = join(dir.path, 'assets');
  mkdirSync(assets, { recursive: true });
  writeFileSync(join(assets, 'index.html'), '<!doctype html><title>app</title>');
  writeFileSync(join(assets, 'docs.html'), '<!doctype html><title>guides</title>');
  server = await cloudServer(dir.path, { assets });
});
afterEach(async () => {
  await server.close();
  await dir.cleanup();
});

describe('a new person', () => {
  it('sees what MyPi is on the home, sign-up and invite pages', async () => {
    const ann = await signUp(server, 'Ann');
    const team = (
      await v1<{ id: string }>(server.base, ann.token, 'POST', 'teams', { name: 'Acme' })
    ).body;
    const invite = (
      await v1<{ link: string }>(server.base, ann.token, 'POST', `teams/${team.id}/invites`, {})
    ).body.link;
    for (const url of [`${server.base}/`, `${server.base}/signup`, invite]) {
      const html = await fetch(url).then((r) => r.text());
      expect(html, url).toContain(ABOUT.lead);
      expect(html, url).toContain('href="/docs/welcome"');
    }
    // The front page and sign-up say it in three lines (0.35.1).
    for (const path of ['/', '/signup', '/signin']) {
      const html = await fetch(`${server.base}${path}`).then((r) => r.text());
      expect(html, path).toContain(`${ABOUT.front.title} <b>${ABOUT.front.strong}</b>`);
      for (const line of ABOUT.front.lines) expect(html, path).toContain(`<li>${line}</li>`);
    }
    // Someone who was invited reads it whole: what MyPi does, and what is kept where.
    const invited = await fetch(invite).then((r) => r.text());
    for (const point of ABOUT.points) expect(invited).toContain(point.title);
    expect(invited).toContain(ABOUT.privacy);
  });

  it('gets every page as this server made it, with the addresses on it', async () => {
    // Cloudflare stands before MyPi Cloud. It takes each address off a page and adds a script that puts it
    // back, which our pages refuse to run. So nobody could read where to write. It leaves a page alone
    // that says no-transform (0.35.2).
    const ann = await signUp(server, 'Ann');
    setMeta(server.ctx.db, WHO_RUNS, { name: 'Acme', write: 'help@acme.example', law: '' });
    const computer = `/cli?${new URLSearchParams({
      cb: 'http://127.0.0.1:9/callback',
      state: 's',
      challenge: randomBytes(32).toString('base64url'),
    }).toString()}`;
    const stranger = ['/', '/signin', '/signup', '/contact', '/docs/welcome', '/no-such-page'];
    for (const [path, words, cookie] of [
      ['/privacy', 'help@acme.example', ''],
      ['/terms', 'help@acme.example', ''],
      [computer, ann.email, ann.cookie],
      ['/app', 'app', ann.cookie],
      ...stranger.map((path) => [path, '', ''] as const),
    ] as const) {
      const res = await fetch(`${server.base}${path}`, {
        headers: { accept: 'text/html', cookie },
        redirect: 'manual',
      });
      expect(res.headers.get('content-type'), path).toContain('text/html');
      expect(res.headers.get('cache-control'), path).toBe('no-store, no-transform');
      expect(await res.text(), path).toContain(words);
    }
  });

  it('reads the guides without signing in, under the dashboard’s strict policy', async () => {
    for (const path of ['/docs', '/docs/welcome', '/docs/get-started/', '/docs/no-such-guide']) {
      const res = await fetch(`${server.base}${path}`, { redirect: 'manual' });
      expect(res.status, path).toBe(200);
      expect(await res.text()).toContain('guides');
      expect(res.headers.get('content-security-policy')).toContain("script-src 'self'");
    }
    // Only plain names: no way out of the page.
    for (const path of ['/docs/../app', '/docs/a/b', '/docs/x.md'])
      expect((await fetch(`${server.base}${path}`, { redirect: 'manual' })).status, path).not.toBe(
        200,
      );
    const info = await fetch(`${server.base}/v1/info`).then((r) => r.json());
    // Guides, and what 0.20 clients use: other project keys, handbooks, your own project.
    expect(info.features).toEqual([
      'docs',
      'keys',
      'handbook',
      'me',
      'topics',
      'run-agent',
      'merge',
      'handoff',
      'run-kind',
      'run-tried',
      // 0.33: run records carry evidence. Without a GitHub App there is no `evidence-post`.
      'run-evidence',
      // 0.34: counts of use for shared notes, and their sums. It needs no App.
      'note-use',
      // 0.34: a note's paths, and evidence version 2. Neither needs an App.
      'note-paths',
      'evidence-2',
      // 0.35: your MyPi's page and rules, where there is a `me`; threads, on every server.
      'agent-page',
      'threads',
      // 0.35.7: notes that are out of use stay behind when a project goes to a team.
      'left-behind',
      // 0.35.8: `mypi cloud off` holds on all of a person's computers.
      'switches',
      // 0.36: a team's board. `files` comes on the day that the privacy page names.
      'goals',
      ...(server.ctx.filesFrom <= Date.now() ? ['files'] : []),
      // 0.37: the page of what a team finished.
      'results',
      // 0.39: your experts, from the day that the privacy page names.
      ...(server.ctx.expertsFrom <= Date.now() ? ['experts'] : []),
    ]);
  });

  it('Get started ticks as a computer, a project, a note and a run arrive', async () => {
    const ann = await signUp(server, 'Ann');
    const done = async () =>
      (await app<{ done: string[] }>(server.base, ann.cookie, 'GET', 'setup')).body.done;
    // The answer keeps all six ids, for computers before 0.32; the dashboard's card shows three
    // of them (today/start.ts). signUp signs a computer in.
    expect(await done()).toEqual(['install']);
    const project = (
      await v1<{ id: string }>(server.base, ann.token, 'POST', 'projects', {
        name: 'api',
        remote: 'github.com/acme/api',
      })
    ).body.id;
    expect(await done()).toEqual(['install', 'session']);
    await v1(server.base, ann.token, 'POST', 'push', {
      ops: [op(project, { kind: 'note', uid: 'n1', patch: note('Run the tests with pnpm') })],
    });
    expect(await done()).toEqual(['install', 'session', 'learn']);
    await v1(server.base, ann.token, 'PUT', 'live', {
      project,
      uid: `${ann.id}:r1`,
      card: { name: 'speed' },
    });
    expect(await done()).toEqual(['install', 'session', 'learn', 'research']);
  });
});

describe('the guides page', () => {
  it('starts with Welcome, lists every guide, and finds a page by its name', () => {
    expect(PAGES[0]?.id).toBe('welcome');
    expect(PAGES.map((p) => p.id)).toEqual(
      expect.arrayContaining(['get-started', 'cloud', 'research', 'troubleshooting']),
    );
    expect(pageFor('/docs')?.id).toBe('welcome');
    expect(pageFor('/docs/cloud/')?.title).toBe('MyPi Cloud');
    expect(pageFor('/docs/nothing')).toBeNull();
  });

  it("keeps the client's Help order, with Today's guide (0.32)", () => {
    // The order in the client's Help, as vendored: every guide has its place, and only there.
    const help = readFileSync(
      new URL('../../vendor/mypi-client/apps/web/src/Help.tsx', import.meta.url),
      'utf8',
    );
    const order = [.../const ORDER = \[([^\]]*)\]/.exec(help)![1]!.matchAll(/'([\w-]+)'/g)].map(
      (m) => m[1],
    );
    expect(ORDER).toEqual(order);
    expect(PAGES.map((p) => p.id)).toEqual(order);
    expect(order.slice(0, 7)).toEqual([
      'welcome',
      'get-started',
      'install',
      'today',
      'research',
      // 0.33: the evidence card, after research.
      'evidence',
      'memory',
    ]);
    expect(pageFor('/docs/today')?.title).toBe('Today');
    expect(pageFor('/docs/memory')?.title).toBe('Knowledge');
    // The guides link to Today's by its file, as the docs pages do.
    expect(pageFor('/docs/welcome')?.text).toContain('(today.md)');
  });
});
