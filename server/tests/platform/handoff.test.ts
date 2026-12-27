// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { PullResponse, PushResult, TeamProjectInfo } from '@mypi/protocol';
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

// 0.26: hand-offs to teammates live in a team's project only; a suggestion on a running research
// run can carry `direction`, from a computer or the dashboard.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
let bob: Person;
let shared: TeamProjectInfo;
let mine: TeamProjectInfo;
const call = <T>(who: Person, method: string, path: string, body?: unknown) =>
  v1<T>(server.base, who.token, method, path, body, 3);
const push = async (who: Person, ops: Record<string, unknown>[]) =>
  (await call<{ results: PushResult[] }>(who, 'POST', 'push', { ops })).body.results;
const work = { goal: 'Fix the upload test', done: 'Found the retry bug.', openThreads: [] };
beforeAll(async () => {
  dir = await tempDir();
  server = await cloudServer(dir.path);
  ann = await signUp(server, 'Ann');
  const team = (await call<{ id: string }>(ann, 'POST', 'teams', { name: 'Acme' })).body;
  const link = (await call<{ link: string }>(ann, 'POST', `teams/${team.id}/invites`, {})).body
    .link;
  bob = await joinByInvite(server, link, 'Bob');
  shared = (
    await call<TeamProjectInfo>(ann, 'POST', 'projects', {
      name: 'api',
      remote: 'github.com/acme/api',
      team: team.id,
    })
  ).body;
  mine = (
    await call<TeamProjectInfo>(ann, 'POST', 'projects', {
      name: 'notes',
      remote: 'folder:aaaaaaaaaaaaaaaaaaaa',
    })
  ).body;
}, 60_000);
afterAll(async () => {
  await server.close();
  await dir.cleanup();
});

it('a hand-off reaches the team project and its people, and is refused in a private one', async () => {
  const [sent, refused] = await push(ann, [
    op(shared.id, {
      kind: 'handoff',
      uid: 'h_one',
      patch: { ...work, to: bob.id, nextStep: 'Add a test' },
    }),
    op(mine.id, { kind: 'handoff', uid: 'h_two', patch: { ...work, to: null } }),
  ]);
  expect(sent!.ok).toBe(true);
  expect(refused).toMatchObject({ ok: false, error: expect.stringContaining('hand-off') });
  const bobs = (await call<PullResponse>(bob, 'GET', 'pull?since=')).body.records;
  expect(bobs.find((r) => r.kind === 'handoff')).toMatchObject({
    project: shared.id,
    data: { to: bob.id, nextStep: 'Add a test' },
  });
  // A client before 0.20 never receives the kind.
  const old = (await v1<PullResponse>(server.base, bob.token, 'GET', 'pull?since=', undefined, 2))
    .body;
  expect(old.records.some((r) => r.kind === 'handoff')).toBe(false);
});

it('the dashboard sends a suggestion for a running run as a direction, never for a note', async () => {
  const on = `run:${ann.id}:t1`;
  await app(server.base, bob.cookie, 'POST', `projects/${shared.id}/comments`, {
    on,
    text: 'Run the slow tests last',
    direction: true,
  });
  await app(server.base, bob.cookie, 'POST', `projects/${shared.id}/comments`, {
    on: 'note:n_x',
    text: 'Is this still true?',
    direction: true,
  });
  const comments = (await call<PullResponse>(ann, 'GET', 'pull?since=')).body.records.filter(
    (r) => r.kind === 'comment',
  );
  expect(comments.find((c) => c.data.on === on)!.data.direction).toBe(true);
  expect(comments.find((c) => c.data.on === 'note:n_x')!.data.direction).toBeUndefined();
});
