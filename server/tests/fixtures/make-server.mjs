#!/usr/bin/env node
// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Makes tests/fixtures/server-X.Y.Z.sqlite: a database written by a released server, for the tests
// of data made by earlier releases. It needs that release unpacked in a scratch folder:
//   mkdir /tmp/mypi-fixture && tar -xzf .local/releases/mypi-cloud-X.Y.Z.tar.gz -C /tmp/mypi-fixture
//   node tests/fixtures/make-server.mjs /tmp/mypi-fixture/mypi-cloud-X.Y.Z
// Everyone in it is made up. Ann and Bob are in the team Acme with one project, `api`, which holds
// a note, a deleted note, a comment and a research result: the four records the tests count.
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const release = resolve(process.argv[2] ?? '');
if (!process.argv[2] || !existsSync(join(release, 'release.json'))) {
  console.error('Give the folder of an unpacked release: node make-server.mjs mypi-cloud-X.Y.Z');
  process.exit(1);
}
const { version, schema } = JSON.parse(readFileSync(join(release, 'release.json'), 'utf8'));
const store = join(release, 'app', 'node_modules', '.pnpm');
const packed = readdirSync(store).find((name) => name.startsWith('@mypi+platform@'));
if (!packed) {
  console.error(`No platform found in ${store}.`);
  process.exit(1);
}
const { createTeam, createUser, issueToken, joinTeam, provision, startServer } = await import(
  pathToFileURL(join(store, packed, 'node_modules', '@mypi', 'platform', 'dist', 'index.js')).href
);

const scratch = mkdtempSync(join(tmpdir(), 'mypi-server-fixture-'));
const dir = join(scratch, 'data');
const port = await new Promise((done) => {
  const probe = createServer();
  probe.listen(0, '127.0.0.1', () => {
    const found = probe.address().port;
    probe.close(() => done(found));
  });
});
const base = `http://127.0.0.1:${port}`;
// The address is a made-up one, as in the fixtures before this: nothing in the file names a host.
const server = await startServer({ dir, port, mode: 'cloud', url: 'http://127.0.0.1:1' });
const { db } = server.ctx;

async function person(name, label) {
  const user = await createUser(db, {
    email: `${name.toLowerCase()}@example.com`,
    name,
    password: 'fixture-password-1234',
  });
  provision(server.ctx, user);
  return { id: String(user.id), token: issueToken(db, String(user.id), 'device', label).token };
}
async function v1(who, path, body) {
  const res = await fetch(`${base}/v1/${path}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${who.token}`,
      'content-type': 'application/json',
      'x-mypi-api': '3',
    },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${path}: ${res.status} ${JSON.stringify(json)}`);
  return json;
}
let n = 0;
async function push(who, project, op) {
  const { results } = await v1(who, 'push', { ops: [{ opId: `fixture-${++n}`, project, ...op }] });
  if (!results[0].ok) throw new Error(`push refused: ${results[0].error}`);
}

const ann = await person('Ann', 'a laptop');
const bob = await person('Bob', 'a desktop');
const team = createTeam(db, ann.id, 'Acme');
joinTeam(db, String(team.id), bob.id);
const api = await v1(ann, 'projects', {
  name: 'api',
  remote: 'github.com/acme/api',
  team: team.id,
});
const note = (uid, text) => ({
  kind: 'note',
  uid,
  patch: { text, type: 'fact', status: 'active', source: 'session', learned: 1 },
});
await push(ann, api.id, note('n1', 'Run pnpm test before pushing'));
await push(ann, api.id, note('n2', 'Deploys happen on Fridays'));
await push(ann, api.id, { kind: 'note', uid: 'n2', deleted: true });
await push(bob, api.id, {
  kind: 'comment',
  uid: 'c1',
  patch: { on: 'note:n1', text: 'Still true?' },
});
await push(ann, api.id, {
  kind: 'run',
  uid: `${ann.id}:r1`,
  patch: {
    name: 'speed',
    goal: 'faster tests',
    state: 'done',
    report: '# Speed\nParallel workers won.',
  },
});
await server.close();

// One file, with nothing left beside it: a fixture is copied, never opened in place.
const file = join(dir, 'server.sqlite');
const check = new DatabaseSync(file);
check.exec('PRAGMA wal_checkpoint(TRUNCATE)');
const made = check.prepare('PRAGMA user_version').get().user_version;
const records = check.prepare('SELECT COUNT(*) AS n FROM records').get().n;
const devices = check.prepare('SELECT COUNT(*) AS n FROM records WHERE device IS NOT NULL').get().n;
check.close();
for (const extra of ['-wal', '-shm'])
  if (existsSync(file + extra)) throw new Error(`${file}${extra} is still there.`);
if (made !== schema) throw new Error(`The file is at schema ${made}; the release says ${schema}.`);
const out = join(here, `server-${version}.sqlite`);
copyFileSync(file, out);
rmSync(scratch, { recursive: true, force: true });
console.log(`${out}: schema ${made}, ${records} records, ${devices} with a computer.`);
