// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { joinTeam } from '@mypi/platform';
import { push } from '../../packages/platform/src/records.js';
import { chromePath, openChrome, type Chrome, type Scheme } from '../helpers/chrome.js';
import { ROOT } from '../helpers/cli.js';
import { app, cloudServer, signUp, v1, type Cloud, type Person } from '../helpers/cloud.js';
import { tempDir } from '../helpers/tmp.js';

// One note on a page of its own (0.34): the page a rule from a GitHub review links to. It shows
// the note, where it applies, the team's three numbers and who it is by, with what you may do as
// Knowledge has it. The rule is added here as a review would add it: by its author, from
// `github`. MYPI_UI_SHOTS=DIR saves the page in each state, light and dark, 1280 and 390 wide.
const DIST = join(ROOT, 'apps', 'dashboard', 'dist');
const ready = !!chromePath() && existsSync(join(DIST, 'index.html'));
const SHOTS = process.env.MYPI_UI_SHOTS ? resolve(process.env.MYPI_UI_SHOTS) : null;
const SIZES = [
  { width: 1280, height: 900 },
  { width: 390, height: 844, mobile: true },
];
const PAGE = "document.querySelector('section.note-page')";
const pageText = (browser: Chrome) => browser.evaluate<string>(`${PAGE}?.innerText ?? ''`);
const labels = (browser: Chrome) =>
  browser.evaluate<string[]>(
    `[...(${PAGE}?.querySelectorAll('.note-actions button') ?? [])].map((b) => b.innerText.trim())`,
  );
const press = (browser: Chrome, label: string) =>
  browser.evaluate(
    `[...${PAGE}.querySelectorAll('button')].find((b) => b.innerText.trim() === ${JSON.stringify(label)}).click()`,
  );
const set = (selector: string, value: string) => `(() => {
  const field = document.querySelector(${JSON.stringify(selector)});
  Object.getOwnPropertyDescriptor(field.constructor.prototype, 'value').set.call(field, ${JSON.stringify(value)});
  field.dispatchEvent(new Event('input', { bubbles: true }));
})()`;

/** The open page at both sizes and in both schemes: nothing cut off, and a picture when asked. */
async function look(browser: Chrome, name: string) {
  for (const size of SIZES) {
    await browser.resize(size);
    for (const scheme of ['light', 'dark'] as Scheme[]) {
      await browser.setScheme(scheme);
      await browser.evaluate('window.scrollTo(0, 0)');
      expect(
        await browser.evaluate<number>(
          'document.documentElement.scrollWidth - document.documentElement.clientWidth',
        ),
        `${name} at ${size.width}`,
      ).toBeLessThanOrEqual(0);
      if (SHOTS)
        writeFileSync(
          join(SHOTS, `note-page-${name}-${size.width}-${scheme}.png`),
          await browser.screenshot(),
        );
    }
  }
  await browser.setScheme('light');
  await browser.resize(SIZES[0]!);
}

