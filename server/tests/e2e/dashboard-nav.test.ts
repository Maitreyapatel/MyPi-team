// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromePath, openChrome, type Chrome } from '../helpers/chrome.js';
import { ABOUT } from '../../packages/platform/src/about.js';
import { ROOT } from '../helpers/cli.js';
import {
  cloudServer,
  newAccount,
  signInComputer,
  signUp,
  type Cloud,
  type Person,
} from '../helpers/cloud.js';
import { fakeLink } from '../helpers/links.js';
import { tempDir } from '../helpers/tmp.js';

// The dashboard's shell and pages in a real browser: Today, Work, Teams (making one lands on its
// Invites tab), Account's tabs (the password form only behind its button), a new account's Get
// started, Get started asking to pair with a computer online, and the guide to Today.
// MYPI_UI_SHOTS=DIR saves those two Todays there.
const DIST = join(ROOT, 'apps', 'dashboard', 'dist');
const ready = !!chromePath() && existsSync(join(DIST, 'index.html'));
const SHOTS = process.env.MYPI_UI_SHOTS ? resolve(process.env.MYPI_UI_SHOTS) : null;
const INSTALL = 'https://mypi.example.com/install.sh';
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
let chrome: Chrome;
const text = () => chrome.evaluate<string>('document.body.innerText');
const click = (selector: string, label: string) =>
  chrome.evaluate(
    `[...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.innerText.trim() === ${JSON.stringify(label)}).click()`,
  );
beforeAll(async () => {
  if (!ready) return;
  dir = await tempDir('mypi-dashboard-nav-');
  // A server that names an installer, as MyPi Cloud does: Get started shows its line.
  server = await cloudServer(dir.path, { assets: DIST, installUrl: INSTALL });
  ann = await signUp(server, 'Ann');
  chrome = await openChrome();
  await chrome.cookie(server.base, 'mypi_s', ann.cookie.replace(/^mypi_s=/, ''));
}, 60_000);
afterAll(async () => {
  await chrome?.close();
  await server?.close();
  await dir?.cleanup();
});

