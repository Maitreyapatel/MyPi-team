// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { vi } from 'vitest';

/**
 * The next moment. Two things that a test does one after the other can have the same millisecond, and then nobody
 * knows which came first. Every request of the helpers waits for this, so requests have an order; call it yourself
 * between two changes that are made straight in the database. (A clock that moves in steps finds such places.)
 */
export async function later() {
  // A test that sets the time itself decides this too.
  if (vi.isFakeTimers() || vi.isMockFunction(Date.now)) return;
  const now = Date.now();
  while (Date.now() <= now) await new Promise((next) => setImmediate(next));
}
