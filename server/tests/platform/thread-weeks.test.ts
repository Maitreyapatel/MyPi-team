// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { joinTeam } from '@mypi/platform';
import { weekOf } from '../../packages/platform/src/lib.js';
import {
  about,
  mayShow,
  measured,
  STEP,
  THREAD_WEEKS,
  threadWeeks,
  type Chance,
  type ThreadWeeks,
} from '../../packages/platform/src/thread-weeks.js';
import { cloudServer, type Cloud } from '../helpers/cloud.js';
import {
  acme,
  newPerson,
  threadThatEnds,
  type Acme,
  type Computer,
  type Ends,
} from '../helpers/threads.js';
import { tempDir } from '../helpers/tmp.js';

// The measure of threads (0.35, STEP3 A10): a team's sums, and never one person's. The first part does
// the arithmetic of a teammate who knows the rules. The second reads the page's numbers from a
// server, as each person of a team gets them. The third is Ann, who tries everything a signed-in
// person can do to find out what goes on between Ben and Chen.
const WEEK = 7 * 86_400_000;
/** Chances in a row that a test can throw again: the same ones for the same number. */
const throws = (seed: number): Chance => {
  let at = seed + 1;
  return () => {
    at = (at * 48_271) % 2_147_483_647;
    return ((at * 16_807) % 2_147_483_647) / 2_147_483_647;
  };
};

