// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { MeResponse, PushResult } from '@mypi/protocol';
import { chromePath, openChrome, type Chrome } from '../helpers/chrome.js';
import { ROOT } from '../helpers/cli.js';
import {
  app,
  cloudServer,
  note,
  op,
  signUp,
  v1,
  type Cloud,
  type Person,
} from '../helpers/cloud.js';
import { tempDir } from '../helpers/tmp.js';

// 0.20 in the dashboard, in a real browser: About you in the private workspace (notes about you,
// never the ones kept from a project), a team's Handbook tab, and a project without a git remote.
const DIST = join(ROOT, 'apps', 'dashboard', 'dist');
const ready = !!chromePath() && existsSync(join(DIST, 'index.html'));
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
let chrome: Chrome;
let team: { id: string; slug: string };
let book: string;
let personal: string;
let own: string;
const text = () => chrome.evaluate<string>('document.body.innerText');
const tabs = () =>
  chrome.evaluate<string[]>(
    "[...document.querySelectorAll('nav.tabs a')].map((a) => a.innerText.replace(/\\d+/g, '').trim())",
  );
const click = (selector: string, label: string) =>
  chrome.evaluate(
    `[...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.innerText.trim() === ${JSON.stringify(label)}).click()`,
  );
/** A fresh page: the app reads the person's workspaces once, when it loads. */
const open = async (hash: string) => {
  await chrome.goto('about:blank');
  await chrome.goto(`${server.base}/app${hash}`);
};
const push = async (ops: Record<string, unknown>[]) => {
  const res = await v1<{ results: PushResult[] }>(
    server.base,
    ann.token,
    'POST',
    'push',
    { ops },
    3,
  );
  expect(res.body.results.map((r) => r.error ?? 'ok')).toEqual(ops.map(() => 'ok'));
};
beforeAll(async () => {
  if (!ready) return;
  dir = await tempDir('mypi-dashboard-workspace-');
  server = await cloudServer(dir.path, { assets: DIST });
  ann = await signUp(server, 'Ann');
  // A computer with MyPi 0.20 asks for Ann's own project, and for her team's handbook.
  const mine = (await v1<MeResponse>(server.base, ann.token, 'GET', 'me', undefined, 3)).body;
  const me = mine.projects.find((p) => p?.remote === 'me:')!.id;
  await push([
    op(me, {
      kind: 'note',
      uid: 'p1',
      patch: note('Prefers short answers', { type: 'preference', scope: '' }),
    }),
    op(me, {
      kind: 'note',
      uid: 'k1.me',
      patch: note('Runs the robot tests on Fridays', {
        scope: 'github.com/acme/robot',
        scopeName: 'robot',
      }),
    }),
    op(me, {
      kind: 'summary',
      uid: 'e1',
      patch: {
        summary: 'Planned the release',
        decisions: [],
        openThreads: [],
        session: 's1',
        source: 'extract',
        scope: '',
      },
    }),
  ]);
  team = (await v1<typeof team>(server.base, ann.token, 'POST', 'teams', { name: 'Acme' }, 3)).body;
  book = (
    await v1<{ id: string }>(server.base, ann.token, 'POST', `teams/${team.id}/handbook`, {}, 3)
  ).body.id;
  await push([
    op(book, {
      kind: 'note',
      uid: 'h1',
      patch: note('We squash-merge every pull request', { type: 'convention' }),
    }),
  ]);
  const tool = { name: 'tool', remote: `gitroot:${'a'.repeat(40)}` };
  const made = await v1<{ id: string }>(server.base, ann.token, 'POST', 'projects', tool, 3);
  expect(made.status).toBe(200);
  own = made.body.id;
  const who = await app<{ teams: { slug: string; personal: boolean }[] }>(
    server.base,
    ann.cookie,
    'GET',
    'me',
  );
  personal = who.body.teams.find((t) => t.personal)!.slug;
  chrome = await openChrome();
  await chrome.cookie(server.base, 'mypi_s', ann.cookie.replace(/^mypi_s=/, ''));
}, 60_000);
afterAll(async () => {
  await chrome?.close();
  await server?.close();
  await dir?.cleanup();
});

