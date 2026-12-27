// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rulesPrint } from '@mypi/protocol';
import { app, cloudServer, op, signUp, v1, type Cloud, type Person } from '../helpers/cloud.js';
import { tempDir } from '../helpers/tmp.js';

// Get started's six steps, the same on the dashboard and on every computer: a step is done once
// the server or any of the person's computers saw it. Steps only turn on; hiding hides everywhere.
let dir: { path: string; cleanup: () => Promise<void> };
let server: Cloud;
let ann: Person;
let bob: Person;
type Progress = { done: string[]; hidden: boolean; answers?: boolean };
const dashboard = async (who: Person) =>
  (await app<Progress>(server.base, who.cookie, 'GET', 'setup')).body;
const report = async (who: Person, body: unknown) =>
  (await v1<Progress>(server.base, who.token, 'POST', 'progress', body)).body;
beforeAll(async () => {
  dir = await tempDir();
  server = await cloudServer(dir.path);
  ann = await signUp(server, 'Ann');
  bob = await signUp(server, 'Bob');
}, 60_000);
afterAll(async () => {
  await server.close();
  await dir.cleanup();
});

describe('Get started progress', () => {
  it('counts a signed-in computer as installed', async () => {
    expect(await dashboard(ann)).toEqual({ done: ['install'], hidden: false, answers: false });
  });

  it("shows on the dashboard what a computer saw, and only that person's", async () => {
    const answer = await report(ann, { done: ['session', 'learn', 'connect', 'nonsense'] });
    expect(answer).toEqual({ done: ['install', 'session', 'learn', 'connect'], hidden: false });
    // The dashboard also hears whether a teammate can get an answer, which computers know themselves.
    expect(await dashboard(ann)).toEqual({ ...answer, answers: false });
    expect((await v1<Progress>(server.base, ann.token, 'GET', 'progress')).body).toEqual(answer);
    expect((await dashboard(bob)).done).toEqual(['install']);
  });

  it('never lets a computer claim what only the server can see, and never unticks', async () => {
    expect((await report(bob, { done: ['install', 'cloud'] })).done).toEqual(['install']);
    expect((await report(ann, { done: [] })).done).toEqual([
      'install',
      'session',
      'learn',
      'connect',
    ]);
  });

  it('ticks the teammate step once you send an invite', async () => {
    const team = await app<{ id: string }>(server.base, ann.cookie, 'POST', 'teams', {
      name: 'Harbour',
    });
    await app(server.base, ann.cookie, 'POST', `teams/${team.body.id}/invites`, {
      role: 'member',
      days: 7,
    });
    expect((await dashboard(ann)).done).toContain('cloud');
    expect((await dashboard(bob)).done).not.toContain('cloud');
  });

  it('says that teammates get an answer once a note is shared and the switch is on, not before', async () => {
    const team = (
      await app<{ id: string }>(server.base, bob.cookie, 'POST', 'teams', { name: 'Pier' })
    ).body.id;
    const answers = async () => (await dashboard(bob)).answers;
    const on = { on: true, answers: true, code: true, work: true, stamp: 1, rules: rulesPrint([]) };
    await v1(server.base, bob.token, 'PUT', `teams/${team}/agent`, on);
    expect(await answers()).toBe(false);
    const note = async (name: string, where?: string) => {
      const { id } = (
        await v1<{ id: string }>(server.base, bob.token, 'POST', 'projects', {
          name,
          remote: `github.com/pier/${name}`,
          ...(where ? { team: where } : {}),
        })
      ).body;
      const patch = { text: 'Staging runs on port 4310', type: 'fact', status: 'active' };
      const ops = [op(id, { kind: 'note', uid: `n_${name}`, patch })];
      return v1(server.base, bob.token, 'POST', 'push', { ops }, 3);
    };
    // A note that only Bob has answers nobody.
    await note('mine');
    expect(await answers()).toBe(false);
    await note('shared', team);
    expect(await answers()).toBe(true);
    await v1(server.base, bob.token, 'PUT', `teams/${team}/agent`, { ...on, on: false, stamp: 2 });
    expect(await answers()).toBe(false);
  });

  it('hides Get started everywhere when hidden on a computer, and shows it again', async () => {
    expect((await report(ann, { done: [], hidden: true })).hidden).toBe(true);
    expect((await dashboard(ann)).hidden).toBe(true);
    // A computer that has not hidden it does not show it again; the dashboard can.
    expect((await report(ann, { done: [] })).hidden).toBe(true);
    const shown = await app<Progress>(server.base, ann.cookie, 'POST', 'setup', { hidden: false });
    expect(shown.body.hidden).toBe(false);
    expect((await v1<Progress>(server.base, ann.token, 'GET', 'progress')).body.hidden).toBe(false);
  });
});