describe('what somebody in the team can work out', () => {
  // A team of three, the hardest one. Ann knows every question she asked and was asked, how it ended,
  // and this server's rules, but not what chance did. What she does not know lies between Ben and
  // Chen. She reads the page, and asks which numbers of theirs fit what it says. If only one does,
  // she has it.
  /** Of the questions one person asked another: answered by a MyPi, taken back, passed, answered. */
  type Pair = readonly [mypi: number, back: number, passed: number, person: number];
  const HERS = [
    ['ann', 'ben'],
    ['ben', 'ann'],
    ['ann', 'chen'],
    ['chen', 'ann'],
  ] as const;
  const THEIRS = [
    ['ben', 'chen'],
    ['chen', 'ben'],
  ] as const;
  const parts = {
    asked: ([mypi, , passed]: Pair) => mypi + passed,
    by_mypi: ([mypi]: Pair) => mypi,
    taken_back: ([, back]: Pair) => back,
    passed: ([, , passed]: Pair) => passed,
    by_person: ([, , , person]: Pair) => person,
  };
  const SUMS = Object.keys(parts) as (keyof typeof parts)[];
  const rowsOf = (pairs: readonly Pair[]) =>
    [...HERS, ...THEIRS].map(([asker, owner], i) => ({ asker, owner, pair: pairs[i]! }));
  /** What is read of some weeks together, once these chances were thrown. */
  const reads = (weeks: readonly (readonly Pair[])[], chance: Chance) => {
    const rows = weeks.flatMap(rowsOf);
    const some = (n: (pair: Pair) => number) =>
      rows.flatMap(({ pair, ...row }) => (n(pair) ? [{ ...row, n: n(pair) }] : []));
    const { sums, ofTen } = measured(
      {
        sums: weeks.map((pairs) =>
          Object.fromEntries(
            SUMS.map((sum) => [sum, pairs.reduce((n, pair) => n + parts[sum](pair), 0)]),
          ),
        ),
        behind: SUMS.flatMap((sum) => some(parts[sum]).map((row) => ({ ...row, sum }))),
        stood: some(([mypi, back]) => mypi - back),
      },
      chance,
    );
    return { ...Object.fromEntries(SUMS.map((sum) => [sum, sums[sum]])), ofTen };
  };
  const upTo = (n: number) => Array.from({ length: n + 1 }, (_, i) => i);
  const TIMES = 160;

  it('is no number of another person: what is read fits more than one, for each of them', () => {
    // Between Ben and Chen each way: 0 to 3 answered by a MyPi, 0 to 3 passed on, all or none of them
    // answered. With exact sums, or rounded ones, some of what is read fits a single number.
    const way = upTo(3).flatMap((mypi) =>
      upTo(3).flatMap((passed) =>
        (passed ? [0, passed] : [0]).map((person): Pair => [mypi, 0, passed, person]),
      ),
    );
    const theirs = way.flatMap((one) => way.map((two) => [one, two] as const));
    for (const hers of [
      [
        [2, 0, 3, 2],
        [3, 0, 0, 0],
        [3, 1, 2, 2],
        [3, 1, 1, 1],
      ],
      [
        [2, 0, 1, 1],
        [2, 0, 1, 0],
        [1, 0, 2, 2],
        [2, 0, 1, 1],
      ],
    ] as Pair[][]) {
      const fits = new Map<string, { times: number; numbers: Set<number>[] }>();
      for (const [one, two] of theirs)
        for (const time of upTo(39)) {
          const says = JSON.stringify(reads([[...hers, one, two]], throws(time)));
          let group = fits.get(says);
          if (!group) fits.set(says, (group = { times: 0, numbers: [] }));
          group.times++;
          for (const [i, n] of [one, two]
            .flatMap((pair) => SUMS.map((s) => parts[s](pair)))
            .entries())
            (group.numbers[i] ??= new Set()).add(n);
        }
      // They are few throws: what came up once or twice may well have come from more. And of 3, which is
      // the most that is tried, there may be more.
      const often = [...fits].filter(([, group]) => group.times >= 25);
      expect(often.length).toBeGreaterThan(8);
      for (const [says, { numbers }] of often)
        for (const [i, values] of numbers.entries()) {
          const sum = SUMS[i % SUMS.length]!;
          // Nothing was taken back between them in any of these.
          if (sum === 'taken_back' || values.has(sum === 'asked' ? 6 : 3)) continue;
          expect(values.size, `${says}: ${sum}`).toBeGreaterThan(1);
        }
    }
  }, 60_000);

  it('nor from two weeks: whatever they and their sum say, or leave out, one more fits it too', () => {
    const hers: Pair[] = Array.from({ length: 4 }, () => [2, 0, 1, 1]);
    /** What is read of each week and of both, over all throws, when Ben asked this in the second. */
    const readings = (ben: Pair) => {
      const seen = new Map<string, number>();
      const weeks: Pair[][] = [
        [...hers, [2, 0, 1, 1], [2, 0, 1, 1]],
        [...hers, ben, [2, 0, 1, 1]],
      ];
      for (const time of upTo(TIMES - 1)) {
        const chance = throws(time);
        for (const [where, some] of [weeks.slice(0, 1), weeks.slice(1), weeks].entries())
          for (const [sum, n] of Object.entries(reads(some, chance))) {
            const says = `${sum} ${where}: ${n}`;
            seen.set(says, (seen.get(says) ?? 0) + 1);
          }
      }
      return seen;
    };
    for (const ben of [
      [0, 0, 0, 0],
      [1, 0, 1, 1],
      [3, 0, 2, 0],
    ] as Pair[]) {
      const now = readings(ben);
      const [mypi, back, passed, person] = ben;
      for (const more of [
        [mypi + 1, back, passed, person],
        [mypi + 1, back + 1, passed, person],
        [mypi, back, passed + 1, person],
        [mypi, back, passed + 1, person + 1],
      ] as Pair[]) {
        const then = readings(more);
        for (const [says, times] of now)
          if (times >= TIMES / 10)
            expect(then.has(says), `${ben.join()} or ${more.join()}: ${says}`).toBe(true);
      }
    }
  }, 60_000);

  it('would be with exact sums, with rounded ones, or with “few” for a small one', () => {
    // Rules that look right. With each goes how much of it all is Ann's, in the unlucky case.
    const rules: [string, number, (sum: number) => unknown][] = [
      ['exact', 7, (sum) => sum],
      ['rounded', 7, (sum) => Math.round(sum / STEP) * STEP],
      ['a small one is called small', 4, (sum) => (sum < STEP ? 'few' : 'more')],
    ];
    for (const [name, hers, rule] of rules) {
      const fits = new Map<unknown, Set<number>>();
      for (const ben of upTo(12))
        for (const chen of upTo(12)) {
          const says = rule(hers + ben + chen);
          fits.set(says, (fits.get(says) ?? new Set()).add(ben));
        }
      expect(
        [...fits.values()].some((values) => values.size === 1),
        name,
      ).toBe(true);
    }
  });

  it('shows nothing that one person’s MyPi did alone, or that one person asked', () => {
    const others = ['ann', 'chen', 'dara', 'eli', 'finn'];
    const row = (asker: string, owner: string, n: number) => ({ asker, owner, n });
    expect(mayShow(others.map((who) => row(who, 'ben', 9)))).toBe(false);
    expect(mayShow(others.map((who) => row('ben', who, 9)))).toBe(false);
    // Two MyPis: each of the two knows their own part, so the rest is the other's.
    const two = others.flatMap((who) => [row(who, 'ben', 9), row(who, 'gus', 9)]);
    expect(mayShow(two)).toBe(false);
    // One person in nearly all of it: without theirs, too few are left.
    const most = [row('ann', 'ben', 40), row('ben', 'chen', 40), row('chen', 'ann', 2)];
    expect(mayShow(most)).toBe(false);
    const three = [row('ann', 'ben', 3), row('ben', 'chen', 3), row('chen', 'ann', 3)];
    expect(mayShow(three)).toBe(true);
    expect(mayShow(three, 4)).toBe(false);
    expect(mayShow([])).toBe(false);
  });

  it('chance stays near, and any number may come of any', () => {
    const chance = throws(7);
    const shown = upTo(1999).map(() => about(20, chance));
    const share = (n: number) => shown.filter((one) => one === n).length / shown.length;
    // Mostly the nearest five, often the next one, now and then farther. So 20 is read of 14 too.
    expect(share(20)).toBeGreaterThan(0.75);
    for (const next of [15, 25]) expect(share(next)).toBeGreaterThan(0.05);
    expect(shown.some((n) => n < 15 || n > 25)).toBe(true);
    expect(upTo(1999).some(() => about(14, chance) === 20)).toBe(true);
    for (const n of upTo(9)) expect(about(n, chance)).toBeGreaterThanOrEqual(STEP);
  });
});

