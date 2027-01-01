// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
/** What step 18 of the data adds (0.36, a team's board). The tests of older data name all that is new since then. */
export const STEP_18 = [
  'index file_touches_at',
  'index file_touches_user',
  'index goal_events_goal',
  'index goal_follows_user',
  'index goal_gone_author',
  'index goal_gone_project',
  'index goals_author',
  'index goals_branch',
  'index goals_owner',
  'index goals_project',
  'table file_touches',
  'table file_yes',
  'table goal_events',
  'table goal_follows',
  'table goal_gone',
  'table goal_numbers',
  'table goals',
];
/**
 * What step 19 adds (0.39, the default computer): a column of `users`, and no table. A table's words as they were before it,
 * for the tests of older data.
 */
export const beforeStep19 = (name: string, sql: string | undefined) =>
  name === 'table users' ? sql?.replace(', default_link TEXT)', ')') : sql;
