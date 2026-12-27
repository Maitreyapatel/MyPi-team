#!/usr/bin/env node
// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Reads an image's list from standard input. It may name the image for Intel and the one for ARM, and nothing else: no
// record of the build, which would carry the whole event from GitHub.
//   docker buildx imagetools inspect --raw IMAGE | node scripts/check-image.mjs
import { readFileSync } from 'node:fs';

const { manifests = [] } = JSON.parse(readFileSync(0, 'utf8'));
const kinds = manifests.map(({ platform }) => `${platform?.os}/${platform?.architecture}`).sort();
if (kinds.join() !== 'linux/amd64,linux/arm64') {
  process.stderr.write(`The image holds ${kinds.join(', ') || 'nothing'}, not linux/amd64 and linux/arm64 alone.\n`);
  process.exit(1);
}
process.stdout.write('The image holds linux/amd64 and linux/arm64, and nothing else.\n');
