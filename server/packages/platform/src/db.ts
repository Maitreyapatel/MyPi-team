// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';
import { keyKind } from '@mypi/protocol';
import { copyDatabase, getMeta, setMeta, transaction, UserError } from './lib.js';
import { plainName } from './names.js';
import { keepTaken } from './restore-keep.js';
import { SERVER_VERSION } from './version.js';

/** What an operator reads when a restore could not keep away what was taken away since the copy. */
export const GAVE_BACK = [
  'MyPi could not read who lost access since the copy, so they have it again.',
  'Look through the accounts (`users`) and the teams (`teams`) before you let anyone in.',
];
export type Db = DatabaseSync;
export type Row = Record<string, unknown>;
/** Version 1, as servers up to 0.13 created it. Never edit: version 2 starts from this. */
const SCHEMA = [
  `CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE users(id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL,
     password TEXT, admin INTEGER NOT NULL DEFAULT 0, disabled INTEGER NOT NULL DEFAULT 0,
     failures INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL)`,
  `CREATE TABLE tokens(id TEXT PRIMARY KEY, user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     hash TEXT NOT NULL, kind TEXT NOT NULL, label TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL,
     used INTEGER NOT NULL, expires INTEGER)`,
  `CREATE TABLE invites(id TEXT PRIMARY KEY, hash TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, project TEXT,
     role TEXT NOT NULL DEFAULT 'member', admin INTEGER NOT NULL DEFAULT 0, user TEXT, created_by TEXT,
     created INTEGER NOT NULL, expires INTEGER NOT NULL, used INTEGER, used_by TEXT,
     revoked INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE grants(hash TEXT PRIMARY KEY, user TEXT NOT NULL, challenge TEXT NOT NULL,
     label TEXT NOT NULL, expires INTEGER NOT NULL)`,
  `CREATE TABLE devices(hash TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, label TEXT NOT NULL, ip TEXT NOT NULL,
     user TEXT, state TEXT NOT NULL DEFAULT 'pending', created INTEGER NOT NULL, expires INTEGER NOT NULL,
     polled INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE projects(id TEXT PRIMARY KEY, name TEXT NOT NULL, remote TEXT NOT NULL UNIQUE,
     created_by TEXT NOT NULL, created INTEGER NOT NULL)`,
  `CREATE TABLE members(project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, role TEXT NOT NULL, joined INTEGER NOT NULL,
     PRIMARY KEY(project, user))`,
  `CREATE TABLE audit(seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, actor TEXT, project TEXT,
     action TEXT NOT NULL, target TEXT, detail TEXT)`,
  `CREATE INDEX audit_project ON audit(project, seq)`,
  `CREATE TABLE records(kind TEXT NOT NULL, uid TEXT NOT NULL,
     project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, author TEXT NOT NULL,
     updated_by TEXT NOT NULL, version INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0,
     data TEXT NOT NULL, seq INTEGER NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL,
     PRIMARY KEY(kind, uid))`,
  `CREATE INDEX records_seq ON records(project, seq)`,
  `CREATE TABLE applied(op TEXT PRIMARY KEY, user TEXT NOT NULL, result TEXT NOT NULL, at INTEGER NOT NULL)`,
];
/** The organisation's team on a server for one organisation (the team edition). */
export const ORG = 't_org';
/**
 * Version 2: workspaces. Teams group projects and people; a git remote is unique per team; records
 * are keyed by project, and replay protection by person, so nothing is shared across teams.
 * Foreign keys must be OFF while this runs: dropping `projects` would otherwise delete every record.
 */
