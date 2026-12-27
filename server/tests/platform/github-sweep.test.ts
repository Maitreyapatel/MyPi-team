// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// The hourly sweep of what GitHub left that is kept only for a time (github-sweep.ts). It runs
// with or without an App, so the privacy page's times hold on a quiet server too.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { now } from '../../packages/platform/src/db.js';
import { WAITING_DAYS } from '../../packages/platform/src/github-cards.js';
import { DELIVERY_DAYS, SWEEP_MS } from '../../packages/platform/src/github-sweep.js';
import { cloudServer, signUp, v1, type Cloud } from '../helpers/cloud.js';
import { tempDir } from '../helpers/tmp.js';

const DAY = 86_400_000;
const HOUR = 3_600_000;

describe('the hourly sweep of GitHub’s rows', () => {
  let dir: Awaited<ReturnType<typeof tempDir>>;
  let server: Cloud;
  beforeEach(async () => {
    // Only the hourly timer is the test's; every other clock runs as it does.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    dir = await tempDir();
    server = await cloudServer(dir.path);
  });
  afterEach(async () => {
    await server.close();
    vi.useRealTimers();
    await dir.cleanup();
  });

  it('forgets old delivery ids, waiting cards and readings on a quiet server with no App', async () => {
    const { db } = server.ctx;
    expect(server.ctx.githubApp ?? null).toBeNull();
    const ann = await signUp(server, 'Ann');
    const project = (
      await v1<{ id: string }>(server.base, ann.token, 'POST', 'projects', {
        name: 'api',
        remote: 'github.com/acme/api',
      })
    ).body.id;
    const at = now();
    const delivery = db.prepare('INSERT INTO github_deliveries(id, at) VALUES (?, ?)');
    delivery.run('old', at - (DELIVERY_DAYS + 1) * DAY);
    delivery.run('new', at - (DELIVERY_DAYS - 1) * DAY);
    const reading = db.prepare('INSERT INTO github_readings(repo_id, started) VALUES (?, ?)');
    reading.run('9001', at - 25 * HOUR);
    reading.run('9002', at - 23 * HOUR);
    const card = db.prepare(
      `INSERT INTO github_cards(project, repo, repo_id, number, branch, author, evidence, now,
         created, changed) VALUES (?, 'github.com/acme/api', '9001', ?, ?, ?, '{}', '{}', ?, ?)`,
    );
    const ago = (days: number) => at - days * DAY;
    card.run(project, null, 'old', ann.id, ago(WAITING_DAYS + 1), ago(WAITING_DAYS + 1));
    card.run(project, null, 'new', ann.id, ago(WAITING_DAYS - 1), ago(WAITING_DAYS - 1));
    // A posted card is not one that waits: it stays, however old.
    card.run(project, 5, 'posted', ann.id, ago(90), ago(90));
    const left = () => ({
      deliveries: db.prepare('SELECT id FROM github_deliveries ORDER BY id').all(),
      readings: db.prepare('SELECT repo_id FROM github_readings ORDER BY repo_id').all(),
      cards: db.prepare('SELECT branch FROM github_cards ORDER BY branch').all(),
    });
    const all = left();
    // Nothing arrives and nobody asks: no delivery, no card, no reading.
    vi.advanceTimersByTime(SWEEP_MS - 1000);
    expect(left()).toEqual(all);
    vi.advanceTimersByTime(1000);
    expect(left()).toEqual({
      deliveries: [{ id: 'new' }],
      readings: [{ repo_id: '9002' }],
      cards: [{ branch: 'new' }, { branch: 'posted' }],
    });
  });
});
