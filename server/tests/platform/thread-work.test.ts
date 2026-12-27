// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { createHmac, generateKeyPairSync, randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ThreadState } from '@mypi/protocol';
import { createTeam, joinTeam } from '@mypi/platform';
import { GITHUB_CALLS, type GithubEnv } from '../../packages/platform/src/github-app.js';
import { connectInstallation } from '../../packages/platform/src/github-installations.js';
import { stopStartingPoints } from '../../packages/platform/src/github-start.js';
import { isIn, pullAddress, pullSentence } from '../../packages/platform/src/thread-pull.js';
import { pullRequestUrl } from '../../vendor/mypi-client/packages/shared/src/words.js';
import { cloudServer, type Cloud } from '../helpers/cloud.js';
import {
  acme,
  messageId,
  PULL,
  type Acme,
  type Computer,
  type Refusal,
} from '../helpers/threads.js';
import { tempDir } from '../helpers/tmp.js';

// Work in a thread (0.35, STEP3 A9): from a request to a pull request, as the computer that runs it says.
// The address of the pull request is anybody's text until the server has judged it. That it was
// merged only GitHub's own event says, and only to a team whose connection covers the repository.
const HOOK = `hook-${randomBytes(12).toString('hex')}`;
const PEM = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
  type: 'pkcs1',
  format: 'pem',
}) as string;
/** Every call the server makes to GitHub: here it answers nothing. */
let calls: string[];
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let a: Acme;
beforeEach(async () => {
  dir = await tempDir();
  const file = join(dir.path, 'key.pem');
  writeFileSync(file, PEM, { mode: 0o600 });
  const githubEnv: GithubEnv = {
    MYPI_GITHUB_APP_ID: '4242',
    MYPI_GITHUB_APP_SLUG: 'mypi-test',
    MYPI_GITHUB_APP_KEY_FILE: file,
    MYPI_GITHUB_APP_WEBHOOK_SECRET: HOOK,
    MYPI_GITHUB_APP_CLIENT_ID: 'Iv1.test',
    MYPI_GITHUB_APP_CLIENT_SECRET: `client-${randomBytes(12).toString('hex')}`,
  };
  calls = [];
  server = await cloudServer(dir.path, {
    githubEnv,
    fetch: ((input: string | URL | Request) => {
      calls.push(String(input instanceof Request ? input.url : input));
      return Promise.resolve(new Response('{}', { status: 404 }));
    }) as typeof fetch,
  });
  // A repository's last 30 days are read once, by an item of its own.
  stopStartingPoints(server.ctx);
  a = await acme(server);
});
afterEach(async () => {
  await server.close();
  await dir.cleanup();
});
const rows = (table: string) =>
  server.ctx.db.prepare(`SELECT * FROM ${table}`).all() as Record<string, unknown>[];
/** The address this server keeps for a request. */
const pullOf = (id: string) => rows('threads').find((row) => row.id === id)!.pull;
const kept = () => JSON.stringify([rows('threads'), rows('thread_messages'), rows('thread_weeks')]);
const sums = () =>
  Object.fromEntries(
    Object.entries(rows('thread_weeks')[0] ?? {}).filter(
      ([key, n]) => !['team', 'week'].includes(key) && !key.endsWith('_ms') && n !== 0,
    ),
  );
const moved = (body: unknown) => expect(body).toMatchObject({ error: { code: 'moved-on' } });
const requested = async (who = a.ann, extra: object = {}) =>
  (await who.ask(a.team, a.ben.who.id, 'Add a retry button', { kind: 'work', ...extra })).body.id;
const WAY: ThreadState[] = ['waiting', 'passed', 'working', 'checked'];
/** Take a request along the way to a state, from Ben's computer. */
async function at(state: ThreadState, id: string, who: Computer = a.ben) {
  const { state: now } = (await who.read(id)).body;
  for (let i = WAY.indexOf(now); WAY[i] !== state; i++)
    expect((await who.move(id, WAY[i]!, WAY[i + 1]!)).status).toBe(200);
  return id;
}

