// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { chromePath, openChrome, type Chrome, type Scheme } from '../helpers/chrome.js';
import { ROOT } from '../helpers/cli.js';
import { cloudServer, signUp, type Cloud, type Person } from '../helpers/cloud.js';
import { tempDir } from '../helpers/tmp.js';

// A second daily copy on a disk that is not mounted: the operator sees it at the top of the page.
const DIST = join(ROOT, 'apps', 'dashboard', 'dist');
const ready = !!chromePath() && existsSync(join(DIST, 'index.html'));
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
let chrome: Chrome;
let other: string;
beforeAll(async () => {
  if (!ready) return;
  dir = await tempDir('mypi-dashboard-operator-');
  other = join(dir.path, 'other-disk');
  server = await cloudServer(dir.path, { assets: DIST, backupTo: [other] });
  ann = await signUp(server, 'Ann');
  server.ctx.db.prepare('UPDATE users SET operator = 1 WHERE id = ?').run(ann.id);
  await server.backup();
  chrome = await openChrome();
  await chrome.cookie(server.base, 'mypi_s', ann.cookie.replace(/^mypi_s=/, ''));
}, 60_000);
afterAll(async () => {
  await chrome?.close();
  await server?.close();
  await dir?.cleanup();
});

describe.skipIf(!ready)('the operator page', () => {
  it('puts a failing daily copy at the top, with what to do', async () => {
    await chrome.goto(`${server.base}/app#/operator`);
    await chrome.waitFor("document.body.innerText.includes('Daily copies')");
    const alert = await chrome.evaluate<string>(
      "document.querySelector('[role=alert]')?.innerText ?? ''",
    );
    expect(alert).toContain(`The daily copy to ${other} failed`);
    expect(alert).toContain('is missing (is its disk mounted?)');
    expect(alert).toContain('--backup-to');
    const page = await chrome.evaluate<string>('document.body.innerText');
    expect(page).toMatch(/Copied \w/);
    expect(page).toMatch(/Failed \w/);
    if (process.env.MYPI_SHOT) writeFileSync(process.env.MYPI_SHOT, await chrome.screenshot(true));
  });
});