let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let a: Acme;
/** A Wednesday, and what the clock says. */
const NOW = weekOf(Date.now()) + 2.5 * 86_400_000;
let at: number;
beforeEach(async () => {
  vi.spyOn(Date, 'now').mockImplementation(() => at);
  at = NOW;
  dir = await tempDir();
  server = await cloudServer(dir.path);
  a = await acme(server);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await server.close();
  await dir.cleanup();
});
/** So many threads between two people that ended like this, `weeks` ago, as the handlers count them. */
const some = (asker: Computer, owner: Computer, n: number, ends: Ends = 'mypi', weeks = 1) => {
  const now = at;
  for (let i = 0; i < n; i++)
    threadThatEnds(server, a.team, asker, owner, ends, now - weeks * WEEK, (time) => (at = time));
  at = now;
};
/** Everyone of these three asks each of the others. */
const round = (n: number, ends?: Ends, weeks?: number, who = [a.ann, a.ben, a.chen]) => {
  for (const asker of who)
    for (const owner of who) if (asker !== owner) some(asker, owner, n, ends, weeks);
};
const read = async (who: Computer = a.ann) => {
  const res = await who.app<ThreadWeeks>('GET', `teams/${a.team}/thread-weeks`);
  expect(res.status).toBe(200);
  return res.body;
};
const NOTHING = Array.from({ length: THREAD_WEEKS }, () => null);

