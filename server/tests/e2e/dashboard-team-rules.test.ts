// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { PushResult } from '@mypi/protocol';
import { weekOf } from '../../packages/platform/src/lib.js';
import { chromePath, openChrome, type Chrome, type Scheme } from '../helpers/chrome.js';
import { ROOT } from '../helpers/cli.js';
import {
  app,
  cloudServer,
  joinByInvite,
  note,
  op,
  signUp,
  v1,
  type Cloud,
  type Person,
} from '../helpers/cloud.js';
import { tempDir } from '../helpers/tmp.js';

// Team rules on the dashboard (0.34, STEP2 R6 and R12), in a real browser: a team rule's row on
// Knowledge and in the handbook, with where it applies and the team's three numbers; the form
// that adds one with its places; and the team's two weekly lines on the Projects tab, beside
// the Evidence panel. GitHub is never asked. MYPI_UI_SHOTS=DIR saves each state, light and dark,
// 1280 and 390 wide.
const DIST = join(ROOT, 'apps', 'dashboard', 'dist');
const ready = !!chromePath() && existsSync(join(DIST, 'index.html'));
const SHOTS = process.env.MYPI_UI_SHOTS ? resolve(process.env.MYPI_UI_SHOTS) : null;
const SIZES = [
  { width: 1280, height: 900 },
  { width: 390, height: 844, mobile: true },
];
const WEEK = 7 * 24 * 3_600_000;
const section = (title: string) =>
  `[...document.querySelectorAll('section')].find((s) => s.querySelector('h2')?.innerText === ${JSON.stringify(title)})`;
const RULES = section('Team rules');
const row = (text: string) =>
  `[...document.querySelectorAll('.note-row')].find((r) => r.innerText.includes(${JSON.stringify(text)}))`;
const set = (selector: string, value: string) => `(() => {
  const field = document.querySelector(${JSON.stringify(selector)});
  Object.getOwnPropertyDescriptor(field.constructor.prototype, 'value').set.call(field, ${JSON.stringify(value)});
  field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
})()`;

/**
 * The open page at both sizes and in both schemes: nothing cut off, and a picture when asked,
 * scrolled to the element `at` finds.
 */
async function look(browser: Chrome, name: string, at?: string) {
  for (const size of SIZES) {
    await browser.resize(size);
    for (const scheme of ['light', 'dark'] as Scheme[]) {
      await browser.setScheme(scheme);
      await browser.evaluate(
        at ? `${at}.scrollIntoView({ block: 'start' })` : 'window.scrollTo(0, 0)',
      );
      expect(
        await browser.evaluate<number>(
          'document.documentElement.scrollWidth - document.documentElement.clientWidth',
        ),
        `${name} at ${size.width}`,
      ).toBeLessThanOrEqual(0);
      if (SHOTS)
        writeFileSync(
          join(SHOTS, `team-rules-${name}-${size.width}-${scheme}.png`),
          await browser.screenshot(),
        );
    }
  }
  await browser.setScheme('light');
  await browser.resize(SIZES[0]!);
}

