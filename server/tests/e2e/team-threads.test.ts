// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { joinTeam } from '@mypi/platform';
// The client's own helpers (from the MyPi checkout): this test drives two real clients.
import { contextDirs, ipc, mypiPaths, pickContext } from '@mypi/shared';
import { CLIENT, mypi, ROOT, testEnv, type Env } from '../helpers/cli.js';
import { chromePath, openChrome } from '../helpers/chrome.js';
import { app, cloudServer, signUp, v1, type Cloud, type Person } from '../helpers/cloud.js';
import { git, gitRepo, tempDir } from '../helpers/tmp.js';

// Threads between two people of a team (0.35, STEP3), whole: this server, and two computers with the
// real command line and background service. Ann does UI in acme/web, Ben does backend in acme/api,
// and they share no project. She asks from her terminal; his rules decide what comes back. Both use
// the stand-in model of the client's own tests: no real one is asked.
interface Asked {
  tools?: unknown[];
  messages: { content: unknown }[];
}
interface Helper {
  fakeOpenAI(reply: (asked: Asked) => object): Promise<{ url: string; close(): Promise<void> }>;
  configureAgent(agentDir: string, url: string): Promise<void>;
  messageText(content: unknown): string;
}
const helper = join(CLIENT, 'tests', 'helpers', 'fake-openai.ts');
const DIST = join(ROOT, 'apps', 'dashboard', 'dist');
const browser = !!chromePath() && existsSync(join(DIST, 'computer.html'));

const ANSWER = 'Staging listens on 4310.';
const DRAFT = 'We retry three times since the outage.';
interface Computer {
  who: Person;
  env: Env;
  repo: string;
}
interface Listed {
  id: string;
  title: string;
  state: string;
  draft: string | null;
}
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let model: Awaited<ReturnType<Helper['fakeOpenAI']>>;
let ann: Computer;
let ben: Computer;
let team: string;
const cli = ({ env, repo }: Computer, ...args: string[]) => mypi(env, repo, ...args);
const folders = ({ env }: Computer) => {
  const paths = mypiPaths(env);
  return contextDirs(paths, pickContext(paths)!.id, env);
};
/** A route of someone's background service, as their own page asks it. */
const service = <T>(who: Computer, route: string, body: object = {}) =>
  ipc<T>(folders(who).socket, route, body, { timeout: 30_000 });
const list = async (who: Computer) =>
  (await service<{ threads: Listed[] }>(who, '/threads/list', { all: true })).threads;
async function until<T>(what: () => Promise<T | undefined | false>): Promise<T> {
  for (let i = 0; i < 200; i++) {
    const found = await what();
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`It did not happen in 20 seconds: ${what.toString()}`);
}
/** Every byte this server has, and everything on someone's computer but its programs. */
const bytes = (folder: string): string =>
  readdirSync(folder)
    .map((name) => join(folder, name))
    .filter((path) => existsSync(path) && !path.endsWith('.sock') && !path.endsWith('.sqlite-shm'))
    .map((path) =>
      statSync(path).isDirectory()
        ? bytes(path)
        : statSync(path).isFile()
          ? readFileSync(path).toString('latin1')
          : '',
    )
    .join('\n');

