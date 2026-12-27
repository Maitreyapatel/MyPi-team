#!/usr/bin/env node
// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Small checks before a build: server/ is the release's, every file names the same version, and links in the
// docs lead somewhere.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { changedFiles, root } from './exported.mjs';

const problems = [];
const read = (path) => readFileSync(join(root, path), 'utf8');
const changed = changedFiles();
if (changed.length)
  problems.push(`server/ is not what the release brought: ${changed.slice(0, 5).join(', ')}`);

const { version } = JSON.parse(read('package.json'));
const says = {
  'server/package.json': JSON.parse(read('server/package.json')).version,
  'server/lock.json': JSON.parse(read('server/lock.json')).release.replace(/^v/, ''),
  LICENSE: /^Licensed Work: +MyPi Team Server (\S+)$/m.exec(read('LICENSE'))?.[1],
  'CHANGELOG.md': /^## (\S+)/m.exec(read('CHANGELOG.md'))?.[1],
  '.env.example': /^MYPI_TEAM_VERSION=(\S+)$/m.exec(read('.env.example'))?.[1],
  'README.md': /\bmypi-team-(\d+\.\d+\.\d+)\.tar\.gz/.exec(read('README.md'))?.[1],
};
for (const [file, said] of Object.entries(says))
  if (said !== version && !(file === 'server/lock.json' && process.argv.includes('--trial')))
    problems.push(`${file} says ${said}, the release is ${version}.`);
for (const file of ['LICENSE', 'THIRD_PARTY_NOTICES.md'])
  if (read(file) !== read(`server/${file}`)) problems.push(`${file} is not the one in server/.`);

const docs = [
  ...readdirSync(root).filter((name) => name.endsWith('.md') && name !== 'THIRD_PARTY_NOTICES.md'),
  ...readdirSync(join(root, 'docs')).map((name) => `docs/${name}`),
];
for (const doc of docs)
  for (const [, target] of read(doc).matchAll(/\]\((?!https?:|#|mailto:)([^)#\s]+)(?:#[^)]*)?\)/g))
    if (!existsSync(join(root, dirname(doc), target)))
      problems.push(`${doc}: the link to ${target} goes nowhere.`);
try {
  execFileSync('sh', ['-n', join(root, 'bin', 'mypi-team')]);
} catch {
  problems.push('bin/mypi-team is not valid shell.');
}
if (problems.length) {
  process.stderr.write(`${problems.join('\n')}\n`);
  process.exit(1);
}
process.stdout.write('The code, the versions, the docs and the command are fine.\n');