describe('on a server', () => {
  /** Forget what was worked out, which nothing in the server does. */
  const anew = () => server.ctx.db.exec('DELETE FROM thread_shown');
  /**
   * What is read most of the time, had it been worked out again and again. Chance moves a number to its
   * neighbour or leaves it out now and then.
   */
  const usual = async () => {
    const times = new Map<string, Map<string, number>>();
    const see = (at: string, value: unknown) => {
      const seen = times.get(at) ?? new Map<string, number>();
      seen.set(String(value), (seen.get(String(value)) ?? 0) + 1);
      times.set(at, seen);
    };
    for (let i = 0; i < 150; i++) {
      // The server is in this process: let it go on, or it closes a connection as too long idle.
      if (i % 10 === 0) await new Promise((done) => setTimeout(done, 1));
      anew();
      const { sums, ofTen, hours } = threadWeeks(server.ctx.db, a.team, at);
      see('ofTen', ofTen);
      see('hours', hours);
      for (const [sum, one] of Object.entries(sums!)) {
        see(`${sum} all`, one?.all ?? null);
        for (const [n, week] of (one?.weeks ?? []).entries()) see(`${sum} ${n}`, week);
      }
    }
    anew();
    const most = (at: string) => {
      const [value] = [...(times.get(at) ?? [])].sort((x, y) => y[1] - x[1])[0] ?? ['null'];
      return value === 'null' ? null : Number(value);
    };
    return {
      all: (sum: string) => most(`${sum} all`),
      weeks: (sum: string) => NOTHING.map((_, i) => most(`${sum} ${i}`)),
      ofTen: most('ofTen'),
      hours: most('hours'),
    };
  };

  it('shows the five weeks before this one, the same to the team’s owner and to a member', async () => {
    round(3, 'mypi', 1);
    round(2, 'person', 1);
    round(1, 'mypi', 2);
    round(4, 'mypi', 5);
    // This week goes on, and the sixth before it is long over.
    round(9, 'mypi', 0);
    round(9, 'mypi', 6);
    const mostly = await usual();
    // The week before last had 6, two between each pair: too few are left without any one of them.
    expect(mostly.weeks('asked')).toEqual([25, null, null, null, 30]);
    expect(mostly.all('asked')).toBe(60);
    expect(mostly.all('by_mypi')).toBe(50);
    expect(mostly.weeks('passed')).toEqual([null, null, null, null, 10]);
    // Exactly 12 in one week: that week says 10 three times as often as 15. All five are never fewer
    // than one of them, so together they say 15 nearly as often as 10.
    expect(mostly.weeks('by_person')).toEqual([null, null, null, null, 10]);
    expect([10, 15]).toContain(mostly.all('by_person'));
    expect(mostly.all('taken_back')).toBeNull();
    // 48 of 60 stood.
    expect(mostly.ofTen).toBe(8);
    const mine = await read();
    expect(mine.weeks).toEqual(
      Array.from({ length: THREAD_WEEKS }, (_, i) => weekOf(NOW) - (THREAD_WEEKS - i) * WEEK),
    );
    for (const who of [a.ben, a.chen, a.dara]) expect(await read(who)).toEqual(mine);
    // Nobody outside the team, a guest of one of its projects neither.
    for (const who of [a.gus, a.eve])
      expect((await who.app('GET', `teams/${a.team}/thread-weeks`)).status).toBe(404);
    // Only the dashboard has it, for people.
    expect((await a.ann.v1('GET', `teams/${a.team}/thread-weeks`)).status).toBe(404);
  });

  it('counts work, with the time to a pull request; merged only for a team on GitHub', async () => {
    round(2, 'started');
    round(1, 'proposed');
    round(3, 'merged');
    const before = await usual();
    expect(['requested', 'started', 'proposed'].map(before.all)).toEqual([35, 35, 25]);
    expect(before.all('asked')).toBeNull();
    expect(before.hours).toBe(5);
    expect((await read()).sums!.merged).toBeNull();
    server.ctx.db.exec(`INSERT INTO github_installations(id, account, kind, repos, created)
      VALUES ('7', 'acme', 'organisation', 'all', 1)`);
    server.ctx.db
      .prepare('INSERT INTO team_github(team, installation, created) VALUES (?, ?, 1)')
      .run(a.team, '7');
    expect((await usual()).all('merged')).toBe(20);
  });

  it('says nothing in a team of two, and nothing of one person in a team of three', async () => {
    const { db } = server.ctx;
    const leave = (who: Computer) =>
      db.prepare('DELETE FROM team_members WHERE team = ? AND user = ?').run(a.team, who.who.id);
    leave(a.dara);
    // Only Ben's MyPi is on: every number would be his.
    some(a.ann, a.ben, 20, 'mypi');
    some(a.chen, a.ben, 20, 'passed');
    for (let i = 0; i < 50; i++) {
      anew();
      const { sums, ofTen, hours } = threadWeeks(db, a.team, NOW);
      for (const sum of Object.values(sums!).filter(Boolean))
        expect(sum).toEqual({ weeks: NOTHING, all: null });
      expect([ofTen, hours]).toEqual([null, null]);
    }
    // All three ask and are asked. That Ben's MyPi alone answers still does not show.
    round(5, 'open');
    const three = await usual();
    expect(three.all('asked')).toBe(70);
    expect(['by_mypi', 'passed'].map(three.all)).toEqual([null, null]);
    expect(three.ofTen).toBeNull();
    leave(a.chen);
    expect(await read()).toMatchObject({ sums: null, ofTen: null, hours: null });
  });

  it('says a share from ten questions on, of answers that stood', async () => {
    // Nine questions, all answered by a MyPi, and nine is no ten.
    some(a.ann, a.ben, 3);
    some(a.ben, a.chen, 3);
    some(a.chen, a.ann, 3);
    expect((await usual()).ofTen).toBeNull();
    expect((await usual()).all('asked')).toBe(10);
    round(1, 'mypi');
    expect((await usual()).ofTen).toBe(10);
    round(2, 'back');
    round(2, 'person');
    round(2, 'mypi');
    // 39 of 51 were answered by a MyPi, and 27 of those stood.
    expect((await usual()).ofTen).toBe(5);
  });

  it('a thread its owner never sees has nobody behind it but its asker', async () => {
    round(3, 'mypi');
    server.ctx.db.prepare('UPDATE threads SET hidden = 1 WHERE owner = ?').run(a.ben.who.id);
    expect((await usual()).all('asked')).toBeNull();
    expect((await read()).sums!.asked.all).toBeNull();
  });

  it('is read in one place: no other answer, export or log can hold an exact sum', () => {
    const src = new URL('../../packages/platform/src/', import.meta.url);
    const using = (table: string) =>
      readdirSync(src)
        .filter((name) =>
          new RegExp(`(FROM|INTO|JOIN|UPDATE) (main\\.|aside\\.|dest\\.)?${table}`).test(
            readFileSync(new URL(name, src), 'utf8'),
          ),
        )
        .sort();
    expect(using('thread_weeks')).toEqual(['thread-store.ts', 'thread-weeks.ts']);
    expect(using('thread_counts')).toEqual(['thread-store.ts', 'thread-weeks.ts']);
  });
});

