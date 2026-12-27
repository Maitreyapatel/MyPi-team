// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { createUser, issueToken, provision, startServer } from '@mypi/platform';
import { chromePath, openChrome, type Chrome, type Scheme } from '../helpers/chrome.js';
import { ROOT } from '../helpers/cli.js';
import { cloudServer, signUp, type Cloud } from '../helpers/cloud.js';
import { invite, joinWithAccount } from '../helpers/team.js';
import { tempDir } from '../helpers/tmp.js';

// Account → Security, GitHub (0.34): a person links their GitHub account in a real browser, by
// the real way out to GitHub and back, sees which account it is, and unlinks it. GitHub is two
// stand-ins here: a local web server for its website (who are you) and a stub for the two calls.
// No request leaves this machine. MYPI_UI_SHOTS=DIR saves the section in each state, light and
// dark, 1280 and 390 wide.
const DIST = join(ROOT, 'apps', 'dashboard', 'dist');
const ready = !!chromePath() && existsSync(join(DIST, 'index.html'));
const SHOTS = process.env.MYPI_UI_SHOTS ? resolve(process.env.MYPI_UI_SHOTS) : null;
const SIZES = [
  { width: 1280, height: 900 },
  { width: 390, height: 844, mobile: true },
];
const section = `[...document.querySelectorAll('section')].find((s) => s.querySelector('h2')?.innerText === 'How you sign in')`;
const row = `[...(${section}?.querySelectorAll('li.row') ?? [])].find((r) => r.querySelector('strong')?.innerText === 'GitHub')`;
const rowText = (browser: Chrome) => browser.evaluate<string>(`${row}?.innerText ?? ''`);
const labels = (browser: Chrome) =>
  browser.evaluate<string[]>(
    `[...(${row}?.querySelectorAll('button, a.button') ?? [])].map((b) => b.innerText.trim())`,
  );
const press = (browser: Chrome, label: string) =>
  browser.evaluate(
    `[...${row}.querySelectorAll('button, a.button')].find((b) => b.innerText.trim() === ${JSON.stringify(label)}).click()`,
  );
/** Type a password in the row's form and send it. */
const answer = (browser: Chrome, password: string) =>
  browser.evaluate(`(() => {
    const input = ${row}.querySelector('input[type=password]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(password)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.form.requestSubmit();
  })()`);
/** The password of everyone who signs up here (helpers/cloud.ts). */
const PASSWORD = 'correct horse battery';
/** Why the password is asked for, under its field. */
const WHY = 'A linked GitHub account can sign in as you, so MyPi asks first.';
/** What a link keeps, said before the button that makes one. */
const KEEPS =
  'MyPi keeps your GitHub account’s number and login until you unlink it or delete your account.';
const CLOUD = 'On MyPi Cloud, a linked account is also a way to sign in.';

/** The open page at both sizes and in both schemes: nothing cut off, and a picture when asked. */
async function look(browser: Chrome, name: string) {
  for (const size of SIZES) {
    await browser.resize(size);
    for (const scheme of ['light', 'dark'] as Scheme[]) {
      await browser.setScheme(scheme);
      await browser.evaluate('window.scrollTo(0, 0)');
      // Nothing is wider than the screen.
      expect(
        await browser.evaluate<number>(
          'document.documentElement.scrollWidth - document.documentElement.clientWidth',
        ),
        `${name} at ${size.width}`,
      ).toBeLessThanOrEqual(0);
      if (SHOTS)
        writeFileSync(
          join(SHOTS, `account-github-${name}-${size.width}-${scheme}.png`),
          await browser.screenshot(),
        );
    }
  }
  await browser.setScheme('light');
  await browser.resize(SIZES[0]!);
}

