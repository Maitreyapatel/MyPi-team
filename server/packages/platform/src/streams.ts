// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import type { ServerResponse } from 'node:http';

/** How long a reader may take for the rest of a stream that was ended. */
const REST_MS = 30_000;
/**
 * Write to the open stream of a computer or a browser. Once it was ended, nothing: it is still there until its
 * reader took the rest, and Node hands the error of a late write to nobody. One of them stopped the whole
 * server (0.35.4).
 */
export function writeStream(res: ServerResponse, frame: string): void {
  if (!res.writableEnded) res.write(frame);
}
/**
 * End a stream, with `last` words if there are any. A reader that takes nothing would keep the connection, and
 * what waits in it, for as long as it likes: so it is cut soon after. Computers and pages come back by themselves.
 */
export function endStream(res: ServerResponse, last?: string): void {
  if (res.writableEnded) return;
  res.end(last);
  const cut = setTimeout(() => res.destroy(), REST_MS);
  cut.unref();
  res.on('close', () => clearTimeout(cut));
}