describe.skipIf(!ready)("the dashboard's shell and pages", () => {
  it('goes everywhere from the rail', async () => {
    await chrome.goto(`${server.base}/app#/`);
    await chrome.waitFor("document.querySelector('main h1')?.innerText === 'Today'");
    await chrome.waitFor("document.body.innerText.includes('Needs you')");
    const links = (selector: string) =>
      chrome.evaluate<string[]>(
        `[...document.querySelectorAll(${JSON.stringify(selector)})].map((a) => a.innerText.split('\\n')[0].trim())`,
      );
    // The places, as on each computer's page; no Sessions without a computer, and no Ask MyPi.
    expect(await links('.shell-side nav[aria-label="Places"] a')).toEqual([
      'Today',
      'Work',
      'Research runs',
      'Knowledge',
      'Agents',
      'Search',
    ]);
    expect(await links('.shell-side .shell-foot a')).toEqual(['Teams', 'Help', 'Ann']);
    expect(await chrome.evaluate<boolean>("!!document.querySelector('.shell-ask, .rail')")).toBe(
      false,
    );
    expect(
      await chrome.evaluate<string>(
        `document.querySelector('.shell-side a[aria-current="page"]')?.innerText.split('\\n')[0]`,
      ),
    ).toBe('Today');
    // Work (0.29): runs and sessions in one list. Runs is the same list, of runs alone.
    await click('.shell-side nav[aria-label="Places"] a', 'Work');
    await chrome.waitFor("document.querySelector('main h1')?.innerText === 'Work'");
    await chrome.waitFor("document.body.innerText.includes('No runs or sessions yet.')");
    expect(await chrome.evaluate<string>('location.hash')).toBe('#/work');
    await click('.shell-side nav[aria-label="Places"] a', 'Research runs');
    await chrome.waitFor("location.hash === '#/work?kind=runs'");
    // Each list is called on its page as it is in the rail.
    await chrome.waitFor("document.querySelector('main h1')?.innerText === 'Research runs'");
    await chrome.waitFor("document.querySelector('.work-filters select')?.value === 'runs'");
    expect(
      await chrome.evaluate<string>(
        `document.querySelector('.shell-side a[aria-current="page"]')?.innerText.split('\\n')[0]`,
      ),
    ).toBe('Research runs');
    // An address from before 0.29 opens where its page is now.
    await chrome.goto(`${server.base}/app#/sessions`);
    await chrome.waitFor("location.hash === '#/work?kind=sessions'");
    await chrome.waitFor("document.querySelector('main h1')?.innerText === 'Sessions'");
    await click('.shell-side nav[aria-label="Places"] a', 'Knowledge');
    await chrome.waitFor("document.querySelector('main h1')?.innerText === 'Knowledge'");
    // Agents (0.39): a place of its own, as Work and Knowledge are.
    await click('.shell-side nav[aria-label="Places"] a', 'Agents');
    await chrome.waitFor("document.querySelector('main h1')?.innerText === 'Agents'");
    expect(await chrome.evaluate<string>('location.hash')).toBe('#/agents');
    await click('.shell-side nav[aria-label="Places"] a', 'Search');
    await chrome.waitFor("!!document.querySelector('main form[role=search] input')");
    // The next test starts on Teams.
    await click('.shell-side .shell-foot a', 'Teams');
    await chrome.waitFor("document.querySelector('main h1')?.innerText === 'Teams'");
    expect(chrome.errors).toEqual([]);
  }, 60_000);

  it('makes a team on Teams and opens its Invites tab', async () => {
    await click('button', 'New team');
    await chrome.waitFor("!!document.querySelector('form.new-team input')");
    await chrome.evaluate(`(() => {
      const input = document.querySelector('form.new-team input');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Harbour');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await click('form.new-team button', 'Create team');
    await chrome.waitFor("location.hash.endsWith('/invites')");
    await chrome.waitFor("document.querySelector('h1')?.innerText === 'Harbour'");
    const tabs = await chrome.evaluate<string[]>(
      "[...document.querySelectorAll('nav.tabs a')].map((a) => a.innerText.replace(/\\d+/g, '').trim())",
    );
    expect(tabs).toEqual(['Projects', 'People', 'Invites', 'Settings']);
    expect(await text()).toContain('Create invite link');
    expect(chrome.errors).toEqual([]);
  }, 60_000);

  it("keeps the password form behind its button on Account's Security tab", async () => {
    await chrome.goto(`${server.base}/app#/account/security`);
    await chrome.waitFor("document.body.innerText.includes('How you sign in')");
    expect(
      await chrome.evaluate<number>("document.querySelectorAll('input[type=password]').length"),
    ).toBe(0);
    await click('button', 'Change password');
    await chrome.waitFor("document.querySelectorAll('input[type=password]').length === 2");
    await click('button', 'Cancel');
    await chrome.waitFor("document.querySelectorAll('input[type=password]').length === 0");
    const tabs = await chrome.evaluate<string[]>(
      "[...document.querySelectorAll('nav.tabs a')].map((a) => a.innerText.trim())",
    );
    expect(tabs).toEqual(['Profile', 'Security', 'Computers', 'Invites', 'Your data']);
    expect(chrome.errors).toEqual([]);
  }, 60_000);
  it('shows a new account Get started in three steps, with no computer to open yet', async () => {
    // No computer signed in: nothing is done, and the goal step cannot open a computer's page.
    const cat = await newAccount(server, 'Cat');
    await chrome.cookie(server.base, 'mypi_s', cat.cookie.replace(/^mypi_s=/, ''));
    // A fresh load, as Cat (an address that differs only after # would not load the page again).
    await chrome.goto('about:blank');
    await chrome.goto(`${server.base}/app#/`);
    await chrome.waitFor("document.querySelector('.shell-foot')?.innerText.includes('Cat')");
    await chrome.waitFor("document.querySelector('main h1')?.innerText === 'Today'");
    await chrome.waitFor("!!document.querySelector('section.get-started li')");
    const steps = await chrome.evaluate<
      { label: string; done: boolean; commands: string[]; links: string[] }[]
    >(
      `[...document.querySelectorAll('section.get-started ol > li')].map((li) => ({
        label: li.querySelector('strong').firstChild.textContent,
        done: li.classList.contains('done'),
        commands: [...li.querySelectorAll('.copy-line code')].map((c) => c.innerText),
        links: [...li.querySelectorAll('a')].map((a) => a.innerText + ' ' + a.getAttribute('href')),
      }))`,
    );
    expect(steps).toEqual([
      {
        label: 'Install',
        done: false,
        commands: [`curl -fsSL ${INSTALL} | sh`, `mypi login ${server.base}`],
        links: ['More /docs/install'],
      },
      {
        label: 'An agent to do the work',
        done: false,
        commands: ['claude auth login', 'codex login'],
        links: ['More /docs/get-started'],
      },
      {
        label: 'Your team',
        done: false,
        commands: ['mypi team share'],
        links: ['Make a team #/teams', 'More /docs/team'],
      },
      {
        label: 'Pick a repository and a goal',
        done: false,
        commands: ['mypi try'],
        links: ['More /docs/get-started'],
      },
    ]);
    const card = await chrome.evaluate<string>(
      "document.querySelector('section.get-started').innerText",
    );
    expect(card).toContain('0 of 4 done');
    // What MyPi is, until the first step is done.
    expect(card).toContain(ABOUT.lead);
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true });
      await chrome.resize({ width: 1280, height: 800, mobile: false });
      writeFileSync(join(SHOTS, 'today-start-no-computer.png'), await chrome.screenshot(true));
    }
    expect(chrome.errors).toEqual([]);
  }, 60_000);

  it('asks to pair with a computer online that this browser is not paired with', async () => {
    // Dee signed in a computer and turned remote use on there, but never paired this browser.
    const dee = await newAccount(server, 'Dee');
    const { token } = await signInComputer(server.base, dee.cookie, 'Test laptop (mypi)');
    const computer = await fakeLink(server.base, token, {
      memory: 'Personal',
      ops: ['today', 'research/goals', 'research/launch'],
    });
    const stream = await computer.open();
    try {
      await chrome.cookie(server.base, 'mypi_s', dee.cookie.replace(/^mypi_s=/, ''));
      await chrome.goto('about:blank');
      await chrome.goto(`${server.base}/app#/`);
      await chrome.waitFor("document.querySelector('.shell-foot')?.innerText.includes('Dee')");
      const goal = `[...document.querySelectorAll('section.get-started ol > li')].find((li) => li.querySelector('strong').firstChild.textContent === 'Pick a repository and a goal')`;
      const pair = `[...(${goal}?.querySelectorAll('a') ?? [])].find((a) => a.innerText === 'Pair')`;
      await chrome.waitFor(`!!${pair}`, 30_000);
      expect(await chrome.evaluate<string>(`${goal}.querySelector('p').innerText`)).toContain(
        'MyPi finds goals it can measure, shows their noise, and starts a small run. Pair this browser with Test laptop to pick a goal from here.',
      );
      // Where the dashboard sends people to pair; `mypi try` stays beside it.
      expect(await chrome.evaluate<string>(`${pair}.getAttribute('href')`)).toBe(
        `/app/pair?for=${computer.link}`,
      );
      expect(
        await chrome.evaluate<string[]>(
          `[...${goal}.querySelectorAll('.copy-line code')].map((c) => c.innerText)`,
        ),
      ).toEqual(['mypi try']);
      if (SHOTS) {
        mkdirSync(SHOTS, { recursive: true });
        await chrome.resize({ width: 1280, height: 800, mobile: false });
        writeFileSync(join(SHOTS, 'today-start-pair-1280.png'), await chrome.screenshot(true));
        await chrome.resize({ width: 390, height: 844, mobile: true });
        writeFileSync(join(SHOTS, 'today-start-pair-390.png'), await chrome.screenshot(true));
        await chrome.resize({ width: 1280, height: 800, mobile: false });
      }
      expect(chrome.errors).toEqual([]);
    } finally {
      await stream.close();
    }
  }, 60_000);

  it("serves the guide to Today, in the client's Help order", async () => {
    await chrome.goto(`${server.base}/docs/welcome`);
    await chrome.waitFor("!!document.querySelector('main.paper h2')");
    const guides = await chrome.evaluate<string[]>(
      "[...document.querySelectorAll('nav.help-nav a')].map((a) => a.innerText)",
    );
    expect(guides.slice(0, 7)).toEqual([
      'Welcome to MyPi',
      'Get started',
      'Install',
      'Today',
      'Research runs',
      // 0.33: the evidence card's guide, after Research runs, as in the client's Help.
      'Evidence',
      'Knowledge',
    ]);
    // Welcome links to it, and the link opens it.
    const link = `[...document.querySelectorAll('main.paper a')].find((a) => a.getAttribute('href') === '/docs/today')`;
    await chrome.waitFor(`!!${link}`);
    await chrome.evaluate(`${link}.click()`);
    await chrome.waitFor("location.pathname === '/docs/today'");
    await chrome.waitFor("document.querySelector('main.paper h2')?.innerText === 'Today'");
    expect(chrome.errors).toEqual([]);
  }, 60_000);
});
