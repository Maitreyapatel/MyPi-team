// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// "Sign in with GitHub" on MyPi Cloud: the two keys of a GitHub OAuth app, and where they are kept.
//
// An operator pastes them on the Operator page (0.35.1), and they work from that moment. Or they are in
// the server's environment (GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET), which wins. What is pasted is
// kept as the GitHub App's key is (github-app.ts): in a file of its own in the data folder that only
// the server's user may read. It is never in the database, so in no daily copy and no export, and never
// in a log line, an audit row, an error or an answer.
//
// The trip to GitHub and back, and what comes of it, is in cloud-pages.ts.
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { baseUrl, fail, type Call, type Ctx, type Route } from './ctx.js';
import { audit, type Db, type Row } from './db.js';
import { Problem, readPrivate, Secret, writePrivate } from './github-app.js';
import { closeToCodes } from './signup.js';

export interface SignInKeys {
  /** The Client ID. GitHub's own pages show it to everyone who signs in. */
  id: string;
  secret: Secret;
  /** Where they came from: the server's environment, or what an operator pasted. */
  source: 'env' | 'file';
}
/** The file in the data folder that holds what an operator pasted. */
export const SIGN_IN_FILE = 'github-signin.json';
/** Where people come back to from GitHub: the address to enter there. */
export const SIGN_IN_CALLBACK = '/auth/github/callback';
/**
 * All that signing in asks GitHub: a token for the code it sent back with the person, who they are, and
 * for a new account their addresses. The privacy page names them (legal.ts).
 */
export const SIGN_IN_CALLS = {
  token: 'https://github.com/login/oauth/access_token',
  user: 'https://api.github.com/user',
  emails: 'https://api.github.com/user/emails',
} as const;
/** A Client ID. A secret is longer than this, so one pasted in its place is not taken, nor shown. */
const ID = /^[\w.-]{8,39}$/;
const SECRET = /^[\x21-\x7e]{20,200}$/;
const fileOf = (dir: string) => join(dir, SIGN_IN_FILE);

/** Whether "Sign in with GitHub" is there: its keys are set, and this is MyPi Cloud. */
export const githubSignIn = (ctx: Pick<Ctx, 'github' | 'mode'>) =>
  !!ctx.github && ctx.mode === 'cloud';

/** The keys: from the environment when it has both, else from the file. Never throws. */
export function loadSignIn(
  dir: string | null,
  env?: { id: string; secret: string } | undefined,
): { keys: SignInKeys | null; problem: string | null } {
  if (env?.id && env.secret)
    return { keys: { id: env.id, secret: new Secret(env.secret), source: 'env' }, problem: null };
  if (!dir || !existsSync(fileOf(dir))) return { keys: null, problem: null };
  try {
    const raw = readPrivate(fileOf(dir), 'the keys for signing in with GitHub');
    let saved: { v?: unknown; id?: unknown; secret?: unknown } = {};
    try {
      saved = (JSON.parse(raw) ?? {}) as typeof saved;
    } catch {
      /* said below: a parser's words can quote the file */
    }
    const { v, id, secret } = saved;
    if (v !== 1 || typeof id !== 'string' || typeof secret !== 'string' || !ID.test(id) || !secret)
      throw new Problem(`The file ${fileOf(dir)} is damaged. Paste the two keys again.`);
    return { keys: { id, secret: new Secret(secret), source: 'file' }, problem: null };
  } catch (error) {
    return {
      keys: null,
      problem:
        error instanceof Problem
          ? error.message
          : 'The keys for signing in with GitHub could not be read.',
    };
  }
}
/** Keep the keys an operator pasted: one file, mode 0600, whole or not at all. */
export function saveSignIn(dir: string, id: string, secret: string) {
  writePrivate(fileOf(dir), `${JSON.stringify({ v: 1, id, secret, created: Date.now() })}\n`);
}
/** Remove them, with whatever a write that was cut off left behind. */
export function forgetSignIn(dir: string) {
  for (const name of readdirSync(dir))
    if (name === SIGN_IN_FILE || (name.startsWith(`${SIGN_IN_FILE}.`) && name.endsWith('.tmp')))
      rmSync(join(dir, name), { force: true });
}

/**
 * Whether GitHub knows these two keys. It is asked to swap a code that cannot be one: with keys it
 * knows it says that the code is bad, else that the keys are. Null: it did not say.
 */
