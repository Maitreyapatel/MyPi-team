// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Empty every package's dist before a build, so files deleted from src never ship in a release.
import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

for (const top of ['apps', 'packages', 'vendor'])
  for (const pkg of readdirSync(top))
    rmSync(join(top, pkg, 'dist'), { recursive: true, force: true });
