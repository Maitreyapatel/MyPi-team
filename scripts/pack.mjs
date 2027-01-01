#!/usr/bin/env node
// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Pack a release: the built server, the command, the docs and the license texts. It runs on any system
// with Node 24.
//   node scripts/build.mjs && node scripts/pack.mjs    → .local/releases/mypi-team-X.Y.Z.tar.gz (+ .sha256)
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { root } from './exported.mjs';

const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const platform = join(root, '.local', 'platform');
if (!existsSync(join(platform, 'release.json'))) throw new Error('Build first: node scripts/build.mjs');
const built = JSON.parse(readFileSync(join(platform, 'release.json'), 'utf8'));
if (built.version !== version || built.changed)
  throw new Error('A release is packed only from its own code. Build it again.');
const name = `mypi-team-${version}`;
const stage = mkdtempSync(join(tmpdir(), 'mypi-team-pack-'));
try {
  const top = join(stage, name);
  mkdirSync(top);
  for (const item of [
    ...['bin', 'docs', 'README.md', 'AGENTS.md', 'CHANGELOG.md', 'CONTRIBUTING.md', 'SECURITY.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md'],
    // The guides link to these.
    ...['compose.yaml', 'compose.own-proxy.yaml', '.env.example'],
  ])
    cpSync(join(root, item), join(top, item), { recursive: true });
  // Links as they are: else Node writes the place they were built in, and the archive starts nowhere else.
  cpSync(platform, join(top, 'platform'), { recursive: true, verbatimSymlinks: true });
  mkdirSync(join(root, '.local', 'releases'), { recursive: true });
  const archive = join(root, '.local', 'releases', `${name}.tar.gz`);
  execFileSync('tar', ['--owner=0', '--group=0', '--numeric-owner', '-czf', archive, '-C', stage, name]);
  const sum = createHash('sha256').update(readFileSync(archive)).digest('hex');
  writeFileSync(`${archive}.sha256`, `${sum}  ${basename(archive)}\n`);
  process.stdout.write(`Packed ${archive}. Try it: node scripts/try-archive.mjs\n`);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
