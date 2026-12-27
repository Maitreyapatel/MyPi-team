// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Who runs this server, where to write to them, and whose law the terms follow (0.35.1): the privacy page
// and the terms say it. An operator fills them in on the Operator page. None has a default. Sign-up is not opened to
// everyone before there is a name (signup.ts): people must be able to read whom they trust with this.
import { fail, type Call, type Ctx, type Route } from './ctx.js';
import { audit, transaction, type Db } from './db.js';
import { getMeta, setMeta, SIGNUP, WHO_RUNS } from './lib.js';
import { isPlainName } from './names.js';

export interface WhoRuns {
  /** A person or an organisation. Empty: not said yet. */
  name: string;
  /** An email address or an https address. Empty: the Reach out form. */
  write: string;
  /** The state or country whose law the terms follow, such as "Oregon, USA". Empty: where that person lives. */
  law: string;
}
export const whoRuns = (db: Db): WhoRuns => ({
  name: '',
  write: '',
  law: '',
  ...getMeta<Partial<WhoRuns>>(db, WHO_RUNS),
});

const EMAIL = /^[\w.+-]{1,64}@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}$/;
/** An address to write to as a link: a mail address, or a page that starts with https. */
function linkOf(write: string): string | null {
  if (write.length > 200 || !isPlainName(write)) return null;
  if (EMAIL.test(write)) return `mailto:${write}`;
  if (!/^https:\/\//i.test(write) || !URL.canParse(write)) return null;
  const url = new URL(write);
  return url.username || url.password ? null : url.toString();
}
/** Where to write: what the page shows, and where it leads. Null: nothing was said, and no form is here. */
export function whereToWrite(ctx: Pick<Ctx, 'db' | 'mode'>): { text: string; href: string } | null {
  const { write } = whoRuns(ctx.db);
  const href = write && linkOf(write);
  if (href) return { text: write, href };
  // The form is on MyPi Cloud only (contacts.ts).
  return ctx.mode === 'cloud' ? { text: 'Reach out', href: '/contact' } : null;
}

const operator = (call: Call) => {
  if (!call.user.operator) fail(404, 'Not found.');
};
export const WHO_RUNS_ROUTES: Route[] = [
  {
    method: 'POST',
    path: 'admin/who-runs',
    auth: 'web',
    scope: 'self',
    run(ctx, call): WhoRuns {
      operator(call);
      const next = {
        name: String(call.body.name ?? '').trim(),
        write: String(call.body.write ?? '').trim(),
        law: String(call.body.law ?? '').trim(),
      };
      if (next.name.length > 100 || !isPlainName(next.name))
        fail(400, 'Give a name of up to 100 characters that people can see.');
      if (next.law.length > 100 || !isPlainName(next.law))
        fail(400, 'Give the state or country in up to 100 characters that people can see.');
      if (next.write && !linkOf(next.write))
        fail(400, 'Give an email address, or a web address that starts with https://.');
      const by = String(call.user.id);
      transaction(ctx.db, () => {
        const was = whoRuns(ctx.db);
        if (was.name && !next.name) signupNeedsName(ctx.db);
        setMeta(ctx.db, WHO_RUNS, next);
        // Which of them changed, never what it says: the log outlives the setting.
        audit(ctx.db, by, 'server.who-runs', {
          detail: {
            name: was.name !== next.name,
            write: was.write !== next.write,
            law: was.law !== next.law,
          },
        });
      });
      return next;
    },
  },
];
/** While anyone may sign up, the name stays: the pages they read must say who runs this. */
function signupNeedsName(db: Db) {
  if (getMeta<{ who?: string }>(db, SIGNUP)?.who === 'open')
    fail(409, 'Sign-up is open, so the name stays. Choose “With a code” first.');
}
