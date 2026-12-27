#!/usr/bin/env node
// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Stands in for "open the browser": writes the address to a file a test hands to its Chrome.
import { appendFileSync } from 'node:fs';
appendFileSync(process.env.HAND_TO_FILE, `${process.argv[2]}\n`);