describe('Ann, who wants to know what goes on between Ben and Chen', () => {
  // A team of three (Dara, the owner, does nothing). She has what any signed-in person has: she may ask
  // someone, delete the thread at once, and read the team's page as often as she likes.
  beforeEach(async () => {
    for (const who of [a.ann, a.chen]) {
      who.set({ what: 'team', team: a.team, on: true, answers: true, code: true, work: true }, 5);
      await who.sync();
      expect((await who.put(a.team, {})).status).toBe(200);
    }
  });
  const page = async () => JSON.stringify(await read());
  /** She asks Ben and deletes it: his computer is told of a thread that is not there any more. */
  const probe = async () => {
    const asked = await a.ann.ask(a.team, a.ben.who.id, 'never mind');
    expect(asked.status).toBe(200);
    await a.ann.v1('DELETE', `threads/${asked.body.id}`);
    // The limit of new threads in an hour is not what is looked at: forget what was started.
    server.ctx.db.exec('UPDATE thread_gone SET started = NULL');
  };
  /** She asks until a number on the page turns: how many it took, or null when none did. */
  const untilItTurns = async () => {
    const was = await page();
    for (let n = 1; n <= 12; n++) {
      await probe();
      if ((await page()) !== was) return n;
    }
    return null;
  };

  it('cannot find where a sum turns by asking on purpose, in no week and at no hour of it', async () => {
    round(4, 'open', 1);
    round(4, 'open', 0);
    const first = await page();
    // Where the numbers turned every five, she had what the two asked each other between two looks.
    expect(await untilItTurns()).toBeNull();
    some(a.ben, a.chen, 3, 'open', 0);
    expect(await untilItTurns()).toBeNull();
    expect(await page()).toBe(first);
    // The last second of the week, and the first of the next: what she added is in it, once for all.
    at = weekOf(NOW) + WEEK - 1000;
    await probe();
    expect(await page()).toBe(first);
    at = weekOf(NOW) + WEEK;
    const next = await page();
    expect(next).not.toBe(first);
    expect(await untilItTurns()).toBeNull();
    some(a.ben, a.chen, 4, 'open', 0);
    expect(await page()).toBe(next);
  });

  it('cannot see the moment one of them asks the other something', async () => {
    round(4, 'open', 1);
    round(4, 'open', 0);
    for (let i = 0; i < 4; i++) await probe();
    // Only Ben's MyPi is on from here, and everyone can read that: any question between them is Chen's.
    await a.chen.put(a.team, { on: false });
    const before = await page();
    for (let i = 0; i < 12; i++) {
      expect((await a.chen.ask(a.team, a.ben.who.id, 'Something in private')).status).toBe(200);
      expect(await page()).toBe(before);
    }
  });

  it('cannot move what a week says once it was said: by deleting, or by who comes and goes', async () => {
    round(4, 'mypi', 1);
    round(4, 'mypi', 2);
    round(1, 'mypi', 3);
    const said = await read();
    const same = async () => expect(await read()).toEqual(said);
    // Every thread of hers goes, then Chen and theirs, and somebody new comes.
    for (const { id } of (await a.ann.list()).body.threads)
      await a.ann.v1('DELETE', `threads/${id}`);
    await same();
    await a.dara.app('DELETE', `teams/${a.team}/members/${a.chen.who.id}`);
    await same();
    joinTeam(server.ctx.db, a.team, (await newPerson(server, 'Finn')).id);
    await same();
    expect(server.ctx.db.prepare('SELECT COUNT(*) AS n FROM thread_shown').get()).toEqual({ n: 4 });
    // A week later the same weeks say the same, one place further.
    at += WEEK;
    const later = await read();
    for (const [sum, was] of Object.entries(said.sums!))
      expect(later.sums![sum as 'asked']?.weeks.slice(0, 4)).toEqual(was?.weeks.slice(1));
    // With too few people nothing is said at all, and what was said comes back as it was.
    const { db } = server.ctx;
    const people = db.prepare('SELECT * FROM team_members WHERE team = ?').all(a.team);
    db.prepare('DELETE FROM team_members WHERE team = ? AND user != ?').run(a.team, a.ann.who.id);
    expect((await read()).sums).toBeNull();
    const back = db.prepare('INSERT OR IGNORE INTO team_members VALUES (?, ?, ?, ?)');
    for (const { team, user, role, joined } of people as Record<string, string>[])
      back.run(team!, user!, role!, joined!);
    expect(await read()).toEqual(later);
  });
});
