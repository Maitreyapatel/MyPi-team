#!/usr/bin/env node
// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// `mypi-cloud`: the platform's command line, with the dashboard it serves at /app.
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { errorMessage, serverCli, UserError } from '@mypi/platform';

/** The built dashboard: next to this program in a release, in apps/dashboard from source. */
function dashboard() {
  const here = dirname(fileURLToPath(import.meta.url));
  return [join(here, '..', 'dashboard'), join(here, '..', '..', 'dashboard', 'dist')].find((dir) =>
    existsSync(join(dir, 'index.html')),
  );
}
const assets = dashboard();
serverCli(process.argv.slice(2), {
  program: process.env.MYPI_SERVER_PROGRAM ?? 'mypi-cloud',
  mode: 'cloud',
  ...(assets ? { assets } : {}),
}).catch((error: unknown) => {
  process.stderr.write(`${errorMessage(error)}\n`);
  if (error instanceof UserError && error.fix) process.stderr.write(`${error.fix}\n`);
  process.exit(1);
});
