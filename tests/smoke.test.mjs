// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// The built server as a stranger meets it: it starts, answers as a team server, opens the data of older
// versions, takes a team exported from MyPi Cloud, calls nobody, and a real MyPi app joins it. Run with
// `npm test`, after `npm run build`.
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const bin = join(root, 'bin', 'mypi-team');
const client = resolve(root, process.env.MYPI_CLIENT_DIR ?? '../MyPi');
const mypiDev = join(client, 'bin', 'mypi-dev');
const scratch = mkdtempSync(join(tmpdir(), 'mypi-team-smoke-'));
const running = [];
after(async () => {
  for (const child of running) {
    child.kill('SIGTERM');
    await new Promise((done) => child.once('exit', done));
  }
  rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});
const freePort = () =>
  new Promise((done, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });
/** Start the server on a free port; resolves with its address and what it printed. */
async function start(dir, extra = [], name = 'Acme', env = {}) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(
    bin,
    [
      'start',
      ...['--dir', dir, '--port', String(port), '--url', base],
      ...(name ? ['--name', name] : []),
      ...extra,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } },
  );
  running.push(child);
  const server = { base, dir, log: '', child };
  child.stdout.on('data', (d) => (server.log += String(d)));
  child.stderr.on('data', (d) => (server.log += String(d)));
  for (let i = 0; i < 150 && !server.log.includes('is running at'); i++)
    await new Promise((r) => setTimeout(r, 100));
  assert.match(server.log, /is running at/, server.log);
  // The first-run lines (the owner's invite) follow the "running" line.
  await new Promise((r) => setTimeout(r, 300));
  return server;
}
const admin = (...args) => execFileSync(bin, args, { encoding: 'utf8' });
const mypi = (env, cwd, ...args) =>
  new Promise((done, reject) =>
    execFile(mypiDev, args, { env, cwd, timeout: 90_000 }, (error, stdout, stderr) =>
      error ? reject(new Error(`mypi ${args.join(' ')}: ${stderr || error.message}`)) : done(stdout),
    ),
  );

test('it starts as a team server, with the dashboard, and no sign-up page', async () => {
  const server = await start(join(scratch, 'fresh'));
  const info = await fetch(`${server.base}/v1/info`).then((r) => r.json());
  assert.equal(info.mode, 'team');
  assert.equal(info.personal, false);
  assert.equal(info.oldestApi, 1, 'MyPi 0.13 clients are still answered');
  assert.match(server.log, /Acme is running at .* in team mode/);
  assert.match(server.log, /\/i\/mpi_[\w-]+/, 'the first start prints the owner’s invite link');
  assert.equal((await fetch(`${server.base}/health`)).status, 200);
  // Routes that exist only in MyPi Cloud are not here.
  assert.equal((await fetch(`${server.base}/signup`)).status, 404);
  assert.equal((await fetch(`${server.base}/auth/github`)).status, 404);
  // The dashboard ships with the edition, behind sign-in.
  const app = await fetch(`${server.base}/app`, { redirect: 'manual' });
  assert.equal(app.status, 303);
  assert.match(app.headers.get('location'), /^\/signin/);
  assert.match(admin('help'), /mypi-team start/);
  // The guides are public, so a new colleague can read them before an account exists.
  const docs = await fetch(`${server.base}/docs/welcome`);
  assert.equal(docs.status, 200);
  // 0.20: projects without a git remote and team handbooks; no private workspaces, so no `me:`.
  // 0.22: each computer's topic names for its notes, shown only to their owner.
  // 0.26: hand-offs between teammates. Merging two projects is for MyPi Cloud only.
  // 0.33: a run's evidence. 0.34: counts of use, where a note applies, and evidence with team rules.
  // 0.35: threads between two people. Their page and rules (`agent-page`) stay on their computers.
  // 0.36: a team's board, and names of files for the heads-up, which a server of one's own takes from the start.
  // Cards on pull requests and rules from reviews (`evidence-post`, `review-rules`) need the
  // company's GitHub App.
  assert.deepEqual(info.features, ['docs', 'keys', 'handbook', 'topics', 'run-agent', 'handoff', 'run-kind', 'run-tried', 'run-evidence', 'note-use', 'note-paths', 'evidence-2', 'threads', 'left-behind', 'goals', 'files', 'results']);
});

