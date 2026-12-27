#!/usr/bin/env node
// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Try the packed archive as someone else gets it: every link in it stays inside it, it names no folder of the machine
// that packed it, and it starts in an empty container that has Node, no network, and nothing of this machine.
//   node scripts/try-archive.mjs [--links-only]      (after scripts/pack.mjs; the container needs Docker)
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { root } from './exported.mjs';

const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const name = `mypi-team-${version}`;
const archive = join(root, '.local', 'releases', `${name}.tar.gz`);
if (!existsSync(archive)) throw new Error('Pack first: node scripts/pack.mjs');

const list = execFileSync('tar', ['-tvzf', archive], { encoding: 'utf8', maxBuffer: 1 << 28 }).split('\n');
const nameOf = (line) => line.replace(/^(\S+\s+){5}/, '').replace(/ -> .*$/, '').replace(/\/$/, '');
const files = new Set(list.map(nameOf));
const links = list.filter((line) => line.startsWith('l'));
const bad = links.filter((line) => {
  const [from, to] = line.replace(/^(\S+\s+){5}/, '').split(' -> ');
  const target = posix.normalize(posix.join(posix.dirname(from), to));
  return to.startsWith('/') || !target.startsWith(`${name}/`) || !files.has(target);
});
if (bad.length) throw new Error(`These links lead out of the archive, or nowhere:\n${bad.join('\n')}`);
// The same for the links in its pages: whoever reads them there has no other files.
const lost = [...files]
  .filter((file) => /^[^/]+\/([A-Z]+|docs\/[\w-]+)\.md$/.test(file))
  .flatMap((file) => {
    const text = execFileSync('tar', ['-xzOf', archive, file], { encoding: 'utf8' });
    return [...text.matchAll(/\]\((?!https?:|#|mailto:)([^)#\s]+)/g)]
      .map((m) => posix.normalize(posix.join(posix.dirname(file), m[1])).replace(/\/$/, ''))
      .filter((target) => !files.has(target))
      .map((target) => `${file} → ${target}`);
  });
if (lost.length) throw new Error(`These pages link to files that are not in the archive:\n${lost.join('\n')}`);
// Nothing in it names a folder that this machine has: it would say who packed it, and leads nowhere for anyone else.
const named = (what) =>
  execFileSync('tar', ['-xzOf', archive, ...what], { encoding: 'latin1', maxBuffer: 1 << 28 })
    .match(/\/(?:home|media|mnt|Users|Volumes)\/[\w.-]+/g)
    ?.some((path) => existsSync(path));
if (named([]))
  throw new Error(
    `These files name a folder of this machine:\n${list.filter((line) => line.startsWith('-') && named([nameOf(line)])).map(nameOf).join('\n')}`,
  );
process.stdout.write(`All ${links.length} links stay in the archive, and so do those in its pages. It names no folder of this machine.\n`);
if (process.argv.includes('--links-only')) process.exit(0);

// The archive goes in through the standard input, so the container sees no folder of this machine.
const node = readFileSync(join(root, 'server', '.node-version'), 'utf8').trim();
const inside = `
set -eu
cd /tmp && tar -xzf -
${name}/bin/mypi-team start --dir /tmp/data --url http://127.0.0.1:8420 --name Acme > /tmp/log 2>&1 &
node -e '
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  (async () => {
    for (let i = 0; i < 100; i++) {
      const res = await fetch("http://127.0.0.1:8420/health").catch(() => null);
      if (res && res.ok) return console.log((await res.json()).version);
      await wait(200);
    }
    process.exit(1);
  })();
' || { cat /tmp/log >&2; exit 1; }
${name}/bin/mypi-team invite --dir /tmp/data > /tmp/invite && grep -q "/i/mpi_" /tmp/invite`;
const ran = spawnSync(
  'docker',
  ['run', '--rm', '-i', '--network', 'none', '--user', 'node', `node:${node}-slim`, 'sh', '-c', inside],
  { input: readFileSync(archive), encoding: 'utf8', timeout: 300_000 },
);
if (ran.error) throw ran.error;
if (ran.status !== 0 || ran.stdout.trim() !== version)
  throw new Error(`It did not start in an empty container.\n${ran.stdout}${ran.stderr}`);
process.stdout.write(`${name} starts in an empty container with Node ${node} and no network.\n`);