function migrate2(db: Db) {
  const count = (table: string) =>
    Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as Row).n);
  {
    const upgraded = count('users') + count('projects') > 0;
    db.exec(`
      CREATE TABLE teams(id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL,
        personal INTEGER NOT NULL DEFAULT 0, open INTEGER NOT NULL DEFAULT 1, created_by TEXT,
        created INTEGER NOT NULL);
      CREATE UNIQUE INDEX teams_personal ON teams(created_by) WHERE personal = 1;
      CREATE TABLE team_members(team TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
        user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, role TEXT NOT NULL,
        joined INTEGER NOT NULL, PRIMARY KEY(team, user));
      CREATE INDEX team_members_user ON team_members(user);`);
    if (upgraded) {
      // A server from before workspaces becomes one organisation. Its projects stay invite-only.
      db.prepare(
        'INSERT INTO teams(id, slug, name, personal, open, created) VALUES (?, ?, ?, 0, 0, ?)',
      ).run(ORG, 'org', getMeta<string>(db, 'name') ?? 'MyPi team', Date.now());
      db.prepare(
        `INSERT INTO team_members(team, user, role, joined)
         SELECT ?, id, CASE WHEN admin THEN 'owner' ELSE 'member' END, created FROM users`,
      ).run(ORG);
    }
    db.exec(`
      CREATE TABLE projects_new(id TEXT PRIMARY KEY, team TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
        name TEXT NOT NULL, remote TEXT NOT NULL, created_by TEXT NOT NULL, created INTEGER NOT NULL,
        UNIQUE(team, remote));
      INSERT INTO projects_new SELECT id, '${ORG}', name, remote, created_by, created FROM projects;
      DROP TABLE projects;
      ALTER TABLE projects_new RENAME TO projects;
      CREATE TABLE records_new(project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        kind TEXT NOT NULL, uid TEXT NOT NULL, author TEXT NOT NULL, updated_by TEXT NOT NULL,
        version INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL,
        seq INTEGER NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL,
        PRIMARY KEY(project, kind, uid));
      INSERT INTO records_new SELECT project, kind, uid, author, updated_by, version, deleted,
        CASE WHEN deleted THEN '{}' ELSE data END, seq, created, updated FROM records;
      DROP TABLE records;
      ALTER TABLE records_new RENAME TO records;
      CREATE INDEX records_seq ON records(project, seq);
      DROP TABLE applied;
      CREATE TABLE applied(user TEXT NOT NULL, op TEXT NOT NULL, result TEXT NOT NULL, at INTEGER NOT NULL,
        PRIMARY KEY(user, op));
      ALTER TABLE members ADD COLUMN via TEXT NOT NULL DEFAULT 'direct';
      CREATE INDEX members_user ON members(user);
      ALTER TABLE invites ADD COLUMN team TEXT;
      ALTER TABLE users ADD COLUMN operator INTEGER NOT NULL DEFAULT 0;
      CREATE TABLE identities(provider TEXT NOT NULL, subject TEXT NOT NULL,
        user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, created INTEGER NOT NULL,
        PRIMARY KEY(provider, subject));
      CREATE TABLE flows(id TEXT PRIMARY KEY, data TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE codes(hash TEXT PRIMARY KEY, label TEXT NOT NULL DEFAULT '', max_uses INTEGER NOT NULL DEFAULT 1,
        uses INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, expires INTEGER);
      CREATE VIRTUAL TABLE notes_fts USING fts5(text);
      INSERT INTO notes_fts(rowid, text) SELECT rowid, json_extract(data, '$.text') FROM records
        WHERE kind = 'note' AND deleted = 0;`);
  }
}
/** The steps that take the database from schema v to v+1, at index v. */
const STEPS: ((db: Db) => void)[] = [
  (db) => {
    for (const statement of SCHEMA) db.exec(statement);
  },
  migrate2,
  // 0.16: which MyPi each signed-in computer runs (additive: a nullable column).
  (db) => db.exec('ALTER TABLE tokens ADD COLUMN client TEXT'),
  // 0.17: memories people can use from the dashboard (additive: a new table). A link goes with the
  // sign-in it was registered by, and with the account.
  (db) =>
    db.exec(`CREATE TABLE links(id TEXT PRIMARY KEY,
      user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token TEXT NOT NULL REFERENCES tokens(id) ON DELETE CASCADE,
      key TEXT NOT NULL, computer TEXT NOT NULL, memory TEXT NOT NULL, version TEXT NOT NULL,
      ops TEXT NOT NULL, mode TEXT NOT NULL, created INTEGER NOT NULL, last_seen INTEGER NOT NULL);
      CREATE INDEX links_user ON links(user);
      CREATE INDEX links_token ON links(token);`),
  // 0.17.4: Get started's steps a person's computers saw done (additive: a new table), so the
  // dashboard and every computer tick the same steps.
  (db) =>
    db.exec(`CREATE TABLE progress(user TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      done TEXT NOT NULL DEFAULT '[]', hidden INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL)`),
  // 0.22: which computer created a record (shown only to its author), and each computer's topic
  // names for notes (shown only to their owner, never pulled). Additive: a nullable column and a
  // new table; signing a computer out removes its topics.
  (db) =>
    db.exec(`ALTER TABLE records ADD COLUMN device TEXT;
      CREATE TABLE note_topics(token TEXT NOT NULL REFERENCES tokens(id) ON DELETE CASCADE,
        project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, uid TEXT NOT NULL,
        name TEXT NOT NULL, position INTEGER, updated INTEGER NOT NULL,
        PRIMARY KEY(token, project, uid));
      CREATE INDEX note_topics_project ON note_topics(project, token, name);`),
  // 0.25: a project merged into another of its owner's projects keeps its row, pointing there, so
  // that owner's other computers can follow (additive: a nullable column).
  // `follows_merges`: a computer that asked for merged projects, so it follows a merge (0.25).
  (db) =>
    db.exec(`ALTER TABLE projects ADD COLUMN merged_into TEXT;
      ALTER TABLE tokens ADD COLUMN follows_merges INTEGER NOT NULL DEFAULT 0;`),
  // 0.33: which installations of the MyPi GitHub App serve which teams (additive: three new
  // tables). An installation is GitHub's number for "the App on one account"; one may serve
  // several teams, and a team may connect several. No token and no key is ever kept here.
  // The id is GitHub's number, kept as its digits like every other id. `kind` is `user` or
  // `organisation`, `repos` is `all` or `selected`, `removed` is when GitHub said it was gone.
  // `by` is who connected, and is emptied when that account is deleted.
  //
  // A connection covers only the repositories its connecting person could reach on GitHub:
  // `team_github_repos` holds them, one row for a team, an installation and a repository
  // (`owner/name`, lower case), with who showed it and when. The rows go with their connection.
  // `repo_id` is GitHub's own number for that repository, as GitHub listed it for that person. A
  // name can pass to another repository (a rename, a new account under an old name); the number
  // cannot, so the number is what a team was shown to reach.
  // `refreshed` and `total` on the connection: when that list was last read, and how many
  // repositories GitHub said there were.
  (db) =>
    db.exec(`CREATE TABLE github_installations(id TEXT PRIMARY KEY, account TEXT NOT NULL,
        kind TEXT NOT NULL, repos TEXT NOT NULL, suspended INTEGER NOT NULL DEFAULT 0,
        created INTEGER NOT NULL, removed INTEGER);
      CREATE TABLE team_github(team TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
        installation TEXT NOT NULL REFERENCES github_installations(id) ON DELETE CASCADE,
        "by" TEXT REFERENCES users(id) ON DELETE SET NULL, created INTEGER NOT NULL,
        refreshed INTEGER, total INTEGER, PRIMARY KEY(team, installation));
      CREATE INDEX team_github_installation ON team_github(installation);
      CREATE TABLE team_github_repos(team TEXT NOT NULL, installation TEXT NOT NULL,
        repo TEXT NOT NULL, repo_id TEXT NOT NULL,
        "by" TEXT REFERENCES users(id) ON DELETE SET NULL,
        proved INTEGER NOT NULL, PRIMARY KEY(team, installation, repo),
        FOREIGN KEY(team, installation) REFERENCES team_github(team, installation)
          ON DELETE CASCADE);
      CREATE INDEX team_github_repos_repo ON team_github_repos(installation, repo);
      CREATE INDEX team_github_repos_id ON team_github_repos(repo_id);`),
  // 0.33: what GitHub tells the server (additive: three new tables). Times, a commit and a branch
  // name. Never a title, a description, a review's text, a label, or a person's name or id. From
  // 0.34 a review's lines that start with `/mypi` are read, and kept only as step 12 says.
  //
  // `github_deliveries`: the id of each webhook delivery that was taken, kept 14 days, so the
  // same delivery is handled once.
  //
  // `github_pulls`: one row for a pull request of a repository a connected team works on. The
  // repository is known by GitHub's own number for it (`repo_id`): a name can pass to another
  // repository, the number cannot. `repo` is that repository as a project's key names it now
  // (`github.com/acme/api`), kept for reading. The times are when the pull request
  // was opened, marked ready (null while a draft), first approved, merged and closed. `head` is
  // its newest commit, `branch` its branch's name, `fork` is 1 when that branch lives in another
  // repository. `updated` is GitHub's own time of the last change, so an older event never
  // overwrites a newer one. `before` is 1 for a row read at connect time, not seen as an event.
  // `private` is 1 when GitHub said the repository is private, 0 when it said public, and null
  // when it did not say: a card must not show a team's notes on a public repository.
  //
  // `github_starts`: the starting point of each such repository (by its number), the 30 days
  // before it counted: when the reading began, when it finished, or why it did not, and how many
  // it kept.
  //
  // `github_readings`: when the last reading of a repository began, by GitHub's number alone: no
  // name, no team. It outlives the other rows of that repository for 24 hours, so deleting a
  // project and making it again does not make the server read GitHub again. Then it goes.
  (db) =>
    db.exec(`CREATE TABLE github_deliveries(id TEXT PRIMARY KEY, at INTEGER NOT NULL);
      CREATE INDEX github_deliveries_at ON github_deliveries(at);
      CREATE TABLE github_pulls(repo_id TEXT NOT NULL, number INTEGER NOT NULL,
        repo TEXT NOT NULL,
        opened INTEGER NOT NULL, ready INTEGER, approved INTEGER, merged INTEGER, closed INTEGER,
        head TEXT NOT NULL, branch TEXT NOT NULL, fork INTEGER NOT NULL DEFAULT 0,
        draft INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL,
        "before" INTEGER NOT NULL DEFAULT 0, private INTEGER, PRIMARY KEY(repo_id, number));
      CREATE INDEX github_pulls_branch ON github_pulls(repo_id, branch);
      CREATE INDEX github_pulls_repo ON github_pulls(repo);
      CREATE TABLE github_starts(repo_id TEXT PRIMARY KEY, repo TEXT NOT NULL,
        started INTEGER NOT NULL, finished INTEGER, failed TEXT,
        pulls INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX github_starts_repo ON github_starts(repo);
      CREATE TABLE github_readings(repo_id TEXT PRIMARY KEY, started INTEGER NOT NULL);`),
  // 0.33: the evidence cards the App posts on pull requests (additive: a new table). One row for
  // a pull request of a project (`number` set), or one waiting row for a project, a branch and a
  // person while that branch has no pull request (`number` null, kept 30 days). Never a title.
  //
  // `repo` is the project's key (`github.com/acme/api`) and `repo_id` GitHub's number for the
  // repository, as the team's list held it when the card was sent. `author` is the person who
  // sent the evidence and `device` the sign-in it came from (a repeat must come from another).
  // `evidence` is the `EvidenceV1` record and `now` the code on that computer, both JSON, as
  // the server checked them. `head` is the pull request's newest commit when the card was last
  // written; `status` and `why` are how it was judged there; `marked` is 1 when the server turned
  // it partial after a push; `notes` is how notes were shown (`lines` or `count`). `comment`,
  // `check_run` and `check_head` are GitHub's ids for what the App wrote, and the check's commit.
  // `posts` counts the writes to GitHub. The rows go with their project.
  (db) =>
    db.exec(`CREATE TABLE github_cards(id INTEGER PRIMARY KEY,
        project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        repo TEXT NOT NULL, repo_id TEXT NOT NULL, number INTEGER, branch TEXT NOT NULL,
        author TEXT NOT NULL, device TEXT, evidence TEXT NOT NULL, now TEXT NOT NULL,
        head TEXT, status TEXT, why TEXT NOT NULL DEFAULT '[]',
        marked INTEGER NOT NULL DEFAULT 0, notes TEXT, comment TEXT, check_run TEXT,
        check_head TEXT, created INTEGER NOT NULL, changed INTEGER NOT NULL,
        posts INTEGER NOT NULL DEFAULT 0);
      CREATE UNIQUE INDEX github_cards_pull ON github_cards(project, repo_id, number)
        WHERE number IS NOT NULL;
      CREATE UNIQUE INDEX github_cards_waiting ON github_cards(project, branch, author)
        WHERE number IS NULL;
      CREATE INDEX github_cards_repo ON github_cards(repo_id, number);`),
  // 0.34: the GitHub login of a linked account (additive: a nullable column), so Account →
  // Security can name it. It is set when a person links GitHub through the App, and at each
  // sign-in with GitHub. A row from before stays null until then. Never a token.
  (db) => db.exec('ALTER TABLE identities ADD COLUMN login TEXT'),
  // 0.34: rules from reviews (additive: two new tables). Of a review, only the lines of its
  // summary that start with `/mypi` are read (github-rules.ts). A rule they make is a note by its
  // author, in `records`, like any other. Never the rest of a review, and never a GitHub login.
  //
  // `github_rule_waits`: a rule line whose reviewer has not linked a GitHub account yet. It is
  // added when they link, and goes after 7 days, or once no team counts its repository through
  // its installation (`forgetUncountedRuleWaits`). `subject` is GitHub's number for the reviewer:
  // the one thing kept about who wrote it, because a link is matched by it. `uid` is the start of
  // the rule's id, made of GitHub's id for the review and the line's place in it. `rule` is the
  // line as read and checked, as JSON: its words, where it applies, and whether it is for the
  // team. With them: the installation, GitHub's number for the repository and its key, the pull
  // request's number, and when the review was written.
  //
  // `github_said_again`: each time a reviewer said a rule again, by the rule's id and project:
  // the pull request's number and when. Never who said it. The rows go with their project.
  (db) =>
    db.exec(`CREATE TABLE github_rule_waits(id INTEGER PRIMARY KEY, subject TEXT NOT NULL,
        installation TEXT NOT NULL, repo_id TEXT NOT NULL, repo TEXT NOT NULL,
        number INTEGER NOT NULL, uid TEXT NOT NULL, rule TEXT NOT NULL, at INTEGER NOT NULL,
        UNIQUE(subject, uid));
      CREATE INDEX github_rule_waits_at ON github_rule_waits(at);
      CREATE TABLE github_said_again(uid TEXT NOT NULL,
        project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        number INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(uid, project, number, at));
      CREATE INDEX github_said_again_project ON github_said_again(project, at);`),
  // 0.34: how often shared notes reached an agent and were cited (additive: a new table). Each
  // signed-in computer sends its own totals for notes in a team's project or handbook, by uid
  // (note-use.ts). One row for a sign-in and a note, replaced by its next totals: never an
  // increase, so a total sent again counts once. Only sums over every sign-in are ever shown.
  // The rows go with their sign-in (signed out, a computer removed, an account deleted), with
  // their project, when their note is deleted, and when that person has 20 newer sign-ins with
  // counts for the project. No time is kept. The index holds the numbers too: a project's sums,
  // or a few notes', are added up from it alone.
  (db) =>
    db.exec(`CREATE TABLE note_use(token TEXT NOT NULL REFERENCES tokens(id) ON DELETE CASCADE,
        project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, uid TEXT NOT NULL,
        reached INTEGER NOT NULL, cited INTEGER NOT NULL, PRIMARY KEY(token, project, uid));
      CREATE INDEX note_use_note ON note_use(project, uid, reached, cited);`),
  // 0.35: threads between two people of a team, through their MyPis (additive: eleven new tables;
  // STEP3 A5 and A10, threads.ts and thread-store.ts). The words and sizes are the protocol's.
  // Never a draft, a private note, or that one exists: those stay on their person's computer.
  //
  // `threads`: one row for a thread between the `asker`, who began it, and the `owner`, whose MyPi
  // was asked. `id` is made by the asker's side, so it is unique for one asker and not for the
  // server: a person who sends an id that someone else's thread has gets a thread of their own,
  // and is never told of the other. `key` is this server's own number for the row. `kind` is
  // `ask` or `work`. `project` is a project's key as the asker named it, known here or not. `title`
  // is the first line of the first message. `asker_seq` and `owner_seq` number its last change, each
  // among that person's own (`thread_numbers`): the cursor of their `GET threads`. `asker_seen` and
  // `owner_seen` are the number up to which each of the two has looked, 0 for never: each reads
  // only their own, and looking is no change of the thread. `told` is the asker's number of the
  // owner's last change that was news to them, such as an answer: they have seen it, or not.
  // `hidden` is 1 when the owner already had a thread by this id with someone else. Ids are
  // random, so only someone who was shown that id gets here. The owner never sees such a thread.
  // `question` is the number of the question now open, or answered last: a follow-up is one more.
  // `pull` is the address of the pull request that work ended in, as this server judged it, in lower
  // case (thread-pull.ts). It stands in a message of the thread, and goes when that is taken back.
  // The rows go when either person deletes the thread, leaves the team or deletes their account,
  // by hand in code: deleting an account only renames its row in `users`.
  //
  // `thread_messages`: what was said. `id` is made by the sender and unique in its thread. `via`
  // is `person` or `mypi`, `author` the person in both cases. `sources` is JSON, as the server
  // checked them. `at` grows with each message of a thread, so it is also their order.
  //
  // `thread_taken`: the ids of messages that were taken back, with whose they were, so one that is
  // sent again late does not come back. Never what they said: whatever one person sends by such an id
  // later is taken for that message. The rows go with their thread.
  //
  // `thread_claims`: the one computer that may answer a thread as its owner's MyPi now. `token` is
  // its sign-in, `stamp` and `rules` the rules it said it answers by, `reads` the projects it was
  // told that the asker reads, `until` when that ends. An answer is taken only while these are
  // still that person's newest rules, and the asker still reads just those.
  //
  // `team_agents`: a person's switch for one team, as their computer last sent it: whether their
  // MyPi is on there, whether it answers questions, looks in their code and takes on work. `stamp`
  // is when their rules last changed and `rules` the print of all of them (`rulesPrint`), so a
  // computer with older rules cannot answer. `at` is when it came. No rule is kept here.
  //
  // `thread_numbers`: how many changes of a person's threads there were. Never one number for all:
  // whoever is signed in reads the number of the newest change of the server with every pull, and
  // could tell from it that two others had written to each other. It only grows, also after a
  // restore, which raises every one of them, and what the next ones begin at (`thread_base` in `meta`).
  //
  // `thread_log`: who began, wrote in, moved, took back from or deleted a thread, in which team and
  // when. As the activity log (`audit`) for the rest, in a table of its own for the same reason.
  //
  // `thread_gone`: for each person whose thread was deleted, its id and the number of that change,
  // so a computer of theirs that was off then removes its copy, and an old send does not bring it
  // back. Nothing says who the other person was. `started` is when that person began it, null
  // when they were asked: the limits for new threads count deleted ones too.
  //
  // `thread_weeks`: a team's sums for one week (`week`: its Monday, 00:00 UTC), each raised with the
  // change it counts, so a week that is over does not change any more. They name nobody and outlive
  // the threads. Of questions, where a follow-up is a new question: `asked`; `by_mypi`, answered by
  // a MyPi alone; `passed` to the person; `by_person`, answered by them; `taken_back`, a MyPi's
  // answer its person took back. Of work, once for each request: `requested`; `started`;
  // `proposed`, a pull request was opened; `merged`, which only GitHub's own event says, for a team
  // whose connection covers the repository. `proposed_ms` and `merged_ms` add up the time from
  // request to each. No exact sum of these leaves the server.
  //
  // `thread_counts`: which of those sums a thread raised, so that each is raised once for a question
  // (`question`, as in `threads`), however often it moves back and forth, and in which `week`.
  // Through the thread it says how many people stand behind a sum, and a sum with too few is not
  // shown. That is all it is read for. The rows go with their thread; the sums stay.
  //
  // `thread_shown`: what a team's page says of `weeks` weeks, the last of which is `week`, as JSON. It
  // is worked out once, after they are over, and never again (thread-weeks.ts says why).
  //
  // Names of teams and projects from before they were judged (names.ts) lose what nobody can see.
  (db) => {
    for (const [table, none] of [
      ['teams', 'A team'],
      ['projects', 'A project'],
    ] as const)
      for (const row of db.prepare(`SELECT id, name FROM ${table}`).all() as Row[]) {
        const plain = plainName(String(row.name)) || none;
        if (plain !== row.name)
          db.prepare(`UPDATE ${table} SET name = ? WHERE id = ?`).run(plain, String(row.id));
      }
    db.exec(`CREATE TABLE threads(key INTEGER PRIMARY KEY, id TEXT NOT NULL,
        team TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
        asker TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL, project TEXT, title TEXT NOT NULL, state TEXT NOT NULL,
        created INTEGER NOT NULL, updated INTEGER NOT NULL,
        asker_seq INTEGER NOT NULL, owner_seq INTEGER NOT NULL,
        asker_seen INTEGER NOT NULL DEFAULT 0, owner_seen INTEGER NOT NULL DEFAULT 0,
        told INTEGER NOT NULL DEFAULT 0,
        hidden INTEGER NOT NULL DEFAULT 0, question INTEGER NOT NULL DEFAULT 1, pull TEXT,
        UNIQUE(id, asker));
      CREATE INDEX threads_asker ON threads(asker, asker_seq);
      CREATE INDEX threads_owner ON threads(owner, owner_seq);
      CREATE INDEX threads_team ON threads(team);
      CREATE INDEX threads_pull ON threads(pull) WHERE pull IS NOT NULL;
      CREATE TABLE thread_messages(
        thread INTEGER NOT NULL REFERENCES threads(key) ON DELETE CASCADE, id TEXT NOT NULL,
        author TEXT NOT NULL, via TEXT NOT NULL, body TEXT NOT NULL,
        sources TEXT NOT NULL DEFAULT '[]', at INTEGER NOT NULL, PRIMARY KEY(thread, id));
      CREATE TABLE thread_taken(
        thread INTEGER NOT NULL REFERENCES threads(key) ON DELETE CASCADE, id TEXT NOT NULL,
        author TEXT NOT NULL, PRIMARY KEY(thread, id));
      CREATE TABLE thread_claims(
        thread INTEGER PRIMARY KEY REFERENCES threads(key) ON DELETE CASCADE,
        token TEXT NOT NULL REFERENCES tokens(id) ON DELETE CASCADE,
        stamp INTEGER NOT NULL, rules TEXT NOT NULL, reads TEXT NOT NULL,
        until INTEGER NOT NULL);
      CREATE INDEX thread_claims_token ON thread_claims(token);
      CREATE TABLE team_agents(team TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
        user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "on" INTEGER NOT NULL, answers INTEGER NOT NULL, code INTEGER NOT NULL,
        work INTEGER NOT NULL, stamp INTEGER NOT NULL, rules TEXT NOT NULL, at INTEGER NOT NULL,
        PRIMARY KEY(team, user));
      CREATE INDEX team_agents_user ON team_agents(user);
      CREATE TABLE thread_numbers(
        user TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, seq INTEGER NOT NULL);
      CREATE TABLE thread_log(id INTEGER PRIMARY KEY, at INTEGER NOT NULL, actor TEXT,
        action TEXT NOT NULL, team TEXT NOT NULL);
      CREATE TABLE thread_gone(user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        id TEXT NOT NULL, seq INTEGER NOT NULL, started INTEGER, PRIMARY KEY(user, id));
      CREATE INDEX thread_gone_seq ON thread_gone(user, seq);
      CREATE TABLE thread_weeks(team TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
        week INTEGER NOT NULL,
        asked INTEGER NOT NULL DEFAULT 0, by_mypi INTEGER NOT NULL DEFAULT 0,
        passed INTEGER NOT NULL DEFAULT 0, by_person INTEGER NOT NULL DEFAULT 0,
        taken_back INTEGER NOT NULL DEFAULT 0, requested INTEGER NOT NULL DEFAULT 0,
        started INTEGER NOT NULL DEFAULT 0, proposed INTEGER NOT NULL DEFAULT 0,
        proposed_ms INTEGER NOT NULL DEFAULT 0, merged INTEGER NOT NULL DEFAULT 0,
        merged_ms INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(team, week));
      CREATE TABLE thread_counts(
        thread INTEGER NOT NULL REFERENCES threads(key) ON DELETE CASCADE,
        question INTEGER NOT NULL, sum TEXT NOT NULL, week INTEGER NOT NULL,
        PRIMARY KEY(thread, question, sum));
      CREATE TABLE thread_shown(team TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
        week INTEGER NOT NULL, weeks INTEGER NOT NULL, shown TEXT NOT NULL,
        PRIMARY KEY(team, week, weeks));`);
  },
  // 0.35.1: the front door (additive: a new table, a nullable column, three indexes).
  //
  // `contacts`: what someone wrote through "Reach out" (contacts.ts): who they are, how many people they
  // are (`people`), whether they want MyPi Cloud or a server of their own (`place`), and their words.
  // Only an operator reads them. Never the network address it came from. `answered` is when an
  // operator marked it so. A row goes 90 days after that, and a year after it came in any case.
  //
  // `teams.people_max`: how many people this team may have, when an operator raised it (teams.ts). Null:
  // as many as any team.
  //
  // The indexes keep what one person's call costs apart from how much everybody keeps here, now that
  // anyone may make an account. `records_author` holds the size of each record too: what an account
  // stores in all is added up from it alone (room.ts), and whether someone wrote anything yet is
  // looked up in it. `tokens_user`: a person's sign-ins. `applied_at`: each push drops the answers
  // that are past their 30 days, which read every row until now.
  (db) =>
    db.exec(`CREATE TABLE contacts(id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL,
        company TEXT NOT NULL, people TEXT NOT NULL, place TEXT NOT NULL,
        message TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, answered INTEGER);
      ALTER TABLE teams ADD COLUMN people_max INTEGER;
      CREATE INDEX records_author ON records(author, length(CAST(data AS BLOB)));
      CREATE INDEX tokens_user ON tokens(user);
      CREATE INDEX applied_at ON applied(at);`),
  // 0.35.7: what stays out when a project goes to a team (additive: a new table).
  //
  // `left_behind`: the last state of a note that was out of use, so that it did not go along (`leaveBehind` in
  // records.ts). Only its person's own computers get it, just before they hear that the note is gone from there. One that
  // was asleep would go on using what they corrected or marked wrong on another. A row goes after 30 days, or with the
  // project, or with the account (by hand in code: deleting one only renames its row in `users`).
  (db) =>
    db.exec(`CREATE TABLE left_behind(project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        uid TEXT NOT NULL, user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        version INTEGER NOT NULL, data TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(project, uid));
      CREATE INDEX left_behind_user ON left_behind(user);
      CREATE INDEX left_behind_at ON left_behind(at);`),
  // 0.35.8: `mypi cloud off` holds on all of a person's computers (additive: a new table and a new column).
  //
  // `switches`: one row for each project that somebody switched off (`off` is 1), or on again. `mark` is a
  // fingerprint of their account's id and the project's key (`projectMark` in the protocol), so the address of what
  // they did not want here is not kept. `at` is when they said so. While a switch is off, no such project is made
  // in their private workspace (switches.ts). `floor` is the highest version that a record of the project had in their
  // own project (`me:`). The rows go with the account, by hand in code: deleting one only renames its row in `users`.
  //
  // `records.times`: when each part of a note was changed last (`PartTimes` in the protocol), only in a private workspace.
  // When a project comes back there, its person's computers bring what they have in any order, and of each part the newer
  // one counts.
  (db) =>
    db.exec(`CREATE TABLE switches(user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        mark TEXT NOT NULL, off INTEGER NOT NULL, at INTEGER NOT NULL, floor INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(user, mark));
      ALTER TABLE records ADD COLUMN times TEXT;`),
  // 0.36: a team's board (STEP4, additive: new tables).
  //
  // `goals`: one row for each goal of a team's project. `n` is its number in its team, which people call it by. `check_` is
  // when it is done (`GoalCheck` in the protocol), `origin` where it came from. `run`, `branch`, `passed` and `failed` are
  // what its owner's computer told: which run works on it, the branch, and whether this one check passed. Never what a
  // command printed. `pull` is its pull request as GitHub told it: number, state, newest commit. `done` and `aside` say how
  // it ended, and who set it aside. The column of its card is kept nowhere. `seq` grows with every change of any goal here.
  // Not a cascade from `users`: deleting an account only renames that row, so its goals are freed by hand (goal-store.ts).
  //
  // `goal_events`: what happened to it, at most 100 lines. `goal_follows`: who wants to hear when it is done.
  // `goal_gone`: ids of deleted goals, so that a computer that was off removes its copy. `goal_numbers`: the last number
  // given in a project. No number is given twice, and none tells of a project somebody is not in.
  //
  // `file_yes`: who said yes to names of files going here, for one project. `file_touches`: the name of a file somebody's
  // agent was about to change, when, and for which goal. Never its content. A name goes after three days, or at once when
  // its person takes the yes back, and nobody without a yes there reads one.
  (db) =>
    db.exec(`CREATE TABLE goals(id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        n INTEGER NOT NULL, text TEXT NOT NULL, why TEXT, check_ TEXT NOT NULL, origin TEXT NOT NULL,
        author TEXT NOT NULL, owner TEXT, offered TEXT, taken INTEGER, run TEXT, branch TEXT, passed TEXT,
        failed TEXT, pull TEXT, done TEXT, aside TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL,
        seq INTEGER NOT NULL);
      CREATE INDEX goals_project ON goals(project, seq);
      CREATE INDEX goals_author ON goals(author, created);
      CREATE INDEX goals_owner ON goals(owner) WHERE owner IS NOT NULL;
      CREATE INDEX goals_branch ON goals(branch) WHERE branch IS NOT NULL;
      CREATE TABLE goal_events(id INTEGER PRIMARY KEY, goal TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
        at INTEGER NOT NULL, what TEXT NOT NULL, who TEXT, detail TEXT);
      CREATE INDEX goal_events_goal ON goal_events(goal, id);
      CREATE TABLE goal_follows(goal TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
        user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, PRIMARY KEY(goal, user));
      CREATE INDEX goal_follows_user ON goal_follows(user);
      CREATE TABLE goal_gone(id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        author TEXT NOT NULL, created INTEGER NOT NULL, seq INTEGER NOT NULL);
      CREATE INDEX goal_gone_project ON goal_gone(project, seq);
      CREATE INDEX goal_gone_author ON goal_gone(author, created);
      CREATE TABLE goal_numbers(project TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE, n INTEGER NOT NULL);
      CREATE TABLE file_yes(project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, at INTEGER NOT NULL, PRIMARY KEY(project, user));
      CREATE TABLE file_touches(project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, path TEXT NOT NULL, at INTEGER NOT NULL,
        goal TEXT, PRIMARY KEY(project, user, path));
      CREATE INDEX file_touches_user ON file_touches(user);
      CREATE INDEX file_touches_at ON file_touches(at);`),
  // 0.39: your default computer (STEP2B A6, additive: a nullable column). `users.default_link` is the id of one of this
  // person's links (remote use), where the dashboard starts work unless they pick another. Only they read it. It is
  // cleared when that link goes (default-computer.ts). Experts need no step: they are records of kind `expert`.
  (db) => db.exec('ALTER TABLE users ADD COLUMN default_link TEXT'),
];
/** Steps that rebuild tables: foreign keys off before them, a foreign-key check inside. */
const REBUILDS = new Set([1]);
/** The schema version this code reads and writes. */
export const SCHEMA_VERSION = STEPS.length;
/**
 * The oldest schema whose code may use data this code writes. Leave it alone for an additive step
 * (new tables, nullable columns, indexes): the release before still runs, and a rollback needs no
 * restore. Raise it for a step older code cannot live with. Rules: AGENTS.md.
 */
