// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// The server's own program, for tests that start it: Node's arguments for it, before its own.
import { fileURLToPath } from 'node:url';

const at = (path: string) => fileURLToPath(new URL(`../../apps/cloud/${path}`, import.meta.url));
/** As `pnpm check` has just built it, and says so. One test alone starts it from its sources. */
export const SERVER_PROGRAM =
  process.env.MYPI_TEST_SERVER === 'built'
    ? [at('dist/bin.js')]
    : ['--conditions=development', '--import', 'tsx', at('src/bin.ts')];