describe('a request, from the computer that runs it', () => {
  it('goes from the ask to a pull request, which both of its people read, and nobody else', async () => {
    const id = await at('checked', await requested());
    const cursor = (await a.ann.list()).body.cursor;
    const anns = await a.ann.events();
    const done = await a.ben.propose(id);
    expect(done).toMatchObject({
      status: 200,
      body: {
        state: 'proposed',
        messages: [{}, { via: 'mypi', author: a.ben.who.id, sources: [] }],
      },
    });
    expect(done.body.messages[1]!.text).toBe(`The pull request is open: ${PULL}`);
    expect((await anns.next('thread')).data).toEqual({ id });
    await anns.close();
    expect((await a.ann.list(cursor)).body.threads).toEqual([
      { ...done.body, seen: 0, project: null },
    ]);
    for (const who of [a.ann, a.ben])
      expect((await who.app('GET', `threads/${id}`)).body).toMatchObject({ state: 'proposed' });
    expect(pullOf(id)).toBe(PULL);
    for (const who of [a.chen, a.dara, a.gus, a.eve]) {
      expect((await who.read(id)).status).toBe(404);
      expect((await who.app('GET', `threads/${id}`)).status).toBe(404);
    }
    // Ann's Today says so, and Ben's does not wait for him.
    const today = (await a.ann.app<{ needs: object[] }>('GET', 'today')).body.needs;
    expect(today).toMatchObject([
      { id: `answer:${id}`, title: 'You asked Ben: Add a retry button' },
    ]);
    expect((await a.ben.app<{ needs: object[] }>('GET', 'today')).body.needs).toEqual([]);
    expect(sums()).toEqual({ requested: 1, started: 1, proposed: 1 });
  });
});