describe('two people, their computers and this server', () => {
  beforeAll(async () => {
    const { fakeOpenAI, configureAgent, messageText } = (await import(helper)) as Helper;
    dir = await tempDir('mypi-team-threads-');
    server = await cloudServer(dir.path, browser ? { assets: DIST } : {});
    model = await fakeOpenAI((asked) => {
      // A draft's session has tools, and hands in one answer. An answer that goes by itself has none.
      if (asked.tools?.length)
        return {
          toolCalls: [{ name: 'submit_draft', arguments: { answer: DRAFT, cites: [] } }],
        };
      // It gets the newest shared notes whatever was asked, so what it says depends on the question.
      const { question, sources = [] } = JSON.parse(
        messageText(asked.messages.at(-1)!.content),
      ) as { question?: string; sources?: { n: number; text: string }[] };
      const port = question?.includes('port') && sources.find((s) => s.text.includes('4310'));
      return {
        text: JSON.stringify(
          port
            ? { covered: true, answer: ANSWER, cites: [port.n] }
            : { covered: false, answer: '', cites: [] },
        ),
      };
    });
    const computer = async (name: string, project: string): Promise<Computer> => {
      const who = await signUp(server, name);
      const root = join(dir.path, name.toLowerCase());
      const env = testEnv(root, {
        MYPI_TEAM_KEYRING: 'off',
        BROWSER: join(ROOT, 'tests', 'helpers', 'fake-browser.mjs'),
        FAKE_COOKIE: who.cookie,
      });
      await configureAgent(join(env.HOME, '.pi', 'agent'), model.url);
      const repo = await gitRepo(join(dir.path, `${name}-${project}`), {
        'README.md': `# ${project}\n`,
      });
      git(repo, 'remote', 'add', 'origin', `git@github.com:acme/${project}.git`);
      return { who, env, repo };
    };
    ann = await computer('Ann', 'web');
    ben = await computer('Ben', 'api');
    team = (await v1<{ id: string }>(server.base, ann.who.token, 'POST', 'teams', { name: 'Acme' }))
      .body.id;
    // Being in this team shows nobody a project.
    server.ctx.db.prepare('UPDATE teams SET open = 0 WHERE id = ?').run(team);
    joinTeam(server.ctx.db, team, ben.who.id);
    for (const who of [ann, ben]) {
      await cli(who, 'login', server.base);
      await cli(who, 'settings', 'team-publish-delay', '0');
      await cli(who, 'team', 'share', '--team', 'acme', '--yes');
    }
    await cli(ben, 'remember', '--project', 'Staging listens on port 4310.');
    // His rules: anyone in the team gets an answer from what he shares of the API.
    await service(ben, '/team/agent/use', { project: 'api', use: 'team' });
    await service(ben, '/team/agent/switch', { on: true });
    await service(ben, '/team/sync');
  }, 180_000);
  afterAll(async () => {
    for (const who of [ann, ben]) if (who) await cli(who, 'daemon', 'stop').catch(() => {});
    await model?.close();
    await server?.close();
    await dir?.cleanup();
  }, 60_000);

  it('she asks from her terminal, and his MyPi answers from a note he shares', async () => {
    const mine = await v1<{ projects: { name: string }[] }>(
      server.base,
      ann.who.token,
      'GET',
      'me',
    );
    expect(mine.body.projects.map((p) => p.name)).toEqual(['web']);
    const out = await cli(ann, 'team', 'ask', 'Ben', 'Which port does staging use?');
    expect(out).toContain(`Ben's MyPi, just now:\n  ${ANSWER}`);
    expect(out).toMatch(/from a note in api, \d{4}-\d\d-\d\d: Staging listens on port 4310\./);
    const [thread] = (
      await app<{ threads: { id: string; state: string; messages: object[] }[] }>(
        server.base,
        ann.who.cookie,
        'GET',
        'threads',
      )
    ).body.threads;
    expect(thread).toMatchObject({
      state: 'answered',
      messages: [
        { author: ann.who.id, via: 'person' },
        {
          author: ben.who.id,
          via: 'mypi',
          text: ANSWER,
          sources: [{ kind: 'note', project: 'api', text: 'Staging listens on port 4310.' }],
        },
      ],
    });
    // The computer that answered holds the thread no longer.
    expect(server.ctx.db.prepare('SELECT COUNT(*) AS n FROM thread_claims').get()).toEqual({
      n: 0,
    });
  }, 90_000);

  it('what he shares does not cover goes to him, with a draft nobody else can know of', async () => {
    const out = await cli(ann, 'team', 'ask', 'Ben', 'Why do uploads retry?');
    expect(out).toContain("I've passed this to Ben.");
    const drafted = await until(async () => (await list(ben)).find((t) => t.draft === 'ready'));
    expect(drafted).toMatchObject({ title: 'Why do uploads retry?', state: 'passed' });
    // It is on his computer, and neither on hers nor here: not in a table, a log or a journal.
    expect(bytes(join(dir.path, 'ben'))).toContain(DRAFT);
    for (const place of ['ann', 'server'])
      expect(bytes(join(dir.path, place)).includes(DRAFT), place).toBe(false);
    const read = await app(server.base, ann.who.cookie, 'GET', `threads/${drafted.id}`);
    expect(read.body).toMatchObject({ state: 'passed', messages: [{ via: 'person' }] });
    expect(read.text).not.toMatch(/draft/i);

    // He reads it, and sends it as it is. She reads it as his own words.
    await service(ben, '/threads/send', { id: drafted.id });
    await until(
      async () => (await list(ann)).find((t) => t.id === drafted.id)?.state === 'answered',
    );
    const answer = await cli(ann, 'team', 'thread', drafted.id);
    expect(answer).toContain(`Ben, just now:\n  ${DRAFT}`);
    expect(answer).not.toContain("Ben's MyPi, just now");
    const sums = server.ctx.db
      .prepare('SELECT asked, by_mypi, passed, by_person, taken_back FROM thread_weeks')
      .all();
    expect(sums).toEqual([{ asked: 2, by_mypi: 1, passed: 1, by_person: 1, taken_back: 0 }]);
  }, 90_000);

  it('what she has read is read on the dashboard too, and he never learns it', async () => {
    const { id } = (await list(ann)).find((t) => t.title === 'Why do uploads retry?')!;
    type Read = { seq: number; seen: number };
    const page = async (who: Computer) =>
      (await app<Read>(server.base, who.who.cookie, 'GET', `threads/${id}`)).body;
    const [hers, his] = [await page(ann), await page(ben)];
    expect(hers.seen).toBeLessThan(hers.seq);
    await service(ann, '/threads/seen', { id });
    await until(async () => (await page(ann)).seen === hers.seq);
    expect(await page(ben)).toEqual(his);
    // The other way: read on the dashboard, and her computer hears of it.
    await service(ben, '/threads/reply', { id, text: 'It was in March.' });
    const { seq } = await until(async () => {
      const now = await page(ann);
      return now.seq > hers.seq && now;
    });
    const unread = async () =>
      (
        await service<{ threads: { id: string; unread: boolean }[] }>(ann, '/threads/list', {
          all: true,
        })
      ).threads.find((t) => t.id === id)!.unread;
    await until(unread);
    await app(server.base, ann.who.cookie, 'POST', `threads/${id}/seen`, { seq });
    await until(async () => !(await unread()));
  }, 60_000);

  it('a follow-up she takes back asks him nothing, his computer on or off meanwhile', async () => {
    await cli(ann, 'team', 'ask', 'Ben', 'Which port is it on staging now?');
    const { id } = (await list(ann)).find((t) => t.title === 'Which port is it on staging now?')!;
    interface Page {
      state: string;
      needsYou: boolean;
      unread: boolean;
      messages: { id: string; text: string }[];
    }
    const his = () => service<Page>(ben, '/threads/get', { id });
    const hers = () => service<Page>(ann, '/threads/get', { id });
    const here = async () =>
      (await app<Page>(server.base, ann.who.cookie, 'GET', `threads/${id}`)).body;
    const onToday = async () =>
      (await service<{ needs: { id: string }[] }>(ben, '/today')).needs.map((item) => item.id);
    const follow = async (text: string) => {
      await service(ann, '/threads/reply', { id, text });
      return (await until(async () => (await here()).messages.find((m) => m.text === text))).id;
    };
    const takeBack = async (message: string) => {
      await service(ann, '/threads/takeback', { id, message });
      await until(async () => (await here()).state === 'answered');
    };
    expect((await here()).state).toBe('answered');
    await service(ann, '/threads/seen', { id });
    // His MyPi passes it to him, with a draft. Then it is gone, and so is the draft.
    const first = await follow('And why was it changed?');
    await until(async () => (await list(ben)).find((t) => t.id === id)?.draft === 'ready');
    expect(await onToday()).toContain(`ask:${id}`);
    await takeBack(first);
    await until(async () => (await his()).state === 'answered');
    expect((await list(ben)).find((t) => t.id === id)!.draft).toBeNull();
    expect(await onToday()).not.toContain(`ask:${id}`);
    // It is no news to her, on her computer or on the dashboard.
    expect(await hers()).toMatchObject({ state: 'answered', unread: false });
    expect(await here()).toMatchObject({ unread: false, messages: [{}, { text: ANSWER }] });

    // His computer is off while she asks, and takes it back. It comes back to nothing to do.
    const passed = () =>
      server.ctx.db.prepare('SELECT sum(passed) AS n FROM thread_weeks').get() as { n: number };
    const before = passed();
    await cli(ben, 'daemon', 'stop');
    const second = await follow('Or is it another one in the tests?');
    expect((await here()).state).toBe('waiting');
    await takeBack(second);
    await cli(ben, 'team', 'threads');
    await service(ben, '/team/sync');
    await until(async () => (await his()).state === 'answered');
    expect((await his()).messages.map((m) => m.text)).toEqual([
      'Which port is it on staging now?',
      ANSWER,
    ]);
    expect(await onToday()).not.toContain(`ask:${id}`);
    expect(passed()).toEqual(before);
  }, 120_000);

  it.skipIf(!browser)(
    'his dashboard says the same with a draft and without; the draft is on his computer’s page',
    async () => {
      await cli(ann, 'team', 'ask', 'Ben', 'Why is the queue slow on Mondays?');
      const drafted = async (title: string) =>
        until(async () => (await list(ben)).find((t) => t.title === title && t.draft === 'ready'));
      const { id } = await drafted('Why is the queue slow on Mondays?');
      const pages = async (thread: string) =>
        Promise.all(
          [`threads/${thread}`, 'people', `people/${ann.who.id}`, 'today'].map(
            async (path) => (await app(server.base, ben.who.cookie, 'GET', path)).body,
          ),
        );
      // Without the times "since" and the runs count from, which are now.
      const same = async () => JSON.stringify(await pages(id)).replace(/"at":\d+,"summary"/, '');
      const ready = await same();
      expect(ready).toContain(`ask:${id}`);
      await service(ben, '/threads/drop', { id });
      expect((await list(ben)).find((t) => t.id === id)!.draft).toBeNull();
      expect(await same()).toBe(ready);
      expect(ready).not.toMatch(/draft/i);

      // Another question, his laptop online, and a browser he paired with it.
      await cli(ann, 'team', 'ask', 'Ben', 'Why are there two queues?');
      const other = await drafted('Why are there two queues?');
      expect(await cli(ben, 'remote', 'on')).toContain('(connected)');
      const chrome = await openChrome({ width: 1280, height: 900 });
      const main = (text: string) =>
        `!!document.querySelector('main')?.innerText.includes(${JSON.stringify(text)})`;
      const press = async (words: string, within: string) => {
        const found = `[...document.querySelectorAll(${JSON.stringify(within)} + ' :is(button, a)')].find((b) => b.innerText.trim() === ${JSON.stringify(words)} && !b.disabled)`;
        await chrome.waitFor(`!!${found}`, 30_000);
        await chrome.evaluate(`${found}.click()`);
      };
      try {
        await chrome.cookie(server.base, 'mypi_s', ben.who.cookie.replace(/^mypi_s=/, ''));
        await chrome.goto(`${server.base}/app/pair`);
        const code = await chrome.waitFor<string>(
          "document.querySelector('[data-code]')?.dataset.code",
        );
        expect(await cli(ben, 'remote', 'pair', code)).toContain('Paired:');
        await chrome.waitFor("location.pathname.startsWith('/app/computer/')");
        // Today has each thread once: the one with a draft from his laptop, where it can be sent.
        await chrome.goto(`${server.base}/app#/`);
        await chrome.waitFor(main(`Only you see this draft: ${DRAFT}`), 30_000);
        const items = await chrome.evaluate<string[]>(
          "[...document.querySelectorAll('main .need')].map((n) => n.innerText)",
        );
        expect(items.map((text) => /Ann asks: .*/.exec(text)?.[0]).sort()).toEqual([
          'Ann asks: Why are there two queues?',
          'Ann asks: Why is the queue slow on Mondays?',
        ]);
        // The thread here: the same line as for the one whose draft he dropped, and a link.
        for (const thread of [id, other.id]) {
          await chrome.evaluate(`location.hash = '#/threads/${thread}'`);
          await chrome.waitFor(main('Your MyPi may have a draft on '));
          expect(await chrome.evaluate(main(DRAFT))).toBe(false);
          await chrome.waitFor(
            `!!document.querySelector('main .notice a[href$="#/threads/${thread}"]')`,
          );
        }
        await chrome.evaluate("document.querySelector('main .notice a').click()");
        await chrome.waitFor("!!document.querySelector('main .draft textarea')", 30_000);
        expect(await chrome.evaluate("document.querySelector('main .draft textarea').value")).toBe(
          DRAFT,
        );
        await press('Send to Ann', 'main .draft');
        const sent = await until(async () => {
          const read = await app<{ state: string; messages: { text: string }[] }>(
            server.base,
            ann.who.cookie,
            'GET',
            `threads/${other.id}`,
          );
          return read.body.state === 'answered' && read.body;
        });
        expect(sent.messages.at(-1)!.text).toBe(DRAFT);
        // He sent it himself, so there is nothing more to look for.
        await chrome.goto(`${server.base}/app#/threads/${other.id}`);
        await chrome.waitFor(main('Write to Ann'), 30_000);
        expect(await chrome.evaluate(main('may have a draft'))).toBe(false);
        expect(chrome.errors).toEqual([]);
      } finally {
        await chrome.close();
      }
    },
    180_000,
  );

  it('neither log says a word of what was asked, answered or passed on', () => {
    for (const who of [ann, ben])
      expect(readFileSync(join(folders(who).state, 'daemon.log'), 'utf8')).not.toMatch(
        /draft|passed|upload|staging|three times|queue/i,
      );
  });
});
