// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// One team, copied into a data folder of its own. The dedicated edition opens that folder: the
// team becomes its one organisation, with the same people, projects, notes and history.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Evidence } from '@mypi/protocol';
import { startCleaning } from './card-clean.js';
import { openDb, ORG, type Db, type Row } from './db.js';
import { cardsToClean, WAITING_DAYS } from './github-cards.js';
import { teamRepos } from './github-pulls.js';
import { evidenceJudge, recordJudge } from './given-out.js';
import { setMeta, transaction, UserError } from './lib.js';

export interface TeamExport {
  dir: string;
  name: string;
  people: number;
  /** Repositories and folders (the team's handbook is counted apart). */
  projects: number;
  handbook: boolean;
  records: number;
  /** Emails of the people who run the new server (the team's owners). */
  owners: string[];
}
/**
 * Copy the team with this address into `dir` (which must not hold a server yet).
 *
 * What goes: the team, its people, its projects with their members, every record (notes, research
 * results, comments, votes) and the activity of those projects. Ids, versions and sequence numbers
 * stay, so a computer that signs in to the new server carries on where it was. The team's GitHub
 * connections go too (0.33): which accounts, since when and by whom, and the repositories each
 * covers. They work on the new server when it is given the same GitHub App; with another App its
 * owner connects again. With them goes what GitHub told this server about the repositories the
 * team counts: their pull requests' times and each one's starting point. And the evidence cards
 * the App wrote for the team's projects, without the sign-in that sent each one. And (0.34) when
 * each of the team's rules was said again on a pull request. A rule from a review is a note, and
 * goes with the notes; a rule line that waits for its reviewer to link GitHub stays here.
 *
 * What never goes: other teams, anyone's private workspace, passwords, sign-ins, GitHub sign-in
 * links, invites and beta codes. Everyone sets a new password on the new server. Each computer's
 * counts of use for shared notes (0.34) are kept by sign-in, so they stay here too: a computer
 * signed in to the new server sends all of its counts again, and the sums come back there.
 * Threads (0.35) are between two people, not the team's: they stay here, with everyone's switch, and
 * go with the team when it is deleted here. So do the team's weekly sums of them: they are exact, and
 * whoever opens the copy could work out one person's part, which no page here lets them.
 *
 * Who sees what stays as it is today: the rows that give access are copied one for one. The
 * organisation itself is invite-only, like every dedicated server: there, each account belongs to
 * the organisation, so an open one would show every project to a guest of a single project.
 */