export const SCHEMA_COMPAT = 2;
const RELEASE = `MyPi server ${SERVER_VERSION}`;
const userVersion = (db: Db) =>
  Number((db.prepare('PRAGMA user_version').get() as Row).user_version);
/** Why this code must not use the data (a newer release moved it on), or null. */
export function schemaProblem(db: Db): string | null {
  if (userVersion(db) === 0) return null;
  const compat = getMeta<number>(db, 'compat') ?? 0;
  if (compat <= SCHEMA_VERSION) return null;
  const by = getMeta<{ release: string }>(db, 'schema_by');
  return `This server's data was upgraded by ${by?.release ?? 'a newer MyPi server'}. This server (${RELEASE}) cannot use it.`;
}
/** Copies taken before migrations, oldest first. */
function copiesBefore(dir: string) {
  const backups = join(dir, 'backups');
  if (!existsSync(backups)) return [];
  // By time, not name: after a restore, a later migration can start from a lower version.
  return readdirSync(backups)
    .filter((n) => n.startsWith('server-before-v') && n.endsWith('.sqlite'))
    .map((n) => join(backups, n))
    .map((path) => ({ path, at: statSync(path).mtimeMs }))
    .sort((a, b) => a.at - b.at)
    .map((c) => c.path);
}
/** The newest copy from before a migration (what `restore` and a failed deploy go back to). */
export const lastCopyBefore = (dir: string) => copiesBefore(dir).at(-1) ?? null;
/**
 * The copy to go back to for a release whose schema is `schema`: the newest one taken after
 * `since` that this release can open. An upgrade that failed half-way can leave a later copy
 * taken half-way; that one is skipped.
 */
