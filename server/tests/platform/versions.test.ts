// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SERVER_VERSION } from '@mypi/platform';

// /health reports the platform's version, and `mypi-cloud deploy` waits for the release's number.
const version = (path: string) =>
  (
    JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')) as {
      version: string;
    }
  ).version;

describe('one version for the whole release', () => {
  it('every package says the same version, and the server reports it', () => {
    const release = version('package.json');
    for (const pkg of ['apps/cloud', 'apps/dashboard', 'packages/platform'])
      expect(version(`${pkg}/package.json`), pkg).toBe(release);
    expect(SERVER_VERSION).toBe(release);
  });
});