async function githubKnows(
  ctx: Ctx,
  keys: Pick<SignInKeys, 'id' | 'secret'>,
  callback: string,
): Promise<'yes' | 'no' | 'callback' | null> {
  try {
    const res = await ctx.fetch(SIGN_IN_CALLS.token, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({
        client_id: keys.id,
        client_secret: keys.secret.reveal(),
        code: 'mypi-asks-whether-the-keys-are-right',
        redirect_uri: callback,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 404) return 'no';
    const { error } = ((await res.json()) ?? {}) as { error?: unknown };
    if (error === 'bad_verification_code') return 'yes';
    if (error === 'incorrect_client_credentials') return 'no';
    if (error === 'redirect_uri_mismatch') return 'callback';
  } catch {
    /* no answer: the keys are kept, and the page says to try them */
  }
  return null;
}
/** How many people have no password: without GitHub they cannot sign in. */
const onlyGithub = (db: Db) =>
  Number(
    (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM users u WHERE u.disabled = 0 AND u.password IS NULL
           AND EXISTS (SELECT 1 FROM identities i WHERE i.provider = 'github' AND i.user = u.id)`,
        )
        .get() as Row
    ).n,
  );
/** What the Operator page shows. Never the secret, nor how long it is. */
export const signInStatus = (ctx: Ctx, call: Pick<Call, 'req'>) => ({
  set: !!ctx.github,
  source: ctx.github?.source ?? null,
  id: ctx.github?.id ?? null,
  callback: `${baseUrl(ctx, call.req)}${SIGN_IN_CALLBACK}`,
  problem: ctx.githubProblem,
  /** People who would be locked out if it went. */
  only: onlyGithub(ctx.db),
});

const operator = (call: Call) => {
  if (!call.user.operator) fail(404, 'Not found.');
};
const each = {
  path: 'admin/github-signin',
  auth: 'web' as const,
  scope: 'self' as const,
  modes: ['cloud' as const],
};
/** The folder to write in; else why it cannot be done from here. */
function folderFor(ctx: Ctx): string {
  if (ctx.github?.source === 'env')
    return fail(
      409,
      'The keys come from the server’s settings file, which wins. Change them there.',
    );
  return ctx.dir ?? fail(409, 'This server has no data folder to keep the keys in.');
}
export const GITHUB_SIGNIN_ROUTES: Route[] = [
  {
    ...each,
    method: 'GET',
    run(ctx, call) {
      operator(call);
      return signInStatus(ctx, call);
    },
  },
  {
    // Set the keys, or put others in their place. As careful as the GitHub App's button: an operator's
    // own page only, and ten tries a minute.
    ...each,
    method: 'POST',
    limit: 10,
    limitKey: ({ user }) => `github-signin:${String(user.id)}`,
    async run(ctx, call) {
      operator(call);
      const dir = folderFor(ctx);
      const id = String(call.body.id ?? '').trim();
      const secret = String(call.body.secret ?? '').trim();
      // No word of what was typed goes into an answer: it may be the secret in the wrong box.
      if (!ID.test(id))
        fail(400, 'That is not a Client ID. Copy it again from the app’s page on GitHub.');
      if (!SECRET.test(secret) || secret === id)
        fail(400, 'That is not a Client secret. Copy it again from the app’s page on GitHub.');
      const known = await githubKnows(
        ctx,
        { id, secret: new Secret(secret) },
        `${baseUrl(ctx, call.req)}${SIGN_IN_CALLBACK}`,
      );
      if (known === 'no')
        fail(400, 'GitHub does not know these two keys. Copy both again from the app’s page.');
      if (known === 'callback')
        fail(400, 'The app on GitHub has another callback address. Enter the one above there.');
      const replaced = !!ctx.github;
      try {
        saveSignIn(dir, id, secret);
      } catch {
        fail(503, 'The server could not write the file for the keys. Nothing was changed.');
      }
      // Read back what was written: from now on the server uses just what a restart would.
      const loaded = loadSignIn(dir);
      if (!loaded.keys) {
        // The ones that worked until now stay, for the next start too.
        if (ctx.github) saveSignIn(dir, ctx.github.id, ctx.github.secret.reveal());
        else forgetSignIn(dir);
        fail(503, 'The keys that were written do not load. Nothing was changed.');
      }
      ctx.github = loaded.keys;
      ctx.githubProblem = null;
      audit(ctx.db, String(call.user.id), 'github.signin.set', { detail: { replaced } });
      return { ...signInStatus(ctx, call), checked: known === 'yes' };
    },
  },
  {
    // Remove them. Open sign-up rests on GitHub, so it goes back to codes in the same step.
    ...each,
    method: 'DELETE',
    run(ctx, call) {
      operator(call);
      const dir = folderFor(ctx);
      const by = String(call.user.id);
      forgetSignIn(dir);
      ctx.github = null;
      ctx.githubProblem = null;
      audit(ctx.db, by, 'github.signin.remove');
      return { ...signInStatus(ctx, call), closed: closeToCodes(ctx.db, by) };
    },
  },
];
