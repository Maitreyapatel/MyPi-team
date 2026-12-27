#!/usr/bin/env node
// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Makes tests/fixtures/export-from-cloud.sqlite: a team exported from a MyPi Cloud server, the way
// an operator hands it over. It needs a built MyPi-cloud checkout:
//   node tests/fixtures/make-export.mjs ../MyPi-cloud
// Everyone in it is made up. Ann owns the team "Acme Robotics"; Bob is a member; Gus is a guest of
// one project. Ann's private workspace and another team exist on the cloud and must not be in it.
import { createHash, randomBytes } from 'node:crypto';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const cloud = resolve(process.argv[2] ?? '../MyPi-cloud');
const { createCode, exportTeam, startServer } = await import(
  pathToFileURL(join(cloud, 'packages/platform/dist/index.js')).href
);
const scratch = mkdtempSync(join(tmpdir(), 'mypi-export-fixture-'));
const port = await new Promise((done) => {
  const probe = createServer();
  probe.listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => done(port));
  });
});
const base = `http://127.0.0.1:${port}`;
const server = await startServer({
  dir: join(scratch, 'cloud'),
  port,
  mode: 'cloud',
  url: base,
  name: 'MyPi Cloud',
});
const form = (url, fields, cookie = '') =>
  fetch(url, {
    method: 'POST',
    redirect: 'manual',
    headers: { origin: base, cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields),
  });
const cookieOf = (res) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .find((c) => c.startsWith('mypi_s='));
/** Sign a computer in for the person with this browser cookie; returns its token. */
async function computer(cookie) {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const approved = await form(
    `${base}/cli`,
    { cb: 'http://127.0.0.1:9/callback', state: 's', challenge, label: 'a laptop', action: 'approve' },
    cookie,
  );
  const code = new URL(approved.headers.get('location')).searchParams.get('code');
  const res = await fetch(`${base}/v1/auth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-mypi-api': '2' },
    body: JSON.stringify({ grant: 'code', code, verifier }),
  });
  return (await res.json()).token;
}
const person = async (name, link) => {
  const fields = { name, email: `${name.toLowerCase()}@example.com`, password: 'correct horse battery' };
  const res = link
    ? await form(link, { ...fields, action: 'create' })
    : await form(`${base}/signup`, { ...fields, code: createCode(server.ctx.db, { uses: 1 }) });
  return computer(cookieOf(res));
};
const api = async (token, path, body = {}) => {
  const res = await fetch(`${base}/v1/${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-mypi-api': '2' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return res.json();
};
let n = 0;
const note = (project, uid, text) => ({
  opId: `fixture-op-${++n}`,
  project,
  kind: 'note',
  uid,
  patch: { text, type: 'fact', status: 'active', source: 'session', learned: 1 },
});

const ann = await person('Ann');
const eve = await person('Eve');
const team = await api(ann, 'teams', { name: 'Acme Robotics' });
const other = await api(eve, 'teams', { name: 'Eve Corp' });
const bob = await person('Bob', (await api(ann, `teams/${team.id}/invites`)).link);
const project = (token, name, where) =>
  api(token, 'projects', { name, remote: `github.com/acme/${name}`, ...(where ? { team: where } : {}) });
const robot = (await project(ann, 'robot', team.id)).id;
const arm = (await project(ann, 'arm', team.id)).id;
const diary = (await project(ann, 'diary')).id;
const roadmap = (await project(eve, 'roadmap', other.id)).id;
await person('Gus', (await api(ann, `projects/${arm}/invites`)).link);
await api(ann, 'push', {
  ops: [
    note(robot, 'n1', 'Calibrate the arm before each run'),
    note(arm, 'n2', 'The gripper needs 12 volts'),
    note(diary, 'n3', 'A private idea that must stay in the cloud'),
  ],
});
await api(bob, 'push', {
  ops: [
    {
      opId: 'fixture-op-comment',
      project: robot,
      kind: 'comment',
      uid: 'c1',
      patch: { on: 'note:n1', text: 'Still true after the firmware update?' },
    },
  ],
});
await api(eve, 'push', { ops: [note(roadmap, 'n4', 'Eve Corp ships in March')] });

const done = exportTeam(server.ctx.db, team.slug, join(scratch, 'out'));
await server.close();
copyFileSync(join(scratch, 'out', 'server.sqlite'), join(here, 'export-from-cloud.sqlite'));
rmSync(scratch, { recursive: true, force: true });
process.stdout.write(
  `Wrote export-from-cloud.sqlite: ${done.people} people, ${done.projects} projects, ${done.records} records.\n`,
);
