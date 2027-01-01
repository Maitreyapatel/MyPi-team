// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// What goes with an account when it is deleted at the terminal, or when a restore brought it back (0.35).
// The dashboard's own way (`deleteAccount` in app-api.ts) also tells the computers of others.
import { audit, ORG, unnameTeam, type Db, type Row } from './db.js';
import { FORMER_MEMBER, forgetAuthorCards, forgetNameInCards } from './github-cards.js';
import {
  forgetConnector,
  forgetOwnAccounts,
  forgetUncounted,
  forgetUnusedInstallations,
} from './github-installations.js';
import { forgetNameInRuns, forgetProject, tellName } from './records.js';
import { deleteTeam } from './teams.js';
import { forgetAccountGoals } from './goal-store.js';
import { forgetAccountThreads } from './thread-store.js';

/**
 * Delete an account. Its private workspace goes with everything in it: notes about its person and their
 * session summaries too. Notes they shared stay with their teams; their name and email go. Run it
 * in a transaction.
 */
export function forgetAccount(db: Db, id: string) {
  // Its name leaves the evidence its teams keep, while it is in them: on cards (0.33) and in
  // research results (0.34). This program tells no computer: each hears at its next sync.
  forgetNameInCards(db, id);
  forgetNameInRuns(db, id);
  // Its threads go for both people, in every team (0.35). Each computer hears at its next sync.
  forgetAccountThreads(db, id);
  // What it had on a board is free again (0.36), and the names of files it sent go.
  forgetAccountGoals(db, id);
  for (const team of db
    .prepare('SELECT id FROM teams WHERE created_by = ? AND personal = 1')
    .all(id) as Row[]) {
    for (const p of db
      .prepare('SELECT id FROM projects WHERE team = ?')
      .all(String(team.id)) as Row[])
      forgetProject(db, String(p.id));
    unnameTeam(db, String(team.id));
    db.prepare('DELETE FROM teams WHERE id = ?').run(String(team.id));
  }
  db.prepare(
    "UPDATE users SET name = 'Former member', email = ?, password = NULL, disabled = 1, default_link = NULL WHERE id = ?",
  ).run(`deleted-${id}`, id);
  tellName(db, id);
  for (const table of [
    'tokens',
    'members',
    'team_members',
    'identities',
    'applied',
    'left_behind',
    'switches',
  ])
    db.prepare(`DELETE FROM ${table} WHERE user = ?`).run(id);
  // GitHub connections (0.33): their private workspace's went with it, and those of their
  // own GitHub accounts go from every team. A team keeps the others, no longer naming this
  // person as the one who connected. This program holds no token. A running server drops
  // the token of an installation forgotten here by itself: at the next call for it, and
  // within the hour (`dropForgottenTokens`).
  forgetOwnAccounts(db, id);
  forgetConnector(db, id);
  forgetUnusedInstallations(db);
  forgetUncounted(db);
  // Evidence cards (0.33): posted ones stay with their teams, as notes do; waiting ones go.
  forgetAuthorCards(db, id);
  // The activity log keeps who did what, not the name they had.
  db.prepare(
    `UPDATE audit SET detail = NULL
     WHERE (actor = ?1 AND (action LIKE 'user.%' OR action LIKE 'device.%'))
       OR (target = ?1 AND action LIKE 'member.%')`,
  ).run(id);
  audit(db, null, 'user.delete', { target: id });
}
/**
 * Accounts that were deleted after the copy that this data was restored from (restore-keep.ts): they
 * cannot sign in since, and all of it goes at the server's start. A team that they were alone in
 * went with their account, so it does again.
 */
export function forgetRestored(db: Db) {
  const back = db
    .prepare("SELECT id FROM users WHERE email = 'deleted-' || id AND name != ?")
    .all(FORMER_MEMBER) as Row[];
  for (const { id } of back) {
    const alone = db
      .prepare(
        `SELECT t.id FROM teams t JOIN team_members m ON m.team = t.id AND m.user = ?1
         WHERE t.personal = 0 AND t.id != ?2
           AND NOT EXISTS (SELECT 1 FROM team_members o WHERE o.team = t.id AND o.user != ?1)`,
      )
      .all(String(id), ORG) as Row[];
    for (const team of alone) deleteTeam(db, String(team.id), String(id));
    forgetAccount(db, String(id));
  }
}