// "Create the GitHub App": the page posts the manifest as a real form, which the page's policy
// must let through, and GitHub sends the operator back. GitHub is two stand-ins here: a local web
// server that takes the form as GitHub's "new App" page does, and a stub for the API call. No
// request leaves this machine. MYPI_UI_SHOTS=DIR saves the section before and after, light and dark.
describe.skipIf(!ready)('the operator page’s GitHub App', () => {
  const SHOTS = process.env.MYPI_UI_SHOTS ? resolve(process.env.MYPI_UI_SHOTS) : null;
  const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
    type: 'pkcs1',
    format: 'pem',
  }) as string;
  const posted: { path: string; referer: string; manifest: Record<string, unknown> }[] = [];
  const asked: string[] = [];
  let folder: { path: string; cleanup: () => Promise<void> };
  let site: Server;
  let web: string;
  let cloud: Cloud;
  let bob: Person;
  let browser: Chrome;
  const api = (async (input: string | URL | Request) => {
    const url = String(input);
    asked.push(url);
    const app = { id: 4242, slug: 'mypi-acme', name: 'MyPi Acme', owner: { login: 'acme' } };
    const full = { ...app, client_id: 'Iv1.x', client_secret: 'cs', webhook_secret: 'ws', pem };
    if (url === 'https://api.github.com/app-manifests/good-code/conversions')
      return new Response(JSON.stringify(full), { status: 201 });
    if (url === 'https://api.github.com/app') return new Response(JSON.stringify(app));
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  beforeAll(async () => {
    folder = await tempDir('mypi-dashboard-github-');
    // GitHub's website: it takes the form and, once the person confirms, sends them back.
    site = createServer((req, res) => {
      let body = '';
      req.on('data', (part) => (body += String(part)));
      req.on('end', () => {
        const at = new URL(req.url ?? '/', 'http://x');
        const manifest = JSON.parse(new URLSearchParams(body).get('manifest') ?? '{}') as Record<
          string,
          unknown
        >;
        posted.push({ path: at.pathname, referer: req.headers.referer ?? '', manifest });
        const back = `${String(manifest.redirect_url)}?code=good-code&state=${at.searchParams.get('state')}`;
        res.writeHead(req.method === 'POST' ? 302 : 404, { location: back }).end();
      });
    });
    await new Promise<void>((done) => site.listen(0, '127.0.0.1', done));
    web = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
    cloud = await cloudServer(folder.path, {
      assets: DIST,
      fetch: api,
      githubEnv: { MYPI_GITHUB_WEB: web },
    });
    bob = await signUp(cloud, 'Bob');
    cloud.ctx.db.prepare('UPDATE users SET operator = 1 WHERE id = ?').run(bob.id);
    browser = await openChrome({ width: 1280, height: 900 });
    await browser.cookie(cloud.base, 'mypi_s', bob.cookie.replace(/^mypi_s=/, ''));
    if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
    await cloud?.close();
    await new Promise((done) => site?.close(done));
    await folder?.cleanup();
  });
  const section = `[...document.querySelectorAll('section')].find((s) => s.querySelector('h2')?.innerText === 'GitHub App')`;
  /** The section in light and dark: readable text, and a picture when asked for. */
  async function look(name: string) {
    for (const scheme of ['light', 'dark'] as Scheme[]) {
      await browser.setScheme(scheme);
      await browser.evaluate(`${section}.scrollIntoView()`);
      if (SHOTS)
        writeFileSync(
          join(SHOTS, `operator-github-${name}-${scheme}.png`),
          await browser.screenshot(true),
        );
    }
    await browser.setScheme('light');
  }

  it('creates the App with one button, through a real form post', async () => {
    await browser.goto(`${cloud.base}/app#/operator`);
    await browser.waitFor(`${section}?.innerText.includes('Create the GitHub App')`);
    const before = await browser.evaluate<string>(`${section}.innerText`);
    expect(before).toContain(
      'The GitHub App posts MyPi’s evidence card and its check on pull requests.',
    );
    expect(before).toContain('It can see pull requests and checks, never a repository’s files.');
    await look('none');
    await browser.evaluate(
      `[...${section}.querySelectorAll('button')].find((b) => b.innerText === 'Create the GitHub App').click()`,
    );
    // The form went to "GitHub", GitHub sent the browser back, and the page shows the App.
    await browser.waitFor(`${section}?.innerText.includes('A team installs it from')`);
    expect(posted.length).toBe(1);
    // The page's referrer policy holds: GitHub is not told which page of this server sent it.
    expect(posted[0]).toMatchObject({ path: '/settings/apps/new', referer: '' });
    expect(posted[0]!.manifest).toMatchObject({
      name: 'MyPi',
      public: false,
      redirect_url: `${cloud.base}/github/app/created`,
      default_permissions: { pull_requests: 'write', checks: 'write', metadata: 'read' },
    });
    expect(asked).toEqual([
      'https://api.github.com/app-manifests/good-code/conversions',
      'https://api.github.com/app',
    ]);
    const after = await browser.evaluate<string>(`${section}.innerText`);
    expect(after).toContain('MyPi Acme');
    expect(after).toContain('Its settings are in files on this server.');
    expect(after).toContain('It was created private');
    // Where GitHub sends its events, until the first one arrives.
    expect(after).toContain(
      `No event has arrived from GitHub yet. It sends them to ${cloud.base}/github/webhook.`,
    );
    expect(after).not.toContain('Create the GitHub App');
    expect(
      await browser.evaluate<string>(`${section}.querySelector('input[readonly]').value`),
    ).toBe(`${web}/apps/mypi-acme/installations/new`);
    expect(await browser.evaluate<string>(`${section}.querySelector('a.button').href`)).toBe(
      `${web}/settings/apps/mypi-acme`,
    );
    expect(readdirSync(join(folder.path, 'server', 'github-app')).sort()).toEqual([
      'app.json',
      'private-key.pem',
    ]);
    // The browser refused nothing: no policy error, no failed request.
    expect(browser.errors).toEqual([]);
    await look('set');
  }, 60_000);
});
