// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// What is kept only for a time. What GitHub left (0.33): delivery ids for 14 days, cards that
// wait for their pull request for 30, the time of a repository's last reading for 24 hours. From
// 0.34, a rule from a review that waits for its reviewer to link GitHub, for 7 days. From 0.35.1,
// requests through Reach out, browsers whose sign-in is over, and invites that nobody can use. From
// 0.36, names of files that nobody touched for three days.
// Each of GitHub's also goes as the server works (a delivery, a card, a reading). This sweep runs once an
// hour from the server's start, with or without an App, so the times the privacy page names
// hold on a quiet server too.
import { forgetOldSignIns } from './auth.js';
import { forgetOldContacts } from './contacts.js';
import { forgetOldFiles } from './goal-files.js';
import type { Ctx } from './ctx.js';
import { cutLog, now, type Db } from './db.js';
import { forgetOldWaiting } from './github-cards.js';
import { dropForgottenTokens } from './github-installations.js';
import { forgetOldRuleWaits } from './github-rules.js';
import { forgetOldReadings } from './github-start.js';
import { forgetOldInvites } from './invites.js';

/** How long a delivery's id is kept, so the same delivery is handled once. */
export const DELIVERY_DAYS = 14;
const DAY = 86_400_000;
/** How often the sweep runs. */
export const SWEEP_MS = 3_600_000;

/** Delivery ids older than their 14 days go. */
export function forgetOldDeliveries(db: Db, at = now()) {
  db.prepare('DELETE FROM github_deliveries WHERE at < ?').run(at - DELIVERY_DAYS * DAY);
}
/** Everything kept for a time that is past it. */
export function forgetOldGithub(ctx: Pick<Ctx, 'db'>) {
  forgetOldDeliveries(ctx.db);
  forgetOldWaiting(ctx.db);
  forgetOldReadings(ctx);
  forgetOldRuleWaits(ctx.db);
}
/** Sweep now and once an hour until the returned stop is called. */
export function sweepGithub(ctx: Pick<Ctx, 'db' | 'githubApp' | 'days'>): () => void {
  const sweep = () => {
    try {
      forgetOldGithub(ctx);
      forgetOldContacts(ctx.db);
      forgetOldSignIns(ctx.db);
      forgetOldInvites(ctx.db);
      forgetOldFiles(ctx.db);
      ctx.days.sweep();
      // Another program may have forgotten an installation (`mypi-cloud users delete`).
      dropForgottenTokens(ctx);
      // Last, as everything above deletes: the file that keeps each page from before a change (0.35.4).
      cutLog(ctx.db);
    } catch {
      /* the database is closing */
    }
  };
  sweep();
  const timer = setInterval(sweep, SWEEP_MS);
  timer.unref();
  return () => clearInterval(timer);
}
