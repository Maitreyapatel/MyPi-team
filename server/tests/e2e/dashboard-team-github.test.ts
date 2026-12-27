// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { chromePath, openChrome, type Chrome, type Scheme } from '../helpers/chrome.js';
import { ROOT } from '../helpers/cli.js';
import {
  app,
  cloudServer,
  joinByInvite,
  signUp,
  v1,
  type Cloud,
  type Person,
} from '../helpers/cloud.js';
import { tempDir } from '../helpers/tmp.js';
import {
  installationFor,
  installationRemoved,
  installationSuspended,
} from '../../packages/platform/src/github-installations.js';
import { stopStartingPoints } from '../../packages/platform/src/github-start.js';

// A team's Settings, "GitHub": an owner connects the team in a real browser, by the real way out
// to GitHub and back. GitHub is two stand-ins here: a local web server for its website (who are
// you, install the App) and a stub for the three API calls. No request leaves this machine.
// MYPI_UI_SHOTS=DIR saves the section in each state, light and dark, 1280 and 390 wide.
const DIST = join(ROOT, 'apps', 'dashboard', 'dist');
const ready = !!chromePath() && existsSync(join(DIST, 'index.html'));
const SHOTS = process.env.MYPI_UI_SHOTS ? resolve(process.env.MYPI_UI_SHOTS) : null;
const SIZES = [
  { width: 1280, height: 900 },
  { width: 390, height: 844, mobile: true },
];
const section = `[...document.querySelectorAll('section')].find((s) => s.querySelector('h2')?.innerText === 'GitHub')`;
const sectionText = (browser: Chrome) => browser.evaluate<string>(`${section}?.innerText ?? ''`);
const press = (browser: Chrome, label: string) =>
  browser.evaluate(
    `[...document.querySelectorAll('button, a.button')].find((b) => b.innerText.trim() === ${JSON.stringify(label)}).click()`,
  );
const labels = (browser: Chrome) =>
  browser.evaluate<string[]>(
    `[...${section}.querySelectorAll('button, a.button')].map((b) => b.innerText.trim())`,
  );
/** The open page at both sizes and in both schemes: nothing cut off, and a picture when asked. */
async function look(browser: Chrome, name: string, whole = false) {
  for (const size of SIZES) {
    await browser.resize(size);
    for (const scheme of ['light', 'dark'] as Scheme[]) {
      await browser.setScheme(scheme);
      if (!whole) await browser.evaluate(`${section}.scrollIntoView()`);
      // Nothing is wider than the screen.
      expect(
        await browser.evaluate<number>(
          'document.documentElement.scrollWidth - document.documentElement.clientWidth',
        ),
        `${name} at ${size.width}`,
      ).toBeLessThanOrEqual(0);
      if (SHOTS)
        writeFileSync(
          join(SHOTS, `team-github-${name}-${size.width}-${scheme}.png`),
          await browser.screenshot(true),
        );
    }
  }
  await browser.setScheme('light');
  await browser.resize(SIZES[0]!);
}
const signInAs = (browser: Chrome, base: string, person: Person) =>
  browser.cookie(base, 'mypi_s', person.cookie.replace(/^mypi_s=/, ''));