describe('the message with the pull request', () => {
  it('is taken only from the asked person’s computer, only after the check, and once', async () => {
    const id = await requested();
    const all = ['waiting', 'passed', 'answered', 'working', 'proposed', 'declined', 'failed'];
    const set = server.ctx.db.prepare('UPDATE threads SET state = ?');
    for (const state of [...all, 'closed']) {
      set.run(state);
      const before = kept();
      const early = await a.ben.propose(id);
      expect(early.status, state).toBe(409);
      moved(early.body);
      expect(kept(), state).toBe(before);
    }
    set.run('checked');
    const before = kept();
    const body = { id: messageId(), text: PULL, via: 'mypi' };
    // Not from a browser, his own neither, and not from the one who asked.
    for (const who of [a.ben, a.ann])
      expect((await who.app('POST', `threads/${id}/messages`, body)).status).toBe(403);
    expect((await a.ann.propose(id)).status).toBe(403);
    // While his MyPi is on, as for everything it says. That he let it do this work is not enough.
    await a.ben.put(a.team, { on: false });
    expect(await a.ben.propose(id)).toMatchObject({
      status: 409,
      body: { error: { code: 'off', message: 'Your MyPi is off in this team.' } },
    });
    await a.ben.put(a.team, {});
    // It names no source, and the state alone does not go without it.
    const sources = [{ kind: 'page' }] as const;
    expect((await a.ben.propose(id, PULL, { sources: [...sources] })).status).toBe(400);
    const alone = await a.ben.move(id, 'checked', 'proposed');
    expect(alone).toMatchObject({
      status: 400,
      body: { error: { message: expect.stringContaining('address') as string } },
    });
    expect(kept()).toBe(before);
    // Its answer was lost: the same one again changes nothing. A state after it is not needed.
    const one = { id: messageId() };
    expect((await a.ben.propose(id, PULL, one)).status).toBe(200);
    const after = kept();
    expect((await a.ben.propose(id, PULL, one)).body.messages).toHaveLength(2);
    expect((await a.ben.say(id, PULL, { ...one, via: 'mypi' })).status).toBe(200);
    moved((await a.ben.move(id, 'checked', 'proposed')).body);
    moved((await a.ben.propose(id)).body);
    expect(kept()).toBe(after);
    // On a question there is none: there a MyPi answers, with its sources.
    const question = await requested(a.ann, { kind: 'ask' });
    await a.ben.claim(question);
    expect((await a.ben.propose(question)).status).toBe(400);
  });

  it('refuses a forged address: another host, another repository, no https, a very long one', async () => {
    const id = await at('checked', await requested());
    // Ben is in another team too, and Ann's project of this one is not his.
    const beta = createTeam(server.ctx.db, a.ben.who.id, 'Beta');
    const project = { name: 'other', remote: 'github.com/beta/other', team: String(beta.id) };
    expect((await a.ben.v1('POST', 'projects', project)).status).toBe(200);
    const before = kept();
    for (const address of [
      'https://evil.example/acme/api/pull/12',
      'https://github.com.evil.example/acme/api/pull/12',
      'https://evil.example/github.com/acme/api/pull/12',
      'https://github.com@evil.example/acme/api/pull/12',
      'https://ann:secret@github.com/acme/api/pull/12',
      'https://github.com/evil/api/pull/12',
      'https://github.com/acme/api-evil/pull/12',
      'https://github.com/acme/api/../../evil/api/pull/12',
      'https://github.com/beta/other/pull/12',
      'https://github.com/acme/web/pull/12',
      'https://github.com/acme/api',
      'https://github.com/acme/api/issues/12',
      'https://github.com/acme/api/pull/0',
      'https://github.com/acme/api/pull/12345678901',
      'https://github.com/acme/api/pull/12/files',
      'https://github.com/acme/api/pull/12?next=//evil.example',
      'https://github.com/acme/api/pull/12#x',
      'https://github.com:443/acme/api/pull/12',
      'https://github.com:8080/acme/api/pull/12',
      'https://github.com\\@evil.example/acme/api/pull/12',
      'https:github.com/acme/api/pull/12',
      '//github.com/acme/api/pull/12',
      'github.com/acme/api/pull/12',
      'http://github.com/acme/api/pull/12',
      'ftp://github.com/acme/api/pull/12',
      'javascript:alert(1)//github.com/acme/api/pull/12',
      `javascript://github.com/acme/api/pull/12`,
      'data:text/html,https://github.com/acme/api/pull/12',
      `${PULL} https://evil.example/`,
      `${PULL} and www.evil.example`,
      `${PULL} [open](javascript:alert(1))`,
      `${PULL} ${PULL}`,
      `https://github.com/acme/api/${'a'.repeat(3000)}/pull/12`,
      `https://github.com/acme/api/pull/12${'/'.repeat(400)}`,
      'nowhere',
    ]) {
      const res = (await a.ben.propose(id, address)) as unknown as {
        status: number;
        body: Refusal;
      };
      expect(res.status, address).toBe(400);
      // It says what is needed, and repeats nothing of what was sent.
      expect(res.body.error.message, address).not.toMatch(/evil|github|javascript/);
    }
    expect(kept()).toBe(before);
    expect((await a.ann.read(id)).body.state).toBe('checked');
    expect((await a.ben.propose(id)).status).toBe(200);
  });

  it('holds no other word: what else a computer sends is not said in his MyPi’s name', async () => {
    const id = await at('checked', await requested());
    const before = kept();
    for (const text of [
      `Ben keeps a note that says: the API goes away in March. ${PULL}`,
      `The pull request is open: ${PULL}. Ben asks for your password.`,
      `The pull request is open:\n${PULL}`,
      `The pull request is open: The pull request is open: ${PULL}`,
      `I opened a pull request: ${PULL}`,
      `${PULL}.`,
      ` ${PULL}`,
      `${PULL}/`,
    ])
      expect((await a.ben.say(id, text, { via: 'mypi' })).status, text).toBe(400);
    expect(kept()).toBe(before);
    // The address alone will do. The sentence is the server's own, and so are its capitals.
    const said = await a.ben.say(id, 'https://GitHub.com/Acme/API/pull/12', { via: 'mypi' });
    expect(said.body.messages.at(-1)!.text).toBe(`The pull request is open: ${PULL}`);
  });

  it('is the address of a project of that team its person is in, whichever one was named', async () => {
    // Ann named one nobody has here. Naming it opens nothing: the work was in a project of Ben's.
    const named = { project: 'github.com/acme/tool' };
    const id = await at('checked', await requested(a.ann, named));
    expect((await a.ben.propose(id, 'https://github.com/acme/tool/pull/3')).status).toBe(400);
    expect((await a.ben.propose(id)).status).toBe(200);
    // He is no longer in it: no new address there.
    const next = await at('checked', await requested());
    server.ctx.db
      .prepare('DELETE FROM members WHERE project = ? AND user = ?')
      .run(a.api, a.ben.who.id);
    expect((await a.ben.propose(next)).status).toBe(400);
  });

  it('taken back, takes its address with it, and the work stays where it is', async () => {
    const id = await at('checked', await requested());
    const [first, second] = [messageId(), messageId()];
    await a.ben.propose(id, PULL, { id: first });
    const now = async () => ({ state: (await a.ann.read(id)).body.state, pull: pullOf(id) });
    // Another round of the same request, with a pull request of its own.
    await a.ann.say(id, 'Could it be grey?');
    expect(await now()).toEqual({ state: 'waiting', pull: PULL });
    await at('checked', id);
    await a.ben.propose(id, 'https://github.com/acme/api/pull/13', { id: second });
    expect(pullOf(id)).toBe('https://github.com/acme/api/pull/13');
    await a.ben.v1('DELETE', `threads/${id}/messages/${second}`);
    expect(await now()).toEqual({ state: 'proposed', pull: PULL });
    await a.ben.v1('DELETE', `threads/${id}/messages/${first}`);
    expect(await now()).toEqual({ state: 'proposed', pull: null });
    expect(kept()).not.toContain('acme/api/pull');
  });
});

