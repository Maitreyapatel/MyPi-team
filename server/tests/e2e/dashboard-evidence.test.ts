// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { EvidenceV1, PushResult } from '@mypi/protocol';
import { stopStartingPoints } from '../../packages/platform/src/github-start.js';
import { chromePath, openChrome, type Chrome, type Scheme } from '../helpers/chrome.js';
import { ROOT } from '../helpers/cli.js';
import {
  app,
  cloudServer,
  joinByInvite,
  op,
  signUp,
  v1,
  type Cloud,
  type Person,
} from '../helpers/cloud.js';
import { tempDir } from '../helpers/tmp.js';

// Evidence on the dashboard (0.33, K5), in a real browser: a run's Evidence section, and a team's
// Evidence panel on its Results page. The numbers come from rows the test keeps, as GitHub's events
// would leave them; GitHub itself is never asked. MYPI_UI_SHOTS=DIR saves each state, the whole
// page, light and dark, 1280 and 390 wide.
const DIST = join(ROOT, 'apps', 'dashboard', 'dist');
const ready = !!chromePath() && existsSync(join(DIST, 'index.html'));
const SHOTS = process.env.MYPI_UI_SHOTS ? resolve(process.env.MYPI_UI_SHOTS) : null;
const SIZES = [
  { width: 1280, height: 900 },
  { width: 390, height: 844, mobile: true },
];
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const sha = (n: number) => n.toString(16).padStart(40, '0');
/** Text that would be markup, a link or a mention anywhere it was read as anything but text. */
const HOSTILE = '<img src=x onerror="window.pwned=1"> [link](https://evil.example) **b** @ann #7';
const record = (over: Partial<EvidenceV1> = {}): EvidenceV1 => ({
  v: 1,
  source: 'run',
  ref: 'faster-tests',
  goal: 'Make the test suite faster.',
  repo: 'github.com/acme/api',
  branch: 'feature/faster-tests',
  base: sha(1),
  covers: {
    commit: '3f9a2c71d0b84e6a95c2f1d7e8a4b3c2d1e0f9a8',
    files: [
      { path: 'src/runner.ts', id: sha(11) },
      { path: 'test/runner.test.ts', id: sha(12) },
    ],
    total: 2,
  },
  checks: [
    {
      command: 'pnpm test',
      kind: 'test',
      result: 'passed',
      why: null,
      afterLastEdit: true,
      at: Date.now() - HOUR,
    },
    {
      command: 'pnpm lint',
      kind: 'lint',
      result: 'passed',
      why: null,
      afterLastEdit: true,
      at: Date.now() - HOUR,
    },
  ],
  measure: null,
  tried: [],
  attempts: 3,
  kept: 1,
  opinion: { model: 'claude-code/opus', verdict: 'pass', reasons: [], commit: null },
  relied: { shared: [], private: 0, shown: 0 },
  repeats: [],
  gaps: [{ kind: 'not-repeated' }],
  who: { person: 'Ann', agent: 'pi', model: null },
  made: Date.now() - HOUR,
  client: '0.33.0',
  ...over,
});
const PARTIAL = record({
  ref: 'cache-parser',
  branch: 'feature/cache-parser',
  covers: { commit: null, files: [{ path: 'src/parser.ts', id: sha(21) }], total: 1 },
  checks: [
    {
      command: 'pnpm test',
      kind: 'test',
      result: 'passed',
      why: null,
      afterLastEdit: true,
      at: Date.now() - HOUR,
    },
    {
      command: 'pnpm lint',
      kind: 'lint',
      result: 'failed',
      why: null,
      afterLastEdit: true,
      at: Date.now() - HOUR,
    },
  ],
  opinion: null,
  gaps: [
    { kind: 'check-not-run', check: 'types', command: 'pnpm typecheck' },
    { kind: 'no-opinion' },
    { kind: 'not-repeated' },
    { kind: 'no-test-change' },
  ],
});
/** Every string field of a record holds the hostile text, where the record's rules allow it. */
const HOSTILE_RECORD = record({
  ref: HOSTILE,
  goal: HOSTILE,
  branch: 'feature/<img/src=x/onerror=window.pwned=1>',
  covers: { commit: sha(31), files: [{ path: 'src/<b>x</b>.ts', id: sha(32) }], total: 1 },
  checks: [
    {
      command: 'pnpm test',
      kind: 'test',
      result: 'passed',
      why: null,
      afterLastEdit: true,
      at: 1,
    },
    { command: HOSTILE, kind: 'other', result: 'failed', why: null, afterLastEdit: true, at: 2 },
  ],
  measure: {
    metric: HOSTILE,
    direction: 'minimize',
    baseline: 2,
    best: 1,
    pairs: 0,
    noise: null,
    verdict: null,
    line: HOSTILE,
  },
  tried: [{ change: HOSTILE, expected: 1, measured: 1, result: 'kept' }],
  opinion: { model: HOSTILE, verdict: 'kept', reasons: [HOSTILE], commit: null },
  relied: { shared: [{ text: HOSTILE, author: HOSTILE, at: 1 }], private: 1, shown: 2 },
  repeats: [{ by: HOSTILE, at: 1, base: 1, head: 1, noise: 0, verdict: 'passed' }],
  gaps: [
    { kind: 'check-not-run', check: 'build', command: HOSTILE },
    { kind: 'result-hidden', command: HOSTILE },
  ],
  who: { person: HOSTILE, agent: HOSTILE, model: HOSTILE },
  client: '<i>0.33</i>',
});