describe.skipIf(!ready)('a note’s own page', () => {
  let folder: { path: string; cleanup: () => Promise<void> };
  let cloud: Cloud;
  let browser: Chrome;
  let ann: Person;
  let bob: Person;
  let project: string;

  beforeAll(async () => {
    folder = await tempDir('mypi-dashboard-note-page-');
    cloud = await cloudServer(folder.path, { assets: DIST });
    ann = await signUp(cloud, 'Ann');
    const team = (
      await app<{ id: string }>(cloud.base, ann.cookie, 'POST', 'teams', { name: 'Acme' })
    ).body;
    project = (
      await v1<{ id: string }>(cloud.base, ann.token, 'POST', 'projects', {
        name: 'api',
        remote: 'github.com/acme/api',
        team: team.id,
      })
    ).body.id;
    bob = await signUp(cloud, 'Bob');
    joinTeam(cloud.ctx.db, team.id, bob.id);
    browser = await openChrome(SIZES[0]);
    if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
    await cloud?.close();
    await folder?.cleanup();
  });
  /** A rule as a review adds it: by Ann, from `github`, with places. */
  const rule = (uid: string, text: string, paths: string[] | null) => {
    const result = push(
      cloud.ctx.db,
      ann.id,
      [
        {
          opId: uid,
          kind: 'note',
          uid,
          project,
          patch: {
            text,
            type: 'convention',
            status: 'active',
            source: 'manual',
            learned: Date.now(),
            ...(paths ? { paths } : {}),
          },
        },
      ],
      'github',
    );
    expect(result.results[0]).toMatchObject({ ok: true });
  };
  /** Open one note's page afresh, signed in with this cookie. */
  const open = async (who: Person, uid: string) => {
    await browser.goto('about:blank');
    await browser.waitFor("location.href === 'about:blank'");
    await browser.cookie(cloud.base, 'mypi_s', who.cookie.replace(/^mypi_s=/, ''));
    await browser.goto(`${cloud.base}/app#/p/${project}/knowledge/${uid}`);
  };

  it('shows the rule, where it applies and whose it is; its author edits and deletes it', async () => {
    rule('rule-800-1-abcdefghij', 'Reset the database before each test.', ['tests/', 'docs/*.md']);
    // Two computers' totals, and one review that said it again: the team's sums.
    const uid = 'rule-800-1-abcdefghij';
    await v1(cloud.base, ann.token, 'POST', 'notes/use', {
      counts: [{ uid, reached: 9, cited: 2 }],
    });
    await v1(cloud.base, bob.token, 'POST', 'notes/use', {
      counts: [{ uid, reached: 5, cited: 1 }],
    });
    cloud.ctx.db
      .prepare('INSERT INTO github_said_again(uid, project, number, at) VALUES (?, ?, 7, ?)')
      .run(uid, project, Date.now());
    await open(ann, 'rule-800-1-abcdefghij');
    await browser.waitFor(`${PAGE}?.innerText.includes('Reset the database before each test.')`);
    const text = await pageText(browser);
    expect(text).toContain('A team rule by you');
    expect(text).toContain('team rule');
    expect(text).toContain('Applies to tests/, docs/*.md');
    expect(text).toContain('Reached 14 · Cited 3 · Said again 1');
    expect(text).toContain('Only you can change its words and where it applies.');
    expect(text).toContain('on a GitHub review');
    expect(text).toContain('← All notes in this project');
    expect(await labels(browser)).toEqual(expect.arrayContaining(['Edit', 'Retire', 'Delete']));
    // The tab stays marked: the page is under Knowledge.
    expect(
      await browser.evaluate<string>(
        "document.querySelector('nav.tabs a[aria-current=\"page\"]')?.innerText ?? ''",
      ),
    ).toBe('Knowledge');
    await look(browser, 'author');
    // Edit, as on Knowledge: its words and where it applies, in one form.
    await press(browser, 'Edit');
    await browser.waitFor(`!!${PAGE}?.querySelector('textarea')`);
    expect(
      await browser.evaluate<string>(`${PAGE}.querySelector('.paths-field input').value`),
    ).toBe('tests/, docs/*.md');
    await look(browser, 'author-editing');
    await browser.evaluate(set('section.note-page textarea', 'Reset the test database first.'));
    await browser.evaluate(set('section.note-page .paths-field input', 'tests/**, docs/*.md'));
    await press(browser, 'Save');
    await browser.waitFor(`${PAGE}?.innerText.includes('Reset the test database first.')`);
    expect(await pageText(browser)).toContain('Applies to tests/**, docs/*.md');
    // Only where it applies, the words as they are: Save is there for that too.
    await press(browser, 'Edit');
    await browser.waitFor(`!!${PAGE}?.querySelector('.paths-field input')`);
    await browser.evaluate(set('section.note-page .paths-field input', ''));
    await press(browser, 'Save');
    await browser.waitFor(`${PAGE}?.innerText.includes('Applies everywhere in this project.')`);
    expect(await browser.evaluate(`!!${PAGE}.querySelector('.note-paths, .paths-field')`)).toBe(
      false,
    );
    // Delete asks first, then the page says the note is gone.
    await press(browser, 'Delete');
    await browser.waitFor(`${PAGE}?.innerText.includes('Delete this note for everyone?')`);
    await press(browser, 'Yes, delete');
    await browser.waitFor("document.body.innerText.includes('This note was deleted.')");
    await look(browser, 'deleted');
    // Opened again, it is not there.
    await open(ann, 'rule-800-1-abcdefghij');
    await browser.waitFor("document.body.innerText.includes('No such note')");
    await look(browser, 'missing');
    browser.errors.splice(0);
  });

  it('a teammate sees whose rule it is, and may suggest a correction but not edit it', async () => {
    rule('rule-801-1-abcdefghij', 'Keep migrations additive.', null);
    await open(bob, 'rule-801-1-abcdefghij');
    await browser.waitFor(`${PAGE}?.innerText.includes('Keep migrations additive.')`);
    const text = await pageText(browser);
    expect(text).toContain('A team rule by Ann');
    expect(text).toContain('Applies everywhere in this project.');
    expect(text).toContain('Only Ann can change its words and where it applies.');
    // No computer sent its numbers yet: no line for them.
    expect(text).not.toContain('Reached');
    // Which computer added it is the author's own to see.
    expect(text).not.toContain('GitHub review');
    const can = await labels(browser);
    expect(can).toContain('Suggest a correction');
    expect(can).not.toContain('Edit');
    await look(browser, 'teammate');
    // A correction may say where it applies: the field starts as the rule has it, everywhere.
    await press(browser, 'Suggest a correction');
    await browser.waitFor(`!!${PAGE}?.querySelector('.paths-field input')`);
    expect(
      await browser.evaluate<string>(`${PAGE}.querySelector('.paths-field input').value`),
    ).toBe('');
    await look(browser, 'teammate-correcting');
    expect(browser.errors).toEqual([]);
  });
});