test('it calls nobody: no address outside this machine, from the start to a signed-in owner', async () => {
  // Every connection the program opens is written down before it is made.
  const calls = join(scratch, 'calls.txt');
  const spy = join(scratch, 'spy.mjs');
  writeFileSync(calls, '');
  writeFileSync(
    spy,
    `import net from 'node:net'; import dns from 'node:dns'; import { appendFileSync } from 'node:fs';
const note = (what) => appendFileSync(${JSON.stringify(calls)}, what + '\\n');
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const to = args.flat().find((a) => a && typeof a === 'object' && ('host' in a || 'port' in a)) ?? {};
  note('connect ' + (to.host ?? 'localhost') + ':' + (to.port ?? ''));
  return connect.apply(this, args);
};
for (const name of ['lookup', 'resolve', 'resolve4', 'resolve6']) {
  const real = dns[name]; dns[name] = (host, ...rest) => (note('dns ' + host), real(host, ...rest));
}
`,
  );
  const server = await start(join(scratch, 'quiet'), ['--name', 'Acme'], null, {
    NODE_OPTIONS: `--import=${pathToFileURL(spy).href}`,
  });
  const link = /https?:\/\/\S+\/i\/mpi_[\w-]+/.exec(server.log)[0];
  const made = await fetch(link, {
    method: 'POST',
    redirect: 'manual',
    headers: { origin: server.base, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ action: 'create', name: 'Ann', email: 'ann@example.com', password: 'correct horse battery' }),
  });
  assert.ok(made.status < 400, `the owner's account: ${made.status}`);
  const cookie = made.headers.getSetCookie().map((c) => c.split(';')[0]).find((c) => c.startsWith('mypi_s='));
  for (const path of ['/app', '/app/api/me', '/app/api/today', '/app/api/admin/overview', '/docs/welcome'])
    await fetch(server.base + path, { headers: { cookie }, redirect: 'manual' });
  // The daily copy starts a second after the server.
  await new Promise((r) => setTimeout(r, 2_500));
  // Its own address, looked up to listen on it, is no call.
  const noted = () => readFileSync(calls, 'utf8').split('\n').filter((line) => line && line !== 'dns 127.0.0.1');
  assert.deepEqual(noted(), []);
  // The same spy sees a call when there is one (an address nobody has, RFC 5737).
  execFileSync(process.execPath, [
    `--import=${pathToFileURL(spy).href}`,
    '-e',
    "fetch('http://192.0.2.1:8080', { signal: AbortSignal.timeout(300) }).catch(() => {})",
  ]);
  assert.deepEqual(noted(), ['connect 192.0.2.1:8080']);
});

test('a MyPi 0.13 team server folder upgrades in place and keeps its people and notes', async () => {
  const dir = join(scratch, 'from-0.13');
  mkdirSync(dir, { recursive: true });
  copyFileSync(join(root, 'tests', 'fixtures', 'server-0.13.sqlite'), join(dir, 'server.sqlite'));
  const server = await start(dir);
  const users = admin('users', '--dir', dir);
  for (const name of ['Alice', 'Bob', 'Carol']) assert.match(users, new RegExp(name));
  assert.ok(
    readdirSync(join(dir, 'backups')).some((f) => f.startsWith('server-before-v1-')),
    'a copy from before the upgrade is kept',
  );
  const db = new DatabaseSync(join(dir, 'server.sqlite'), { readOnly: true });
  const notes = db.prepare("SELECT COUNT(*) AS n FROM records WHERE kind = 'note'").get();
  const version = db.prepare('PRAGMA user_version').get();
  db.close();
  assert.equal(Number(notes.n), 5);
  // Every schema step ran (0.13 had 1; 0.16 has 3).
  assert.ok(Number(version.user_version) >= 3);
  // Nobody new was asked to become the owner: the old admin already is.
  assert.doesNotMatch(server.log, /Create the first account/);
  // The copy is listed, and it cannot be put back while the server runs.
  const copy = admin('backups', '--dir', dir).match(/server-before-v1-\S+\.sqlite/)?.[0];
  assert.ok(copy, 'backups lists the copy from before the upgrade');
  assert.throws(
    () => execFileSync(bin, ['restore', copy, '--dir', dir], { encoding: 'utf8', stdio: 'pipe' }),
    (error) => /A server is using this data folder/.test(String(error.stderr)),
  );
});

test('help and admin commands never create or upgrade a data folder', () => {
  // The default folder is under HOME. Nothing appears there for `help`.
  const home = join(scratch, 'empty-home');
  mkdirSync(home, { recursive: true });
  const env = { PATH: process.env.PATH ?? '', HOME: home };
  assert.match(execFileSync(bin, ['help'], { encoding: 'utf8', env }), /mypi-team start/);
  assert.deepEqual(readdirSync(home), []);
  assert.throws(() => execFileSync(bin, ['users'], { env, stdio: 'pipe' }), /no server data/);
  assert.deepEqual(readdirSync(home), []);
  // A MyPi 0.13 folder is left exactly as it is until the server is started on it.
  const old = join(scratch, 'old-untouched');
  mkdirSync(old, { recursive: true });
  const file = join(old, 'server.sqlite');
  copyFileSync(join(root, 'tests', 'fixtures', 'server-0.13.sqlite'), file);
  const sha = () => createHash('sha256').update(readFileSync(file)).digest('hex');
  const before = sha();
  assert.throws(
    () => execFileSync(bin, ['users', '--dir', old], { env, stdio: 'pipe' }),
    /from an older version/,
  );
  assert.equal(sha(), before);
  assert.deepEqual(readdirSync(old), ['server.sqlite']);
});

