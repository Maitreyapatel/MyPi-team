// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { GoalDetail, RecordView } from '@mypi/protocol';
import { sameFile } from '../helpers/dashboard-board.js';
import {
  a,
  chrome,
  go,
  has,
  j,
  open,
  press,
  ready,
  says,
  server,
  set,
  texts,
  value,
} from '../helpers/dashboard-people.js';
import { board } from '../helpers/goals.js';
import { fakeLink, type FakeLink, type Sse } from '../helpers/links.js';

// What Ann does with goals on the dashboard (0.36, STEP4): she writes one, and presses every button that a goal offers
// her, once. A run starts on a computer of hers. How it all looks is in dashboard-board.test.ts.
const goals = () =>
  (
    server.ctx.db.prepare('SELECT id FROM goals ORDER BY created, rowid').all() as { id: string }[]
  ).map(({ id }) => id);
const read = async (id: string) => (await board(a.ann).read(id)).body as GoalDetail;
/** Set a field by the words of its label. */
const fill = async (label: string, text: string) => {
  await chrome.evaluate(
    `[...document.querySelectorAll('main label')].find((l) => l.innerText.trim().startsWith(${j(label)})).querySelector('input, select').setAttribute('data-here', '')`,
  );
  await set('[data-here]', text);
  await chrome.evaluate(`document.querySelector('[data-here]').removeAttribute('data-here')`);
};
const pick = (words: string) =>
  chrome.evaluate(
    `[...document.querySelectorAll('.board-kinds label')].find((l) => l.innerText.trim() === ${j(words)}).click()`,
  );
const isAt = (step: string) =>
  chrome.waitFor(`document.querySelector('main .board-steps .now')?.innerText === ${j(step)}`);

let laptop: FakeLink;
let stream: Sse | undefined;
/** What Ann's laptop was asked from the dashboard. */
const calls: { op: string; args: Record<string, unknown> }[] = [];
/** Her laptop, online and paired with this browser. It has the project acme/api alone, and can start a run. */
/** Her laptop has no sandbox. */
let bare = false;
async function online() {
  laptop = await fakeLink(server.base, a.ann.token, {
    memory: 'Personal',
    ops: ['goals/get', 'goals/start', 'team/steer'],
  });
  stream = await laptop.open();
  const sse = stream;
  void (async () => {
    for (let at = 0; !sse.ended; await new Promise((done) => setTimeout(done, 20)))
      for (; at < sse.frames.length; at++) {
        const { event, data } = sse.frames[at]!;
        if (event !== 'call') continue;
        const { op, args } = JSON.parse(String(data.envelope)) as (typeof calls)[number];
        calls.push({ op, args });
        const { project } = await read(String(args.id));
        await laptop.answer(String(data.call), {
          ok: true,
          value: op === 'goals/get' ? { here: project === a.api, bare } : { ok: true },
        });
      }
  })();
  // What pairing leaves in this browser: the computer it trusts, with its key.
  await chrome.evaluate(`new Promise((resolve, reject) => {
    const open = indexedDB.open('mypi-remote', 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore('keys');
      open.result.createObjectStore('links');
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const put = open.result.transaction('links', 'readwrite').objectStore('links')
        .put(${j({ link: laptop.link, computerKey: laptop.key, label: "Ann's laptop", at: 1 })}, ${j(laptop.link)});
      put.onsuccess = () => { open.result.close(); resolve(true); };
    };
  })`);
}
beforeAll(() => {
  if (!ready) return;
  // Somebody to hand a goal of the web to.
  server.ctx.db
    .prepare("INSERT INTO members(project, user, role, joined) VALUES (?, ?, 'member', 1)")
    .run(a.web, a.chen.who.id);
});
afterAll(async () => {
  await stream?.close();
});