describe.skipIf(!ready)('team rules on the dashboard', () => {
  const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
    type: 'pkcs1',
    format: 'pem',
  }) as string;
  let folder: { path: string; cleanup: () => Promise<void> };
  let cloud: Cloud;
  let browser: Chrome;
  let ann: Person;
  let bob: Person;
  let acme: { id: string; slug: string };
  let bolt: { id: string; slug: string };
  let api: string;
  let handbook: string;
  /** Every address the server asked of GitHub: none. */
  const asked: string[] = [];

  beforeAll(async () => {
    folder = await tempDir('mypi-dashboard-team-rules-');
    const key = join(folder.path, 'app-key.pem');
    writeFileSync(key, pem, { mode: 0o600 });
    chmodSync(key, 0o600);
    cloud = await cloudServer(folder.path, {
      assets: DIST,
      fetch: (async (input: string | URL | Request) => {
        asked.push(String(input));
        return new Response('{"message":"Not Found"}', { status: 404 });
      }) as typeof fetch,
      githubEnv: {
        MYPI_GITHUB_APP_ID: '4242',
        MYPI_GITHUB_APP_SLUG: 'mypi-acme',
        MYPI_GITHUB_APP_KEY_FILE: key,
        MYPI_GITHUB_APP_WEBHOOK_SECRET: `hook-${randomBytes(8).toString('hex')}`,
        MYPI_GITHUB_APP_CLIENT_ID: 'Iv1.acme',
        MYPI_GITHUB_APP_CLIENT_SECRET: `client-${randomBytes(8).toString('hex')}`,
      },
    });
    ann = await signUp(cloud, 'Ann');
    acme = (
      await app<{ id: string; slug: string }>(cloud.base, ann.cookie, 'POST', 'teams', {
        name: 'Acme',
      })
    ).body;
    bolt = (
      await app<{ id: string; slug: string }>(cloud.base, ann.cookie, 'POST', 'teams', {
        name: 'Bolt',
      })
    ).body;
    const link = (
      await app<{ link: string }>(cloud.base, ann.cookie, 'POST', `teams/${acme.id}/invites`, {})
    ).body.link;
    bob = await joinByInvite(cloud, link, 'Bob');
    api = (
      await v1<{ id: string }>(cloud.base, ann.token, 'POST', 'projects', {
        name: 'api',
        remote: 'github.com/acme/api',
        team: acme.id,
      })
    ).body.id;
    handbook = (
      await v1<{ id: string }>(cloud.base, ann.token, 'POST', `teams/${acme.id}/handbook`, {}, 3)
    ).body.id;
    const learned = Date.now() - 5 * 3_600_000;
    const rule = (text: string, paths?: string[]) =>
      note(text, { type: 'convention', source: 'manual', learned, ...(paths ? { paths } : {}) });
    const pushed = await v1<PushResult>(cloud.base, ann.token, 'POST', 'push', {
      ops: [
        op(api, {
          kind: 'note',
          uid: 'n_reset',
          patch: rule('Reset the database before each test.', ['tests/**', 'src/db/*.ts']),
        }),
        op(api, {
          kind: 'note',
          uid: 'n_names',
          patch: rule('Name each test after what it shows.'),
        }),
        op(api, {
          kind: 'note',
          uid: 'n_parser',
          patch: note('The parser is written by hand.', { learned }),
        }),
        op(handbook, {
          kind: 'note',
          uid: 'n_why',
          patch: rule('Commit messages say why, not what.', ['**/*.md']),
        }),
      ],
    });
    expect(pushed.body.results.every((r) => r.ok)).toBe(true);
    // Two computers' totals, and a review that said the rule again: Reached 14 · Cited 3 · Said
    // again 1. The fact's own totals stay off the screen.
    for (const [who, reached, cited] of [
      [ann, 9, 2],
      [bob, 5, 1],
    ] as const)
      await v1(cloud.base, who.token, 'POST', 'notes/use', {
        counts: [
          { uid: 'n_reset', reached, cited },
          { uid: 'n_parser', reached: 4, cited: 4 },
        ],
      });
    const db = cloud.ctx.db;
    const said = db.prepare(
      'INSERT INTO github_said_again(uid, project, number, at) VALUES (?, ?, ?, ?)',
    );
    const now = Date.now();
    said.run('n_reset', api, 12, now);
    // The weeks before: rules made and said again, as a team would have over two months.
    const made = db.prepare('UPDATE records SET created = ? WHERE project = ? AND uid = ?');
    made.run(weekOf(now) - 9 * WEEK + 3_600_000, api, 'n_names');
    made.run(weekOf(now) - 6 * WEEK + 3_600_000, handbook, 'n_why');
    for (const [weeks, uid, pr] of [
      [8, 'n_names', 3],
      [5, 'n_names', 5],
      [5, 'n_why', 6],
      [3, 'n_names', 8],
      [3, 'n_why', 8],
      [3, 'n_why', 9],
      [1, 'n_why', 11],
    ] as const)
      said.run(uid, uid === 'n_why' ? handbook : api, pr, weekOf(now) - weeks * WEEK + 7_200_000);
    browser = await openChrome(SIZES[0]);
    await browser.cookie(cloud.base, 'mypi_s', ann.cookie.replace(/^mypi_s=/, ''));
    if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
    await cloud?.close();
    await folder?.cleanup();
  });
  const open = async (hash: string) => {
    await browser.goto('about:blank');
    await browser.waitFor("location.href === 'about:blank'");
    await browser.goto(`${cloud.base}/app${hash}`);
  };

  it('Knowledge shows a team rule’s places and numbers; a fact shows neither', async () => {
    await open(`#/p/${api}/knowledge`);
    await browser.waitFor(`!!${row('Reset the database before each test.')}`);
    const reset = await browser.evaluate<string>(`${row('Reset the database')}.innerText`);
    expect(reset).toContain('team rule');
    expect(reset).toContain('Applies to tests/**, src/db/*.ts');
    expect(reset).toContain('Reached 14 · Cited 3 · Said again 1');
    // A rule no computer counted yet, said again in three reviews; and a fact: no places, and
    // no numbers for a fact.
    const names = await browser.evaluate<string>(`${row('Name each test')}.innerText`);
    expect(names).toContain('team rule');
    expect(names).toContain('Reached 0 · Cited 0 · Said again 3');
    expect(names).not.toContain('Applies to');
    const fact = await browser.evaluate<string>(`${row('The parser is written')}.innerText`);
    expect(fact).not.toMatch(/team rule|Applies to|Reached/);
    // The kinds a note may be: "team rule" for a convention, the type unchanged underneath.
    expect(
      await browser.evaluate<string[]>(
        "[...document.querySelectorAll('form.add-note select option')].map((o) => o.value + '=' + o.innerText)",
      ),
    ).toContain('convention=team rule');
    expect(
      await browser.evaluate<string>(
        "document.querySelector('form.add-note textarea')?.placeholder",
      ),
    ).toContain('team rule');
    await look(browser, 'knowledge', row('Name each test'));
    // A new team rule with its places.
    await browser.evaluate(set('form.add-note select', 'convention'));
    await browser.waitFor("!!document.querySelector('form.add-note .paths-field input')");
    await browser.evaluate(set('form.add-note textarea', 'Keep migrations additive.'));
    await browser.evaluate(set('form.add-note .paths-field input', 'migrations/, src/db/*.ts'));
    await look(browser, 'adding', "document.querySelector('form.add-note')");
    await browser.evaluate(
      "[...document.querySelectorAll('form.add-note button')].find((b) => b.innerText.trim() === 'Add note').click()",
    );
    await browser.waitFor(`!!${row('Keep migrations additive.')}`);
    expect(
      await browser.evaluate<string>(`${row('Keep migrations additive.')}.innerText`),
    ).toContain('Applies to migrations/, src/db/*.ts');
    expect(browser.errors).toEqual([]);
  });

  it('the handbook names it a team rule too', async () => {
    await open(`#/t/${acme.slug}/handbook`);
    await browser.waitFor(`!!${row('Commit messages say why')}`);
    const why = await browser.evaluate<string>(`${row('Commit messages say why')}.innerText`);
    expect(why).toContain('team rule');
    expect(why).toContain('Applies to **/*.md');
    expect(await browser.evaluate<string>('document.body.innerText')).toContain(
      'A team rule may say where it applies',
    );
    await look(browser, 'handbook', "document.querySelector('form.add-note')");
    expect(browser.errors).toEqual([]);
  });

  it('the Projects tab draws the two weekly lines, numbers only, with a table', async () => {
    await open(`#/t/${acme.slug}`);
    await browser.waitFor(`!!${RULES}?.querySelector('figure svg path.line.again')`);
    const text = await browser.evaluate<string>(`${RULES}.innerText`);
    // Four rules made (one 9 weeks ago, one 6, two this week: one added above), said again 8
    // times.
    expect(text).toContain(
      'In the last 12 weeks: 4 team rules made, and rules said again 8 times.',
    );
    expect(text).not.toMatch(/Ann|Bob/);
    // It stands after the Evidence panel.
    expect(
      await browser.evaluate<string[]>(
        "[...document.querySelectorAll('main section.block > h2')].map((h) => h.innerText)",
      ),
    ).toEqual(expect.arrayContaining(['Evidence', 'Team rules']));
    expect(
      await browser.evaluate<number>(
        `${RULES}.querySelectorAll('.rule-weeks-plot > svg .point.made').length * 100 + ${RULES}.querySelectorAll('.rule-weeks-plot > svg .point.again').length`,
      ),
    ).toBe(1212);
    // Its last values, at the lines' ends.
    expect(
      await browser.evaluate<string[]>(
        `[...${RULES}.querySelectorAll('text.end')].map((t) => t.textContent)`,
      ),
    ).toEqual(['2 made', '1 again']);
    await look(browser, 'weekly-lines', section('Evidence'));
    // Pointing at a week reads out both of its numbers.
    await browser.evaluate(`${RULES}.scrollIntoView({ block: 'start' })`);
    await browser.evaluate(`(() => {
      const svg = ${RULES}.querySelector('.rule-weeks-plot > svg');
      const box = svg.getBoundingClientRect();
      svg.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: box.left + box.width * 0.62, clientY: box.top + 40 }));
    })()`);
    await browser.waitFor(`!!${RULES}.querySelector('.rule-weeks-tip')`);
    const tip = await browser.evaluate<string>(
      `${RULES}.querySelector('.rule-weeks-tip').innerText`,
    );
    expect(tip).toMatch(/^Week of .+\n.*\d+ rules made\n.*\d+ said again$/);
    if (SHOTS)
      writeFileSync(
        join(SHOTS, 'team-rules-weekly-hover-1280-light.png'),
        await browser.screenshot(),
      );
    // The same weeks as a table, newest first.
    await browser.evaluate(
      `[...${RULES}.querySelectorAll('button')].find((b) => b.innerText === 'Table').click()`,
    );
    await browser.waitFor(`!!${RULES}.querySelector('table')`);
    const cells = await browser.evaluate<string[][]>(
      `[...${RULES}.querySelectorAll('tbody tr')].map((r) => [...r.children].map((c) => c.innerText))`,
    );
    expect(cells).toHaveLength(12);
    expect(cells[0]![0]).toMatch(/^This week, from /);
    expect(cells.map((c) => Number(c[1]))).toEqual([2, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0]);
    expect(cells.map((c) => Number(c[2]))).toEqual([1, 1, 0, 3, 0, 2, 0, 0, 1, 0, 0, 0]);
    await look(browser, 'weekly-table', RULES);
    expect(asked).toEqual([]);
    expect(browser.errors).toEqual([]);
  });

  it('a team with nothing shows zeros, and the private workspace no lines', async () => {
    await open(`#/t/${bolt.slug}`);
    await browser.waitFor(`!!${RULES}?.querySelector('figure svg path.line.made')`);
    expect(await browser.evaluate<string>(`${RULES}.innerText`)).toContain(
      'In the last 12 weeks: 0 team rules made, and rules said again 0 times.',
    );
    expect(
      await browser.evaluate<string[]>(
        `[...${RULES}.querySelectorAll('text.end')].map((t) => t.textContent)`,
      ),
    ).toEqual(['0 made', '0 again']);
    // The axis still counts 0 to 4, so the zeros read as zeros.
    expect(
      await browser.evaluate<string[]>(
        `[...${RULES}.querySelectorAll('text.tick')].map((t) => t.textContent).filter((t) => /^\\d+$/.test(t))`,
      ),
    ).toEqual(['0', '1', '2', '3', '4']);
    await look(browser, 'weekly-zeros', section('Evidence'));
    const mine = (
      await app<{ teams: { id: string; slug: string; personal: boolean }[] }>(
        cloud.base,
        ann.cookie,
        'GET',
        'me',
      )
    ).body.teams.find((t) => t.personal)!;
    await open(`#/t/${mine.slug}`);
    await browser.waitFor("document.querySelector('main')?.innerText.length > 0");
    await browser.waitFor(`!${RULES}`);
    expect(browser.errors).toEqual([]);
  });
});