describe.skipIf(!ready)('a team’s Settings: GitHub', () => {
  const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
    type: 'pkcs1',
    format: 'pem',
  }) as string;
  const client = `client-${randomBytes(8).toString('hex')}`;
  /**
   * Ann on GitHub: her token, the codes GitHub gave her, where the App is installed, and the
   * repositories of each installation that she can reach.
   */
  const hub = {
    token: `ghu_${randomBytes(16).toString('hex')}`,
    codes: new Set<string>(),
    installations: [] as Record<string, unknown>[],
    repos: {
      // She is not on `acme/web` yet.
      '7001': ['acme/api', 'acme/docs'],
      '7002': ['other/tool'],
    } as Record<string, string[]>,
  };
  const installed = (id: number, login: string) => ({
    id,
    app_id: 4242,
    account: { login, type: 'Organization' },
    repository_selection: 'all',
    suspended_at: null,
  });
  const visits: { path: string; referer: string }[] = [];
  const asked: string[] = [];
  let folder: { path: string; cleanup: () => Promise<void> };
  let site: Server;
  let web: string;
  let cloud: Cloud;
  let ann: Person;
  let bob: Person;
  let browser: Chrome;
  let settings: string;
  beforeAll(async () => {
    folder = await tempDir('mypi-dashboard-team-github-');
    // GitHub's website. "Who are you" sends the person straight back with a code; "install the
    // App" installs it on `acme` and sends them back with a code and the new installation's id.
    site = createServer((req, res) => {
      const at = new URL(req.url ?? '/', 'http://x');
      visits.push({ path: at.pathname, referer: req.headers.referer ?? '' });
      const code = randomBytes(10).toString('hex');
      hub.codes.add(code);
      const state = at.searchParams.get('state') ?? '';
      let back = '';
      if (at.pathname === '/login/oauth/authorize')
        back = `${at.searchParams.get('redirect_uri')}?${new URLSearchParams({ code, state }).toString()}`;
      if (at.pathname === '/apps/mypi-acme/installations/new') {
        hub.installations.push(installed(7001, 'acme'));
        back = `${cloud.base}/github/connected?${new URLSearchParams({ code, state, installation_id: '7001', setup_action: 'install' }).toString()}`;
      }
      res.writeHead(back ? 302 : 404, back ? { location: back } : {}).end();
    });
    await new Promise<void>((done) => site.listen(0, '127.0.0.1', done));
    web = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
    const json = (value: unknown, status = 200) =>
      new Response(JSON.stringify(value), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    const api = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      asked.push(url.split('?')[0]!);
      if (url === `${web}/login/oauth/access_token`) {
        const body = JSON.parse(String(init?.body)) as { code: string; client_secret: string };
        const good = body.client_secret === client && hub.codes.delete(body.code);
        return json(good ? { access_token: hub.token } : { error: 'bad_verification_code' });
      }
      const hers = new Headers(init?.headers).get('authorization') === `Bearer ${hub.token}`;
      if (url.startsWith('https://api.github.com/user/installations?'))
        return hers
          ? json({ total_count: hub.installations.length, installations: hub.installations })
          : json({ message: 'Bad credentials' }, 401);
      const list =
        /^https:\/\/api\.github\.com\/user\/installations\/(\d+)\/repositories\?per_page=100&page=(\d+)$/.exec(
          url,
        );
      if (list && hers && hub.installations.some((one) => String(one.id) === list[1])) {
        const all = hub.repos[list[1]!] ?? [];
        const from = (Number(list[2]) - 1) * 100;
        return json({
          total_count: all.length,
          repositories: all.slice(from, from + 100).map((full_name, i) => ({
            id: from + i + 1,
            full_name,
            private: true,
            // Ann can write to each: a list keeps only those (the second security review).
            permissions: { admin: false, maintain: false, push: true, triage: true, pull: true },
          })),
        });
      }
      return json({ message: 'Not Found' }, 404);
    }) as typeof fetch;
    const key = join(folder.path, 'app-key.pem');
    writeFileSync(key, pem, { mode: 0o600 });
    chmodSync(key, 0o600);
    cloud = await cloudServer(folder.path, {
      assets: DIST,
      fetch: api,
      githubEnv: {
        MYPI_GITHUB_WEB: web,
        MYPI_GITHUB_APP_ID: '4242',
        MYPI_GITHUB_APP_SLUG: 'mypi-acme',
        MYPI_GITHUB_APP_KEY_FILE: key,
        MYPI_GITHUB_APP_WEBHOOK_SECRET: `hook-${randomBytes(8).toString('hex')}`,
        MYPI_GITHUB_APP_CLIENT_ID: 'Iv1.acme',
        MYPI_GITHUB_APP_CLIENT_SECRET: client,
      },
    });
    // Connecting also begins reading each repository's last 30 days from GitHub. That has its
    // own tests (tests/platform/github-events.test.ts); here it is off.
    stopStartingPoints(cloud.ctx);
    ann = await signUp(cloud, 'Ann');
    const team = (
      await app<{ id: string }>(cloud.base, ann.cookie, 'POST', 'teams', { name: 'Acme' })
    ).body;
    const invite = await app<{ link: string }>(
      cloud.base,
      ann.cookie,
      'POST',
      `teams/${team.id}/invites`,
      {},
    );
    bob = await joinByInvite(cloud, invite.body.link, 'Bob');
    // The team's projects are repositories on this server's GitHub (the stand-in's host).
    const host = new URL(web).hostname;
    for (const [name, account] of [
      ['api', 'acme'],
      ['web', 'acme'],
      ['tool', 'other'],
    ] as const) {
      const made = await v1(cloud.base, ann.token, 'POST', 'projects', {
        name,
        remote: `${host}/${account}/${name}`,
        team: team.id,
      });
      expect(made.status, JSON.stringify(made.body)).toBe(200);
    }
    settings = `${cloud.base}/app#/t/acme/settings`;
    browser = await openChrome(SIZES[0]);
    await signInAs(browser, cloud.base, ann);
    if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
    await cloud?.close();
    await new Promise((done) => site?.close(done));
    await folder?.cleanup();
  });
  /** Load the team's Settings afresh as one person (an address that differs only after `#` does not load by itself). */
  const open = async (person: Person) => {
    // These tests press more buttons in a minute than one person is allowed.
    cloud.ctx.hits.clear();
    await browser.goto('about:blank');
    await browser.waitFor("location.href === 'about:blank'");
    await signInAs(browser, cloud.base, person);
    await browser.goto(settings);
    await browser.waitFor(`${section}?.innerText.includes('pull requests')`);
  };
  const rows = () =>
    cloud.ctx.db.prepare('SELECT team, installation FROM team_github ORDER BY installation').all();
  const covered = () =>
    (
      cloud.ctx.db
        .prepare('SELECT repo FROM team_github_repos ORDER BY installation, repo')
        .all() as { repo: string }[]
    ).map((row) => row.repo);
  const NOT_LISTED =
    'web is not on the list. An owner who can write to it on GitHub presses Refresh repositories.';
  /** What a member who is no owner reads for a project that is not served, whatever the reason. */
  const NOT_SERVED =
    'MyPi does not post on this repository yet. A team owner can see why on this page.';
  /** What a connection keeps, said before the button that makes one. */
  const KEEPS =
    'MyPi keeps the names of the repositories you can write to on the account you connect.';

  it('says what connecting does, and gives only an owner the button', async () => {
    await open(ann);
    const text = await sectionText(browser);
    expect(text).toContain(
      'Connecting lets MyPi post its evidence card and its check on this team’s pull requests.',
    );
    expect(text).toContain(
      'MyPi can see pull requests and checks on GitHub, never a repository’s files.',
    );
    expect(await labels(browser)).toEqual(['Connect GitHub']);
    // Before the button: what connecting keeps.
    expect(text).toContain(KEEPS);
    expect(text.indexOf(KEEPS)).toBeLessThan(text.indexOf('Connect GitHub', text.indexOf(KEEPS)));
    await look(browser, 'not-connected');
    // Bob is a member: the same words, and no button.
    await open(bob);
    expect(await sectionText(browser)).toContain('A team owner can connect GitHub.');
    expect(await sectionText(browser)).not.toContain(KEEPS);
    expect(await labels(browser)).toEqual([]);
    await look(browser, 'not-connected-member');
  }, 60_000);

  it('connects through GitHub and back: install the App, and what Ann can reach is served', async () => {
    await open(ann);
    await press(browser, 'Connect GitHub');
    // GitHub asked who Ann is and sent her back. The App is installed nowhere yet.
    await browser.waitFor("document.body.innerText.includes('Install MyPi on GitHub')");
    expect(await browser.evaluate<string>('document.body.innerText')).toContain(
      'MyPi is not installed on a GitHub account of yours yet.',
    );
    expect(rows()).toEqual([]);
    await look(browser, 'install-page', true);
    await press(browser, 'Install MyPi on GitHub');
    // She installed it on `acme`; GitHub sent her back, and the team's Settings show it.
    await browser.waitFor(`${section}?.innerText.includes('Serves')`);
    expect(await browser.evaluate<string>('location.href')).toBe(settings);
    const text = await sectionText(browser);
    expect(text).toContain('acme');
    expect(text).toMatch(/Connected .+ by Ann\./);
    // The connection covers the two repositories Ann can reach, and says when it learned that.
    expect(text).toMatch(/Covers 2 repositories\. The list was read .+\./);
    expect(text).toContain('Serves api.');
    // `web` is on the connected account, and Ann could not reach it: the page says what to do.
    expect(text).toContain(NOT_LISTED);
    expect(text).toContain('tool (other) is on a GitHub account that is not connected.');
    expect(text).toContain(
      'A connection covers the repositories that the person who connected it could write to on GitHub.',
    );
    expect(text).toContain(
      'It stays installed on GitHub until the account’s owner removes it there.',
    );
    // The names on the list are not shown: `docs` is no project of this team.
    expect(text).not.toContain('docs');
    expect(covered()).toEqual(['acme/api', 'acme/docs']);
    expect(await labels(browser)).toEqual([
      'Refresh repositories',
      'On GitHub',
      'Disconnect',
      'Connect another account',
    ]);
    expect(await browser.evaluate<string>(`${section}.querySelector('a.button').href`)).toBe(
      `${web}/organizations/acme/settings/installations/7001`,
    );
    // The connection's three buttons are one size, the page's small button, at both widths.
    for (const size of SIZES) {
      await browser.resize(size);
      const sizes = await browser.evaluate<string[]>(
        `[...${section}.querySelectorAll('.connection-actions :is(button, a.button)')].map((b) => {
          const s = getComputedStyle(b);
          return [b.getBoundingClientRect().height, s.fontSize, s.paddingTop, s.paddingLeft].join(' ');
        })`,
      );
      expect(sizes).toHaveLength(3);
      expect(new Set(sizes).size, sizes.join(' | ')).toBe(1);
    }
    await browser.resize(SIZES[0]!);
    expect(rows()).toMatchObject([{ installation: '7001' }]);
    // The way out and back: who are you, then install. GitHub was not told which page sent her,
    // and the page she came back to (its address holds the code) was not named to anyone.
    expect(visits.map((v) => v.path)).toEqual([
      '/login/oauth/authorize',
      '/apps/mypi-acme/installations/new',
    ]);
    for (const visit of visits) expect(visit.referer).not.toMatch(/code=|state=|\/app|connected/);
    expect(asked).toEqual([
      `${web}/login/oauth/access_token`,
      'https://api.github.com/user/installations',
      `${web}/login/oauth/access_token`,
      'https://api.github.com/user/installations',
      'https://api.github.com/user/installations/7001/repositories',
    ]);
    await look(browser, 'not-covered');
    // A member sees the same account and what it serves, and no button that changes anything.
    // Why a project is not served is for owners. He reads one sentence for each such project,
    // whatever the reason: `web` is not on the list, `tool` is on an account not connected.
    await open(bob);
    const theirs = await sectionText(browser);
    expect(theirs).toContain('Serves api.');
    expect(theirs).not.toContain(NOT_LISTED);
    expect(theirs).not.toContain('not on the list');
    expect(theirs).not.toContain('not connected');
    expect(theirs.split(NOT_SERVED).length - 1).toBe(2);
    expect(
      await browser.evaluate<string[]>(
        `[...${section}.querySelectorAll('[aria-label="Projects MyPi does not post on yet"] strong')].map((e) => e.innerText)`,
      ),
    ).toEqual(['tool', 'web']);
    expect(await labels(browser)).toEqual([]);
    await look(browser, 'not-covered-member');
  }, 90_000);

  it('reads the list again when an owner presses Refresh repositories', async () => {
    // Ann was given `acme/web` on GitHub since.
    hub.repos['7001'] = ['acme/api', 'acme/docs', 'acme/web'];
    const project = String(
      (
        cloud.ctx.db.prepare("SELECT id FROM projects WHERE name = 'web'").get() as {
          id: string;
        }
      ).id,
    );
    expect(installationFor(cloud.ctx, project).reason).toBe('not-covered');
    await open(ann);
    const before = { visits: visits.length, asked: asked.length };
    await press(browser, 'Refresh repositories');
    // Out to GitHub, which knows her already, and straight back to the team's Settings.
    await browser.waitFor(`${section}?.innerText.includes('Serves api, web.')`);
    expect(await browser.evaluate<string>('location.href')).toBe(settings);
    const text = await sectionText(browser);
    expect(text).toMatch(/Covers 3 repositories\. The list was read .+\./);
    expect(text).not.toContain('is not on the list');
    expect(visits.slice(before.visits).map((v) => v.path)).toEqual(['/login/oauth/authorize']);
    expect(asked.slice(before.asked)).toEqual([
      `${web}/login/oauth/access_token`,
      'https://api.github.com/user/installations',
      'https://api.github.com/user/installations/7001/repositories',
    ]);
    expect(rows().length).toBe(1);
    expect(covered()).toEqual(['acme/api', 'acme/docs', 'acme/web']);
    expect(installationFor(cloud.ctx, project)).toMatchObject({ installation: '7001' });
    expect(
      cloud.ctx.db
        .prepare("SELECT detail FROM audit WHERE action = 'github.refresh' ORDER BY seq")
        .all(),
    ).toEqual([{ detail: '{"installation":"7001","added":1,"removed":0}' }]);
    expect(browser.errors).toEqual([]);
    await look(browser, 'connected');
    await open(bob);
    expect(await sectionText(browser)).toContain('Serves api, web.');
    expect(await labels(browser)).toEqual([]);
    await look(browser, 'connected-member');
  }, 90_000);

  it('disconnects after a question, and says where the App itself is removed', async () => {
    await open(ann);
    await press(browser, 'Disconnect');
    // The question first: nothing happened yet.
    await browser.waitFor(`${section}.innerText.includes('Disconnect acme?')`);
    expect(rows().length).toBe(1);
    await press(browser, 'Yes, disconnect');
    await browser.waitFor(`${section}.innerText.includes('acme is disconnected.')`);
    const text = await sectionText(browser);
    expect(text).toContain('MyPi is still installed there.');
    expect(await browser.evaluate<string>(`${section}.querySelector('[role=status] a').href`)).toBe(
      `${web}/organizations/acme/settings/installations/7001`,
    );
    expect(await labels(browser)).toEqual(['Connect GitHub']);
    expect(rows()).toEqual([]);
    await look(browser, 'disconnected');
  }, 60_000);

  it('with several accounts on GitHub, asks which one, and connects the one chosen', async () => {
    hub.installations.push(installed(7002, 'other'));
    await open(ann);
    await press(browser, 'Connect GitHub');
    await browser.waitFor(
      "document.body.innerText.includes('Choose the GitHub account to connect.')",
    );
    expect(await browser.evaluate<string>('document.body.innerText')).toContain(
      'GitHub then confirms it once more.',
    );
    expect(
      await browser.evaluate<string[]>(
        "[...document.querySelectorAll('button[name=installation]')].map((b) => b.innerText)",
      ),
    ).toEqual(['acme', 'other']);
    await look(browser, 'choose-page', true);
    // The choice is a form of this server's own page, posted to this server. The server sends
    // her through GitHub once more, and only on the way back is the account connected.
    const before = { visits: visits.length, asked: asked.length };
    await browser.evaluate(
      "[...document.querySelectorAll('button[name=installation]')].find((b) => b.innerText === 'other').click()",
    );
    await browser.waitFor(`${section}?.innerText.includes('Serves tool.')`);
    expect(await browser.evaluate<string>('location.href')).toBe(settings);
    expect(visits.slice(before.visits).map((v) => v.path)).toEqual(['/login/oauth/authorize']);
    expect(asked.slice(before.asked)).toEqual([
      `${web}/login/oauth/access_token`,
      'https://api.github.com/user/installations',
      'https://api.github.com/user/installations/7002/repositories',
    ]);
    expect(rows()).toMatchObject([{ installation: '7002' }]);
    expect(covered()).toEqual(['other/tool']);
    const text = await sectionText(browser);
    expect(text).toMatch(/Covers 1 repository\. The list was read .+\./);
    expect(text).toContain('On GitHub accounts that are not connected: api (acme), web (acme).');
    // The browser refused nothing on the whole way: no policy error, no failed request.
    expect(browser.errors).toEqual([]);
  }, 60_000);

  it('says so when GitHub lists more repositories than one reading keeps', async () => {
    hub.repos['7002'] = ['other/tool', ...Array.from({ length: 3499 }, (_, i) => `other/r${i}`)];
    await open(ann);
    await press(browser, 'Refresh repositories');
    await browser.waitFor(`${section}?.innerText.includes('Covers 3,000 repositories.')`);
    const text = await sectionText(browser);
    expect(text).toContain('GitHub listed 3,500; MyPi read the first 3,000.');
    expect(text).toContain('Serves tool.');
    expect(covered().length).toBe(3000);
    await look(browser, 'first-3000');
    // Back to a short list for what follows.
    hub.repos['7002'] = ['other/tool'];
    await open(ann);
    await press(browser, 'Refresh repositories');
    await browser.waitFor(`${section}?.innerText.includes('Covers 1 repository.')`);
    expect(covered()).toEqual(['other/tool']);
    expect(browser.errors).toEqual([]);
  }, 90_000);

  it('says so when the account’s owner suspended the App, or removed it', async () => {
    // GitHub tells the server; the page shows what the server knows.
    expect(installationSuspended(cloud.ctx, 7002, true)).toBe(true);
    await open(ann);
    const paused = await sectionText(browser);
    expect(paused).toContain(
      'Suspended on GitHub. Nothing is posted until the account’s owner lets it go on.',
    );
    expect(paused).not.toContain('Serves tool.');
    await look(browser, 'suspended');
    expect(installationRemoved(cloud.ctx, 7002)).toBe(true);
    await open(bob);
    const gone = await sectionText(browser);
    expect(gone).toContain(
      'MyPi was removed from this account on GitHub. Nothing is posted for it.',
    );
    expect(await labels(browser)).toEqual([]);
    // Its page on GitHub is gone with it, so the owner gets no link there, and no list to read.
    await open(ann);
    expect(await labels(browser)).toEqual(['Disconnect', 'Connect another account']);
    await look(browser, 'removed');
    expect(browser.errors).toEqual([]);
  }, 60_000);
});

describe.skipIf(!ready)('a team’s Settings on a server with no GitHub App', () => {
  it('says in one sentence that the operator can set it up', async () => {
    const folder = await tempDir('mypi-dashboard-team-nogithub-');
    const cloud = await cloudServer(folder.path, { assets: DIST, githubEnv: {} });
    const browser = await openChrome(SIZES[0]);
    try {
      const ann = await signUp(cloud, 'Ann');
      await app(cloud.base, ann.cookie, 'POST', 'teams', { name: 'Acme' });
      await signInAs(browser, cloud.base, ann);
      await browser.goto(`${cloud.base}/app#/t/acme/settings`);
      await browser.waitFor(`${section}?.innerText.includes('not set up')`);
      expect((await sectionText(browser)).replace(/^GitHub\s*/, '').trim()).toBe(
        'GitHub is not set up on this server yet; its operator can set it up.',
      );
      expect(await labels(browser)).toEqual([]);
      if (SHOTS) mkdirSync(SHOTS, { recursive: true });
      await look(browser, 'not-set-up');
      expect(browser.errors).toEqual([]);
    } finally {
      await browser.close();
      await cloud.close();
      await folder.cleanup();
    }
  }, 60_000);
});
