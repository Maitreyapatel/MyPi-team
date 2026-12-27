// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Build and check a platform release archive (the server, its command line and the dashboard).
//   node scripts/release.mjs pack [--allow-dirty]
//   node scripts/release.mjs verify --archive FILE
// The archive is plain JavaScript: one file for every system that runs Node 24.
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { basename, join, resolve } from 'node:path';

const root = resolve(new URL('..', import.meta.url).pathname);
const [command = 'pack', ...args] = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const value = (name) => args[args.indexOf(`--${name}`) + 1];
const sh = (cmd, cmdArgs, options = {}) =>
  execFileSync(cmd, cmdArgs, { cwd: root, stdio: 'inherit', ...options });
const out = (cmd, cmdArgs, options = {}) =>
  execFileSync(cmd, cmdArgs, { cwd: root, encoding: 'utf8', ...options }).trim();
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

const LICENSES = ['LICENSE', 'THIRD_PARTY_NOTICES.md'];

async function pack() {
  const dirty = out('git', ['status', '--porcelain']);
  if (dirty && !flag('allow-dirty'))
    throw new Error('Commit your changes first (or pass --allow-dirty for a local test build).');
  const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
  // The server reports the platform's version in /health, and `deploy` waits for that number.
  for (const pkg of ['apps/cloud', 'apps/dashboard', 'packages/platform']) {
    const own = JSON.parse(readFileSync(join(root, pkg, 'package.json'), 'utf8')).version;
    if (own !== version)
      throw new Error(
        `${pkg}/package.json says ${own}, the release is ${version}. Make them agree.`,
      );
  }
  const commit = out('git', ['rev-parse', 'HEAD']);
  const tagged =
    !dirty && out('git', ['tag', '--points-at', 'HEAD']).split('\n').includes(`v${version}`);
  // A release names the client tag it was built against; a test build may point at a working tree.
  if (tagged) sh('node', ['scripts/vendor-sync.mjs', '--check', '--strict']);
  const name = tagged
    ? `mypi-cloud-${version}`
    : `mypi-cloud-${version}-${commit.slice(0, 12)}${dirty ? '-dirty' : ''}`;
  sh('pnpm', ['build']);
  // The license for this version, and the texts of what others made: both go into the archive.
  sh('node', ['scripts/licenses.mjs', '--check']);
  const dashboard = join(root, 'apps', 'dashboard', 'dist');
  if (!existsSync(join(dashboard, 'index.html')))
    throw new Error('The dashboard is not built (apps/dashboard/dist/index.html is missing).');
  const stage = mkdtempSync(join(tmpdir(), 'mypi-cloud-pack-'));
  try {
    const top = join(stage, name);
    sh('pnpm', ['--filter', 'mypi-cloud-server', 'deploy', '--prod', '--legacy', join(top, 'app')]);
    // Its own notes name the folders of this machine, and nothing reads them.
    rmSync(join(top, 'app', 'node_modules', '.modules.yaml'), { force: true });
    cpSync(dashboard, join(top, 'app', 'dashboard'), { recursive: true });
    for (const file of LICENSES) cpSync(join(root, file), join(top, file));
    mkdirSync(join(top, 'bin'), { recursive: true });
    writeFileSync(
      join(top, 'bin', 'mypi-cloud'),
      '#!/bin/sh\nexec "${MYPI_NODE:-node}" "$(dirname "$0")/../app/dist/bin.js" "$@"\n',
    );
    chmodSync(join(top, 'bin', 'mypi-cloud'), 0o755);
    const lock = JSON.parse(readFileSync(join(root, 'vendor', 'lock.json'), 'utf8'));
    // `rollback` uses these to choose a copy of the data the older release can open.
    const db = await import(
      pathToFileURL(join(root, 'packages', 'platform', 'dist', 'db.js')).href
    );
    writeFileSync(
      join(top, 'release.json'),
      `${JSON.stringify({ name: 'mypi-cloud', version, commit, dirty: Boolean(dirty), client: lock.source, node: process.versions.node, schema: db.SCHEMA_VERSION, compat: db.SCHEMA_COMPAT, features: ['socket-activation', 'deploy'], built: new Date().toISOString() }, null, 2)}\n`,
    );
    mkdirSync(join(root, '.local', 'releases'), { recursive: true });
    const archive = join(root, '.local', 'releases', `${name}.tar.gz`);
    sh('tar', ['-czf', archive, '-C', stage, name]);
    writeFileSync(`${archive}.sha256`, `${sha256(archive)}  ${basename(archive)}\n`);
    console.log(`Packed ${archive}`);
    return archive;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
const freePort = () =>
  new Promise((done, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });
/** Unpack the archive somewhere with a space in its path, start it in both modes, and ask it things. */
async function verify(archive) {
  const expected = readFileSync(`${archive}.sha256`, 'utf8').split(/\s+/)[0];
  if (sha256(archive) !== expected) throw new Error('The archive does not match its checksum.');
  const stage = mkdtempSync(join(tmpdir(), 'mypi cloud verify-'));
  try {
    sh('tar', ['-xzf', archive, '-C', stage, '--strip-components=1']);
    for (const file of [
      'bin/mypi-cloud',
      'app/dist/bin.js',
      'app/dashboard/index.html',
      'app/dashboard/docs.html',
      'app/dashboard/computer.html',
      'app/dashboard/pair.html',
      // Each page loads it before its stylesheet (light or dark as chosen); from the client's public folder.
      'app/dashboard/assets/theme.v1.js',
      'app/node_modules/@mypi/platform/dist/index.js',
      'release.json',
      ...LICENSES,
    ])
      if (!existsSync(join(stage, file))) throw new Error(`The archive is missing ${file}.`);
    const bin = join(stage, 'bin', 'mypi-cloud');
    const run = (...a) => out(bin, a, { cwd: stage });
    if (!run('help').includes('mypi-cloud start')) throw new Error('help is wrong.');
    for (const mode of ['cloud', 'team']) {
      const dir = join(stage, `data ${mode}`);
      const port = await freePort();
      const base = `http://127.0.0.1:${port}`;
      const child = spawn(
        bin,
        ['start', '--mode', mode, '--dir', dir, '--port', String(port), '--url', base],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );
      let log = '';
      child.stdout.on('data', (d) => (log += String(d)));
      child.stderr.on('data', (d) => (log += String(d)));
      try {
        for (let i = 0; i < 100 && !log.includes('is running at'); i++)
          await new Promise((r) => setTimeout(r, 100));
        const info = await fetch(`${base}/v1/info`).then((r) => r.json());
        if (info.mode !== mode)
          throw new Error(`Started in ${info.mode} mode, not ${mode}: ${log}`);
        if (!(await fetch(`${base}/health`)).ok) throw new Error('The health check failed.');
        const signin = await fetch(`${base}/signin`).then((r) => r.text());
        if (!signin.includes('Sign in')) throw new Error('The sign-in page is wrong.');
        // The dashboard is behind sign-in; its files are served.
        const app = await fetch(`${base}/app`, { redirect: 'manual' });
        if (app.status !== 303) throw new Error('The dashboard should ask for sign-in first.');
        if (mode === 'cloud' && !/^MYPI-[A-Z]{4}-[A-Z]{4}$/.test(run('codes', 'new', '--dir', dir)))
          throw new Error('Could not make a beta code.');
        if (mode === 'team' && !log.includes('/i/mpi_'))
          throw new Error('The first start did not print an invite link.');
      } finally {
        child.kill('SIGTERM');
        await new Promise((r) => child.once('exit', r));
      }
    }
    console.log(
      `Verified ${basename(archive)}: it starts in cloud and team mode from a path with spaces.`,
    );
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (command === 'pack') await pack();
else if (command === 'verify') await verify(resolve(value('archive')));
else
  throw new Error('Usage: node scripts/release.mjs pack|verify [--archive FILE] [--allow-dirty]');
