// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Is server/ still what the release brought? lock.json names each of its files with a checksum.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const server = join(root, 'server');
/** What building leaves in the folder: never part of the code. */
const MADE = new Set(['node_modules', 'dist', '.local', '.bundled.json']);
function walk(dir, at = '') {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => !MADE.has(entry.name) && !entry.name.endsWith('.tsbuildinfo'))
    .flatMap((entry) =>
      entry.isDirectory()
        ? walk(join(dir, entry.name), `${at}${entry.name}/`)
        : [`${at}${entry.name}`],
    );
}
/** What was changed, added or taken away since the release. Empty: nothing. */
export function changedFiles() {
  const { files } = JSON.parse(readFileSync(join(server, 'lock.json'), 'utf8'));
  const sum = (path) =>
    createHash('sha256').update(readFileSync(join(server, path))).digest('hex');
  return [
    ...Object.entries(files)
      .filter(([path, wanted]) => !existsSync(join(server, path)) || sum(path) !== wanted)
      .map(([path]) => path),
    ...walk(server).filter((path) => path !== 'lock.json' && !(path in files)),
  ];
}
