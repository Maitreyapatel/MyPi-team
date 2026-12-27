// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
/** The MyPi team server: accounts, projects, invites and sync for one team. */
export { serverCli, serverDir, type CliOptions } from './admin.js';
export { errorMessage, UserError } from './lib.js';
export { startServer, type ServerOptions } from './main.js';
export { createPlatform, installUrlOk, type PlatformOptions } from './platform.js';
export { ROUTES, matchRoute } from './api.js';
export type { Ctx, Route } from './ctx.js';
export { limited } from './ctx.js';
export { SERVER_VERSION } from './version.js';
export { createInvite } from './auth.js';
export { openDb, SCHEMA_COMPAT, SCHEMA_VERSION } from './db.js';
export { exportTeam, type TeamExport } from './export.js';
export { QUOTA } from './teams.js';
export type { Mode } from './ctx.js';
export { APP_ROUTES } from './app-api.js';
export { newestNotes } from './app-data.js';
export { memoryOverview } from './memory.js';
export { codeUsable, createCode, createUser, issueToken, provision, redeemCode } from './auth.js';
export { createTeam, ensurePersonal, joinTeam, teamsOf } from './teams.js';