test('a team exported from MyPi Cloud opens: a link sets a password, people see their projects', async () => {
  const dir = join(scratch, 'from-cloud');
  mkdirSync(dir, { recursive: true });
  copyFileSync(join(root, 'tests', 'fixtures', 'export-from-cloud.sqlite'), join(dir, 'server.sqlite'));
  const server = await start(dir, [], null);
  const info = await fetch(`${server.base}/v1/info`).then((r) => r.json());
  assert.equal(info.name, 'Acme Robotics');
  assert.equal(info.mode, 'team');
  assert.doesNotMatch(server.log, /Create the first account/);
  const users = admin('users', '--dir', dir);
  assert.match(users, /Ann\s+ann@example\.com\s+owner/);
  for (const name of ['Bob', 'Gus']) assert.match(users, new RegExp(name));
  assert.doesNotMatch(users, /Eve/);
  const form = (url, fields, cookie = '') =>
    fetch(url, {
      method: 'POST',
      redirect: 'manual',
      headers: { origin: server.base, cookie, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields),
    });
  /** Set a password with an operator's link, sign in, and list the projects the person sees. */
  const projectsOf = async (email) => {
    const before = await form(`${server.base}/signin`, { email, password: 'correct horse battery' });
    assert.equal(before.status, 401, 'passwords do not move with the export');
    const link = /https?:\/\/\S+\/i\/mpi_[\w-]+/.exec(admin('users', 'reset', email, '--dir', dir))[0];
    assert.equal((await form(link, { password: 'a brand new password' })).status, 200);
    const signedIn = await form(`${server.base}/signin`, { email, password: 'a brand new password' });
    const cookie = signedIn.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .find((c) => c.startsWith('mypi_s='));
    const me = await fetch(`${server.base}/app/api/me`, { headers: { cookie } }).then((r) => r.json());
    assert.equal(me.teams[0].open, false, 'the organisation is invite-only');
    const detail = await fetch(`${server.base}/app/api/teams/org`, { headers: { cookie } }).then((r) =>
      r.json(),
    );
    return detail.projects.map((p) => p.name).sort();
  };
  assert.deepEqual(await projectsOf('ann@example.com'), ['arm', 'robot']);
  assert.deepEqual(await projectsOf('bob@example.com'), ['arm', 'robot']);
  assert.deepEqual(await projectsOf('gus@example.com'), ['arm'], 'a guest keeps one project');
});

test('two people with the real MyPi app: one shares a repository, and the other has it', {
  skip: existsSync(mypiDev) ? false : `no MyPi checkout at ${client} (set MYPI_CLIENT_DIR)`,
  timeout: 240_000,
}, async () => {
  const dir = join(scratch, 'joined');
  const server = await start(dir);
  const link = /https?:\/\/\S+\/i\/mpi_[\w-]+/.exec(server.log)[0];
  const person = (name) => {
    const home = join(scratch, name.toLowerCase());
    return {
      PATH: process.env.PATH ?? '',
      HOME: join(home, 'home'),
      MYPI_CONFIG_DIR: join(home, 'config'),
      MYPI_DATA_DIR: join(home, 'data'),
      XDG_RUNTIME_DIR: join(home, 'run'),
      PI_OFFLINE: '1',
      MYPI_TEAM_KEYRING: 'off',
      BROWSER: join(client, 'tests', 'helpers', 'fake-browser.mjs'),
      FAKE_NAME: name,
      FAKE_EMAIL: `${name.toLowerCase()}@example.com`,
    };
  };
  const env = person('Alice');
  const second = person('Bob');
  const repo = join(scratch, 'api');
  mkdirSync(repo, { recursive: true });
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
      cwd: repo,
    });
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'start');
  git('remote', 'add', 'origin', 'git@github.com:acme/api.git');
  try {
    const joined = await mypi(env, repo, 'team', 'join', link);
    assert.match(joined, /Signed in to Acme as Alice/);
    await mypi(env, repo, 'settings', 'team-publish-delay', '0');
    await mypi(env, repo, 'remember', '--project', 'Run pnpm test:unit before pushing');
    await mypi(env, repo, 'remember', '--global', 'Prefers short answers');
    assert.match(await mypi(env, repo, 'team', 'share', '--yes'), /with Acme\./);
    // On a team server nothing syncs by itself: there is no private workspace to put it in.
    assert.match(await mypi(env, repo, 'team', 'status'), /api\s+owner/);
    // Whoever joins after that has the project, without a link for it.
    const invited = /https?:\/\/\S+\/i\/mpi_[\w-]+/.exec(admin('invite', '--dir', dir))[0];
    await mypi(second, repo, 'team', 'join', invited);
    assert.match(await mypi(second, repo, 'team', 'status'), /api\s+member/);
  } finally {
    for (const who of [env, second]) await mypi(who, repo, 'daemon', 'stop').catch(() => {});
  }
  assert.match(admin('users', '--dir', dir), /Alice\s+alice@example\.com/);
  const db = new DatabaseSync(join(dir, 'server.sqlite'), { readOnly: true });
  const stored = JSON.stringify(db.prepare('SELECT data FROM records').all());
  db.close();
  assert.match(stored, /pnpm test:unit/);
  assert.doesNotMatch(stored, /short answers/, 'notes about a person never reach the server');
});