export function copyFor(dir: string, schema: number | undefined, since = 0): string | null {
  const copies = copiesBefore(dir).filter((path) => statSync(path).mtimeMs >= since);
  if (schema === undefined) return copies.at(-1) ?? null;
  const fits = copies.filter((path) => {
    const copy = new DatabaseSync(path, { readOnly: true });
    try {
      return userVersion(copy) <= schema;
    } finally {
      copy.close();
    }
  });
  return fits.at(-1) ?? null;
}
/**
 * Bring the database up to this code's schema: refuse data a newer release made unusable, copy
 * the database before the first step (a failed copy means no migration), run each step in its own
 * write transaction re-reading the version inside it, and record compat, who wrote the schema and
 * the data epoch with the last step.
 */
function migrate(db: Db, dir: string) {
  const problem = schemaProblem(db);
  if (problem)
    throw new UserError(
      problem,
      `Install that release or a newer one${lastCopyBefore(dir) ? `, or restore the copy from before the upgrade: ${lastCopyBefore(dir)}` : ''}.`,
    );
  const start = userVersion(db);
  if (start > 0 && start < SCHEMA_VERSION) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    copyDatabase(
      db,
      join(dir, 'backups', `server-before-v${start}-${stamp}-${process.pid}.sqlite`),
    );
    for (const old of copiesBefore(dir).slice(0, -5)) rmSync(old, { force: true });
  }
  const record = () => {
    setMeta(db, 'compat', Math.max(getMeta<number>(db, 'compat') ?? 0, SCHEMA_COMPAT));
    setMeta(db, 'schema_by', { release: RELEASE, schema: SCHEMA_VERSION });
    if (!getMeta<string>(db, 'epoch')) setMeta(db, 'epoch', newEpoch());
  };
  db.exec('PRAGMA busy_timeout=60000');
  try {
    for (let v = start; v < SCHEMA_VERSION; v++) {
      if (REBUILDS.has(v)) db.exec('PRAGMA foreign_keys=OFF');
      transaction(db, () => {
        if (userVersion(db) > v) return; // done by another process meanwhile
        STEPS[v]!(db);
        if (REBUILDS.has(v)) {
          const broken = db.prepare('PRAGMA foreign_key_check').all();
          if (broken.length)
            throw new Error(
              `The upgrade would break ${broken.length} links between rows; nothing changed.`,
            );
        }
        db.exec(`PRAGMA user_version=${v + 1}`);
        if (v + 1 === SCHEMA_VERSION) record();
      });
    }
    // Data already at this schema, from before compat and the epoch existed.
    if (getMeta<number>(db, 'compat') === undefined || !getMeta<string>(db, 'epoch'))
      transaction(db, () => record());
  } finally {
    db.exec('PRAGMA busy_timeout=5000');
  }
}
/**
 * Held for as long as a server uses this data folder; the OS lets go when the process ends, even
 * after a crash. `restore` takes it, so it never replaces data a running server is using.
 */
