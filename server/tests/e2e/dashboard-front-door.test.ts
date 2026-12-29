// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// An operator sets up the front door on their page, in a real browser (0.35.1): the keys for signing in
// with GitHub, who runs the server, who may sign up; then answers a request and raises a team. GitHub
// is a stand-in. A stranger's browser sees what comes of it.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromePath, openChrome, type Chrome } from '../helpers/chrome.js';
import { ROOT } from '../helpers/cli.js';
import { cloudServer, newOperator, v1, type Cloud, type Person } from '../helpers/cloud.js';
import { standInGitHub, type GitHubStandIn } from '../helpers/github.js';
import { postForm } from '../helpers/team.js';
import { tempDir } from '../helpers/tmp.js';

const DIST = join(ROOT, 'apps', 'dashboard', 'dist');
const ready = !!chromePath() && existsSync(join(DIST, 'index.html'));
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let gh: GitHubStandIn;
let ann: Person;
let chrome: Chrome;
/** A section of the page by its heading. */
const section = (title: string) =>
  `[...document.querySelectorAll('section')].find((s) => s.querySelector('h2')?.innerText === ${JSON.stringify(title)})`;
const press = (title: string, button: string) =>
  chrome.evaluate(
    `[...${section(title)}.querySelectorAll('button')].find((b) => b.innerText === ${JSON.stringify(button)}).click()`,
  );