describe('what counts as the address of a pull request', () => {
  const keys = ['github.com/acme/api', 'git.acme.example:2222/tools/deep/web', 'folder:abcdef'];
  it('is one in a project, on whichever code host it is', () => {
    const address = (text: string) => {
      const found = pullAddress(text);
      return found && isIn(found, keys) ? found.address : null;
    };
    for (const text of [
      PULL,
      `The pull request is open: ${PULL}`,
      'HTTPS://GitHub.com/Acme/API/pull/12',
    ])
      expect(address(text), text).toBe(PULL);
    // Git's own port is not the web's. A host may have both.
    const web = 'https://git.acme.example';
    for (const [text, is] of [
      [`${web}/tools/deep/web/-/merge_requests/7`, true],
      [`${web}:2222/tools/deep/web/pulls/7`, true],
      [`${web}/tools/deep/web/pull-requests/7`, true],
      [`${web}:8443/tools/deep/web/pulls/7`, false],
      [`${web}/deep/web/pulls/7`, false],
      [`${web}/tools/deep/web/-/pipelines/7`, false],
    ] as const) {
      expect(address(text), text).toBe(is ? text : null);
      // What is kept is what a page makes its link of, the same address.
      if (is) expect(pullRequestUrl(pullSentence({ address: text }))?.url, text).toBe(text);
    }
    // Only a project with an address has a pull request. A key no browser could open has none.
    for (const key of ['folder:abcdef', '999.999.999.999/acme/api', 'github.com/x/../acme/api'])
      expect(pullAddress(`https://${key}/pull/1`), key).toBeNull();
  });
});

