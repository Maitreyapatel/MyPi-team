// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// People, a teammate, a thread and Your MyPi on the dashboard (0.35, STEP3 A8), and threads on its
// Today, in a real browser: Ann asks Ben and reads his answer; Ben answers in his own words, with his
// computer off and with it online. Each page and state is looked at in both schemes, 1280 and 390
// wide: nothing cut off, no error. MYPI_UI_SHOTS=DIR saves each.
// Ben's side, the team's page, and someone in no team: dashboard-people-ben.test.ts.
import { describe, expect, it } from 'vitest';
import { PULL } from '../helpers/threads.js';
import {
  ready,
  MINUTE,
  RETRY,
  QUESTION,
  TOKEN,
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
  refused,
  open,
  go,
  look,
  age,
  ask,
} from '../helpers/dashboard-people.js';

describe.skipIf(!ready)('Ann, on the dashboard', () => {
  let asked = '';

  it('finds People in the rail: who is in the team, by name, and whether their MyPi answers', async () => {
    await open(a.ann, '#/');
    await press('People', '.shell-foot');
    await chrome.waitFor(says('Open threads'));
    expect(await texts('.shell-foot a[aria-current="page"]')).toEqual(['People']);
    expect(await texts('main .person-main')).toEqual([
      'You: Your MyPi\nOff: teammates cannot ask it yet',
      'Ben\nTheir MyPi answers and takes on work',
      'Chen\nNot answering yet',
      'Dara\nTheir MyPi answers',
    ]);
    // Only what goes on: the request. No counts, and not when anyone was here.
    expect(await texts('main .thread-title')).toEqual([
      'Add a “retry” button to the failed uploads',
    ]);
    expect(await main()).not.toMatch(/last seen|active|\d+ (threads|notes|answers)/i);
    await look('people');
  }, 60_000);

  it('opens Ben: your threads, what he shared where both read, and the box; and asks him', async () => {
    await choose('Ben');
    await chrome.waitFor(says('What Ben shared'));
    expect(await texts('main .thread-rows .badge')).toEqual(['passed on', 'answered']);
    expect(await texts('main .shared-notes .quoted')).toEqual([
      RETRY,
      'Every change to an order has a test.',
      'Run npm run routes after you change a route.',
    ]);
    await chrome.waitFor(has('main .shared-notes a[href$="/knowledge/n_retry"]'));
    await look('person');
    await set('.ask-box textarea', QUESTION);
    await set('.ask-box select[aria-label="Project"]', 'github.com/acme/api');
    await look('person-typed');
    // What was typed stays while she looks at another page of the dashboard.
    await go('#/people');
    await chrome.waitFor(says('Open threads'));
    await go(`#/people/${a.ben.who.id}`);
    await chrome.waitFor(has('.ask-box textarea'));
    expect(await value('.ask-box textarea')).toBe(QUESTION);
    await set('.ask-box select[aria-label="Project"]', 'github.com/acme/api');
    await press('Ask', '.ask-box');
    await chrome.waitFor("location.hash.startsWith('#/threads/')");
    asked = decodeURIComponent(
      (await chrome.evaluate<string>('location.hash')).replace('#/threads/', ''),
    );
    await chrome.waitFor(says("Asking Ben's MyPi…"));
    const [head] = await texts('main .thread-head');
    expect(head!.replace(/\s+/g, ' ')).toBe(
      "People › Ben You asked Ben's MyPi asking Acme · about api · just now",
    );
    expect((await a.ben.read(asked)).body).toMatchObject({
      project: 'github.com/acme/api',
      messages: [{ text: QUESTION, via: 'person' }],
    });
    await look('thread-asking');
  }, 90_000);

  it('reads that it waits for his computer, then the answer of his MyPi, without pressing anything', async () => {
    age(asked, 3 * MINUTE);
    await chrome.waitFor(says("Waiting for Ben's computer."), 15_000);
    await look('thread-waiting');
    await a.ben.claim(asked);
    await a.ben.answer(
      asked,
      'An upload is tried 5 times, with longer waits, for up to 6 hours. After that it is marked failed, and nothing tries it again by itself.',
      {
        sources: [
          { kind: 'note', uid: 'n_retry', project: 'api', text: RETRY, at: 1 },
          { kind: 'page' },
        ],
      },
    );
    await chrome.waitFor(says('nothing tries it again by itself'), 15_000);
    const [, answer] = await texts('main .said');
    expect(answer).toContain("Ben's MyPi");
    expect(answer).toContain(`It comes from\n${RETRY}\nNote · api`);
    expect(answer).toContain("Ben's page");
    expect(await main()).not.toMatch(/draft/i);
    await chrome.waitFor("document.querySelector('.thread-sub .badge').innerText === 'answered'");
    // Read here: her computers know, and Today has no news of it.
    for (let i = 0; i < 50 && !(await a.ann.read(asked)).body.seen; i++)
      await new Promise((done) => setTimeout(done, 100));
    const { seen, seq } = (await a.ann.read(asked)).body;
    expect(seen).toBe(seq);
    await look('thread-answered');
    await go('#/');
    await chrome.waitFor(says('Nothing needs you right now.'));
  }, 90_000);

  it('writes more, takes it back, and keeps what is refused in the box', async () => {
    await go(`#/threads/${asked}`);
    await chrome.waitFor(has('#own-words'));
    await set('#own-words', `Does ${TOKEN} still work?`);
    await press('Send', '.own-words');
    await chrome.waitFor(says('Not sent: it seems to contain'));
    expect(await value('#own-words')).toContain(TOKEN);
    refused(400);
    await set('#own-words', 'Could you run it more often than that?');
    await press('Send', '.own-words');
    await chrome.waitFor(says('Could you run it more often than that?'));
    await chrome.waitFor("document.querySelector('#own-words').value === ''");
    // The keyboard is at what was just said.
    await chrome.waitFor("document.activeElement?.matches('li.said.mine')");
    await a.ben.claim(asked);
    await a.ben.move(asked, 'waiting', 'passed');
    await chrome.waitFor(says("I've passed this to Ben."), 25_000);
    await look('thread-passed');
    await press('Take back');
    await look('thread-take-back', 'main .sure');
    await press('Take back', 'main .sure');
    await chrome.waitFor(`!${says('Could you run it more often than that?')}`);
    // The answer before it stands again, so Ben is asked nothing, and it is no news to her.
    await chrome.waitFor("document.querySelector('.thread-sub .badge').innerText === 'answered'");
    expect((await a.ben.read(asked)).body).toMatchObject({ state: 'answered', messages: [{}, {}] });
    const today = await a.ann.app<{ needs: object[] }>('GET', 'today');
    expect(today.body.needs).toEqual([]);
  }, 90_000);

  it('cannot ask someone whose MyPi is off, and may ask one she shares no project with', async () => {
    await go(`#/people/${a.chen.who.id}`);
    await chrome.waitFor(says("Chen's MyPi is not answering yet."));
    expect(await chrome.evaluate(has('.ask-box'))).toBe(false);
    await look('person-not-answering');
    await go(`#/people/${a.dara.who.id}`);
    await chrome.waitFor(says('You and Dara are in no project together.'));
    expect(await texts('.ask-box button')).toEqual(['Ask']);
    await look('person-no-project');
    // A project she names by its address, as it is copied from a browser.
    await set('.ask-box textarea', 'Who decides about the api?');
    await set('.ask-box select[aria-label="Project"]', 'other');
    await chrome.waitFor(has('.ask-box input'));
    await set('.ask-box input', 'https://github.com/acme/other');
    await press('Ask', '.ask-box');
    await chrome.waitFor(says('about github.com/acme/other'));
    await go('#/people/u_nobody');
    await chrome.waitFor(says('Nobody by this address is in your teams.'));
    expect(await texts('main button')).toEqual([]);
    refused(404);
    await look('person-gone');
    await go(`#/people/${a.ann.who.id}`);
    await chrome.waitFor(says('That is you.'));
  }, 90_000);

  it('reads the answer to a request on Today, and deletes the thread for both', async () => {
    const id = await ask(a.ann, a.ben, 'Which port does staging use?', {
      project: 'github.com/acme/api',
    });
    await a.ben.say(id, 'Staging listens on 4310.');
    await open(a.ann, '#/');
    await chrome.waitFor(says('Ben answered: Which port does staging use?'));
    expect(await texts('main .need .tag')).toEqual(['Answer']);
    await look('today-answer');
    await press('Open', 'main .need');
    await chrome.waitFor(says('Staging listens on 4310.'));
    // Read: the count in the rail goes too.
    await chrome.waitFor("!document.querySelector('.shell-places .count.warn')", 15_000);
    // A thread that Ben deletes meanwhile: her words are not lost.
    await set('#own-words', 'And production?');
    await a.ben.v1('DELETE', `threads/${id}`);
    await chrome.waitFor(says('No such thread, or it is not one of yours.'), 25_000);
    expect(await value('main textarea')).toBe('And production?');
    refused(404);
    await look('thread-gone');
    await go(`#/threads/${asked}`);
    await press('Delete thread');
    await look('thread-delete', 'main .sure');
    await press('Delete', 'main .sure');
    await chrome.waitFor(`location.hash === '#/people/${a.ben.who.id}'`);
    expect((await a.ben.read(asked)).status).toBe(404);
  }, 90_000);

  it('follows work she asked for, to the pull request', async () => {
    const id = await ask(a.ann, a.ben, 'Add a filter for failed uploads', {
      kind: 'work',
      project: 'github.com/acme/api',
    });
    await a.ben.move(id, 'waiting', 'passed');
    await open(a.ann, `#/threads/${id}`);
    const badge = (word: string) =>
      chrome.waitFor(
        `document.querySelector('.thread-sub .badge').innerText === ${j(word)}`,
        25_000,
      );
    await badge('passed on');
    for (const [from, to, word, words] of [
      ['passed', 'working', 'working', "Ben's MyPi is working on it."],
      ['working', 'checked', 'checked', 'The work is done. Ben looks at it now.'],
    ] as const) {
      await a.ben.move(id, from, to);
      await open(a.ann, `#/threads/${id}`);
      await badge(word);
      expect(await main()).toContain(words);
      expect(await chrome.evaluate(has('main .said a'))).toBe(false);
      await look(`work-${to}`);
    }
    await go('#/people');
    await a.ben.propose(id);
    await open(a.ann, '#/');
    await chrome.waitFor(says("Ben's MyPi opened a pull request for you."));
    await look('today-pull-request');
    await press('Open', 'main .need');
    await badge('pull request');
    // One link to it, in what Ben's MyPi said: the server wrote that sentence and judged the address.
    expect(
      await chrome.evaluate(
        '[...document.querySelectorAll(\'main a[href*="/pull/"]\')].map(({ href, target, rel, innerText }) => ({ href, target, rel, innerText }))',
      ),
    ).toEqual([
      {
        href: PULL,
        target: '_blank',
        rel: 'noopener noreferrer',
        innerText: 'github.com/acme/api #12',
      },
    ]);
    expect(await main()).toContain('The pull request is open: github.com/acme/api #12');
    await look('work-proposed');
    await set('#own-words', 'Could the filter keep its place in the list?');
    await press('Send', '.own-words');
    await chrome.waitFor(says('Could the filter keep its place in the list?'));
    // Another round: the pull request is still the one there is.
    await badge('asking');
    await chrome.waitFor(has('main .said a[href*="/pull/"]'));
    await a.ann.v1('DELETE', `threads/${id}`);
    chrome.errors.length = 0;
  }, 120_000);

  it('from the team’s own People tab', async () => {
    await open(a.ann, `#/t/${a.slug}/people`);
    await chrome.waitFor(says('Ask a teammate’s MyPi, or ask for work'));
    await look('team-people');
    await press('Ask a teammate’s MyPi, or ask for work');
    await chrome.waitFor("location.hash === '#/people'");
  }, 60_000);
});
