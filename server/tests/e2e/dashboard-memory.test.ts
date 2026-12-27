// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { MeResponse, PushResult } from '@mypi/protocol';
import { chromePath, openChrome, type Chrome } from '../helpers/chrome.js';
import { ROOT } from '../helpers/cli.js';
import { cloudServer, note, op, signUp, v1, type Cloud, type Person } from '../helpers/cloud.js';
import { tempDir } from '../helpers/tmp.js';

// 0.22 in a real browser: Memory (where you left off, learned recently), your session history with
// Forget, and a project's notes by topic as on your laptop. On a phone-sized screen too.
const DIST = join(ROOT, 'apps', 'dashboard', 'dist');
const ready = !!chromePath() && existsSync(join(DIST, 'index.html'));
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
let chrome: Chrome;
let robot: string;
const text = () => chrome.evaluate<string>('document.body.innerText');
const open = async (hash: string) => {
  await chrome.goto('about:blank');
  await chrome.goto(`${server.base}/app${hash}`);
};
const click = (selector: string, label: string) =>
  chrome.evaluate(
    `[...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.innerText.trim().startsWith(${JSON.stringify(label)})).click()`,
  );
const v3 = <T>(method: string, path: string, body?: unknown) =>
  v1<T>(server.base, ann.token, method, path, body, 3);
beforeAll(async () => {
  if (!ready) return;
  dir = await tempDir('mypi-dashboard-memory-');
  server = await cloudServer(dir.path, { assets: DIST });
  ann = await signUp(server, 'Ann');
  const me = (await v3<MeResponse>('GET', 'me')).body.projects.find((p) => p?.remote === 'me:')!.id;
  robot = (
    await v3<{ id: string }>('POST', 'projects', { name: 'robot', remote: 'github.com/acme/robot' })
  ).body.id;
  const pushed = await v3<{ results: PushResult[] }>('POST', 'push', {
    ops: [
      op(robot, { kind: 'note', uid: 'n1', patch: note('Calibrate the arm before each run') }),
      op(robot, { kind: 'note', uid: 'n2', patch: note('Lift boxes with both grippers') }),
      op(me, {
        kind: 'summary',
        uid: 'e1',
        patch: {
          goal: 'Fixed the gripper',
          summary: 'Found the force limit was too low and raised it.',
          decisions: ['Keep the limit at 40 N'],
          openThreads: ['Force limit on the second arm'],
          nextStep: 'Tune the force limit',
          scope: 'github.com/acme/robot',
          scopeName: 'robot',
          started: Date.now() - 3_600_000,
          ended: Date.now() - 1_800_000,
        },
      }),
    ],
  });
  expect(pushed.body.results.map((r) => r.error ?? 'ok')).toEqual(['ok', 'ok', 'ok']);
  await v3('PUT', `topics/${robot}`, { topics: [{ uid: 'n1', name: 'Calibration' }] });
  chrome = await openChrome();
  await chrome.cookie(server.base, 'mypi_s', ann.cookie.replace(/^mypi_s=/, ''));
}, 60_000);
afterAll(async () => {
  await chrome?.close();
  await server?.close();
  await dir?.cleanup();
});

describe.skipIf(!ready)('your memory on the dashboard', () => {
  it('shows where you left off and what you learned, with the computer', async () => {
    await open('#/memory');
    await chrome.waitFor("document.body.innerText.includes('Where you left off')");
    const page = await text();
    expect(page).toContain('Fixed the gripper');
    expect(page).toContain('Next: Tune the force limit');
    expect(page).toContain('Force limit on the second arm');
    expect(page).toContain("on Ann's laptop");
    expect(page).toContain('Calibrate the arm before each run');
    expect(page).toContain('Session history · 1');
    expect(chrome.errors).toEqual([]);
  }, 60_000);

  it("groups a project's notes by topic, as on your laptop", async () => {
    // Its notes are on Knowledge (0.29); the address from before still opens them.
    await open(`#/p/${robot}/notes`);
    await chrome.waitFor(`location.hash === ${JSON.stringify(`#/p/${robot}/knowledge`)}`);
    await chrome.waitFor("document.body.innerText.includes('Topics as on')");
    expect(await text()).toContain("Topics as on Ann's laptop");
    await click('.topic-chips a', 'Calibration');
    await chrome.waitFor(
      "!document.body.innerText.includes('Lift boxes') && document.body.innerText.includes('Calibrate the arm')",
    );
    await click('.topic-chips a', 'Unsorted');
    await chrome.waitFor(
      "document.body.innerText.includes('Lift boxes') && !document.body.innerText.includes('Calibrate the arm')",
    );
    expect(chrome.errors).toEqual([]);
  }, 60_000);

  it('forgets a session from your history after asking', async () => {
    await open('#/memory/history');
    await chrome.waitFor("document.body.innerText.includes('Fixed the gripper')");
    await click('.session button', 'Forget');
    await chrome.waitFor("document.body.innerText.includes('removed from all your computers')");
    await click('.session button', 'Forget it');
    await chrome.waitFor("!document.body.innerText.includes('Fixed the gripper')");
    const row = server.ctx.db.prepare("SELECT deleted FROM records WHERE uid = 'e1'").get() as {
      deleted: number;
    };
    expect(row.deleted).toBe(1);
    expect(chrome.errors).toEqual([]);
  }, 60_000);

  it('fits a phone-sized screen', async () => {
    const phone = await openChrome({ width: 390, height: 844, mobile: true });
    try {
      await phone.cookie(server.base, 'mypi_s', ann.cookie.replace(/^mypi_s=/, ''));
      await phone.goto(`${server.base}/app#/memory`);
      await phone.waitFor("document.body.innerText.includes('Learned recently')");
      const wide = await phone.evaluate<boolean>(
        'document.documentElement.scrollWidth > window.innerWidth + 1',
      );
      expect(wide).toBe(false);
      expect(phone.errors).toEqual([]);
    } finally {
      await phone.close();
    }
  }, 60_000);
});
