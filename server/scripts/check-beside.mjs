// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// What stands beside this code when it is checked: the MyPi app (MYPI_CLIENT_DIR, else ../MyPi) whose tests run
// against this server, and the released apps it is tried with (MYPI_CLIENT_ARCHIVES).
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { codeIn } from '../vendor/mypi-client/scripts/checks.mjs';

const root = resolve(new URL('..', import.meta.url).pathname);
export const client = resolve(root, process.env.MYPI_CLIENT_DIR ?? '../MyPi');
/** Released apps, one folder each: named, or where MyPi Cloud serves its downloads from. */
export const archives =
  process.env.MYPI_CLIENT_ARCHIVES ?? join(homedir(), 'mypi-cloud', 'downloads', 'files');

/** A pass counts only beside the same app and the same released ones. */
export function beside() {
  let app = null;
  try {
    const { tree, clean } = codeIn(client);
    // What is not committed there has no name, so nothing can be checked "beside it" a second time.
    app = clean ? tree : `${tree}, changed ${Date.now()}`;
  } catch {
    // no app here: its tests are left out
  }
  const released = existsSync(archives)
    ? readdirSync(archives).filter((name) => /^v\d+\.\d+\.\d+$/.test(name))
    : [];
  return { app, released: released.sort(), next: process.env.MYPI_MATRIX_FROM ?? null };
}
/** Whether the app there is built from what lies there now. An old build would be a test of old code. */
export function appIsBuilt() {
  const main = join(client, 'apps', 'mypi', 'dist', 'main.js');
  if (!existsSync(main) || !existsSync(join(client, 'bin', 'mypi-built'))) return false;
  const at = statSync(main).mtimeMs;
  return execFileSync('git', ['ls-files', '-z', 'apps/*/src/*', 'packages/*/src/*'], {
    cwd: client,
    encoding: 'utf8',
  })
    .split('\0')
    .filter(Boolean)
    .every((file) => existsSync(join(client, file)) && statSync(join(client, file)).mtimeMs <= at);
}