describe.skipIf(!ready)('what a person does with goals on the dashboard', () => {
  it('writes one in a sentence, and one with a command for a teammate', async () => {
    await open(a.ann, '#/board');
    await press('New goal');
    await press('Put it on the board');
    await chrome.waitFor(says('Say in one sentence what is wanted.'));
    await set('.board-form textarea', 'A calmer sign-in page');
    await fill('Project', a.web);
    await press('Put it on the board');
    await chrome.waitFor(`!${has('.board-form')} && ${says('done when Ann looks at it')}`);
    expect(await read(goals()[0]!)).toMatchObject({
      text: 'A calmer sign-in page',
      project: a.web,
      check: { kind: 'look' },
      author: a.ann.who.id,
      owner: null,
      from: 'person',
    });
    await press('New goal');
    await set('.board-form textarea', 'Say why an import failed');
    await fill('Project', a.api);
    await pick('A command passes');
    await fill('The command', 'pnpm test imports');
    await fill('Who does it', a.ben.who.id);
    await press('Put it on the board');
    await chrome.waitFor(says('offered to Ben'));
    expect(await read(goals()[1]!)).toMatchObject({
      project: a.api,
      check: { kind: 'command', command: 'pnpm test imports' },
      offered: a.ben.who.id,
    });
    expect(chrome.errors).toEqual([]);
  }, 45_000);

  it('every button of a goal of hers does what it says', async () => {
    const id = goals()[0]!;
    await go(`#/board/${id}`);
    await isAt('To take');
    await press('Change it');
    await chrome.waitFor(has('.board-form'));
    expect(await value('.board-form textarea')).toBe('A calmer sign-in page');
    await set('.board-form textarea', 'A quiet sign-in page');
    await fill('Why', 'People told us so.');
    await press('Save');
    await chrome.waitFor(says('A quiet sign-in page'));
    expect(await read(id)).toMatchObject({
      text: 'A quiet sign-in page',
      why: 'People told us so.',
    });
    await press('Take it');
    await isAt('At work');
    // She looks at it herself, as whoever writes a goal does.
    await press('Not yet');
    await chrome.waitFor(says('Ann looked at it: not yet'));
    await press('Looks good');
    await isAt('Checked');
    await press('Done');
    await press('It is done');
    await isAt('Done');
    await press('Open it again');
    await isAt('At work');
    await press('Hand it over');
    await chrome.waitFor(has('.board-over select'));
    await press('Offer it');
    await chrome.waitFor(says('It changes hands when Chen takes it.'));
    expect((await read(id)).offered).toBe(a.chen.who.id);
    await press('Give it back');
    await press('Give it back', 'main .sure');
    await isAt('To take');
    await press('Set aside');
    await press('Set aside', 'main .sure');
    await chrome.waitFor(says('Set aside, so it is not on the board'));
    await press('Bring it back');
    await isAt('To take');
    await press('Delete');
    await press('Delete', 'main .sure');
    await chrome.waitFor(`location.hash === '#/board'`);
    expect(goals()).not.toContain(id);
    expect(chrome.errors).toEqual([]);
  }, 45_000);

  it('passes on what Ben offers, follows it, and hears on Today that it is done', async () => {
    const id = (
      await board(a.ben).add(a.api, 'Fewer mails about one order', { offer: a.ann.who.id })
    ).body.id;
    await go(`#/board/${id}`);
    await chrome.waitFor(says('Ben offers you this goal.'));
    await press('Not me');
    await chrome.waitFor(says('Ann passed on it'));
    await press('Tell me when it is done');
    await chrome.waitFor(says('You hear when it is done'));
    await board(a.ben).act(id, 'take');
    await board(a.ben).act(id, 'done');
    await open(a.ann, '#/');
    await chrome.waitFor(says('Done: Fewer mails about one order'));
    await press('Got it');
    await chrome.waitFor(`!${says('Done: Fewer mails about one order')}`);
    expect(
      server.ctx.db.prepare('SELECT COUNT(*) AS n FROM goal_follows WHERE goal = ?').get(id),
    ).toEqual({ n: 0 });
    expect(chrome.errors).toEqual([]);
  }, 45_000);

  it("speaks to Ben's run, as a direction where he lets teammates, else for him to read", async () => {
    const id = (await board(a.ben).add(a.api, 'Retry failed uploads', { take: true })).body.id;
    const uid = `${a.ben.who.id}:t_uploads`;
    const card = (steer: boolean) =>
      a.ben.v1('PUT', 'live', {
        project: a.api,
        uid,
        card: { name: 'uploads', state: 'running', metric: 'failures', steer, recent: [] },
      });
    await card(false);
    await board(a.ben).told(id, { run: { uid, attempt: 1, of: 10 } });
    await go(`#/board/${id}`);
    await chrome.waitFor(says("Ben reads it, and can pass it on to the run's agents."));
    expect(await chrome.evaluate(has('main .board-say input[type="checkbox"]'))).toBe(false);
    await set('main .board-say input', 'Look at the queue first');
    await press('Send');
    await chrome.waitFor(`document.querySelector('main .board-say input').value === ''`);
    await card(true);
    await open(a.ann, `#/board/${id}`);
    await chrome.waitFor(has('main .board-say input[type="checkbox"]'));
    await set('main .board-say input[type="text"]', 'Wait longer');
    await chrome.evaluate(
      `document.querySelector('main .board-say input[type="checkbox"]').click()`,
    );
    await press('Send');
    await chrome.waitFor(`document.querySelector('main .board-say input').value === ''`);
    const said = server.ctx.db
      .prepare(
        "SELECT data FROM records WHERE kind = 'comment' AND author = ? ORDER BY created, rowid",
      )
      .all(a.ann.who.id) as unknown as Pick<RecordView, 'data'>[];
    expect(said.map(({ data }) => JSON.parse(String(data)))).toMatchObject([
      { on: `run:${uid}`, text: 'Look at the queue first' },
      { on: `run:${uid}`, text: 'Wait longer', direction: true },
    ]);
    expect(JSON.parse(String(said[0]!.data))).not.toHaveProperty('direction');
    // The run ends: what it came to is with the project's work.
    await a.ben.v1('DELETE', 'live', { project: a.api, uid });
    await board(a.ben).told(id, { run: { uid, ended: true } });
    await open(a.ann, `#/board/${id}`);
    await chrome.waitFor(says('The run ended. Its result stands in the project.'));
    await press('See the result');
    await chrome.waitFor(`location.hash === '#/p/${a.api}/work'`);
    expect(chrome.errors).toEqual([]);
  }, 45_000);

  it("asks Ben's MyPi about the file that both agents change", async () => {
    await sameFile('src/orders.ts');
    await open(a.ann, '#/board');
    await press('Ask Ben');
    await chrome.waitFor(has('.board-up form'));
    expect(await value('.board-up form input')).toBe('Are you done with src/orders.ts?');
    await press('Send');
    await chrome.waitFor(`location.hash.startsWith('#/threads/')`);
    await chrome.waitFor(says('Are you done with src/orders.ts?'));
    expect(chrome.errors).toEqual([]);
  }, 45_000);

  it('starts a run on her laptop where it has the project; else there is the line to copy', async () => {
    const [inApi, inWeb] = [
      (await board(a.ann).add(a.api, 'Prices in every currency')).body,
      (await board(a.ann).add(a.web, 'Keep drafts when offline')).body,
    ];
    await open(a.ann, `#/board/${inApi.id}`);
    const line = (n: number) => `mypi board take ${n} --run`;
    await chrome.waitFor(says(line(inApi.n)));
    await online();
    await open(a.ann, `#/board/${inApi.id}`);
    // One computer (0.39): the button names it.
    const take = await chrome.waitFor<string>(
      "[...document.querySelectorAll('main .board-buttons button')].map((b) => b.innerText.trim()).find((t) => t.startsWith('Take it and start on '))",
    );
    await press(take);
    await chrome.waitFor(
      `document.querySelector('.toast')?.innerText.includes('Your MyPi works on it on')`,
    );
    // With the command that was on screen: another one would not run there.
    const { command: saw } = inApi.check as { command: string };
    expect(calls.filter(({ op }) => op === 'goals/start')).toEqual([
      { op: 'goals/start', args: { id: inApi.id, saw } },
    ]);
    // Without a sandbox there, she says yes to a teammate's command first.
    bare = true;
    try {
      const other = (await board(a.ben).add(a.api, 'Prices with taxes')).body;
      await go(`#/board/${other.id}`);
      await chrome.waitFor(says('cannot isolate it'));
      expect(
        await chrome.evaluate(`document.querySelector('.board-buttons button').disabled`),
      ).toBe(true);
      await chrome.evaluate(`document.querySelector('main .notice .board-tick input').click()`);
      await press(take);
      await vi.waitFor(() =>
        expect(calls.filter(({ op }) => op === 'goals/start').at(-1)!.args).toMatchObject({
          id: other.id,
          unsandboxed: true,
        }),
      );
    } finally {
      bare = false;
    }
    // The laptop does not have the web project.
    await go(`#/board/${inWeb.id}`);
    await chrome.waitFor(says(line(inWeb.n)));
    expect(await texts('main .board-ways button')).toEqual(['Copy', 'Take it']);
    expect(chrome.errors).toEqual([]);
  }, 45_000);
});