export function exportTeam(db: Db, slug: string, dir: string): TeamExport {
  const team = db.prepare('SELECT * FROM teams WHERE slug = ? COLLATE NOCASE').get(slug) as
    | Row
    | undefined;
  if (!team) throw new UserError(`No team with the address "${slug}".`);
  if (team.personal)
    throw new UserError(
      'A private workspace cannot be exported this way.',
      'Its owner can download it in the dashboard: Account, then "Export my data".',
    );
  const file = join(dir, 'server.sqlite');
  if (existsSync(file))
    throw new UserError(`${dir} already holds a server.`, 'Choose an empty folder.');
  const id = String(team.id);
  // A fresh database with today's schema, then the rows.
  const fresh = openDb(dir);
  setMeta(fresh, 'name', String(team.name));
  setMeta(fresh, 'mode', 'team');
  fresh.close();
  db.exec(`ATTACH DATABASE '${file.replace(/'/g, "''")}' AS dest`);
  try {
    transaction(db, () => {
      // People: the team's members, and guests invited to single projects of it.
      db.prepare(
        `INSERT INTO dest.users(id, email, name, password, admin, disabled, created)
         SELECT u.id, u.email, u.name, NULL,
           EXISTS (SELECT 1 FROM team_members o WHERE o.team = ?1 AND o.user = u.id AND o.role = 'owner'),
           u.disabled, u.created
         FROM users u
         WHERE u.id IN (SELECT user FROM team_members WHERE team = ?1)
            OR u.id IN (SELECT m.user FROM members m JOIN projects p ON p.id = m.project WHERE p.team = ?1)`,
      ).run(id);
      db.prepare(
        `INSERT INTO dest.teams(id, slug, name, personal, open, created_by, created)
         SELECT ?2, 'org', name, 0, 0, created_by, created FROM teams WHERE id = ?1`,
      ).run(id, ORG);
      db.prepare(
        `INSERT INTO dest.team_members(team, user, role, joined)
         SELECT ?2, user, role, joined FROM team_members WHERE team = ?1`,
      ).run(id, ORG);
      // Guests of single projects: on a dedicated server every account is in the organisation.
      db.prepare(
        `INSERT INTO dest.team_members(team, user, role, joined)
         SELECT ?1, id, 'member', created FROM dest.users
         WHERE id NOT IN (SELECT user FROM dest.team_members)`,
      ).run(ORG);
      db.prepare(
        `INSERT INTO dest.projects(id, team, name, remote, created_by, created)
         SELECT id, ?2, name, remote, created_by, created FROM projects WHERE team = ?1`,
      ).run(id, ORG);
      db.prepare(
        `INSERT INTO dest.members(project, user, role, joined, via)
         SELECT m.project, m.user, m.role, m.joined, m.via FROM members m
         JOIN projects p ON p.id = m.project WHERE p.team = ?1`,
      ).run(id);
      db.prepare(
        `INSERT INTO dest.records(project, kind, uid, author, updated_by, version, deleted, data, seq, created, updated)
         SELECT r.project, r.kind, r.uid, r.author, r.updated_by, r.version, r.deleted, r.data, r.seq,
           r.created, r.updated
         FROM records r JOIN projects p ON p.id = r.project WHERE p.team = ?1`,
      ).run(id);
      db.exec(
        `INSERT INTO dest.notes_fts(rowid, text)
         SELECT rowid, json_extract(data, '$.text') FROM dest.records WHERE kind = 'note' AND deleted = 0`,
      );
      db.prepare(
        `INSERT INTO dest.audit(seq, at, actor, project, action, target, detail)
         SELECT a.seq, a.at, a.actor, a.project, a.action, a.target, a.detail FROM audit a
         JOIN projects p ON p.id = a.project WHERE p.team = ?1`,
      ).run(id);
      // The team's GitHub connections (0.33), with the installations they name. Who connected is
      // kept when that person comes along.
      db.prepare(
        `INSERT INTO dest.github_installations(id, account, kind, repos, suspended, created, removed)
         SELECT g.id, g.account, g.kind, g.repos, g.suspended, g.created, g.removed
         FROM github_installations g JOIN team_github t ON t.installation = g.id WHERE t.team = ?1`,
      ).run(id);
      db.prepare(
        `INSERT INTO dest.team_github(team, installation, "by", created, refreshed, total)
         SELECT ?2, t.installation,
           CASE WHEN t."by" IN (SELECT id FROM dest.users) THEN t."by" END, t.created,
           t.refreshed, t.total
         FROM team_github t WHERE t.team = ?1`,
      ).run(id, ORG);
      db.prepare(
        `INSERT INTO dest.team_github_repos(team, installation, repo, repo_id, "by", proved)
         SELECT ?2, r.installation, r.repo, r.repo_id,
           CASE WHEN r."by" IN (SELECT id FROM dest.users) THEN r."by" END, r.proved
         FROM team_github_repos r WHERE r.team = ?1`,
      ).run(id, ORG);
      // What GitHub told this server about the repositories the team counts (0.33): pull request
      // times, and each repository's starting point. Only what is filed under a number on this
      // team's own lists. Which deliveries arrived stays here.
      for (const { repoId, repo } of teamRepos(db, id)) {
        db.prepare(
          `INSERT INTO dest.github_pulls(repo_id, repo, number, opened, ready, approved, merged,
             closed, head, branch, fork, draft, updated, "before", private)
           SELECT repo_id, repo, number, opened, ready, approved, merged, closed, head, branch,
             fork, draft, updated, "before", private FROM github_pulls
           WHERE repo_id = ? AND repo = ?`,
        ).run(repoId, repo);
        db.prepare(
          `INSERT INTO dest.github_starts(repo_id, repo, started, finished, failed, pulls)
           SELECT repo_id, repo, started, finished, failed, pulls FROM github_starts
           WHERE repo_id = ? AND repo = ?`,
        ).run(repoId, repo);
      }
      // The evidence cards on the team's pull requests (0.33), and those that wait for one. They
      // name no sign-in there: none comes along, so a repeat is taken from any computer.
      db.prepare(
        `INSERT INTO dest.github_cards(id, project, repo, repo_id, number, branch, author, device,
           evidence, now, head, status, why, marked, notes, comment, check_run, check_head,
           created, changed, posts)
         SELECT c.id, c.project, c.repo, c.repo_id, c.number, c.branch, c.author, NULL,
           c.evidence, c.now, c.head, c.status, c.why, c.marked, c.notes, c.comment, c.check_run,
           c.check_head, c.created, c.changed, c.posts
         FROM github_cards c JOIN projects p ON p.id = c.project
         WHERE p.team = ?1 AND (c.number IS NOT NULL OR c.changed >= ?2)`,
      ).run(id, Date.now() - WAITING_DAYS * 86_400_000);
      // When each rule was said again on a pull request (0.34): never who.
      db.prepare(
        `INSERT INTO dest.github_said_again(uid, project, number, at)
         SELECT s.uid, s.project, s.number, s.at FROM github_said_again s
         JOIN projects p ON p.id = s.project WHERE p.team = ?1`,
      ).run(id);
      // The team's board (0.36): its goals with what happened to them, their numbers, and who follows one. Names of files
      // stay here: they last three days, and everyone says yes to the new server for themselves.
      db.prepare(
        `INSERT INTO dest.goals(id, project, n, text, why, check_, origin, author, owner, offered, taken, run, branch,
           passed, failed, pull, done, aside, created, updated, seq)
         SELECT g.id, g.project, g.n, g.text, g.why, g.check_, g.origin, g.author, g.owner, g.offered, g.taken, g.run,
           g.branch, g.passed, g.failed, g.pull, g.done, g.aside, g.created, g.updated, g.seq
         FROM goals g JOIN projects p ON p.id = g.project WHERE p.team = ?1`,
      ).run(id);
      db.prepare(
        `INSERT INTO dest.goal_events(goal, at, what, who, detail)
         SELECT e.goal, e.at, e.what, e.who, e.detail FROM goal_events e JOIN dest.goals g ON g.id = e.goal
         ORDER BY e.id`,
      ).run();
      db.prepare(
        `INSERT INTO dest.goal_follows(goal, user) SELECT f.goal, f.user FROM goal_follows f
         JOIN dest.goals g ON g.id = f.goal JOIN dest.users u ON u.id = f.user`,
      ).run();
      db.prepare(
        `INSERT INTO dest.goal_numbers(project, n) SELECT g.project, g.n FROM goal_numbers g
         JOIN projects p ON p.id = g.project WHERE p.team = ?1`,
      ).run(id);
      db.prepare(
        "INSERT OR REPLACE INTO dest.meta(key, value) SELECT key, value FROM meta WHERE key = 'goal_seq'",
      ).run();
      // The new server numbers its changes after every number this one has given out, so a
      // computer that already has the team's records misses nothing and repeats nothing.
      db.prepare(
        `INSERT INTO dest.audit(seq, at, actor, action, detail)
         SELECT COALESCE(MAX(seq), 0) + 1, ?, NULL, 'server.import', ? FROM audit`,
      ).run(Date.now(), JSON.stringify({ team: String(team.name) }));
    });
  } finally {
    db.exec('DETACH DATABASE dest');
  }
  const out = openDb(dir);
  try {
    judgeCopy(db, out);
    const count = (table: string) =>
      Number((out.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as Row).n);
    return {
      dir,
      name: String(team.name),
      people: count('users'),
      projects: Number(
        (
          out
            .prepare("SELECT COUNT(*) AS n FROM projects WHERE remote NOT LIKE 'handbook:%'")
            .get() as Row
        ).n,
      ),
      handbook: !!out.prepare("SELECT 1 FROM projects WHERE remote LIKE 'handbook:%'").get(),
      records: count('records'),
      owners: (
        out.prepare('SELECT email FROM users WHERE admin = 1 ORDER BY email').all() as Row[]
      ).map((u) => String(u.email)),
    };
  } finally {
    out.close();
  }
}
/**
 * What the copy says of notes the team does not have goes (0.34.2, given-out.ts): in its run results,
 * its comments and its cards. Whether the team has a note is read in the server it comes from. The new
 * server makes the cards anew that still show such a note on GitHub, as this one would.
 */
