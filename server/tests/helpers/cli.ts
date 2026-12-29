// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Run the real MyPi client (from a checkout) against this platform.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../..', import.meta.url));
/** The MyPi checkout to test with: MYPI_CLIENT_DIR, else ../MyPi. */
export const CLIENT = resolve(ROOT, process.env.MYPI_CLIENT_DIR ?? '../MyPi');
/** Its program: as it was built there, when `pnpm check` found that it is (scripts/check-beside.mjs), else its sources. */
export const MYPI = join(
  CLIENT,
  'bin',
  process.env.MYPI_TEST_BUILT === '1' ? 'mypi-built' : 'mypi-dev',
);
export const haveClient = existsSync(MYPI);
export interface Env {
  HOME: string;
  MYPI_CONFIG_DIR: string;
  MYPI_DATA_DIR: string;
  [key: string]: string;
}
export function testEnv(root: string, extra: Record<string, string> = {}): Env {
  return {
    PATH: process.env.PATH ?? '',
    HOME: join(root, 'home'),
    MYPI_CONFIG_DIR: join(root, 'config'),
    MYPI_DATA_DIR: join(root, 'data'),
    XDG_RUNTIME_DIR: join(root, 'run'),
    PI_OFFLINE: '1',
    // The client has MyPi Cloud's address built in. Tests never go there.
    MYPI_CLOUD_URL: '',
    // Nor do they show an alert on the desktop of whoever runs them.
    MYPI_DESKTOP_ALERTS: 'off',
    ...extra,
  };
}
/** Run the mypi CLI from source and return stdout. */
export function mypi(env: Env, cwd: string, ...args: string[]): Promise<string> {
  return new Promise((done, reject) =>
    execFile(MYPI, args, { env, cwd, timeout: 60_000 }, (error, stdout, stderr) =>
      error
        ? reject(new Error(`${args.join(' ')} failed: ${stderr || error.message}`))
        : done(stdout),
    ),
  );
}