describe.skipIf(!ready)('Account → Security: GitHub', () => {
  const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
    type: 'pkcs1',
    format: 'pem',
  }) as string;
  const client = `client-${randomBytes(8).toString('hex')}`;
  /** Ann on GitHub: her number, login and token, and the codes GitHub gave her. */
  const hub = {
    id: 583,
    login: 'ann-gh',
    token: `ghu_${randomBytes(16).toString('hex')}`,
    codes: new Set<string>(),
  };
  const asked: string[] = [];
  let folder: { path: string; cleanup: () => Promise<void> };
  let site: Server;
  let web: string;
  let cloud: Cloud;
  let browser: Chrome;
  const servers: { close(): Promise<void> }[] = [];
  /** The App's settings, for a server whose GitHub website is the stand-in. */
  const githubEnv = () => {
    const key = join(folder.path, `app-key-${randomBytes(3).toString('hex')}.pem`);
    writeFileSync(key, pem, { mode: 0o600 });
    chmodSync(key, 0o600);
    return {
      MYPI_GITHUB_WEB: web,
      MYPI_GITHUB_APP_ID: '4242',
      MYPI_GITHUB_APP_SLUG: 'mypi-acme',
      MYPI_GITHUB_APP_KEY_FILE: key,
      MYPI_GITHUB_APP_WEBHOOK_SECRET: `hook-${randomBytes(8).toString('hex')}`,
      MYPI_GITHUB_APP_CLIENT_ID: 'Iv1.acme',
      MYPI_GITHUB_APP_CLIENT_SECRET: client,
    };
  };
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
    if (url === 'https://api.github.com/user')
      return hers
        ? json({ id: hub.id, login: hub.login, type: 'User' })
        : json({ message: 'Bad credentials' }, 401);
    return json({ message: 'Not Found' }, 404);
  }) as typeof fetch;

  beforeAll(async () => {
    folder = await tempDir('mypi-dashboard-account-github-');
    // GitHub's website: "who are you" sends the person straight back with a code.
    site = createServer((req, res) => {
      const at = new URL(req.url ?? '/', 'http://x');
      let back = '';
      if (at.pathname === '/login/oauth/authorize') {
        const code = randomBytes(10).toString('hex');
        hub.codes.add(code);
        const state = at.searchParams.get('state') ?? '';
        back = `${at.searchParams.get('redirect_uri')}?${new URLSearchParams({ code, state }).toString()}`;
      }
      res.writeHead(back ? 302 : 404, back ? { location: back } : {}).end();
    });
    await new Promise<void>((done) => site.listen(0, '127.0.0.1', done));
    web = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
    cloud = await cloudServer(folder.path, {
      assets: DIST,
      fetch: api,
      githubEnv: githubEnv(),
      // "Sign in with GitHub" is on too, so a link is also a way to sign in here.
      github: { id: 'client-id', secret: `shh-${randomBytes(4).toString('hex')}` },
    });
    browser = await openChrome(SIZES[0]);
    if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
    for (const server of servers) await server.close().catch(() => {});
    await cloud?.close();
    await new Promise((done) => site?.close(done));
    await folder?.cleanup();
  });
  /** Load Account → Security afresh, signed in with this cookie. */
  const open = async (base: string, cookie: string) => {
    await browser.goto('about:blank');
    await browser.waitFor("location.href === 'about:blank'");
    await browser.cookie(base, 'mypi_s', cookie.replace(/^mypi_s=/, ''));
    await browser.goto(`${base}/app#/account/security`);
    await browser.waitFor(`${section}?.innerText.includes('Email and password')`);
  };

  it('links through GitHub and back, names the account, and unlinks after asking', async () => {
    const ann = await signUp(cloud, 'Ann');
    await open(cloud.base, ann.cookie);
    await browser.waitFor(`${row}?.innerText.includes('Not linked')`);
    const before = await rowText(browser);
    expect(before).toContain(KEEPS);
    expect(before).toContain(CLOUD);
    expect(await labels(browser)).toEqual(['Link GitHub']);
    await look(browser, 'not-linked');
    // The row asks for her password first, in place. Cancel takes her back to the button.
    await press(browser, 'Link GitHub');
    await browser.waitFor(`${row}?.innerText.includes(${JSON.stringify(WHY)})`);
    expect(await labels(browser)).toEqual(['Continue to GitHub', 'Cancel']);
    expect(
      await browser.evaluate<boolean>(
        `document.activeElement === ${row}.querySelector('input[type=password]')`,
      ),
    ).toBe(true);
    await look(browser, 'password-asks');
    await press(browser, 'Cancel');
    await browser.waitFor(`document.activeElement?.innerText === 'Link GitHub'`);
    // A wrong one is said in the row, and nothing goes to GitHub.
    await press(browser, 'Link GitHub');
    await browser.waitFor(`!!${row}.querySelector('input[type=password]')`);
    await answer(browser, 'not the password');
    await browser.waitFor(`${row}?.innerText.includes('The password is wrong.')`);
    expect(asked).toEqual([]);
    await look(browser, 'password-wrong');
    expect(browser.errors.splice(0)).toEqual([
      expect.stringMatching(/status of 400 .*\/account\/github\/link/),
    ]);
    // With it, the button goes to GitHub, which sends Ann back to this page, linked.
    await answer(browser, PASSWORD);
    await browser.waitFor(`${row}?.innerText.includes('Linked to GitHub as @ann-gh.')`);
    expect(await browser.evaluate<string>('location.hash')).toBe('#/account/security');
    expect(await labels(browser)).toEqual(['Link another', 'Unlink']);
    expect(await rowText(browser)).not.toContain(KEEPS);
    expect(asked).toEqual([`${web}/login/oauth/access_token`, 'https://api.github.com/user']);
    await look(browser, 'linked');
    // Bob comes back from GitHub as Ann's GitHub account: refused, in one sentence.
    const bob = await signUp(cloud, 'Bob');
    await open(cloud.base, bob.cookie);
    await browser.waitFor(`${row}?.innerText.includes('Not linked')`);
    await press(browser, 'Link GitHub');
    await browser.waitFor(`!!${row}.querySelector('input[type=password]')`);
    await answer(browser, PASSWORD);
    await browser.waitFor("document.body.innerText.includes('linked to another MyPi account')");
    expect(await browser.evaluate<string>("document.querySelector('.card').innerText")).toContain(
      'That GitHub account is linked to another MyPi account, so nothing changed.',
    );
    await look(browser, 'refused');
    // The page's own status (409) is the only thing the browser reports.
    expect(browser.errors.splice(0)).toEqual([
      expect.stringMatching(/status of 409 .*\/github\/connected\?/),
    ]);
    await open(cloud.base, ann.cookie);
    await browser.waitFor(`${row}?.innerText.includes('Linked to GitHub as @ann-gh.')`);
    // Link another asks first, with the password; Cancel changes nothing.
    await press(browser, 'Link another');
    await browser.waitFor(
      `${row}?.innerText.includes('Replace @ann-gh with another GitHub account?')`,
    );
    expect(await rowText(browser)).toContain(WHY);
    expect(await labels(browser)).toEqual(['Yes, link another', 'Cancel']);
    await look(browser, 'replace-asks');
    await press(browser, 'Cancel');
    // Unlink asks once, then the row says so.
    await press(browser, 'Unlink');
    await browser.waitFor(`${row}?.innerText.includes('Unlink @ann-gh?')`);
    await look(browser, 'unlink-asks');
    await press(browser, 'Yes, unlink');
    await browser.waitFor(`${row}?.innerText.includes('Not linked')`);
    expect(
      cloud.ctx.db.prepare("SELECT COUNT(*) AS n FROM identities WHERE provider = 'github'").get(),
    ).toEqual({ n: 0 });
    expect(browser.errors).toEqual([]);
  }, 120_000);

  it('on MyPi Cloud, says to set a password before GitHub can be unlinked', async () => {
    // Someone who signed up with GitHub: no password, and GitHub is how they sign in.
    const { db } = cloud.ctx;
    const octo = await createUser(db, { email: 'octo@example.com', name: 'Octo', password: null });
    provision(cloud.ctx, octo);
    db.prepare(
      "INSERT INTO identities(provider, subject, user, created, login) VALUES ('github', '777', ?, ?, 'octo')",
    ).run(String(octo.id), Date.now());
    const { token } = issueToken(db, String(octo.id), 'web', 'Browser');
    await open(cloud.base, `mypi_s=${token}`);
    await browser.waitFor(`${row}?.innerText.includes('Linked to GitHub as @octo.')`);
    expect(await rowText(browser)).toContain('To unlink it, set a password first.');
    expect(await labels(browser)).toEqual(['Link another']);
    await look(browser, 'no-password');
    // There is no password to ask for: the question alone.
    await press(browser, 'Link another');
    await browser.waitFor(`${row}?.innerText.includes('Replace @octo with')`);
    expect(await rowText(browser)).not.toContain(WHY);
    expect(await browser.evaluate<boolean>(`!${row}.querySelector('input')`)).toBe(true);
    expect(browser.errors).toEqual([]);
  }, 120_000);

  it('on MyPi Cloud without an App, Connect GitHub asks for the password too', async () => {
    const plain = await cloudServer(join(folder.path, 'plain'), {
      assets: DIST,
      fetch: api,
      github: { id: 'client-id', secret: `shh-${randomBytes(4).toString('hex')}` },
    });
    servers.push(plain);
    const chen = await signUp(plain, 'Chen');
    await open(plain.base, chen.cookie);
    await browser.waitFor(`${row}?.innerText.includes('Not linked')`);
    expect(await rowText(browser)).toContain(KEEPS);
    expect(await labels(browser)).toEqual(['Connect GitHub']);
    await press(browser, 'Connect GitHub');
    await browser.waitFor(`${row}?.innerText.includes(${JSON.stringify(WHY)})`);
    expect(await labels(browser)).toEqual(['Continue to GitHub', 'Cancel']);
    expect(browser.errors).toEqual([]);
  }, 120_000);

  it('on a team server: the row shows with an App, without the Cloud sentence, and not without one', async () => {
    for (const withApp of [true, false]) {
      const data = join(folder.path, withApp ? 'team-app' : 'team-plain');
      const team = await startServer({
        dir: join(data, 'server'),
        port: 0,
        name: 'Acme',
        assets: DIST,
        fetch: api,
        ...(withApp ? { githubEnv: githubEnv() } : {}),
      });
      servers.push(team);
      const base = `http://127.0.0.1:${team.port}`;
      const bob = await joinWithAccount(invite(data, base), {
        name: 'Bob',
        email: 'bob@example.com',
      });
      await open(base, bob.cookie);
      if (!withApp) {
        expect(await browser.evaluate<boolean>(`!${row}`)).toBe(true);
        expect(await browser.evaluate<string>(`${section}.innerText`)).not.toContain('GitHub');
        // A link made while this server had an App: Bob sees it, and can take it away.
        team.ctx.db
          .prepare(
            "INSERT INTO identities(provider, subject, user, created, login) SELECT 'github', '612', id, 1, 'bob-gh' FROM users WHERE email = 'bob@example.com'",
          )
          .run();
        await open(base, bob.cookie);
        await browser.waitFor(`${row}?.innerText.includes('Linked to GitHub as @bob-gh.')`);
        expect(await labels(browser)).toEqual(['Unlink']);
        await look(browser, 'team-no-app');
        await press(browser, 'Unlink');
        await browser.waitFor(`${row}?.innerText.includes('Unlink @bob-gh?')`);
        await press(browser, 'Yes, unlink');
        await browser.waitFor(`!${row}`);
        expect(team.ctx.db.prepare('SELECT COUNT(*) AS n FROM identities').get()).toEqual({ n: 0 });
        continue;
      }
      await browser.waitFor(`${row}?.innerText.includes('Not linked')`);
      const text = await rowText(browser);
      expect(text).toContain(KEEPS);
      expect(text).not.toContain(CLOUD);
      expect(await labels(browser)).toEqual(['Link GitHub']);
      await look(browser, 'team');
      // GitHub is no way to sign in here: no password is asked for.
      await press(browser, 'Link GitHub');
      await browser.waitFor(`${row}?.innerText.includes('Linked to GitHub as @ann-gh.')`);
      expect(await labels(browser)).toEqual(['Link another', 'Unlink']);
    }
    // A team server has no remote use unless its operator turns it on: the dashboard's question
    // for linked memories is answered 404 there, as before. Nothing else went wrong.
    expect(browser.errors.filter((error) => !/404 .*\/app\/api\/links$/.test(error))).toEqual([]);
  }, 120_000);
});
