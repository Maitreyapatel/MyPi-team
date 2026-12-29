// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// People on the dashboard in a real browser: Ben, who is asked, the team's page, and someone in no team.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTeam, joinTeam } from '@mypi/platform';
import type { TodayFeed } from '../../vendor/mypi-client/packages/shared/src/types.js';
import { fakeLink, type FakeLink, type Sse } from '../helpers/links.js';
import { threadThatEnds, type Computer, type Ends } from '../helpers/threads.js';
import {
  ready,
  MINUTE,
  DAY,
  RETRY,
  QUESTION,
  DRAFT,
  server,
  a,
  chrome,
  j,
  says,
  has,
  main,
  texts,
  value,
  set,
  press,
  choose,
  open,
  go,
  look,
  age,
  ask,
} from '../helpers/dashboard-people.js';

describe.skipIf(!ready)('Ben, on the dashboard', () => {
  let question = '';
  let request = '';
  let laptop: FakeLink;
  let stream: Sse;
  /** What Ben's laptop answers to `today`: it has a draft for Ann's question. */
  const feed = (): TodayFeed => ({
    needs: [
      {
        id: `ask:${question}`,
        kind: 'ask',
        title: 'Ann asks: Will the number of retries stay as it is?',
        detail: DRAFT,
        at: Date.now() - 5 * MINUTE,
        href: `#/threads/${question}`,
        actions: [
          {
            label: 'Send',
            route: 'threads/send',
            body: { id: question },
            confirm: 'Send this draft to Ann as your answer?',
            done: 'Sent.',
          },
          {
            label: 'Drop',
            route: 'threads/drop',
            body: { id: question },
            confirm: 'Drop this draft? The question stays.',
            done: 'Dropped.',
          },
        ],
      },
    ],
    running: [],
    since: {
      at: Date.now() - DAY,
      summary: null,
      runs: [],
      findings: [],
      memory: { added: 0, changed: 0, forgot: 0, topics: 0 },
    },
    start: null,
  });
  /** Every call the laptop got from the dashboard, by its route. */
  const calls: string[] = [];
  /** His laptop, online, with remote use on; it answers `today` and nothing else. */
  async function online() {
    laptop = await fakeLink(server.base, a.ben.token, {
      memory: 'Personal',
      ops: ['today', 'threads/get', 'threads/send', 'threads/drop', 'team/agent'],
    });
    stream = await laptop.open();
    void (async () => {
      for (let at = 0; !stream.ended; await new Promise((done) => setTimeout(done, 20)))
        for (; at < stream.frames.length; at++) {
          const { event, data } = stream.frames[at]!;
          if (event !== 'call') continue;
          const { op } = JSON.parse(String(data.envelope)) as { op: string };
          calls.push(op);
          await laptop.answer(
            String(data.call),
            op === 'today'
              ? { ok: true, value: feed() }
              : { ok: false, error: { message: 'Not here.', code: 'NOT_FOUND' } },
          );
        }
    })();
  }
  /** What pairing leaves in this browser: the computer it trusts, with its key. */
  const pair = () =>
    chrome.evaluate(`new Promise((resolve, reject) => {
      const open = indexedDB.open('mypi-remote', 1);
      open.onupgradeneeded = () => {
        open.result.createObjectStore('keys');
        open.result.createObjectStore('links');
      };
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const put = open.result.transaction('links', 'readwrite').objectStore('links')
          .put(${j({ link: laptop.link, computerKey: laptop.key, label: "Ben's laptop", at: 1 })}, ${j(laptop.link)});
        put.onsuccess = () => { open.result.close(); resolve(true); };
      };
    })`);

  beforeAll(async () => {
    if (!ready) return;
    server.ctx.db.exec('DELETE FROM threads');
    question = await ask(a.ann, a.ben, 'Will the number of retries stay as it is?', {
      project: 'github.com/acme/api',
    });
    await a.ben.claim(question);
    await a.ben.move(question, 'waiting', 'passed');
    age(question, 6 * MINUTE);
    request = await ask(a.ann, a.ben, 'Add a “retry” button to the failed uploads', {
      kind: 'work',
      project: 'github.com/acme/api',
    });
    age(request, 25 * MINUTE);
  }, 60_000);
  afterAll(async () => {
    await stream?.close();
  });

  it('reads on Today what waits for him, with every computer of his off', async () => {
    await open(a.ben, '#/');
    await chrome.waitFor(says('Ann asks: Will the number of retries stay as it is?'));
    expect(await texts('main .need-title')).toEqual([
      'Ann asks: Will the number of retries stay as it is?',
      'Ann requests work: Add a “retry” button to the failed uploads',
    ]);
    expect(await main()).not.toMatch(/draft/i);
    await look('today-ask');
  }, 60_000);

  it('always has an empty box for his own words; a draft may be on his computer', async () => {
    await press('Open', 'main .need');
    await chrome.waitFor(says('Ann asked your MyPi'));
    expect(await texts('main .thread-sub .badge')).toEqual(['needs you']);
    expect(await value('#own-words')).toBe('');
    expect(await main()).toContain('Your MyPi may have a draft on your computer.');
    await look('thread-yours');
  }, 60_000);

  it('with a paired computer online: a link to its page, in the same words; and its item on Today', async () => {
    await online();
    await pair();
    await open(a.ben, `#/threads/${question}`);
    await chrome.waitFor(says("Your MyPi may have a draft on Ben's laptop."), 15_000);
    expect(
      await chrome.evaluate<string>(
        `[...document.querySelectorAll('main .notice a')].find((e) => e.innerText === "Ben's laptop").getAttribute('href')`,
      ),
    ).toBe(`/app/computer/${laptop.link}#/threads/${question}`);
    await look('thread-yours-online');
    // The same for a request, whether or not the laptop has a plan, and it was not asked.
    await go(`#/threads/${request}`);
    await chrome.waitFor(says("Your MyPi may have a plan on Ben's laptop."), 15_000);
    expect(await main()).toContain('Ann asks you for work');
    expect(await main()).toContain('Nothing starts unless you say so.');
    await look('thread-request');
    expect(new Set(calls)).toEqual(new Set(['today']));
    // On Today the laptop's item is there in place of the server's, once, with Send and Drop.
    await go('#/');
    await chrome.waitFor(says(DRAFT));
    const items = await texts('main .need');
    expect(items.filter((text) => text.includes('Will the number of retries'))).toHaveLength(1);
    expect(items[0]).toMatch(/Send\s+Drop\s+Open/);
    expect(items[1]).toContain('Ann requests work');
    await look('today-ask-online');
  }, 90_000);

  it('answers in his own words, and says “Not now” to a request', async () => {
    await go(`#/threads/${question}`);
    await chrome.waitFor(has('#own-words'));
    await set('#own-words', 'For now yes. Ask me again in January, before you build on it.');
    await press('Send', '.own-words');
    await chrome.waitFor(says('answered'));
    await chrome.waitFor("document.activeElement?.matches('li.said.mine')");
    expect((await a.ann.read(question)).body).toMatchObject({
      state: 'answered',
      messages: [{}, { via: 'person', sources: [] }],
    });
    // He has said it himself: no draft is waited for.
    expect(await main()).not.toMatch(/draft/i);
    await look('thread-yours-answered');
    await go(`#/threads/${request}`);
    await press('Not now');
    await press('Not now', 'main .sure');
    await chrome.waitFor(says('not now'));
    expect((await a.ann.read(request)).body.state).toBe('declined');
    await look('thread-declined');
  }, 90_000);

  it('follows the work he let his MyPi do, and says “Not now” also once it is done', async () => {
    const id = await ask(a.ann, a.ben, 'Add a filter for failed uploads', {
      kind: 'work',
      project: 'github.com/acme/api',
    });
    await a.ben.move(id, 'waiting', 'passed');
    for (const [from, to, words] of [
      ['passed', 'working', "Your MyPi is working on it. Watch it, or stop it, on Ben's laptop."],
      ['working', 'failed', "The work did not pass its check. See why on Ben's laptop."],
      ['failed', 'working', "Your MyPi is working on it. Watch it, or stop it, on Ben's laptop."],
      [
        'working',
        'checked',
        "The work passed its check. See it, and open the pull request, on Ben's laptop.",
      ],
    ] as const) {
      await a.ben.move(id, from, to);
      await open(a.ben, `#/threads/${id}`);
      await chrome.waitFor(says(words), 15_000);
      expect(await main()).not.toMatch(/draft|plan/i);
      await look(`work-yours-${to}`);
    }
    await press('Not now');
    await press('Not now', 'main .sure');
    await chrome.waitFor(says('not now'));
    expect((await a.ann.read(id)).body.state).toBe('declined');
    // He starts it after all, and it ends in a pull request.
    await a.ben.move(id, 'declined', 'working');
    await a.ben.move(id, 'working', 'checked');
    await a.ben.propose(id);
    await open(a.ben, `#/threads/${id}`);
    await chrome.waitFor(says('github.com/acme/api #12'));
    await look('work-yours-proposed');
  }, 120_000);

  it('reads what his MyPi answered by itself, and where it may have more to say', async () => {
    const id = await ask(a.ann, a.ben, QUESTION, { project: 'github.com/acme/api' });
    await a.ben.claim(id);
    await go(`#/threads/${id}`);
    await chrome.waitFor(says('Your MyPi is looking at it.'));
    await look('thread-looking');
    await a.ben.answer(id, 'An upload is tried 5 times, for up to 6 hours.', {
      sources: [{ kind: 'note', uid: 'n_retry', project: 'api', text: RETRY, at: 1 }],
    });
    await chrome.waitFor(says('answered by itself'), 15_000);
    await chrome.waitFor(says("Your MyPi may have a draft on Ben's laptop."), 15_000);
    await look('thread-yours-by-itself');
  }, 90_000);

  it('reads whether his MyPi is on in each team, and where to change it', async () => {
    const other = String(createTeam(server.ctx.db, a.ben.who.id, 'Beta Labs').id);
    await open(a.ben, '#/people');
    await chrome.waitFor(says('Beta Labs'));
    expect(await main()).toContain('Nobody else is here yet. Invite a teammate');
    await look('people-two-teams');
    await choose('You: Your MyPi');
    await chrome.waitFor(says('On in Acme'));
    const page = await main();
    expect(page).toContain('Off in Beta Labs');
    expect(page).toContain('Change this at your computer: mypi team agent');
    expect(page).toContain(
      'Acme: on\nAnswer questions: yes\nLook in my code: yes\nTake on work: yes',
    );
    expect(page).toContain('Beta Labs: off');
    await chrome.waitFor(says("what it did are on Ben's laptop."));
    await chrome.waitFor(has(`main .notice a[href="/app/computer/${laptop.link}#/you/agent"]`));
    expect(await chrome.evaluate(has('main input, main select, main button'))).toBe(false);
    await look('your-mypi');
    // In both teams Ann may be asked from: the box has the team to choose.
    joinTeam(server.ctx.db, other, a.dara.who.id);
    await a.dara.put(other, {});
    await open(a.ben, `#/people/${a.dara.who.id}`);
    await chrome.waitFor(has('.ask-box select[aria-label="Team"]'));
    await set('.ask-box textarea', 'x'.repeat(4001));
    await chrome.waitFor(says('1 character too many.'));
    expect(
      await chrome.evaluate(
        "[...document.querySelectorAll('.ask-box button')].every((b) => b.disabled)",
      ),
    ).toBe(true);
    await look('person-two-teams');
  }, 90_000);
});

