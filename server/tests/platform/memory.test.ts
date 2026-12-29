// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { memoryOverview, newestNotes } from '@mypi/platform';
import {
  app,
  cloudServer,
  joinByInvite,
  note,
  op,
  signInComputer,
  signUp,
  v1,
  type Cloud,
  type Person,
} from '../helpers/cloud.js';
import { tempDir } from '../helpers/tmp.js';

// 0.22: your memory across your computers on the dashboard. Which computer added a record, each
// computer's topics, where you left off, your sessions. All of it is yours alone.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
let shared: string;
let own: string;
const push = (who: { token: string }, ops: unknown[]) =>
  v1<{ results: { ok: boolean; error?: string }[] }>(
    server.base,
    who.token,
    'POST',
    'push',
    { ops },
    3,
  );
const summary = (uid: string, fields: Record<string, unknown>) =>
  op(own, { kind: 'summary', uid, patch: { goal: 'x', summary: 'y', ...fields } });
beforeEach(async () => {
  dir = await tempDir();
  server = await cloudServer(dir.path);
  ann = await signUp(server, 'Ann');
  const team = (
    await v1<{ id: string }>(server.base, ann.token, 'POST', 'teams', { name: 'Acme' }, 3)
  ).body;
  shared = (
    await v1<{ id: string }>(
      server.base,
      ann.token,
      'POST',
      'projects',
      { name: 'robot', remote: 'github.com/acme/robot', team: team.id },
      3,
    )
  ).body.id;
  own = (
    await v1<{ projects: { id: string; remote: string }[] }>(
      server.base,
      ann.token,
      'GET',
      'me',
      undefined,
      3,
    )
  ).body.projects.find((p) => p?.remote === 'me:')!.id;
});
afterEach(async () => {
  await server.close();
  await dir.cleanup();
});

describe('which computer added a record', () => {
  it('is the computer that created it, shown only to its author', async () => {
    await push(ann, [op(shared, { kind: 'note', uid: 'n1', patch: note('Calibrate the arm') })]);
    // Ann's desktop changes it later: it still came from her laptop.
    const desktop = await signInComputer(server.base, ann.cookie, "Ann's desktop");
    await push(desktop, [
      op(shared, {
        kind: 'note',
        uid: 'n1',
        patch: { text: 'Calibrate the arm first' },
        before: { text: 'Calibrate the arm' },
      }),
    ]);
    const row = server.ctx.db.prepare("SELECT device FROM records WHERE uid = 'n1'").get() as {
      device: string;
    };
    expect(row.device).toBe("Ann's laptop");
    const mine = await app<{ notes: { uid: string; device?: string }[] }>(
      server.base,
      ann.cookie,
      'GET',
      `projects/${shared}/notes`,
    );
    expect(mine.body.notes[0]).toMatchObject({ uid: 'n1', device: "Ann's laptop" });
    // A note added on the dashboard says so.
    await app(server.base, ann.cookie, 'POST', `projects/${shared}/notes`, { text: 'Tabs here' });
    const web = server.ctx.db
      .prepare("SELECT device FROM records WHERE json_extract(data, '$.text') = 'Tabs here'")
      .get() as { device: string };
    expect(web.device).toBe('web');
    // A teammate never sees which computer of Ann's added a note: in the list, search or inbox.
    const link = (
      await v1<{ link: string }>(server.base, ann.token, 'POST', `projects/${shared}/invites`, {})
    ).body.link;
    const bob = await joinByInvite(server, link, 'Bob');
    for (const path of [`projects/${shared}/notes`, 'search?q=calibrate', 'inbox']) {
      const res = await app(server.base, bob.cookie, 'GET', path);
      expect(res.text, path).not.toContain("Ann's laptop");
    }
  });
});

