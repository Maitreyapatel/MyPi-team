// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import type { ServerResponse } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDb } from '@mypi/platform';
import { memberProjects, readersOf, role, type Db } from '../../packages/platform/src/db.js';
import { Live } from '../../packages/platform/src/live.js';
import { tempDir } from '../helpers/tmp.js';

// Who hears that a project changed (live.ts): exactly the people who may read it, found with one
// query however many are connected. A team's handbook has no member rows, so its readers are
// worked out; that must say the same as `role`, which decides everything else.
let dir: { path: string; cleanup: () => Promise<void> };
let db: Db;
beforeEach(async () => {
  dir = await tempDir();
  db = openDb(dir.path);
});
afterEach(async () => {
  db.close();
  await dir.cleanup();
});
const user = (id: string) =>
  db
    .prepare('INSERT INTO users(id, email, name, created) VALUES (?, ?, ?, 1)')
    .run(id, `${id}@example.com`, id);
const PEOPLE = ['owner', 'admin', 'member', 'guest', 'both', 'reader', 'nobody'];
/**
 * A team with a project and a handbook. `owner`, `admin`, `member` and `both` are in the team;
 * `guest` and `both` are members of its project; `reader` has a row on the handbook itself, as
 * older servers wrote one; `nobody` has nothing.
 */
function team(id: string, open: boolean, personal = false) {
  db.prepare(
    "INSERT INTO teams(id, slug, name, personal, open, created_by, created) VALUES (?, ?, 'T', ?, ?, 'owner', 1)",
  ).run(id, id, personal ? 1 : 0, open ? 1 : 0);
  const project = db.prepare(
    "INSERT INTO projects(id, team, name, remote, created_by, created) VALUES (?, ?, 'P', ?, 'owner', 1)",
  );
  project.run(`${id}-api`, id, 'github.com/acme/api');
  project.run(`${id}-book`, id, `handbook:${id}`);
  const join = db.prepare('INSERT INTO team_members(team, user, role, joined) VALUES (?, ?, ?, 1)');
  for (const as of ['owner', 'admin', 'member']) join.run(id, as, as);
  join.run(id, 'both', 'member');
  const member = db.prepare(
    "INSERT INTO members(project, user, role, joined) VALUES (?, ?, 'member', 1)",
  );
  member.run(`${id}-api`, 'guest');
  member.run(`${id}-api`, 'both');
  member.run(`${id}-book`, 'reader');
}

describe('who hears of a change', () => {
  it('is everyone `role` gives a role, and nobody else, in every kind of team', () => {
    PEOPLE.forEach(user);
    team('open', true);
    team('closed', false);
    team('own', true, true);
    const told: Record<string, string[]> = {};
    for (const id of ['open', 'closed', 'own'])
      for (const project of [`${id}-api`, `${id}-book`]) {
        const readers = readersOf(db, project);
        told[project] = [...readers].sort();
        for (const person of PEOPLE) {
          const reads = role(db, project, person) !== null;
          expect(readers.has(person), `${person} of ${project}`).toBe(reads);
          expect(memberProjects(db, person).includes(project)).toBe(reads);
        }
      }
    // Both agree, and on this: a wrong rule in both would pass above.
    expect(told).toEqual({
      'open-api': ['both', 'guest'],
      'open-book': ['admin', 'both', 'guest', 'member', 'owner', 'reader'],
      'closed-api': ['both', 'guest'],
      'closed-book': ['admin', 'both', 'guest', 'owner', 'reader'],
      'own-api': ['both', 'guest'],
      'own-book': ['reader'],
    });
    expect([...readersOf(db, 'no-such-project')]).toEqual([]);
  });

  it('is found with one query, however many people are connected', () => {
    PEOPLE.forEach(user);
    team('closed', false);
    const live = new Live(db);
    try {
      const heard: string[] = [];
      const listen = (id: string) => {
        const res = {
          writeHead: () => {},
          on: () => {},
          end: () => {},
        } as unknown as ServerResponse;
        let first = true;
        res.write = ((text: string) => {
          // The first thing a stream gets is its greeting.
          if (first) first = false;
          else heard.push(`${id} ${text.split('\n')[0]}`);
          return true;
        }) as typeof res.write;
        live.listen(id, `token-${id}`, res);
      };
      for (const person of PEOPLE) listen(person);
      for (let i = 0; i < 300; i++) listen(`stranger-${i}`);
      const prepare = vi.spyOn(db, 'prepare');
      live.send('closed-book', 'nudge');
      expect(prepare).toHaveBeenCalledTimes(1);
      expect(heard.sort()).toEqual(
        ['admin', 'both', 'guest', 'owner', 'reader'].map((id) => `${id} event: nudge`),
      );
      prepare.mockRestore();
    } finally {
      live.close();
    }
  });
});