function judgeCopy(from: Db, copy: Db) {
  const record = recordJudge(from);
  const judge = evidenceJudge(from);
  const parse = (text: unknown) => JSON.parse(String(text)) as Record<string, unknown>;
  transaction(copy, () => {
    const keep = copy.prepare('UPDATE records SET data = ? WHERE rowid = ?');
    for (const row of copy
      .prepare(
        "SELECT rowid AS row, kind, project, data FROM records WHERE kind IN ('run', 'comment') AND deleted = 0",
      )
      .all() as Row[]) {
      const data = parse(row.data);
      const next = record({ kind: String(row.kind), project: String(row.project), data });
      if (next !== data) keep.run(JSON.stringify(next), Number(row.row));
    }
    const left = new Set(cardsToClean(from));
    const toClean: number[] = [];
    const card = copy.prepare('UPDATE github_cards SET evidence = ? WHERE id = ?');
    for (const row of copy
      .prepare('SELECT id, project, number, notes, evidence FROM github_cards')
      .all() as Row[]) {
      const e = parse(row.evidence) as unknown as Evidence;
      const next = judge(String(row.project), e);
      if (next !== e) card.run(JSON.stringify(next), Number(row.id));
      if (row.number !== null && row.notes === 'lines' && (next !== e || left.has(Number(row.id))))
        toClean.push(Number(row.id));
    }
    startCleaning(copy, toClean);
  });
}