export function holdLock(dir: string): { release(): void } | null {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = new DatabaseSync(join(dir, 'server.lock'));
  lock.exec('PRAGMA busy_timeout=0');
  try {
    lock.exec('BEGIN EXCLUSIVE');
  } catch {
    lock.close();
    return null;
  }
  return {
    release() {
      try {
        lock.exec('ROLLBACK');
      } finally {
        lock.close();
      }
    },
  };
}
/** How far numbers jump in a restore: past any that were given out since the copy. */
const JUMP = 1_000_000_000;
/**
 * Put a copy back in place of the server's data. Only with no server running (the lock). The
 * current data is copied aside first. Record numbers, everyone's thread numbers and those of goals jump far ahead,
 * so clients that saw higher numbers before still receive what comes next, and the epoch changes,
 * so clients from 0.16 on pull everything again and resend what the copy lacks. What was taken away
 * since the copy stays taken away (restore-keep.ts). When that cannot be read, the restore stands all the
 * same, and `gaveBack` says why: whoever lost access since the copy has it again.
 */
export function restoreFrom(
  dir: string,
  copy: string,
): { aside: string | null; epoch: string; gaveBack: string | null } {
  const lock = holdLock(dir);
  if (!lock)
    throw new UserError(
      'A server is using this data folder.',
      'Stop it first: press Ctrl+C where it runs, or stop its service.',
    );
  try {
    const check = new DatabaseSync(copy, { readOnly: true });
    try {
      const ok = (check.prepare('PRAGMA integrity_check').get() as Row).integrity_check;
      if (ok !== 'ok') throw new UserError(`${copy} is damaged (${String(ok)}).`);
    } finally {
      check.close();
    }
    const file = join(dir, 'server.sqlite');
    let aside: string | null = null;
    if (existsSync(file)) {
      const current = new DatabaseSync(file);
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      aside = copyDatabase(current, join(dir, 'backups', `server-before-restore-${stamp}.sqlite`));
      current.close();
    }
    // The old journal must never meet the restored file.
    for (const extra of ['-wal', '-shm']) rmSync(`${file}${extra}`, { force: true });
    const tmp = `${file}.${process.pid}.restore.tmp`;
    copyFileSync(copy, tmp);
    renameSync(tmp, file);
    const db = openDb(dir);
    const epoch = newEpoch();
    transaction(db, () => {
      db.prepare('UPDATE sqlite_sequence SET seq = seq + ? WHERE name = ?').run(JUMP, 'audit');
      db.prepare('UPDATE thread_numbers SET seq = seq + ?').run(JUMP);
      setMeta(db, 'thread_base', (getMeta<number>(db, 'thread_base') ?? 0) + JUMP);
      setMeta(db, 'goal_seq', (getMeta<number>(db, 'goal_seq') ?? 0) + JUMP);
      setMeta(db, 'epoch', epoch);
      setMeta(db, 'restored', { from: copy, at: Date.now() });
      // Computers know more of those notes by now than the copy does (`lastState` in records.ts).
      db.exec('DELETE FROM left_behind');
    });
    let gaveBack: string | null = null;
    try {
      if (aside) keepTaken(db, aside);
    } catch (error) {
      gaveBack = error instanceof Error ? error.message : String(error);
    }
    db.close();
    return { aside, epoch, gaveBack };
  } finally {
    lock.release();
  }
}
/** A new data epoch: it changes only when the data is restored from a copy. */
export const newEpoch = () => randomBytes(8).toString('hex');
/**
 * Open a server's database for an admin command. Unlike `openDb` it never creates one and never
 * upgrades one: only starting the server does that. Returns why not, in words, when it cannot.
 */