/** Type into a field, as React hears it. */
const type = (title: string, label: string, value: string) =>
  chrome.evaluate(`(() => {
    const field = [...${section(title)}.querySelectorAll('label')].find((l) => l.innerText.startsWith(${JSON.stringify(label)}));
    const input = field.querySelector('input, textarea');
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value').set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
const says = (title: string, words: string) =>
  chrome.waitFor(`${section(title)}?.innerText.includes(${JSON.stringify(words)})`);
const front = () => fetch(`${server.base}/`).then((res) => res.text());

describe.skipIf(!ready)('the front door, from the Operator page', () => {
  beforeAll(async () => {
    dir = await tempDir('mypi-operator-door-');
    gh = standInGitHub();
    server = await cloudServer(dir.path, { assets: DIST, fetch: gh.fetch });
    ann = await newOperator(server, 'Ann');
    chrome = await openChrome({ width: 1280, height: 900 });
    await chrome.cookie(server.base, 'mypi_s', ann.cookie.replace(/^mypi_s=/, ''));
    await chrome.goto(`${server.base}/app#/operator`);
    await says('Sign in with GitHub', 'a new OAuth app on GitHub');
  }, 60_000);
  afterAll(async () => {
    await chrome?.close();
    await server?.close();
    await dir?.cleanup();
  });

  it('Open waits for the keys and a name, and says so', async () => {
    const door = section('Who may sign up');
    expect(await chrome.evaluate(`${door}.querySelector('input[value=open]').disabled`)).toBe(true);
    await says('Who may sign up', 'First: Set up “Sign in with GitHub” below.');
    await says('Who may sign up', 'Say who runs this server, below.');
    // The address to enter at GitHub, ready to copy.
    expect(
      await chrome.evaluate(
        `[...${section('Sign in with GitHub')}.querySelectorAll('input[readonly]')].map((i) => i.value)`,
      ),
    ).toEqual([server.base, `${server.base}/auth/github/callback`]);
  });

  it('pasted keys work at once, and the secret is not on the page afterwards', async () => {
    const wrong = 'Ov23liWrongWrongWron';
    await type('Sign in with GitHub', 'Client ID', wrong);
    await type('Sign in with GitHub', 'Client secret', gh.keys.secret);
    await press('Sign in with GitHub', 'Save the keys');
    await says('Sign in with GitHub', 'GitHub does not know these two keys.');
    await type('Sign in with GitHub', 'Client ID', gh.keys.id);
    await press('Sign in with GitHub', 'Save the keys');
    await says('Sign in with GitHub', 'It is set up');
    await says('Sign in with GitHub', gh.keys.id);
    const held = await chrome.evaluate<string>(
      "document.documentElement.outerHTML + [...document.querySelectorAll('input')].map((i) => i.value).join('\\n')",
    );
    expect(held).not.toContain(gh.keys.secret);
    expect(await fetch(`${server.base}/signin`).then((res) => res.text())).toContain(
      'Continue with GitHub',
    );
  });

  it('with a name, Open can be chosen, and a stranger comes in', async () => {
    await type('Who runs this server', 'Name', 'Acme Hosting');
    await press('Who runs this server', 'Save');
    const open = `${section('Who may sign up')}.querySelector('input[value=open]')`;
    await chrome.waitFor(`${open} && !${open}.disabled`);
    await chrome.evaluate(`${open}.click()`);
    await press('Who may sign up', 'Save');
    // The page said "Saved." for the name too, so that word says nothing here.
    await expect
      .poll(front, { timeout: 15_000 })
      .toContain('MyPi gets your name and email address from GitHub');
    expect(await fetch(`${server.base}/privacy`).then((res) => res.text())).toContain(
      'Acme Hosting runs MyPi Cloud.',
    );
    const trip = await gh.trip(server.base, gh.person('octo'), { new: '1' });
    expect(trip.back.status).toBe(303);
  });

  it('a request is answered with a code that works', async () => {
    const sent = await postForm(`${server.base}/contact`, {
      ...{ name: 'Chen', email: 'chen@acme.example', company: 'Acme' },
      ...{ people: '50', place: 'cloud', message: 'We are twenty.\nHow do we start?' },
    });
    expect(sent.status).toBe(303);
    await chrome.reload();
    await says('Reach out', 'We are twenty.');
    await press('Reach out', 'Make a code');
    const area = `${section('Reach out')}.querySelector('textarea')`;
    await chrome.waitFor(`${area}?.value.includes('Here is a code')`);
    const text = await chrome.evaluate<string>(`${area}.value`);
    expect(text).toContain('Hello Chen,');
    expect(text).toContain('> We are twenty.\n> How do we start?');
    const link = /http\S+\/signup\?code=(\S+)/.exec(text)!;
    const page = await fetch(link[0]).then((res) => res.text());
    expect(page).toContain(`value="${link[1]}"`);
    const made = await postForm(`${server.base}/signup`, {
      ...{ name: 'Chen', email: 'chen@acme.example', password: 'correct horse battery' },
      code: link[1]!,
    });
    expect(made.status).toBe(303);
    expect(
      await chrome.evaluate(`${section('Reach out')}.querySelector('a[href^="mailto:"]').href`),
    ).toMatch(/^mailto:chen@acme\.example\?subject=MyPi%20for%20Acme&body=Hello%20Chen/);
    // Answered, it goes to the others that were.
    await press('Reach out', 'Answered');
    await says('Reach out', 'Answered (1)');
    expect(await chrome.evaluate(`${section('Reach out')}.querySelector('details').open`)).toBe(
      false,
    );
    await chrome.evaluate(`${section('Reach out')}.querySelector('summary').click()`);
    await press('Reach out', 'Delete');
    await press('Reach out', 'Yes, delete it');
    await says('Reach out', 'Nobody has written yet.');
  });

  it('a team is raised by its address', async () => {
    const team = (
      await v1<{ slug: string }>(server.base, ann.token, 'POST', 'teams', { name: 'Acme Web' })
    ).body.slug;
    await type('Team size', 'Team', `${server.base}/app#/t/${team}/people`);
    await type('Team size', 'People, at most', '30');
    await press('Team size', 'Change');
    await says('Team size', '1 of 30 people');
    await press('Team size', 'As any team');
    await chrome.waitFor(`!${section('Team size')}.innerText.includes('of 30')`);
  });

  it('removing the keys asks first, says who is locked out, and closes the open door', async () => {
    await chrome.reload();
    await says('Sign in with GitHub', 'It is set up');
    await press('Sign in with GitHub', 'Remove');
    await says('Sign in with GitHub', '1 person can sign in only with GitHub');
    await press('Sign in with GitHub', 'Yes, remove them');
    await says('Sign in with GitHub', 'a new OAuth app on GitHub');
    await chrome.waitFor(
      "document.body.innerText.includes('Sign-up is back to “With a code”, since Open needs GitHub.')",
    );
    await chrome.waitFor(
      `${section('Who may sign up')}.querySelector('input[value=code]').checked`,
    );
    expect(await front()).toContain('For now you need a code');
    // One refused paste is all that went wrong.
    expect(chrome.errors.filter((line) => !line.includes('400 (Bad Request)'))).toEqual([]);
  });
});