describe("each computer's topics", () => {
  it('are kept per computer, only for notes the project holds, and never pulled or audited', async () => {
    await push(ann, [
      op(shared, { kind: 'note', uid: 'n1', patch: note('Calibrate the arm') }),
      op(shared, { kind: 'note', uid: 'n2', patch: note('Lift with both hands') }),
    ]);
    const audit = () =>
      (server.ctx.db.prepare('SELECT COUNT(*) AS n FROM audit').get() as { n: number }).n;
    const before = audit();
    const put = (who: { token: string }, topics: unknown[]) =>
      v1<{ stored: number }>(server.base, who.token, 'PUT', `topics/${shared}`, { topics }, 3);
    const sent = await put(ann, [
      { uid: 'n1', name: 'Calibration', position: 1 },
      { uid: 'n2', name: 'Lifting', position: 2 },
      { uid: 'nope', name: 'Not a note here' },
      { uid: 'n2', name: `ghp_${'a1B2c3D4e5'.repeat(4)}` },
    ]);
    // The secret-looking name replaced nothing: it was dropped, and so was n2's topic.
    expect(sent.body).toEqual({ stored: 1 });
    expect(audit()).toBe(before);
    const pulled = await v1(server.base, ann.token, 'GET', 'pull', undefined, 3);
    expect(JSON.stringify(pulled.body)).not.toContain('Calibration');
    // The dashboard: topics as on the laptop, and its notes by topic.
    const topics = await app<{
      computers: { id: string; name: string }[];
      topics: { name: string; count: number }[];
      unsorted: number;
    }>(server.base, ann.cookie, 'GET', `projects/${shared}/topics`);
    expect(topics.body.computers.map((c) => c.name)).toEqual(["Ann's laptop"]);
    expect(topics.body.topics).toEqual([{ name: 'Calibration', count: 1, position: 1 }]);
    expect(topics.body.unsorted).toBe(1);
    const only = await app<{ notes: { uid: string; topic: string | null }[] }>(
      server.base,
      ann.cookie,
      'GET',
      `projects/${shared}/notes?topic=Calibration`,
    );
    expect(only.body.notes.map((n) => [n.uid, n.topic])).toEqual([['n1', 'Calibration']]);
    const loose = await app<{ notes: { uid: string }[] }>(
      server.base,
      ann.cookie,
      'GET',
      `projects/${shared}/notes?topic=`,
    );
    expect(loose.body.notes.map((n) => n.uid)).toEqual(['n2']);
    // Signing the laptop out removes its topics.
    const laptop = server.ctx.db
      .prepare("SELECT id FROM tokens WHERE label = ? AND kind = 'device'")
      .get("Ann's laptop") as { id: string };
    await app(server.base, ann.cookie, 'DELETE', `devices/${laptop.id}`);
    expect(server.ctx.db.prepare('SELECT COUNT(*) AS n FROM note_topics').get()).toEqual({ n: 0 });
  });
});