export function openExisting(dir: string): Db | 'missing' | 'old' {
  const file = join(dir, 'server.sqlite');
  if (!existsSync(file)) return 'missing';
  return storedVersion(file) < SCHEMA_VERSION ? 'old' : openDb(dir);
}
/** The schema version of a database file, read without changing the file or its folder. */
function storedVersion(file: string): number {
  // With a journal next to it (a running server), ask SQLite: the newest header may be in there.
  if (existsSync(`${file}-wal`)) {
    const probe = new DatabaseSync(file, { readOnly: true });
    try {
      return Number((probe.prepare('PRAGMA user_version').get() as Row).user_version);
    } finally {
      probe.close();
    }
  }
  // Otherwise read it from the file's header. Opening the file would leave journal files behind.
  const head = Buffer.alloc(64);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, head, 0, 64, 0);
  } finally {
    closeSync(fd);
  }
  return head.readUInt32BE(60);
}
export function openDb(dir: string): Db {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, 'server.sqlite');
  // Only for the server's own user, also in a folder that others may look into (0.35.5). SQLite gives the files
  // beside it the same mode.
  if (!existsSync(file)) closeSync(openSync(file, 'a', 0o600));
  const db = new DatabaseSync(file);
  // The wait first (switching to WAL needs a lock). FULL: a client clears its outbox once the
  // server answers, so an acknowledged write must survive a power loss.
  db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
  try {
    migrate(db, dir);
  } catch (error) {
    db.close();
    throw error;
  }
  // What is deleted is overwritten, and not only marked as free (0.35.4).
  db.exec('PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON;');
  return db;
}
/**
 * What is deleted leaves the search index too (0.35.4). It kept the words of a deleted note, in their order, until it
 * happened to be written anew, and every copy took them along. Once for each data folder, at a server's start: the
 * file is written anew, without what was deleted in it before, and then the index, as its rows follow the records'.
 */
