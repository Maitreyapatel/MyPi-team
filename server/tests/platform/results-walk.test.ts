// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { expect, it } from 'vitest';
import type { PushResult } from '@mypi/protocol';
import type { TeamResults } from '../../packages/platform/src/results.js';
import { cloudServer, op } from '../helpers/cloud.js';
import { board, countRepository, githubSays } from '../helpers/goals.js';
import { acme, type Computer } from '../helpers/threads.js';
import { tempDir } from '../helpers/tmp.js';

// Random walks over real calls (0.37), with a plain model beside them: goals taken, checked, done, opened again, set aside;
// pull requests opened, pushed to, merged, closed and taken back; runs. After each step the Results page may say nothing that is
// not so. Made by somebody who did not build the page.
const EMPTY = {
  v: 1,
  source: 'run',
  ref: 'probe',
  goal: null,
  repo: 'github.com/acme/api',
  branch: null as string | null,
  base: null,
  covers: { commit: null as string | null, files: [], total: 0 },
  checks: [],
  measure: null,
  tried: [],
  attempts: 2,
  kept: 1,
  opinion: null,
  relied: { shared: [], private: 0, shown: 0 },
  repeats: [],
  gaps: [],
  who: { person: null, agent: null, model: null },
  made: 1,
  client: '0.36.0',
};
function chances(seed: number) {
  let s = seed * 2654435761;
  const next = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { upTo: (n: number) => Math.floor(next() * n) };
}
const sha = (n: number) => (n * 7919 + 1).toString(16).padStart(40, 'b');

