// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { chromePath, openChrome, type Chrome } from '../helpers/chrome.js';
import { ROOT } from '../helpers/cli.js';
import { cloudServer, signUp, type Cloud, type Person } from '../helpers/cloud.js';
import { tempDir } from '../helpers/tmp.js';

// Account → Invites, in a real browser: make a link, see how many of the 10 are used.
const DIST = join(ROOT, 'apps', 'dashboard', 'dist');
const ready = !!chromePath() && existsSync(join(DIST, 'index.html'));
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
let chrome: Chrome;
beforeAll(async () => {
  if (!ready) return;
  dir = await tempDir('mypi-invite-page-');
  server = await cloudServer(dir.path, { assets: DIST });
  ann = await signUp(server, 'Ann');
  chrome = await openChrome();
  await chrome.cookie(server.base, 'mypi_s', ann.cookie.replace(/^mypi_s=/, ''));
}, 60_000);
afterAll(async () => {
  await chrome?.close();
  await server?.close();
  await dir?.cleanup();
});

describe.skipIf(!ready)('inviting people from the dashboard', () => {
  it('makes a link and says how many of the 10 are used', async () => {
    await chrome.goto(`${server.base}/app#/account/invites`);
    await chrome.waitFor("document.body.innerText.includes('0 of 10 used')");
    expect(await chrome.evaluate<string>('document.body.innerText')).toContain('0 of 50 used');
    await chrome.evaluate(
      "[...document.querySelectorAll('button')].find((b) => b.innerText === 'Create invite link' && b.closest('section')?.innerText.includes('Invite people')).click()",
    );
    await chrome.waitFor("document.body.innerText.includes('1 of 10 used')");
    const link = await chrome.evaluate<string>(
      "[...document.querySelectorAll('input')].map((i) => i.value).find((v) => v.includes('/i/mpi_')) ?? ''",
    );
    expect(link).toMatch(/\/i\/mpi_[\w-]{32}$/);
    expect(await chrome.evaluate<string>('document.body.innerText')).toContain('Open link');
    expect(chrome.errors).toEqual([]);
  }, 60_000);
});