export function forgetWords(db: Db): void {
  const set = "SELECT 1 FROM notes_fts_config WHERE k = 'secure-delete' AND v = 1";
  if (db.prepare(set).get()) return;
  // A new server has nothing to forget.
  if (db.prepare('SELECT 1 FROM audit LIMIT 1').get()) db.exec('VACUUM');
  transaction(db, () =>
    db.exec(`
      DROP TABLE notes_fts;
      CREATE VIRTUAL TABLE notes_fts USING fts5(text);
      INSERT INTO notes_fts(notes_fts, rank) VALUES('secure-delete', 1);
      INSERT INTO notes_fts(rowid, text) SELECT rowid, json_extract(data, '$.text') FROM records
        WHERE kind = 'note' AND deleted = 0;`),
  );
}
/**
 * Cut the write-ahead file. It keeps each page as it was before a change, and so what someone just deleted. While
 * another program reads the data nothing happens: the next time does it.
 */
export function cutLog(db: Db): void {
  db.exec('PRAGMA busy_timeout=0');
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } finally {
    db.exec('PRAGMA busy_timeout=5000');
  }
}
export { getMeta, setMeta, transaction };
export const now = () => Date.now();
const heard = new WeakMap<Db, (actor: string) => void>();
/** Hear of each line that is written to a log of what people do, by who did it (share.ts). */
export const onLine = (db: Db, hear: (actor: string) => void) => void heard.set(db, hear);
/** Say that a line about this person was written. */
export const lineWritten = (db: Db, actor: string | null) => {
  if (actor) heard.get(db)?.(actor);
};
/** One row of the audit log; its seq also orders records. */
export function audit(
  db: Db,
  actor: string | null,
  action: string,
  fields: { project?: string | null; target?: string | null; detail?: unknown } = {},
): number {
  const row = db
    .prepare(
      'INSERT INTO audit(at, actor, project, action, target, detail) VALUES (?, ?, ?, ?, ?, ?) RETURNING seq',
    )
    .get(
      now(),
      actor,
      fields.project ?? null,
      action,
      fields.target ?? null,
      fields.detail === undefined ? null : JSON.stringify(fields.detail),
    ) as Row;
  lineWritten(db, actor);
  return Number(row.seq);
}
/**
 * The log keeps who made and deleted something, and when. What it was called goes with it (0.35.1): these
 * run before its rows do. A project merged into it goes too, and a team's projects with their team.
 */