it(
  'says nothing that is not so, whatever people, computers and GitHub do',
  { timeout: 60_000 },
  async () => {
    const wrong = new Map<string, string[]>();
    let steps = 0;
    let merges = 0;
    for (let seed = 101; seed <= 107; seed++) {
      const { upTo } = chances(seed);
      const dir = await tempDir();
      const server = await cloudServer(dir.path);
      const a = await acme(server);
      countRepository(server, a.team, a.dara.who.id);
      const people = [a.ben, a.chen];
      let commit = 0;
      let number = 0;
      const goals: string[] = [];
      const branches = ['one', 'two', 'three', 'four'].map((name) => ({
        name,
        head: sha(++commit),
      }));
      interface P {
        n: number;
        branch: string;
        head: string;
        state: 'open' | 'closed' | 'merged';
        of: number | null;
      }
      const pulls: P[] = [];
      /** Commits that the server took a pass for, ever. */
      const passed = new Set<string>();
      const ran = new Set<string>();
      const carded = new Set<string>();
      const log: string[] = [];
      const say = (what: string, who: string) => {
        const list = wrong.get(what) ?? [];
        list.push(`seed ${seed}: ${who} | ${log.slice(-9).join(' ; ')}`);
        wrong.set(what, list);
      };
      for (let i = 0; i < 60; i++) {
        steps++;
        const who: Computer = people[upTo(2)]!;
        const b = branches[upTo(branches.length)]!;
        const goal = goals.length ? goals[upTo(goals.length)]! : null;
        const what = upTo(20);
        if (what === 0 || !goal) {
          const made = await board(who).add(a.api, `Goal ${goals.length}`, { take: true });
          goals.push(made.body.id);
          log.push(`goal ${goals.length - 1}`);
        } else if (what <= 3) {
          const owner = (await board(who).read(goal)).body.owner;
          const by = people.find((p) => p.who.id === owner);
          if (!by) continue;
          const ok = upTo(4) > 0;
          const res = await board(by).told(goal, {
            branch: b.name,
            ...(ok
              ? { passed: { how: 'session', ago: 0, commit: b.head } }
              : { failed: { ago: 0 } }),
          });
          if (res.status === 200 && ok && res.body.passed?.commit === b.head) passed.add(b.head);
          log.push(
            `told ${goals.indexOf(goal)} ${b.name} ${ok ? 'passed' : 'failed'} ${res.status}`,
          );
        } else if (what <= 6) {
          const acts = ['done', 'again', 'aside', 'back', 'free', 'take'] as const;
          const act = acts[upTo(acts.length)]!;
          const res = await board(who).act(goal, act);
          if (res.status === 200) log.push(`${act} ${goals.indexOf(goal)}`);
        } else if (what === 7) {
          b.head = sha(++commit);
          const p = pulls.find((one) => one.branch === b.name && one.state === 'open');
          if (p) {
            p.head = b.head;
            githubSays(server, 'synchronize', { number: p.n, branch: p.branch, head: p.head });
          }
          log.push(`push ${b.name}`);
        } else if (what <= 9) {
          if (pulls.some((p) => p.branch === b.name && p.state === 'open')) continue;
          const p: P = { n: ++number, branch: b.name, head: b.head, state: 'open', of: null };
          pulls.push(p);
          githubSays(server, 'opened', { number: p.n, branch: p.branch, head: p.head });
          log.push(`open #${p.n} ${b.name}`);
        } else if (what <= 11) {
          const p = pulls.filter((one) => one.state === 'open')[0];
          if (!p) continue;
          const merged = upTo(3) > 0;
          p.state = merged ? 'merged' : 'closed';
          if (merged) merges++;
          githubSays(server, 'closed', { number: p.n, branch: p.branch, head: p.head, merged });
          log.push(`${p.state} #${p.n}`);
        } else if (what === 12) {
          const of = pulls.filter((one) => one.state === 'merged').at(-1);
          if (!of) continue;
          const p: P = {
            n: ++number,
            branch: `revert-${of.n}-${of.branch}`,
            head: sha(++commit),
            state: 'merged',
            of: of.n,
          };
          pulls.push(p);
          githubSays(server, 'opened', { number: p.n, branch: p.branch, head: p.head });
          githubSays(server, 'closed', {
            number: p.n,
            branch: p.branch,
            head: p.head,
            merged: true,
          });
          log.push(`#${p.n} reverts #${of.n}`);
        } else if (what === 13) {
          // Hand it over: offered by one, taken by the other.
          const owner = (await board(who).read(goal)).body.owner;
          const from = people.find((p) => p.who.id === owner);
          if (!from) continue;
          const to = people.find((p) => p !== from)!;
          const res = await board(from).act(goal, 'offer', { to: to.who.id });
          if (res.status !== 200) continue;
          const got = await board(to).act(goal, 'take');
          log.push(`handed over ${goals.indexOf(goal)} ${got.status}`);
        } else if (what === 14) {
          const p = pulls.filter((one) => one.state === 'closed').at(-1);
          if (!p || pulls.some((one) => one.branch === p.branch && one.state === 'open')) continue;
          p.state = 'open';
          p.head = branches.find((one) => one.name === p.branch)!.head;
          githubSays(server, 'reopened', { number: p.n, branch: p.branch, head: p.head });
          log.push(`reopened #${p.n}`);
        } else if (what === 15) {
          const res = await board(who).act(goal, 'free');
          const own = people.find((p) => p.who.id === res.body.author);
          if (res.status !== 200 || !own) continue;
          const edited = await board(own).act(goal, 'edit', {
            check: { kind: 'command', command: `pnpm test ${i}` },
          });
          log.push(`freed and edited ${goals.indexOf(goal)} ${edited.status}`);
        } else if (what <= 17) {
          // A run of the goal's own: its record with the commit it covered, and the goal hears of it.
          const owner = (await board(who).read(goal)).body.owner;
          const by = people.find((p) => p.who.id === owner);
          if (!by) continue;
          const uid = `${by.who.id}:g${goals.indexOf(goal)}-${i}`;
          const good = upTo(3) > 0;
          await by.v1('POST', 'push', {
            ops: [
              op(a.api, {
                kind: 'run',
                uid,
                patch: {
                  name: uid.split(':')[1],
                  state: 'done',
                  verdict: good ? 'confirmed' : 'worse',
                  kind: 'build',
                  branch: b.name,
                  experiments: 2,
                  evidence: {
                    ...EMPTY,
                    branch: b.name,
                    covers: { commit: b.head, files: [], total: 0 },
                  },
                },
              }),
            ],
          });
          if (good) ran.add(b.head);
          const res = await board(by).told(goal, {
            run: { uid, ended: true },
            branch: b.name,
            ...(good
              ? { passed: { how: 'fresh', ago: 0, commit: b.head, of: [3, 3] } }
              : { failed: { ago: 0 } }),
          });
          if (res.status === 200 && good && res.body.passed?.commit === b.head) passed.add(b.head);
          log.push(`run of ${goals.indexOf(goal)} ${b.name} ${good} ${res.status}`);
        } else if (what === 18) {
          const p = pulls.filter((one) => one.state === 'open').at(-1);
          if (!p) continue;
          server.ctx.db.prepare('DELETE FROM github_cards WHERE number = ?').run(p.n);
          server.ctx.db
            .prepare(
              `INSERT INTO github_cards(project, repo, repo_id, number, branch, author, evidence, now, head, status, why, comment, created, changed)
               VALUES (?, 'github.com/acme/api', '880011', ?, ?, ?, ?, '{}', ?, 'complete', '[]', '1', 1, 1)`,
            )
            .run(
              a.api,
              p.n,
              p.branch,
              who.who.id,
              JSON.stringify({ ...EMPTY, source: 'session' }),
              p.head,
            );
          carded.add(p.head);
          log.push(`card on #${p.n}`);
        } else {
          const uid = `${who.who.id}:r${upTo(4)}`;
          const verdict = ['confirmed', 'worse'][upTo(2)]!;
          await who.v1<{ results: PushResult[] }>('POST', 'push', {
            ops: [
              op(a.api, {
                kind: 'run',
                uid,
                patch: {
                  name: uid.split(':')[1],
                  state: 'done',
                  verdict,
                  kind: 'optimize',
                  branch: b.name,
                  evidence: undefined,
                  experiments: 2,
                },
              }),
            ],
          });
          log.push(`run ${uid.split(':')[1]} ${verdict} ${b.name}`);
        }
        const r = (await a.chen.app<TeamResults>('GET', `teams/${a.team}/results`)).body;
        const now = new Map(
          await Promise.all(
            goals.map(async (id) => [id, (await board(a.ben).read(id)).body] as const),
          ),
        );
        const out = (n: number): boolean =>
          pulls.some((p) => p.of === n && p.state === 'merged' && !out(p.n));
        const seen = new Map<number, number>();
        for (const one of r.finished) {
          const p = one.pull && pulls.find((x) => x.n === one.pull!.number);
          if (one.pull) seen.set(one.pull.number, (seen.get(one.pull.number) ?? 0) + 1);
          const g = one.goal ? now.get(one.goal)! : null;
          const name = `${one.goal ? `goal ${goals.indexOf(one.goal)}` : ''} #${one.pull?.number}`;
          if (
            p?.state === 'merged' &&
            one.proof.state === 'checked' &&
            !passed.has(p.head) &&
            !ran.has(p.head) &&
            !carded.has(p.head)
          )
            say('checked, and nothing passed on what was merged', name);
          // A pass that a goal still holds for this very commit is known. One that was told, and replaced since, is not.
          const known =
            !!p &&
            [...now.values()].some((other) => !other.aside && other.passed?.commit === p.head);
          if (p?.state === 'merged' && one.proof.state === 'none' && known && !g?.failed)
            say('"no check known", and a goal holds a pass on what was merged', name);
          if ((one.back !== null) !== !!(p && out(p.n))) say('taken back, wrongly', name);
          if (g?.failed && !g.passed && !one.reopened && one.proof.state === 'checked')
            say('checked, and its goal failed last', name);
        }
        for (const p of pulls)
          if (p.state === 'merged' && p.of === null && !seen.get(p.n))
            say('a merged pull request is on no line', `#${p.n}`);
        for (const [n, times] of seen) {
          const withGoal = r.finished.filter((one) => one.pull?.number === n && one.goal).length;
          if (times > Math.max(1, withGoal)) say('a pull request on two lines', `#${n}`);
        }
        // A done goal and a merged pull request of the goal's own branch, on two lines.
        for (const one of r.finished) {
          const g = one.goal ? now.get(one.goal)! : null;
          if (!g || one.pull || !g.branch) continue;
          if (
            pulls.some(
              (p) =>
                p.branch === g.branch &&
                p.state === 'merged' &&
                r.finished.some((x) => !x.goal && x.pull?.number === p.n),
            )
          )
            say(
              'a goal and the pull request of its branch on two lines',
              `goal ${goals.indexOf(g.id)}`,
            );
        }
        for (const one of r.waiting) {
          const g = one.goal ? now.get(one.goal)! : null;
          const p = one.pull && pulls.find((x) => x.n === one.pull!.number);
          if (g?.done || g?.aside)
            say('waits, and is done or set aside', `goal ${goals.indexOf(g.id)}`);
          if (p && p.state !== 'open') say(`waits, and its pull request is ${p.state}`, `#${p.n}`);
          if (g?.branch && !p && pulls.some((x) => x.branch === g.branch && x.state === 'open'))
            say('“no pull request seen”, and its branch has one', `goal ${goals.indexOf(g.id)}`);
          const head = g?.passed?.commit;
          // One that is open again on the same commit, after a revert, does wait.
          if (
            head &&
            (!p || p.state !== 'open') &&
            pulls.some((x) => x.state === 'merged' && x.head === head)
          )
            say('waits, and exactly that commit was merged', `goal ${goals.indexOf(g!.id)}`);
        }
        const anns = await a.ann.app<TeamResults>('GET', `teams/${a.team}/results`);
        if (
          /Goal \d|"api"|#\d/.test(JSON.stringify(anns.body)) ||
          JSON.stringify(anns.body).includes(a.api)
        )
          say('Ann sees something of api', '');
        // One merged commit, on a goal's line and on its pull request's line.
        for (const one of r.finished) {
          const g = one.goal ? now.get(one.goal)! : null;
          if (
            one.reopened ||
            !g?.passed?.commit ||
            (one.pull && pulls.find((x) => x.n === one.pull!.number)?.head === g.passed.commit)
          )
            continue;
          const twin = pulls.find(
            (x) =>
              x.state === 'merged' &&
              x.head === g.passed!.commit &&
              r.finished.some((y) => !y.goal && y.pull?.number === x.n),
          );
          if (twin)
            say(
              'a goal on one line, and the merge of the very commit that passed for it on another',
              `goal ${goals.indexOf(g.id)} #${twin.n}`,
            );
        }
        for (const one of r.finished) {
          const p = one.pull && pulls.find((x) => x.n === one.pull!.number);
          if (
            p?.state === 'merged' &&
            one.proof.state === 'none' &&
            one.proof.why === undefined &&
            (ran.has(p.head) || carded.has(p.head)) &&
            !now.get(one.goal ?? '')?.failed
          ) {
            const rows = server.ctx.db
              .prepare(
                "SELECT uid, json_extract(data, '$.evidence.covers.commit') AS c, json_extract(data, '$.verdict') AS v FROM records WHERE kind = 'run' AND json_extract(data, '$.branch') = ?",
              )
              .all(p.branch) as { uid: string; c: string | null; v: string }[];
            const it = rows.filter((x) => x.c === p.head && x.v === 'confirmed');
            const held = it.some((x) => [...now.values()].some((g) => g.run?.uid === x.uid));
            say(
              `"no check known", and passed on what was merged: ${carded.has(p.head) ? 'card' : `run, ${rows.length > 1 ? 'several' : 'one'} on the branch, ${held ? "a goal's" : 'free'}, line ${one.goal ? 'goal' : 'pull'}`}`,
              `#${p.n}`,
            );
          }
          if (p?.state === 'merged' && one.proof.why === 'before' && one.goal) {
            const g = now.get(one.goal)!;
            if (g.done?.how === 'said' && g.pull === null && !g.passed) say('odd before', one.goal);
          }
        }
        for (const e of r.earlier) {
          const p = pulls.find((x) => x.n === e.pull!.number);
          if (p) say('“from before this time”, and it was merged in this time', `#${p.n}`);
        }
        const n = (state: string) => r.finished.filter((one) => one.proof.state === state).length;
        if (
          r.sums.checked !== n('checked') ||
          r.sums.partly !== n('partly') ||
          r.sums.none !== n('none') ||
          r.sums.finished !== r.finished.length
        )
          say('a sum is not its list', '');
      }
      await server.close();
      await dir.cleanup();
    }
    expect(
      [...wrong].map(([what, list]) => `${what}: ${list.length} times, first ${list[0]}`),
    ).toEqual([]);
    expect(steps).toBeGreaterThan(300);
    expect(merges).toBeGreaterThan(10);
  },
);