const section = (title: string) =>
  `[...document.querySelectorAll('section')].find((s) => s.querySelector('h2, h3')?.innerText === ${JSON.stringify(title)})`;
const PANEL = section('Evidence');
const signInAs = (browser: Chrome, base: string, person: Person) =>
  browser.cookie(base, 'mypi_s', person.cookie.replace(/^mypi_s=/, ''));

describe.skipIf(!ready)('evidence on the dashboard', () => {
  const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
    type: 'pkcs1',
    format: 'pem',
  }) as string;
  let folder: { path: string; cleanup: () => Promise<void> };
  let cloud: Cloud;
  let ann: Person;
  let bob: Person;
  let browser: Chrome;
  const teams: Record<string, { id: string; slug: string }> = {};
  const projects: Record<string, string> = {};
  /** Every address the server asked of GitHub: none. */
  const asked: string[] = [];

  beforeAll(async () => {
    folder = await tempDir('mypi-dashboard-evidence-');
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
    // Nothing is read from GitHub here: the starting points are rows the test keeps.
    stopStartingPoints(cloud.ctx);
    ann = await signUp(cloud, 'Ann');
    for (const name of ['Acme', 'Bolt', 'Comet', 'Dune'])
      teams[name] = (
        await app<{ id: string; slug: string }>(cloud.base, ann.cookie, 'POST', 'teams', { name })
      ).body;
    const invite = await app<{ link: string }>(
      cloud.base,
      ann.cookie,
      'POST',
      `teams/${teams.Acme!.id}/invites`,
      {},
    );
    bob = await joinByInvite(cloud, invite.body.link, 'Bob');
    for (const [name, remote, team] of [
      ['api', 'github.com/acme/api', 'Acme'],
      ['web', 'github.com/acme/web', 'Acme'],
      ['app', 'github.com/bolt/app', 'Bolt'],
      ['site', 'github.com/comet/site', 'Comet'],
      ['docs', 'github.com/dune/docs', 'Dune'],
    ] as const) {
      const made = await v1<{ id: string }>(cloud.base, ann.token, 'POST', 'projects', {
        name,
        remote,
        team: teams[team]!.id,
      });
      expect(made.status, JSON.stringify(made.body)).toBe(200);
      projects[name] = made.body.id;
    }
    // Bob is in Acme, but not in its project `web`.
    expect(
      (await v1(cloud.base, ann.token, 'DELETE', `projects/${projects.web}/members/${bob.id}`))
        .status,
    ).toBe(200);
    const db = cloud.ctx.db;
    const now = Date.now();
    // Acme, Bolt and Dune are connected, each to its own account. Comet is not.
    const lists: [string, string, string, [string, string][]][] = [
      [
        'Acme',
        '77',
        'acme',
        [
          ['acme/api', '1'],
          ['acme/web', '2'],
        ],
      ],
      ['Bolt', '78', 'bolt', [['bolt/app', '3']]],
      ['Dune', '79', 'dune', [['dune/docs', '4']]],
    ];
    for (const [team, installation, account, repos] of lists) {
      db.prepare(
        "INSERT INTO github_installations(id, account, kind, repos, created) VALUES (?, ?, 'organisation', 'all', ?)",
      ).run(installation, account, now - 40 * DAY);
      db.prepare(
        'INSERT INTO team_github(team, installation, "by", created) VALUES (?, ?, ?, ?)',
      ).run(teams[team]!.id, installation, ann.id, now - 40 * DAY);
      for (const [name, id] of repos)
        db.prepare(
          'INSERT INTO team_github_repos(team, installation, repo, repo_id, "by", proved) VALUES (?, ?, ?, ?, ?, 1)',
        ).run(teams[team]!.id, installation, name, id, ann.id);
    }
    // The starting points: Acme's `api` and Bolt's `app` were read when they began to count, 40
    // days ago; Acme's `web` failed an hour ago (read again tomorrow), Dune's `docs` 35 days ago
    // (read again now).
    const done = db.prepare(
      'INSERT INTO github_starts(repo_id, repo, started, finished, pulls) VALUES (?, ?, ?, ?, 0)',
    );
    done.run('1', 'github.com/acme/api', now - 40 * DAY, now - 40 * DAY + HOUR);
    done.run('3', 'github.com/bolt/app', now - 40 * DAY, now - 40 * DAY + HOUR);
    const failed = db.prepare(
      'INSERT INTO github_starts(repo_id, repo, started, failed) VALUES (?, ?, ?, ?)',
    );
    failed.run(
      '2',
      'github.com/acme/web',
      now - HOUR,
      'GitHub kept refusing, or asking to slow down. Try again later.',
    );
    failed.run(
      '4',
      'github.com/dune/docs',
      now - 35 * DAY,
      'GitHub no longer shows this repository to the App through that connection.',
    );
    db.prepare("INSERT INTO github_readings(repo_id, started) VALUES ('2', ?)").run(now - HOUR);
    const numbers = new Map<string, number>();
    const repoOf: Record<string, string> = {
      '1': 'github.com/acme/api',
      '2': 'github.com/acme/web',
      '3': 'github.com/bolt/app',
      '4': 'github.com/dune/docs',
    };
    /** A pull request opened `daysAgo`, approved `hours` after (null: not), with a card or none. */
    const pull = (
      repoId: string,
      daysAgo: number,
      hours: number | null,
      card: string | null = null,
      over: { draft?: boolean; closed?: boolean } = {},
    ) => {
      const n = (numbers.get(repoId) ?? 0) + 1;
      numbers.set(repoId, n);
      const opened = now - daysAgo * DAY;
      db.prepare(
        `INSERT INTO github_pulls(repo_id, number, repo, opened, ready, approved, closed, head,
           branch, draft, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        repoId,
        n,
        repoOf[repoId]!,
        opened,
        over.draft ? null : opened,
        hours === null ? null : opened + hours * HOUR,
        over.closed ? opened + DAY : null,
        sha(n),
        `branch-${n}`,
        over.draft ? 1 : 0,
        opened,
      );
      if (card) {
        const project = { '1': 'api', '2': 'web', '3': 'app', '4': 'docs' }[repoId]!;
        db.prepare(
          `INSERT INTO github_cards(project, repo, repo_id, number, branch, author, device, evidence,
             now, head, status, comment, created, changed, posts)
           VALUES (?, ?, ?, ?, ?, ?, NULL, ?, '{}', ?, ?, ?, ?, ?, 1)`,
        ).run(
          projects[project]!,
          repoOf[repoId]!,
          repoId,
          n,
          `branch-${n}`,
          ann.id,
          JSON.stringify(record()),
          sha(n),
          card,
          `80${repoId}${n}`,
          opened,
          opened,
        );
      }
    };
    // Acme `api`, the last 30 days: 7 with a card (6 approved, 5 complete), 7 without (6
    // approved, 1 still open), 1 draft, 1 closed without approval. Before: 9 approved, 2 not.
    for (const [hours, card] of [
      [3.5, 'complete'],
      [4.25, 'complete'],
      [5, 'partial'],
      [2.75, 'complete'],
      [6.5, 'complete'],
      [8, 'complete'],
    ] as const)
      pull('1', 3 + hours, hours, card);
    pull('1', 1, null, 'partial');
    for (const hours of [9.5, 12, 7.25, 26, 14, 18.5]) pull('1', 2 + hours / 4, hours);
    pull('1', 2, null);
    pull('1', 1, null, null, { draft: true });
    pull('1', 6, null, null, { closed: true });
    for (const hours of [11, 15.5, 21, 9, 30, 17, 13.25, 24, 19]) pull('1', 42 + hours / 10, hours);
    pull('1', 45, null, null, { closed: true });
    pull('1', 50, null);
    // Acme `web`: since it began to count an hour ago, nothing; before, a few.
    // Bolt `app`: too few everywhere.
    for (const [hours, card] of [
      [5, 'complete'],
      [7, 'partial'],
      [3, 'complete'],
    ] as const)
      pull('3', 4 + hours / 4, hours, card);
    for (const hours of [10, 16]) pull('3', 5 + hours / 8, hours);
    pull('3', 1, null);
    for (const hours of [8, 12]) pull('3', 45, hours);
    // Dune `docs`: numbers without a card, none with one; its starting point failed.
    for (const hours of [4, 6, 9, 11, 20]) pull('4', 3 + hours / 6, hours);
    pull('4', 1, null);
    // Runs in Acme `api`: complete with its card posted, partial, hostile, none, and refused.
    const runs: [string, Record<string, unknown>][] = [
      [
        'r_complete',
        {
          name: 'faster-tests',
          goal: 'Make the test suite faster.',
          state: 'done',
          branch: 'feature/faster-tests',
          experiments: 3,
          kept: ['Run the slow tests in parallel'],
          evidence: record(),
        },
      ],
      [
        'r_partial',
        {
          name: 'cache-parser',
          goal: 'Cache the parsed config between runs.',
          state: 'done',
          branch: 'feature/cache-parser',
          evidence: PARTIAL,
        },
      ],
      ['r_hostile', { name: 'hostile', state: 'done', evidence: HOSTILE_RECORD }],
      ['r_plain', { name: 'plain', state: 'done' }],
      ['r_refused', { name: 'refused', state: 'done', evidence: record({ ref: 'refused' }) }],
    ];
    const pushed = await v1<{ results: PushResult[] }>(
      cloud.base,
      ann.token,
      'POST',
      'push',
      {
        ops: runs.map(([uid, patch]) =>
          op(projects.api!, { kind: 'run', uid: `${ann.id}:${uid}`, patch }),
        ),
      },
      3,
    );
    expect(pushed.body.results.map((r) => r.error ?? 'ok')).toEqual(runs.map(() => 'ok'));
    // A record the rules refuse when it is read: a field they do not know.
    db.prepare(
      "UPDATE records SET data = json_set(data, '$.evidence.extra', 'x') WHERE uid = ?",
    ).run(`${ann.id}:r_refused`);
    // The complete run's card is posted on pull request 12; the hostile one's on 13.
    const posted = db.prepare(
      `INSERT INTO github_cards(project, repo, repo_id, number, branch, author, device, evidence,
         now, head, status, comment, created, changed, posts)
       VALUES (?, 'github.com/acme/api', '1', ?, ?, ?, NULL, ?, '{}', ?, 'complete', ?, ?, ?, 1)`,
    );
    posted.run(
      projects.api!,
      120,
      'feature/faster-tests',
      ann.id,
      JSON.stringify(record()),
      sha(5),
      '9120',
      now,
      now,
    );
    posted.run(
      projects.api!,
      130,
      HOSTILE_RECORD.branch,
      ann.id,
      JSON.stringify(HOSTILE_RECORD),
      sha(6),
      '9130',
      now,
      now,
    );
    browser = await openChrome(SIZES[0]);
    if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  }, 90_000);
  afterAll(async () => {
    await browser?.close();
    await cloud?.close();
    await folder?.cleanup();
  });

  /** Open an address afresh as one person, and wait for `until` in the page. */
  const open = async (person: Person, hash: string, until: string) => {
    cloud.ctx.hits.clear();
    await browser.goto('about:blank');
    await browser.waitFor("location.href === 'about:blank'");
    await signInAs(browser, cloud.base, person);
    await browser.goto(`${cloud.base}/app${hash}`);
    await browser.waitFor(until, 20_000);
  };
  /** The page at both sizes and in both schemes: nothing wider than the screen, and a picture. */
  async function look(name: string) {
    for (const size of SIZES) {
      await browser.resize(size);
      for (const scheme of ['light', 'dark'] as Scheme[]) {
        await browser.setScheme(scheme);
        expect(
          await browser.evaluate<number>(
            'document.documentElement.scrollWidth - document.documentElement.clientWidth',
          ),
          `${name} at ${size.width}`,
        ).toBeLessThanOrEqual(0);
        if (SHOTS) {
          // On a phone the bar along the bottom is fixed: at the page's end it covers nothing.
          if (size.mobile)
            await browser.evaluate('window.scrollTo(0, document.documentElement.scrollHeight)');
          writeFileSync(
            join(SHOTS, `${name}-${size.width}-${scheme}.png`),
            await browser.screenshot(true),
          );
          await browser.evaluate('window.scrollTo(0, 0)');
        }
      }
    }
    await browser.setScheme('light');
    await browser.resize(SIZES[0]!);
  }
  const panelText = () => browser.evaluate<string>(`${PANEL}?.innerText ?? ''`);
  /** Each repository's heading and its three figures, as the page shows them. */
  const tiles = () =>
    browser.evaluate<{ repo: string; tiles: string[] }[]>(
      `[...${PANEL}.querySelectorAll('.evidence-repo')].map((r) => ({
        repo: r.querySelector('h3').innerText,
        tiles: [...r.querySelectorAll('.stat-tiles > div')].map((t) => t.innerText.replace(/\\s+/g, ' ').trim()),
      }))`,
    );
  const buttons = () =>
    browser.evaluate<string[]>(
      `[...${PANEL}.querySelectorAll('button, a.button')].map((b) => b.innerText.trim())`,
    );
  /** A team's Results page, with what is folded there opened. */
  const openTeam = async (person: Person, name: string, until: string) => {
    await open(
      person,
      `#/results/${teams[name]!.slug}`,
      `!!document.querySelector('main details')`,
    );
    await browser.evaluate(
      "document.querySelectorAll('main details').forEach((one) => (one.open = true))",
    );
    await browser.waitFor(until, 20_000);
  };

  it('shows a team its numbers: with a card, without, and before MyPi', async () => {
    await openTeam(ann, 'Acme', `${PANEL}?.innerText.includes('With a card')`);
    const text = await panelText();
    expect(text).toContain(
      'The last 30 days: 16 opened, 12 approved, 2 still open, 1 still a draft, 1 closed without approval. 7 carry an evidence card, and 5 of them read complete.',
    );
    const shown = await tiles();
    expect(shown.map((r) => r.repo)).toEqual(['api acme/api', 'web acme/web']);
    expect(shown[0]!.tiles[0]).toBe('With a card 4.63 hours Median of 6 with a card.');
    expect(shown[0]!.tiles[1]).toBe('Without a card 13 hours Median of 6 without a card.');
    expect(shown[0]!.tiles[2]).toMatch(
      /^Before MyPi 17 hours .+ to .+: 9 approved of 11 opened\.$/,
    );
    // `web` began to count an hour ago: nothing since, and its starting point failed. It may be
    // read again tomorrow, and the owner is told when.
    expect(shown[1]!.tiles).toEqual([
      'With a card Too few to say (0) A median needs 5 approved.',
      'Without a card Too few to say (0) A median needs 5 approved.',
      'Before MyPi Could not be read GitHub kept refusing, or asking to slow down. Try again later.',
    ]);
    expect(text).toMatch(/Since .+, when MyPi began to count it: no pull request opened\./);
    expect(text).toMatch(/MyPi can read it again after .+\./);
    expect(await buttons()).toEqual([]);
    // No person's name anywhere in the panel, and nothing ranked.
    expect(text).not.toContain('Ann');
    expect(browser.errors).toEqual([]);
    await look('team-evidence-numbers');
  }, 90_000);

  it('gives a member only the repositories of their own projects, and no button', async () => {
    await openTeam(bob, 'Acme', `${PANEL}?.innerText.includes('With a card')`);
    expect((await tiles()).map((r) => r.repo)).toEqual(['api acme/api']);
    expect(await panelText()).not.toContain('acme/web');
    expect(await buttons()).toEqual([]);
    await look('team-evidence-member');
  }, 90_000);

  it('says "Too few to say" for a median of fewer than five', async () => {
    await openTeam(ann, 'Bolt', `${PANEL}?.innerText.includes('With a card')`);
    const shown = await tiles();
    expect(shown).toHaveLength(1);
    expect(shown[0]!.tiles[0]).toBe('With a card Too few to say (3) A median needs 5 approved.');
    expect(shown[0]!.tiles[1]).toBe('Without a card Too few to say (2) A median needs 5 approved.');
    expect(shown[0]!.tiles[2]).toMatch(
      /^Before MyPi Too few to say \(2\) .+: 2 approved of 2 opened\.$/,
    );
    expect(await panelText()).toContain('The last 30 days: 6 opened, 5 approved, 1 still open.');
    await look('team-evidence-too-few');
  }, 90_000);

  it('tells a team with no connection one sentence, and the way to Settings, GitHub', async () => {
    const page = `#/results/${teams.Comet!.slug}`;
    await open(ann, page, "!!document.querySelector('main .result-new')");
    expect(
      await browser.evaluate<string>("document.querySelector('main .result-new').innerText"),
    ).toContain('The next step: connect GitHub, so that merged pull requests count.');
    await look('team-evidence-not-connected');
    // The link opens the team's Settings, where GitHub is.
    await browser.evaluate("document.querySelector('main .result-new a').click()");
    await browser.waitFor(`${section('GitHub')}?.innerText.includes('Connect GitHub')`);
  }, 90_000);

  it('says why a starting point could not be read, and offers its owner Read again', async () => {
    await openTeam(ann, 'Dune', `${PANEL}?.innerText.includes('With a card')`);
    const shown = await tiles();
    expect(shown[0]!.tiles).toEqual([
      'With a card Too few to say (0) A median needs 5 approved.',
      'Without a card 9 hours Median of 5 without a card.',
      'Before MyPi Could not be read GitHub no longer shows this repository to the App through that connection.',
    ]);
    expect(await buttons()).toEqual(['Read again']);
    // Its owner does not have to look for that: the part is open by itself.
    await browser.reload();
    await browser.waitFor(`${PANEL}?.innerText.includes('Read again')`);
    await look('team-evidence-start-failed');
    expect(browser.errors).toEqual([]);
  }, 90_000);

  const run = (uid: string) =>
    `#/p/${projects.api}/research/${encodeURIComponent(`${ann.id}:${uid}`)}`;
  const EVIDENCE = `document.querySelector('.run-evidence')`;
  const evidenceText = () => browser.evaluate<string>(`${EVIDENCE}?.innerText ?? ''`);

  it('shows a run’s evidence after its attempts: complete, with its card’s pull request', async () => {
    await open(ann, run('r_complete'), `${EVIDENCE}?.innerText.includes('complete')`);
    const text = await evidenceText();
    expect(text).toContain('Covers commit 3f9a2c7, with 2 changed files.');
    expect(text).toContain('pnpm test');
    expect(text).toContain('Second opinion (Claude Code · opus): agrees.');
    expect(text).toContain('Not checked');
    expect(text).toContain(
      'Not repeated on a second computer. To repeat it: mypi evidence repeat 120',
    );
    expect(text).toContain('Its card is on pull request #120.');
    expect(await browser.evaluate<string>(`${EVIDENCE}.querySelector('a').href`)).toBe(
      'https://github.com/acme/api/pull/120#issuecomment-9120',
    );
    // After the attempts, before what the run learned.
    const order = await browser.evaluate<string[]>(
      "[...document.querySelectorAll('.run-section h3')].map((h) => h.innerText.split('\\n')[0])",
    );
    expect(order).toEqual(['Attempts', 'Evidence', 'Comments']);
    expect(browser.errors).toEqual([]);
    await look('run-evidence-complete');
  }, 90_000);

  it('shows a partial run’s reasons and what nobody checked, in the card’s words', async () => {
    await open(ann, run('r_partial'), `${EVIDENCE}?.innerText.includes('partial')`);
    const text = await evidenceText();
    expect(text).toContain('pnpm lint failed.');
    expect(text).toContain('Covers 1 changed file that was not committed.');
    expect(text).toContain('The type check (pnpm typecheck) did not run on this code.');
    expect(text).toContain('No second opinion, and not repeated on a second computer.');
    expect(text).toContain('No test was added or changed. The tests that exist passed.');
    // No card was posted for it: no link.
    expect(await browser.evaluate<number>(`${EVIDENCE}.querySelectorAll('a').length`)).toBe(0);
    await look('run-evidence-partial');
  }, 90_000);

  it('shows hostile text as text: no element or link comes from a record', async () => {
    await open(ann, run('r_hostile'), `${EVIDENCE}?.innerText.includes('partial')`);
    const text = await evidenceText();
    expect(text).toContain(HOSTILE);
    const made = await browser.evaluate<{ tags: string[]; links: string[]; pwned: boolean }>(
      `({
        tags: [...${EVIDENCE}.querySelectorAll('*')].map((e) => e.tagName.toLowerCase()),
        links: [...${EVIDENCE}.querySelectorAll('a')].map((a) => a.href),
        pwned: !!window.pwned || !!document.querySelector('img[src="x"], img[src$="/x"]'),
      })`,
    );
    // Only the section's own elements: headings, paragraphs, lists, badges, code and one link.
    expect([...new Set(made.tags)].sort()).toEqual(
      ['a', 'code', 'h3', 'h4', 'li', 'p', 'span', 'ul'].sort(),
    );
    expect(made.links).toEqual(['https://github.com/acme/api/pull/130#issuecomment-9130']);
    expect(made.pwned).toBe(false);
    expect(browser.errors).toEqual([]);
    await look('run-evidence-hostile');
  }, 90_000);

  it('shows no Evidence for a run without it, or with a record the check refuses', async () => {
    for (const uid of ['r_plain', 'r_refused']) {
      await open(ann, run(uid), "!!document.querySelector('#run-comments')");
      expect(await browser.evaluate<boolean>(`!!${EVIDENCE}`)).toBe(false);
      expect(await browser.evaluate<string>('document.body.innerText')).not.toContain(
        'Not checked',
      );
    }
    // GitHub was never asked.
    expect(asked).toEqual([]);
  }, 90_000);
});