export const unnameProject = (db: Db, project: string) =>
  db
    .prepare(
      `UPDATE audit SET detail = NULL WHERE action IN ('project.create', 'project.key')
         AND project IN (SELECT id FROM projects WHERE id = ?1 OR merged_into = ?1)`,
    )
    .run(project);
export function unnameTeam(db: Db, team: string) {
  for (const { id } of db.prepare('SELECT id FROM projects WHERE team = ?').all(team) as Row[])
    unnameProject(db, String(id));
  db.prepare(
    "UPDATE audit SET detail = NULL WHERE project IS NULL AND target = ? AND action = 'team.create'",
  ).run(team);
}
/** The same for what a release from before 0.35.1 deleted. Run at each start: it reads the whole log. */
export const unnameGone = (db: Db) =>
  db.exec(`UPDATE audit SET detail = NULL WHERE detail IS NOT NULL AND (
      (action IN ('project.create', 'project.key') AND project NOT IN (SELECT id FROM projects))
      OR (action IN ('team.create', 'team.delete') AND target NOT IN (SELECT id FROM teams))
      OR (action = 'device.add' AND actor IN (SELECT id FROM users WHERE email = 'deleted-' || id)))`);
/** What a computer is told whose times are ahead of this server's (0.35), with the code `CLOCK_AHEAD`. */
export const CLOCK_WORDS = 'The clock of this computer is ahead. Set it right, then sync again.';
export interface Settings {
  name: string;
  url: string;
}
export const settings = (db: Db): Settings => ({
  name: getMeta<string>(db, 'name') ?? 'MyPi team',
  url: getMeta<string>(db, 'url') ?? '',
});
export function userById(db: Db, id: string) {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id) as Row | undefined;
}
export function userByEmail(db: Db, email: string) {
  return db.prepare('SELECT * FROM users WHERE email = ?').get(email.trim()) as Row | undefined;
}
export function role(db: Db, project: string, user: string): 'owner' | 'member' | null {
  const row = db
    .prepare('SELECT role FROM members WHERE project = ? AND user = ?')
    .get(project, user) as Row | undefined;
  return row ? (String(row.role) as 'owner' | 'member') : handbookRole(db, project, user);
}
/**
 * Who reads a team's handbook (0.20): the team's owners and admins, everyone in an open team, and
 * anyone in at least one of its projects (a guest invited to one project too: the handbook is
 * recalled in that project). Owners and admins act as the handbook's owners (they remove anyone's
 * note). Nothing is kept per person, so nothing can drift. `readersOf` says the same from the
 * project's side: change both together (tests/platform/live.test.ts holds them to each other).
 */
const HANDBOOK_READERS = `tm.role IN ('owner','admin') OR (tm.user IS NOT NULL AND t.open = 1) OR EXISTS (
  SELECT 1 FROM members m JOIN projects q ON q.id = m.project
  WHERE q.team = p.team AND m.user = ? AND q.remote NOT LIKE 'handbook:%')`;
function handbookRole(db: Db, project: string, user: string): 'owner' | 'member' | null {
  const row = db
    .prepare(
      `SELECT tm.role FROM projects p JOIN teams t ON t.id = p.team
       LEFT JOIN team_members tm ON tm.team = p.team AND tm.user = ?
       WHERE p.id = ? AND p.remote LIKE 'handbook:%' AND t.personal = 0 AND (${HANDBOOK_READERS})`,
    )
    .get(user, project, user) as Row | undefined;
  if (!row) return null;
  return row.role === 'owner' || row.role === 'admin' ? 'owner' : 'member';
}
/**
 * Everyone `role` gives a role in a project, in one query: its members, and for a team's handbook
 * its readers. So telling them of a change costs the size of the team, not one check for each
 * person connected to the server.
 */
export function readersOf(db: Db, project: string): Set<string> {
  const rows = db
    .prepare(
      `SELECT user FROM members WHERE project = ?1
       UNION SELECT tm.user FROM projects p JOIN teams t ON t.id = p.team
         JOIN team_members tm ON tm.team = p.team
         WHERE p.id = ?1 AND p.remote LIKE 'handbook:%' AND t.personal = 0
           AND (tm.role IN ('owner','admin') OR t.open = 1)
       UNION SELECT m.user FROM projects p JOIN teams t ON t.id = p.team
         JOIN projects q ON q.team = p.team AND q.remote NOT LIKE 'handbook:%'
         JOIN members m ON m.project = q.id
         WHERE p.id = ?1 AND p.remote LIKE 'handbook:%' AND t.personal = 0`,
    )
    .all(project) as Row[];
  return new Set(rows.map((row) => String(row.user)));
}
/**
 * The projects a person's computers sync: those they are a member of, and their teams' handbooks.
 * A client older than API 3 knows only git addresses: your own `me:` project, handbooks and the
 * other keys of 0.20 are left out for it.
 */
export function memberProjects(
  db: Db,
  user: string,
  api = 3,
  /** Also projects merged into another (0.25): pulls keep them until each computer follows. */
  merged = false,
): string[] {
  const direct = (
    db
      .prepare(
        `SELECT m.project FROM members m JOIN projects p ON p.id = m.project
         WHERE m.user = ?${merged ? '' : ' AND p.merged_into IS NULL'}`,
      )
      .all(user) as Row[]
  ).map((r) => String(r.project));
  const handbooks = (
    db
      .prepare(
        `SELECT p.id FROM projects p JOIN teams t ON t.id = p.team
         LEFT JOIN team_members tm ON tm.team = p.team AND tm.user = ?
         WHERE p.remote LIKE 'handbook:%' AND t.personal = 0 AND (${HANDBOOK_READERS})`,
      )
      .all(user, user) as Row[]
  ).map((r) => String(r.id));
  const all = [...new Set([...direct, ...handbooks])];
  if (api >= 3) return all;
  const remotes = db.prepare('SELECT remote FROM projects WHERE id = ?');
  return all.filter((id) => {
    const row = remotes.get(id) as Row | undefined;
    return !!row && keyKind(String(row.remote)) === 'address';
  });
}
