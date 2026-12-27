// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { chromePath, openChrome, type Chrome } from '../helpers/chrome.js';
import { CLIENT, haveClient, mypi, ROOT, testEnv, type Env } from '../helpers/cli.js';
import { cloudServer, signUp, type Cloud, type Person } from '../helpers/cloud.js';
import { gitRepo, tempDir } from '../helpers/tmp.js';

// 0.23 in a real browser on a phone-sized screen: a paired browser starts a Claude Code session on
// the computer (a stand-in for `claude`, from the client's tests), sees it answer, allows what it
// asks before running a command, and finds it on the cloud's Sessions page with its agent. What
// the session says passes through and is kept nowhere on the server.
const DIST = join(ROOT, 'apps', 'dashboard', 'dist');
const FAKES = join(CLIENT, 'tests', 'helpers', 'fake-agents.ts');
const ready =
  haveClient && !!chromePath() && existsSync(join(DIST, 'computer.html')) && existsSync(FAKES);
const CANARY = ['canary', 'agent', Date.now().toString(36)].join('-');
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
let env: Env;
let repo: string;
let link = '';
let session = '';
let phone: Chrome;
beforeAll(async () => {
  if (!ready) return;
  dir = await tempDir('mypi-remote-agent-');
  server = await cloudServer(dir.path, { assets: DIST });
  ann = await signUp(server, 'Ann');
  const { fakeAgents, CLAUDE_SESSION } = (await import(FAKES)) as {
    fakeAgents: (root: string, agents: Record<string, { run: string }>) => string;
    CLAUDE_SESSION: string;
  };
  const bin = fakeAgents(dir.path, { claude: { run: CLAUDE_SESSION } });
  // Only the stand-in, node and the system: never a real Claude Code.
  env = testEnv(join(dir.path, 'ann'), {
    PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`,
    MYPI_TEAM_KEYRING: 'off',
    BROWSER: join(ROOT, 'tests', 'helpers', 'fake-browser.mjs'),
    FAKE_COOKIE: ann.cookie,
  });
  mkdirSync(env.HOME, { recursive: true });
  repo = await gitRepo(join(dir.path, 'projects', 'api'), { 'README.md': '# api\n' });
  await mypi(env, repo, 'setup', '--local');
  await mypi(env, repo, 'remember', '--project', 'Run the tests with npm test');
  await mypi(env, repo, 'settings', 'learn-from-claude-code', 'on');
  expect(await mypi(env, repo, 'login', server.base)).toContain('Signed in');
  expect(await mypi(env, repo, 'remote', 'on', '--sessions')).toContain('(connected)');
}, 180_000);
afterAll(async () => {
  await phone?.close();
  if (env) await mypi(env, repo, 'daemon', 'stop').catch(() => {});
  await server?.close();
  await dir?.cleanup();
});
const type = (selector: string, text: string) => `(() => {
  const field = document.querySelector(${JSON.stringify(selector)});
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(field, ${JSON.stringify(text)});
  field.dispatchEvent(new Event('input', { bubbles: true }));
})()`;
const click = (label: string) =>
  `[...document.querySelectorAll('button')].find((b) => b.innerText.trim() === ${JSON.stringify(label)} && !b.disabled).click()`;

describe.skipIf(!ready)('a Claude Code session from a paired browser', () => {
  it('starts on the computer with the agent picked, and answers', async () => {
    phone = await openChrome({ width: 390, height: 844, mobile: true });
    await phone.cookie(server.base, 'mypi_s', ann.cookie.replace(/^mypi_s=/, ''));
    await phone.goto(`${server.base}/app/pair`);
    const code = await phone.waitFor<string>("document.querySelector('[data-code]')?.dataset.code");
    expect(await mypi(env, repo, 'remote', 'pair', code)).toContain('Paired:');
    await phone.waitFor("location.pathname.startsWith('/app/computer/')");
    link = await phone.evaluate<string>("location.pathname.split('/')[3]");
    await phone.evaluate("location.hash = '#/sessions/new'");
    // The agent is picked first; a computer with only Pi would show no choice.
    await phone.waitFor("!!document.querySelector('input[name=agent][value=claude-code]')", 30_000);
    await phone.evaluate("document.querySelector('input[name=agent][value=claude-code]').click()");
    await phone.evaluate(type('.new-session textarea', `Hello ${CANARY}`));
    await phone.evaluate(click('Start'));
    await phone.waitFor("location.hash.startsWith('#/sessions/claude')", 30_000);
    session = await phone.evaluate<string>("decodeURIComponent(location.hash.split('/')[2])");
    expect(session).toMatch(/^claude:[\w-]+$/);
    await phone.waitFor(`document.body.innerText.includes('You said: Hello ${CANARY}')`, 60_000);
    const page = await phone.evaluate<string>('document.body.innerText');
    expect(page).toContain('Claude Code');
    // Claude Code takes a message between turns: no "Send now" there.
    expect(page).not.toContain('Send now');
    expect(
      await phone.evaluate<number>('document.documentElement.scrollWidth'),
    ).toBeLessThanOrEqual(391);
    expect(phone.errors).toEqual([]);
  }, 180_000);

  it('asks before a command; Allow runs it', async () => {
    await phone.evaluate(
      "[...document.querySelectorAll('label')].find((l) => l.innerText.includes('Ask before commands')).querySelector('input').click()",
    );
    await phone.waitFor(
      "[...document.querySelectorAll('label')].find((l) => l.innerText.includes('Ask before commands'))?.querySelector('input').checked",
    );
    await phone.evaluate(
      type('textarea[aria-label="Message to the session"]', 'please make a file'),
    );
    await phone.evaluate(click('Send'));
    await phone.waitFor("document.body.innerText.includes('touch made.txt')", 60_000);
    await phone.waitFor(
      "[...document.querySelectorAll('button')].some((b) => b.innerText.trim() === 'Allow')",
      60_000,
    );
    await phone.evaluate(click('Allow'));
    for (let i = 0; i < 100 && !existsSync(join(repo, 'made.txt')); i++)
      await new Promise((r) => setTimeout(r, 200));
    expect(existsSync(join(repo, 'made.txt'))).toBe(true);
    expect(phone.errors).toEqual([]);
  }, 120_000);

  it("is on the cloud's Work page with its agent, and nothing of it stays on the server", async () => {
    await phone.goto(`${server.base}/app#/work?kind=sessions&agent=claude-code`);
    await phone.waitFor(
      `!!document.querySelector('a[href*=${JSON.stringify(`#/sessions/${encodeURIComponent(session)}`)}]')`,
      30_000,
    );
    expect(await phone.evaluate<string>('document.body.innerText')).toContain('Claude Code');
    expect(phone.errors).toEqual([]);
    await phone.goto(
      `${server.base}/app/computer/${link}#/sessions/${encodeURIComponent(session)}`,
    );
    await phone.waitFor(
      "[...document.querySelectorAll('button')].some((b) => b.innerText.trim() === 'End')",
      30_000,
    );
    await phone.evaluate(click('End'));
    server.ctx.db.exec('PRAGMA wal_checkpoint(PASSIVE)');
    const files = readdirSync(join(dir.path, 'server'), { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => join(e.parentPath, e.name));
    for (const file of files) expect(readFileSync(file).includes(CANARY)).toBe(false);
  }, 120_000);
});
