// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Agents in the middle of MyPi Cloud (0.39, STEP2B), in a real browser, with every computer of Ann's off: her experts from
// her own project, Yes and Not now, a name and words of her own, each written to the server as she chose. Each page is
// looked at in both schemes, 1280 and 390 wide: nothing cut off, no error. MYPI_UI_SHOTS=DIR saves each.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PushResult } from '../../vendor/mypi-protocol/src/index.js';
import { chromePath, openChrome, type Chrome, type Scheme } from '../helpers/chrome.js';
import { cloudServer, op } from '../helpers/cloud.js';
import { acme, type Acme, type Computer } from '../helpers/threads.js';
import { tempDir } from '../helpers/tmp.js';

const ROOT = resolve(import.meta.dirname, '..', '..');
const DIST = join(ROOT, 'apps', 'dashboard', 'dist');
const ready = !!chromePath() && existsSync(join(DIST, 'index.html'));
const SHOTS = process.env.MYPI_UI_SHOTS ? resolve(process.env.MYPI_UI_SHOTS) : null;
const SIZES = [
  { width: 1280, height: 860 },
  { width: 390, height: 844 },
];
let dir: { path: string; cleanup: () => Promise<void> };
let server: Awaited<ReturnType<typeof cloudServer>>;
let a: Acme;
let chrome: Chrome;
const j = (value: unknown) => JSON.stringify(value);
const has = (selector: string) => `!!document.querySelector(${j(selector)})`;
const main = async () =>
  (await chrome.evaluate<string>("document.querySelector('main').innerText")).replace(/\n+/g, '\n');
const says = (text: string) => `document.querySelector('main')?.innerText.includes(${j(text)})`;
async function press(words: string, within = 'main') {
  const found = `[...document.querySelectorAll(${j(within)} + ' :is(button, a)')].find((b) => b.innerText.trim() === ${j(words)} && !b.disabled)`;
  await chrome.waitFor(`!!${found}`);
  await chrome.evaluate(`${found}.click()`);
}
async function open(who: Computer, hash: string) {
  await chrome.cookie(server.base, 'mypi_s', who.who.cookie.replace(/^mypi_s=/, ''));
  await chrome.goto('about:blank');
  await chrome.waitFor("location.href === 'about:blank'");
  await chrome.goto(`${server.base}/app${hash}`);
  await chrome.waitFor(has('main h1, main .notice'));
}
async function look(name: string) {
  await chrome.waitFor("!document.querySelector('.toast')");
  for (const size of SIZES) {
    await chrome.resize(size);
    for (const scheme of ['light', 'dark'] as Scheme[]) {
      await chrome.setScheme(scheme);
      expect(
        await chrome.evaluate<number>(
          'document.documentElement.scrollWidth - document.documentElement.clientWidth',
        ),
        `${name} at ${size.width}`,
      ).toBeLessThanOrEqual(0);
      if (SHOTS)
        writeFileSync(
          join(SHOTS, `${name}-${scheme}-${size.width}.png`),
          await chrome.screenshot(),
        );
    }
  }
  await chrome.setScheme('light');
  await chrome.resize(SIZES[0]!);
  expect(chrome.errors, name).toEqual([]);
}
/** What the server keeps of one of Ann's experts now. */
const kept = (uid: string) =>
  JSON.parse(
    String(
      (
        server.ctx.db
          .prepare("SELECT data FROM records WHERE kind = 'expert' AND uid = ?")
          .get(uid) as { data: string }
      ).data,
    ),
  ) as Record<string, unknown>;
const T = 1_790_000_000_000;
const expert = (topicName: string, state: string, more: Record<string, unknown> = {}) => ({
  scope: 'github.com/acme/web',
  scopeName: 'web',
  topicName,
  summary: `${topicName}: what the notes of this topic say, in short.`,
  notes: ['n_1', 'n_2', 'n_3'],
  size: { notes: 5, sessions: 3, first: T - 9 * 86_400_000, last: T, used: 2 },
  reason: null,
  writtenAt: T,
  state,
  decided: state === 'proposed' ? null : T,
  name: null,
  slug: state === 'used' ? topicName.toLowerCase().replace(/\W+/g, '-') : null,
  own: null,
  chosenAt: T,
  ...more,
});