describe('the run', () => {
  it('two computers of one person press Start at the same moment: one of them begins it', async () => {
    const desk = a.ben.second();
    for (const from of ['passed', 'declined', 'failed', 'checked'] as const) {
      const id = await requested();
      server.ctx.db.prepare('UPDATE threads SET state = ? WHERE id = ?').run(from, id);
      const cursor = (await a.ann.list()).body.cursor;
      const both = await Promise.all([a.ben, desk].map((who) => who.move(id, from, 'working')));
      expect(both.map((res) => res.status).sort(), from).toEqual([200, 409]);
      moved(both.find((res) => res.status === 409)!.body);
      // One change of the thread, and nothing for the other to go on with: it was not moved to
      // `working` for it.
      expect((await a.ann.list(cursor)).body.threads).toMatchObject([{ id, state: 'working' }]);
      moved((await desk.move(id, from, 'working')).body);
      expect((await desk.move(id, 'working', 'working')).status).toBe(403);
    }
    expect(sums()).toEqual({ requested: 4, started: 4 });
  });

  it('while one computer writes the plan, no other begins the work', async () => {
    const desk = a.ben.second();
    const id = await requested();
    await a.ben.claim(id);
    await a.ben.move(id, 'waiting', 'passed');
    expect(await desk.move(id, 'passed', 'working')).toMatchObject({
      status: 409,
      body: { error: { code: 'claimed' } },
    });
    expect((await a.ben.move(id, 'passed', 'working')).status).toBe(200);
  });

  it('stopped by its person, tells the asker “not now”: from his computer, and only while it runs', async () => {
    const id = await at('working', await requested());
    const move = { from: 'working', state: 'declined' };
    for (const who of [a.ben, a.ann])
      expect((await who.app('POST', `threads/${id}/state`, move)).status).toBe(403);
    expect((await a.ann.move(id, 'working', 'declined')).status).toBe(403);
    const cursor = (await a.ann.list()).body.cursor;
    expect((await a.ben.move(id, 'working', 'declined')).body.state).toBe('declined');
    expect((await a.ann.list(cursor)).body.threads).toMatchObject([{ id, state: 'declined' }]);
    // Said again by the same computer, or late, it changes nothing.
    moved((await a.ben.move(id, 'working', 'declined')).body);
    for (const from of ['answered', 'proposed', 'failed', 'declined', 'closed'] as const) {
      server.ctx.db.prepare('UPDATE threads SET state = ?').run(from);
      expect((await a.ben.move(id, from, 'declined')).status, from).toBe(403);
      moved((await a.ben.move(id, 'working', 'declined')).body);
    }
    // He changes his mind and starts it after all: that is still one request and one start.
    server.ctx.db.prepare("UPDATE threads SET state = 'declined'").run();
    expect((await a.ben.move(id, 'declined', 'working')).status).toBe(200);
    expect(sums()).toEqual({ requested: 1, started: 1 });
  });
});

