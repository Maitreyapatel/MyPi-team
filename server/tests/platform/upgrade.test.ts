// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { copyFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { createInvite, openDb, SCHEMA_VERSION, startServer } from '@mypi/platform';
import type { PullResponse, PushResult } from '@mypi/protocol';
import { tempDir } from '../helpers/tmp.js';
import { api, joinWithAccount, pkce, postForm } from '../helpers/team.js';

// tests/fixtures/server-0.13.sqlite was written by MyPi 0.13's own server: three people, two
// projects, notes (one held, one deleted), a vote, a comment, a research result and open invites.
const fixture = fileURLToPath(new URL('../fixtures/server-0.13.sqlite', import.meta.url));
let dir: { path: string; cleanup: () => Promise<void> };
let server: Awaited<ReturnType<typeof startServer>> | null = null;
let base = '';
const home = () => join(dir.path, 'server');
beforeEach(async () => {
  dir = await tempDir();
  mkdirSync(home(), { recursive: true });
  copyFileSync(fixture, join(home(), 'server.sqlite'));
});
afterEach(async () => {
  await server?.close().catch(() => {});
  server = null;
  await dir.cleanup();
});
const counts = (db: DatabaseSync) =>
  Object.fromEntries(
    ['users', 'projects', 'members', 'records', 'invites', 'audit'].map((table) => [
      table,
      Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n),
    ]),
  );
/** Sign in with a password in the browser, then sign a computer in with the loopback hand-off. */
async function computer(email: string) {
  const signIn = await postForm(`${base}/signin`, { email, password: 'correct horse battery' });
  expect(signIn.status).toBe(303);
  const cookie = signIn.headers.getSetCookie()[0]!.split(';')[0]!;
  const { verifier, challenge } = pkce();
  const approved = await postForm(
    `${base}/cli`,
    {
      cb: 'http://127.0.0.1:9/callback',
      state: 's',
      challenge,
      label: 'laptop',
      action: 'approve',
    },
    cookie,
  );
  const code = new URL(approved.headers.get('location')!).searchParams.get('code');
  const exchanged = await fetch(`${base}/v1/auth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ grant: 'code', code, verifier }),
  });
  return ((await exchanged.json()) as { token: string }).token;
}

describe('upgrading a 0.13 team server', () => {
  it('keeps every row, adds the organisation, and leaves a copy from before', () => {
    const before = new DatabaseSync(fixture, { readOnly: true });
    const was = counts(before);
    before.close();
    const db = openDb(home());
    expect(counts(db)).toEqual(was);
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: SCHEMA_VERSION });
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(db.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 });
    // One organisation holds everyone and both projects; projects stay invite-only.
    const team = db.prepare('SELECT id, name, personal, open FROM teams').all();
    expect(team).toEqual([{ id: 't_org', name: 'Acme', personal: 0, open: 0 }]);
    const roles = db
      .prepare(
        'SELECT u.name, m.role FROM team_members m JOIN users u ON u.id = m.user ORDER BY u.name',
      )
      .all();
    expect(roles).toEqual([
      { name: 'Alice', role: 'owner' },
      { name: 'Bob', role: 'member' },
      { name: 'Carol', role: 'member' },
    ]);
    expect(db.prepare('SELECT DISTINCT team FROM projects').all()).toEqual([{ team: 't_org' }]);
    // A record deleted before the upgrade no longer carries its text.
    const gone = db.prepare("SELECT data FROM records WHERE uid = 'n_gone'").get();
    expect(gone).toEqual({ data: '{}' });
    // Search knows the live notes.
    const found = db.prepare("SELECT COUNT(*) AS n FROM notes_fts WHERE notes_fts MATCH 'port'");
    expect(found.get()).toEqual({ n: 1 });
    db.close();
    expect(
      readdirSync(join(home(), 'backups')).some((f) => f.startsWith('server-before-v1-')),
    ).toBe(true);
    // Opening it again changes nothing.
    const again = openDb(home());
    expect(counts(again)).toEqual(was);
    again.close();
  });

  it('serves the same people and data afterwards, to a 0.13 client too', async () => {
    server = await startServer({ dir: home(), port: 0 });
    base = `http://127.0.0.1:${server.port}`;
    const alice = await computer('alice@example.com');
    const bob = await computer('bob@example.com');
    const carol = await computer('carol@example.com');
    // A 0.13 client sends API 1 and reads `team` and `projects`.
    const old = await fetch(`${base}/v1/me`, {
      headers: { authorization: `Bearer ${bob}`, 'x-mypi-api': '1' },
    });
    const me = (await old.json()) as { team: string; projects: { name: string; role: string }[] };
    expect(me.team).toBe('Acme');
    expect(me.projects.map((p) => [p.name, p.role])).toEqual([['api', 'member']]);
    // Access is as before: Carol does not see Alice's project.
    const hers = await api<{ projects: { name: string }[] }>(base, carol, 'GET', 'me');
    expect(hers.body.projects.map((p) => p.name)).toEqual(['site']);
    const pulled = (await api<PullResponse>(base, bob, 'GET', 'pull?since=')).body;
    const texts = pulled.records
      .filter((r) => r.kind === 'note' && !r.deleted)
      .map((r) => r.data.text);
    expect(texts.sort()).toEqual([
      'Batch size 64 is fastest',
      'Run pnpm test before pushing',
      'The API listens on port 8080',
    ]);
    expect(JSON.stringify(pulled)).not.toContain('deleted later');
    expect(pulled.records.find((r) => r.kind === 'run')!.data.report).toContain('Parallel workers');
    // Sync still works: Bob OKs the held research note, and Alice still cannot.
    const project = pulled.records[0]!.project;
    const push = (token: string, patch: Record<string, unknown>) =>
      api<{ results: PushResult[] }>(base, token, 'POST', 'push', {
        ops: [
          {
            opId: `after-${randomBytes(8).toString('hex')}`,
            kind: 'note',
            uid: 'n_held',
            project,
            patch,
          },
        ],
      }).then((r) => r.body.results[0]!);
    expect((await push(alice, { held: false })).error).toContain('teammate has to OK');
    expect((await push(bob, { held: false })).record?.data.held).toBe(false);
    // An invite made before the upgrade still lets someone in, and they join the organisation.
    const db = openDb(home());
    const link = `${base}/i/${createInvite(db, { by: null }).token}`;
    db.close();
    const dan = await joinWithAccount(link, { name: 'Dan', email: 'dan@example.com' });
    const dans = await api<{ teams: { name: string; role: string }[] }>(
      base,
      dan.token,
      'GET',
      'me',
    );
    expect(dans.body.teams).toMatchObject([{ name: 'Acme', role: 'member' }]);
    const created = await api<{ id: string }>(base, dan.token, 'POST', 'projects', {
      name: 'docs',
      remote: 'github.com/acme/docs',
    });
    expect(created.status).toBe(200);
  });
});