beforeAll(async () => {
  if (!ready) return;
  dir = await tempDir('mypi-dashboard-agents-');
  server = await cloudServer(dir.path, { assets: DIST, expertsFrom: 0 });
  a = await acme(server);
  // Ann's computer sent three of her experts before it went off.
  const mine = await a.ann.v1<{ projects: { id: string; remote: string }[] }>('GET', 'me');
  const own = mine.body.projects.find((p) => p?.remote === 'me:')!.id;
  const pushed = await a.ann.v1<{ results: PushResult[] }>('POST', 'push', {
    ops: [
      op(own, { kind: 'expert', uid: 'x_releases00000001', patch: expert('Releases', 'used') }),
      op(own, {
        kind: 'expert',
        uid: 'x_uploads000000001',
        patch: expert('Upload retries', 'proposed'),
      }),
      op(own, { kind: 'expert', uid: 'x_styles0000000001', patch: expert('Old styles', 'aside') }),
    ],
  });
  for (const result of pushed.body.results) if (!result.ok) throw new Error(result.error);
  await a.ann.app('POST', 'setup', { hidden: true });
  chrome = await openChrome(SIZES[0]);
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
}, 60_000);
afterAll(async () => {
  await chrome?.close();
  await server?.close();
  await dir?.cleanup();
});

describe.skipIf(!ready)('Ann’s experts, with every computer of hers off', () => {
  it('finds Agents in the rail, beside Work and Knowledge, with her experts in use and proposed', async () => {
    await open(a.ann, '#/');
    await press('Agents', '.shell-side');
    await chrome.waitFor(says('Releases'));
    const page = await main();
    expect(page).toContain('Your MyPi');
    expect(page).toContain('@releases');
    expect(page).toContain('Upload retries');
    expect(page).toContain('5 notes from 3 sessions');
    // Set aside stays folded.
    expect(page).toContain('Set aside (1)');
    await look('agents');
  });

  it('says yes to a proposal from here, and the server keeps her choice', async () => {
    await open(a.ann, '#/agents');
    await chrome.waitFor(says('Upload retries'));
    await press('Use it');
    await chrome.waitFor(`document.querySelector('.toast')?.innerText.includes('Upload retries')`);
    // It moved to those in use: nothing is proposed now.
    await chrome.waitFor(says('Nothing proposed now.'));
    expect(kept('x_uploads000000001')).toMatchObject({ state: 'used', slug: 'upload-retries' });
  });

  it('renames one and gives it her own words on its page', async () => {
    await open(a.ann, '#/agents/x_releases00000001');
    await chrome.waitFor(says('What agents see first'));
    await press('Rename');
    await chrome.evaluate(`(() => {
      const input = document.querySelector('#expert-name');
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      set.call(input, 'Release steps');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await press('Save');
    await chrome.waitFor(`document.querySelector('main h1')?.innerText === 'Release steps'`);
    expect(kept('x_releases00000001')).toMatchObject({
      name: 'Release steps',
      slug: 'release-steps',
    });
    await press('Change');
    await chrome.evaluate(`(() => {
      const box = document.querySelector('#expert-summary');
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      set.call(box, 'Tag from main after the smoke test. The Mac build goes last.');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await press('Save');
    await chrome.waitFor(says('The Mac build goes last.'));
    expect(kept('x_releases00000001')).toMatchObject({
      own: 'Tag from main after the smoke test. The Mac build goes last.',
    });
    await look('expert');
  });

  it('an address of no expert says so, and leads back', async () => {
    await open(a.ann, '#/agents/x_gone000000000001');
    await chrome.waitFor(says('This expert is not here'));
    // Ben, another person, never sees hers.
    await open(a.ben, '#/agents/x_releases00000001');
    await chrome.waitFor(says('This expert is not here'));
    expect(await main()).not.toContain('Release steps');
  });
});