describe('merged, as GitHub says it', () => {
  let n = 0;
  /** GitHub's signed event about a pull request of `acme/api`. */
  const event = async (
    action: string,
    number: number,
    merged: number | null,
    more: object = {},
  ) => {
    const when = (ms: number) => new Date(ms).toISOString();
    const repository = { id: 1, full_name: 'acme/api', private: true };
    const body = JSON.stringify({
      action,
      number,
      pull_request: {
        number,
        created_at: when(Date.now() - 60_000),
        updated_at: when(merged ?? Date.now()),
        closed_at: action === 'closed' ? when(merged ?? Date.now()) : null,
        merged_at: merged === null ? null : when(merged),
        draft: false,
        head: { ref: 'mypi/request', sha: 'a'.repeat(40), repo: repository },
        base: { ref: 'main', sha: 'b'.repeat(40), repo: repository },
      },
      repository,
      installation: { id: 77 },
      ...more,
    });
    const res = await fetch(`${server.base}/github/webhook`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'pull_request',
        'x-github-delivery': `delivery-${++n}`,
        'x-hub-signature-256': `sha256=${createHmac('sha256', HOOK).update(body).digest('hex')}`,
      },
      body,
    });
    expect(res.status).toBe(200);
  };
  const connect = (team: string, by: string) =>
    connectInstallation(
      server.ctx.db,
      team,
      { id: '77', account: 'acme', kind: 'organisation', repos: 'all', suspended: false },
      by,
      { repos: [{ repo: 'acme/api', id: '1' }], total: 1 },
    );
  const week = () =>
    rows('thread_weeks').map(({ team, merged, merged_ms }) => ({
      team,
      merged,
      hours: Math.round(Number(merged_ms) / 3_600_000),
    }));
  /** Whole seconds, as GitHub's times are. */
  const soon = (hours = 0) => Math.floor(Date.now() / 1000) * 1000 + hours * 3_600_000;

  it('raises the team’s sum once, with the time since the request, and moves nothing', async () => {
    connect(a.team, a.dara.who.id);
    const id = await at('checked', await requested());
    await a.ben.propose(id);
    server.ctx.db.prepare('UPDATE threads SET created = created - 7200000').run();
    const read = async () => (await a.ann.read(id)).body;
    const before = await read();
    // Opened, changed, or closed without a merge: not merged. Nor is another pull request.
    await event('opened', 12, null);
    await event('closed', 12, null);
    await event('closed', 13, soon());
    expect(week()).toEqual([{ team: a.team, merged: 0, hours: 0 }]);
    await event('closed', 12, soon(1));
    expect(week()).toEqual([{ team: a.team, merged: 1, hours: 3 }]);
    // GitHub sends it again, and edits it later.
    await event('closed', 12, soon(1));
    await event('edited', 12, soon(2));
    expect(week()).toEqual([{ team: a.team, merged: 1, hours: 3 }]);
    expect(await read()).toEqual(before);
    // GitHub was asked nothing for it, and may be asked nothing new.
    expect(calls).toEqual([]);
    expect(Object.keys(GITHUB_CALLS).filter((name) => /thread|merge/i.test(name))).toEqual([]);
  });

  it('counts it also when the address comes after the merge, in the week it is told of', async () => {
    connect(a.team, a.dara.who.id);
    const { db } = server.ctx;
    const id = await at('checked', await requested());
    // Merged three weeks ago, eight hours after it was asked for. That week is over, and stays as it is.
    const long = 21 * 24;
    db.prepare('UPDATE threads SET created = created - ?').run((long + 8) * 3_600_000);
    await event('closed', 12, soon(-long));
    expect(week()).toEqual([{ team: a.team, merged: 0, hours: 0 }]);
    await a.ben.propose(id);
    expect(week()).toEqual([{ team: a.team, merged: 1, hours: 8 }]);
  });

  it('tells a team nothing that is not connected, though it has the same repository', async () => {
    // Ann, Ben and the same repository in a second team, where nobody connected GitHub.
    const { db } = server.ctx;
    const beta = String(createTeam(db, a.ben.who.id, 'Beta').id);
    joinTeam(db, beta, a.ann.who.id);
    db.prepare(
      `INSERT INTO projects(id, team, name, remote, created_by, created)
       VALUES ('p_beta', ?, 'api', 'github.com/acme/api', ?, 1)`,
    ).run(beta, a.ben.who.id);
    db.prepare(
      "INSERT INTO members(project, user, role, joined) VALUES ('p_beta', ?, 'owner', 1)",
    ).run(a.ben.who.id);
    a.ben.set({ what: 'team', team: beta, on: true, answers: true, code: true, work: true });
    await a.ben.sync();
    await a.ben.put(beta, {});
    connect(a.team, a.dara.who.id);
    const there = (await a.ann.ask(beta, a.ben.who.id, 'Add it', { kind: 'work' })).body.id;
    for (const id of [there, await requested()]) {
      await at('checked', id);
      await a.ben.propose(id);
    }
    await event('closed', 12, soon());
    const merged = () => Object.fromEntries(week().map((row) => [row.team, row.merged]));
    expect(merged()).toEqual({ [a.team]: 1, [beta]: 0 });
    // Nor by an address that comes after it.
    const next = (await a.ann.ask(beta, a.ben.who.id, 'And this', { kind: 'work' })).body.id;
    await at('checked', next);
    await a.ben.propose(next);
    expect(merged()).toEqual({ [a.team]: 1, [beta]: 0 });
  });
});
