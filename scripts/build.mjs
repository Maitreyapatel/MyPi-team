#!/usr/bin/env node
// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Build the server from its code in server/ into .local/platform, where bin/mypi-team finds it.
//   node scripts/build.mjs        (Node 24.22 or newer, and pnpm 10)
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { changedFiles, root, server } from './exported.mjs';

const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const changed = changedFiles();
if (changed.length)
  process.stderr.write(
    `Building your own copy: ${changed.length} of the files in server/ differ from release ${version}.\n`,
  );
const pnpm = (...args) =>
  execFileSync('pnpm', args, { cwd: server, stdio: ['ignore', 2, 2], env: { ...process.env, CI: '1' } });
const out = join(root, '.local', 'platform');
pnpm('install', '--frozen-lockfile');
pnpm('build');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
pnpm('--filter', 'mypi-cloud-server', 'deploy', '--prod', '--legacy', join(out, 'app'));
cpSync(join(server, 'apps', 'dashboard', 'dist'), join(out, 'app', 'dashboard'), { recursive: true });
for (const file of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) cpSync(join(server, file), join(out, file));
// pnpm leaves a link to the folder this was built in. Nothing reads it, and elsewhere it leads nowhere.
rmSync(join(out, 'app', 'node_modules', '.pnpm', 'node_modules', 'mypi-cloud-server'), { force: true });
// Its own notes name the folders of this machine, and nothing reads them either.
rmSync(join(out, 'app', 'node_modules', '.modules.yaml'), { force: true });
if (!existsSync(join(out, 'app', 'dist', 'bin.js')) || !existsSync(join(out, 'app', 'dashboard', 'index.html')))
  throw new Error('The build is not whole.');
writeFileSync(
  join(out, 'release.json'),
  `${JSON.stringify({ name: 'mypi-team', version, changed: changed.length > 0, node: process.versions.node }, null, 2)}\n`,
);
process.stdout.write(`Built MyPi Team ${version}. Start it with bin/mypi-team start.\n`);