describe.skipIf(!ready)('your private workspace and a team handbook in the dashboard', () => {
  it('shows notes about you on About you, never the notes kept from a project', async () => {
    await open(`#/t/${personal}/about`);
    await chrome.waitFor("document.body.innerText.includes('Prefers short answers')");
    expect(await tabs()).toEqual(['Projects', 'About you', 'Settings']);
    const page = await text();
    expect(page).toContain('1 note about you · 1 kept from projects · 1 session summary');
    expect(page).toContain('Only you see these.');
    expect(page).toContain('The people who run this server can read them.');
    expect(page).not.toContain('Runs the robot tests');
    expect(page).not.toContain('Planned the release');
    // A new note in your own project needs a scope: the dashboard offers no form for it.
    expect(await chrome.evaluate<boolean>("!!document.querySelector('form.add-note')")).toBe(false);
    expect(chrome.errors).toEqual([]);
  }, 60_000);

  it("lists and adds notes on a team's Handbook tab", async () => {
    await open(`#/t/${team.slug}/handbook`);
    await chrome.waitFor("document.body.innerText.includes('We squash-merge')");
    expect(await tabs()).toEqual(['Projects', 'Handbook', 'People', 'Invites', 'Settings']);
    expect(await text()).toContain(
      'Notes for the whole team, recalled in every project it shares.',
    );
    await chrome.evaluate(`(() => {
      const box = document.querySelector('form.add-note textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, 'Releases go out on Tuesdays');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await click('form.add-note button', 'Add note');
    await chrome.waitFor("document.body.innerText.includes('Releases go out on Tuesdays')");
    const stored = await app<{ notes: { text: string }[] }>(
      server.base,
      ann.cookie,
      'GET',
      `projects/${book}/notes`,
    );
    expect(stored.body.notes.map((n) => n.text)).toContain('Releases go out on Tuesdays');
    expect(chrome.errors).toEqual([]);
  }, 60_000);

  it('shows a project without a git remote in words, and links About you and the handbook', async () => {
    await open('#/projects');
    await chrome.waitFor("document.body.innerText.includes('tool')");
    const page = await text();
    expect(page).toContain('git, no remote');
    expect(page).not.toContain('gitroot:');
    const links = await chrome.evaluate<string[]>(
      "[...document.querySelectorAll('.workspace-head a')].map((a) => a.innerText.trim())",
    );
    expect(links).toEqual(expect.arrayContaining(['about you', 'handbook']));
    expect(chrome.errors).toEqual([]);
  }, 60_000);

  it('gives the command that moves a private project into a team, and no button (0.34.2)', async () => {
    await v1(server.base, ann.token, 'POST', 'teams', { name: 'Beta Works' }, 3);
    await open(`#/p/${own}/settings`);
    const command = "document.querySelector('.copy-field input')?.value";
    await chrome.waitFor(`${command} === 'mypi team share --team ${team.slug}'`);
    const page = await text();
    expect(page).toContain('Move to a team');
    expect(page).toContain(
      'You may keep some of this project’s notes to yourself, and only your computers know which.',
    );
    expect(page).toContain('In the project’s folder on one of them, run');
    const buttons = await chrome.evaluate<string[]>(
      "[...document.querySelectorAll('main button')].map((b) => b.innerText.trim())",
    );
    expect(buttons).toContain('Copy');
    expect(buttons.filter((label) => /move/i.test(label))).toEqual([]);
    // Another team is another command.
    await chrome.evaluate(`(() => {
      const box = document.querySelector('#move-team');
      box.value = [...box.options].find((o) => o.text === 'Beta Works').value;
      box.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await chrome.waitFor(`${command} === 'mypi team share --team beta-works'`);
    expect(chrome.errors).toEqual([]);
  }, 60_000);
});