describe.skipIf(!ready)('the team’s results', () => {
  const page = async (who: Computer) => {
    await open(who, `#/results/${a.slug}`);
    await chrome.waitFor(says('Questions and requests'));
  };
  const panel = async () =>
    (
      await chrome.evaluate<string>(
        "[...document.querySelectorAll('main section')].find((s) => s.querySelector('h2')?.innerText === 'Questions and requests').innerText",
      )
    ).replace(/\n+/g, '\n');
  it('says that there is too little to say, then the sums, and names nobody', async () => {
    // A team that has nothing at all yet reads one sentence, and none about questions.
    await open(a.ann, `#/results/${a.slug}`);
    await chrome.waitFor(says('Nothing to show yet.'));
    expect(await main()).not.toContain('Questions and requests');
    await a.share('n_cents', 'Money is counted in cents.', a.api, { type: 'convention' });
    await page(a.ann);
    await chrome.waitFor(says('No numbers yet. The next can come on'));
    await look('team-threads-few', 'main .results-page > .block:last-of-type');
    let at = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => at);
    const now = at;
    const people = [a.ann, a.ben, a.chen, a.dara];
    const some = (n: number, ends: Ends, weeks: number) => {
      for (const asker of people)
        for (const owner of people)
          for (let i = 0; asker !== owner && i < n; i++)
            threadThatEnds(
              server,
              a.team,
              asker,
              owner,
              ends,
              now - (weeks + 1) * 7 * DAY,
              (to) => {
                at = to;
              },
            );
    };
    try {
      for (const [weeks, mypi] of [2, 3, 2, 3, 1].entries()) {
        some(mypi, 'mypi', weeks);
        some(1, 'person', weeks);
        some(1, weeks % 2 ? 'proposed' : 'started', weeks);
      }
      some(1, 'back', 0);
      some(1, 'passed', 1);
      some(1, 'proposed', 0);
      // This week goes on: it is not said.
      some(9, 'mypi', -1);
    } finally {
      clock.mockRestore();
    }
    const rows = () => texts('.thread-weeks tbody tr');
    const read: string[][] = [];
    for (const who of [a.dara, a.ann]) {
      await page(who);
      await chrome.waitFor(has('.thread-weeks tbody'));
      read.push(await rows());
      const said = await panel();
      for (const { who: one } of people) expect(said).not.toContain(one.name);
      expect(said).toContain('nobody’s own part can be worked out');
    }
    // The team's owner reads what a member reads.
    expect(read[0]).toEqual(read[1]);
    expect(read[0]!.map((row) => row.split('\t')[0])).toEqual([
      ...['Questions', 'Asked', 'Answered by a MyPi', 'Taken back after that'],
      ...['Passed to a person', 'Answered by a person'],
      ...['Work', 'Asked for', 'Started', 'Pull request opened'],
    ]);
    const numbers = read[0]!.join(' ').match(/\d+/g)!.map(Number);
    expect(numbers.length).toBeGreaterThan(20);
    for (const n of numbers) expect(n % 5).toBe(0);
    await look('team-threads', '.thread-weeks');
  }, 120_000);
  it('has none of it in a team of two', async () => {
    const two = createTeam(server.ctx.db, a.ann.who.id, 'Two of us');
    joinTeam(server.ctx.db, String(two.id), a.ben.who.id);
    await open(a.ann, `#/results/${String(two.slug)}`);
    await chrome.waitFor(says('Nothing to show yet.'));
    // The heading stands there until the page knows how many people there are.
    await chrome.waitFor(`!${says('Loading…')}`);
    expect(await main()).not.toContain('Questions and requests');
  }, 60_000);
});

describe.skipIf(!ready)('someone in no team', () => {
  it('has no People in the rail, and reads what would be there', async () => {
    await open(a.eve, '#/');
    await chrome.waitFor(says('Today'));
    expect(await texts('.shell-foot a')).not.toContain('People');
    await go('#/people');
    await chrome.waitFor(says('You are not in a team yet.'));
    await look('people-no-team');
    await go('#/you/agent');
    await chrome.waitFor(says('Your MyPi answers your teammates.'));
    await look('your-mypi-no-team');
  }, 60_000);
});