describe('where you left off, and your sessions', () => {
  it('shows the latest session per project, newest first, with search, paging and forget', async () => {
    await push(ann, [
      op(shared, { kind: 'note', uid: 'n1', patch: note('Calibrate the arm', { learned: 5 }) }),
      summary('e1', {
        goal: 'Sped up the tests',
        scope: 'github.com/acme/robot',
        scopeName: 'robot',
        ended: 100,
        nextStep: 'Run them in CI',
      }),
      summary('e2', {
        goal: 'Fixed the gripper',
        scope: 'github.com/acme/robot',
        scopeName: 'robot',
        ended: 200,
        nextStep: 'Tune the force limit',
        openThreads: ['Force limit', 'Wrist camera'],
      }),
      summary('e3', {
        goal: 'Wrote the blog post',
        session: 'claude:11111111-2222-4333-8444-555555555555',
        scope: `gitroot:${'a'.repeat(40)}`,
        scopeName: 'blog',
        ended: 150,
      }),
    ]);
    const overview = await app<{
      own: { summaries: number };
      leftOff: {
        uid: string;
        project: { id: string } | null;
        nextStep: string;
        openThreads: string[];
        device: string;
      }[];
      projects: { id: string; sessions: number }[];
      recent: { uid: string }[];
    }>(server.base, ann.cookie, 'GET', 'memory');
    expect(overview.body.own.summaries).toBe(3);
    expect(overview.body.leftOff.map((s) => s.uid)).toEqual(['e2', 'e3']);
    expect(overview.body.leftOff[0]).toMatchObject({
      project: { id: shared },
      nextStep: 'Tune the force limit',
      openThreads: ['Force limit', 'Wrist camera'],
      device: "Ann's laptop",
    });
    // A summary of a project you no longer have still shows, without a link.
    expect(overview.body.leftOff[1]!.project).toBeNull();
    expect(overview.body.projects.find((p) => p.id === shared)?.sessions).toBe(2);
    expect(overview.body.recent.map((n) => n.uid)).toEqual(['n1']);
    const list = (query: string) =>
      app<{ summaries: { uid: string }[]; more: boolean }>(
        server.base,
        ann.cookie,
        'GET',
        `memory/summaries?${query}`,
      );
    expect((await list('')).body.summaries.map((s) => s.uid)).toEqual(['e2', 'e3', 'e1']);
    expect((await list(`project=${shared}`)).body.summaries.map((s) => s.uid)).toEqual([
      'e2',
      'e1',
    ]);
    expect((await list('q=gripper')).body.summaries.map((s) => s.uid)).toEqual(['e2']);
    // The field names in the data never match: "summary" is not a word of any of them.
    expect((await list('q=scopename')).body.summaries).toEqual([]);
    const first = await list('limit=2');
    expect(first.body).toMatchObject({ more: true });
    expect((await list('limit=2&before=150')).body.summaries.map((s) => s.uid)).toEqual(['e1']);
    // Search finds sessions too.
    const found = await app<{ summaries: { uid: string }[] }>(
      server.base,
      ann.cookie,
      'GET',
      'search?q=blog',
    );
    expect(found.body.summaries.map((s) => s.uid)).toEqual(['e3']);
    // 0.23: a session in Claude Code says so; Pi's say nothing.
    const agents = await list('');
    expect(
      Object.fromEntries(
        (agents.body.summaries as { uid: string; agent?: string | null }[]).map((s) => [
          s.uid,
          s.agent,
        ]),
      ),
    ).toEqual({ e1: null, e2: null, e3: 'claude-code' });
    // Forget: the summary is gone for every computer (a tombstone they pull).
    const gone = await app(server.base, ann.cookie, 'POST', 'memory/summaries/e3', {
      action: 'delete',
    });
    expect(gone.status).toBe(200);
    expect((await list('')).body.summaries.map((s) => s.uid)).toEqual(['e2', 'e1']);
    const pulled = await v1<{ records: { uid: string; deleted: boolean }[] }>(
      server.base,
      ann.token,
      'GET',
      'pull',
      undefined,
      3,
    );
    expect(pulled.body.records.find((r) => r.uid === 'e3')).toMatchObject({ deleted: true });
  });

  it('stays quick on a full account', async () => {
    // 20,000 notes and 50,000 summaries, written straight into the database.
    const db = server.ctx.db;
    const insert = db.prepare(
      `INSERT INTO records(kind, uid, project, author, updated_by, version, deleted, data, seq, created, updated)
       VALUES (?, ?, ?, ?, ?, 1, 0, ?, ?, ?, ?)`,
    );
    db.exec('BEGIN');
    for (let i = 0; i < 20_000; i++)
      insert.run(
        'note',
        `n${i}`,
        shared,
        ann.id,
        ann.id,
        JSON.stringify(note(`Note ${i} about the arm`)),
        i + 10,
        i,
        i,
      );
    for (let i = 0; i < 50_000; i++)
      insert.run(
        'summary',
        `e${i}`,
        own,
        ann.id,
        ann.id,
        JSON.stringify({
          goal: `Session ${i}`,
          summary: 'Worked on the arm. '.repeat(20),
          scope: i % 2 ? 'github.com/acme/robot' : `gitroot:${i % 40}`,
          scopeName: 'p',
          ended: i,
        }),
        30_000 + i,
        i,
        i,
      );
    db.exec('COMMIT');
    const before = process.threadCpuUsage();
    const view = memoryOverview(server.ctx, ann.id, (project, limit) =>
      newestNotes(db, project, ann.id, limit),
    );
    // What it costs, not how long it takes: beside other tests it waits for a processor.
    const { user, system } = process.threadCpuUsage(before);
    expect(view.leftOff.length).toBeGreaterThan(0);
    expect((user + system) / 1000).toBeLessThan(500);
  }, 60_000);
});

describe('which agent did a run (0.23)', () => {
  it('is kept with the run, shown with it, and checked like every field', async () => {
    const ok = await push(ann, [
      op(shared, {
        kind: 'run',
        uid: `${ann.id}:r1`,
        patch: { name: 'speed', goal: 'faster', agent: 'claude-code/opus' },
      }),
    ]);
    expect(ok.body.results.map((r) => r.error ?? 'ok')).toEqual(['ok']);
    const runs = await app<{ runs: { data: { agent?: string } }[] }>(
      server.base,
      ann.cookie,
      'GET',
      `projects/${shared}/runs`,
    );
    expect(runs.body.runs[0]?.data.agent).toBe('claude-code/opus');
    const long = await push(ann, [
      op(shared, {
        kind: 'run',
        uid: `${ann.id}:r2`,
        patch: { name: 'x', agent: 'a'.repeat(200) },
      }),
    ]);
    expect(long.body.results[0]?.error).toBeTruthy();
  });
});
