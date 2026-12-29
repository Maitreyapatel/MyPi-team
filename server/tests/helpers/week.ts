// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { weekOf } from '../../packages/platform/src/lib.js';

/** For a hook that calls `inOneWeek`. */
export const UP_TO_A_MINUTE = 90_000;
/**
 * A week ends on Sunday at midnight UTC, and the server writes down what it showed of it. Tests that compare the
 * database before and after do not begin in the last minute of a week: they wait for the new one.
 */
export async function inOneWeek() {
  const left = weekOf(Date.now()) + 7 * 86_400_000 - Date.now();
  if (left < 60_000) await new Promise((resolve) => setTimeout(resolve, left + 20));
}
