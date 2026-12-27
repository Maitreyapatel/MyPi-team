// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// "Reach out" on MyPi Cloud (0.35.1): how someone writes to the people who run it, with more than 10
// people, or for a server of their own. No sign-in is asked, so it is made for strangers and for the
// programs of strangers: a field no person sees, and an end to how much comes from one network and in
// one day.
//
// Only an operator reads what comes, on the Operator page. No mail goes out from here: an operator
// answers from their own. The network address it came from is counted for a day in memory, and never
// kept with it. The privacy page says what is kept, and for how long.
import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { withoutHidden } from '@mypi/protocol';
import { nameProblem, typedEmailProblem } from './auth.js';
import { callerOf, fail, type Call, type Ctx, type Route } from './ctx.js';
import { audit, now, transaction, type Db, type Row } from './db.js';
import { errorLine, esc, field, form, page, redirect } from './html.js';
import { isPlainName } from './names.js';

const DAY = 86_400_000;
export const CONTACT = {
  /** Requests a day, from one network and in all. */
  perNetwork: 5,
  perDay: 100,
  /** The most characters of a message. */
  message: 500,
  /** Days a request is kept once it was marked answered, and in any case. */
  answered: 90,
  most: 365,
};
/** How many people they are, as the form offers it. The key is what is kept. */
export const PEOPLE: Record<string, string> = {
  '10': 'Up to 10',
  '50': '11 to 50',
  '250': '51 to 250',
  more: 'More than 250',
};
/** Where they want MyPi to run. */
export const PLACES: Record<string, string> = {
  cloud: 'On MyPi Cloud',
  own: 'On our own server',
};

type Input = Record<string, string>;
const picks = (name: string, label: string, choices: Record<string, string>, chosen: string) =>
  `<fieldset><legend class="label">${esc(label)}</legend>${Object.entries(choices)
    .map(
      ([value, text]) =>
        `<label class="pick"><input type="radio" name="${name}" value="${value}"${value === chosen ? ' checked' : ''} required>${esc(text)}</label>`,
    )
    .join('')}</fieldset>`;
function draw(res: ServerResponse, input: Input = {}, error = '', status = error ? 400 : 200) {
  const kept = (name: string) => input[name] ?? '';
  const size = Object.entries(PEOPLE)
    .map(
      ([value, text]) =>
        `<option value="${value}"${value === kept('people') ? ' selected' : ''}>${esc(text)}</option>`,
    )
    .join('');
  page(
    res,
    'Reach out',
    '<div class="say alone top"><h1 class="big">Reach <b>out</b></h1><p>For more than 10 people, here or on your own server, or for a question. Tell us who you are, and we write back.</p></div>' +
      `<section class="card">${errorLine(error)}<form method="post" action="/contact">` +
      field('name', 'Name', { value: kept('name'), auto: 'name', most: 60 }) +
      field('email', 'Work email', {
        type: 'email',
        value: kept('email'),
        auto: 'email',
        most: 200,
      }) +
      field('company', 'Company', { value: kept('company'), auto: 'organization', most: 100 }) +
      `<label for="people">How many people?</label><select id="people" name="people" required><option value="">Choose</option>${size}</select>` +
      picks('place', 'Where should MyPi run?', PLACES, kept('place')) +
      `<label for="message">Message <span class="opt">(optional)</span></label><textarea id="message" name="message" rows="4" maxlength="${CONTACT.message}">${esc(kept('message'))}</textarea>` +
      // No person sees this field, and no keyboard gets to it. Whatever fills it in is a program.
      '<div class="trap" aria-hidden="true"><label for="website">Leave this empty</label><input id="website" name="website" tabindex="-1" autocomplete="off"></div>' +
      '<button>Send</button></form><p class="muted">Only the people who run this server read it. <a href="/privacy">What is kept, and for how long</a></p></section>',
    status,
    {},
    'front',
  );
}
/** Why a request cannot be taken as it is, or null. */
function problemOf(input: Input): string | null {
  const company = input.company ?? '';
  return (
    nameProblem(input.name ?? '') ??
    typedEmailProblem(input.email ?? '') ??
    (!company || company.length > 100 || !isPlainName(company)
      ? 'Give your company’s name (up to 100 characters).'
      : !Object.hasOwn(PEOPLE, input.people ?? '')
        ? 'Choose how many people you are.'
        : !Object.hasOwn(PLACES, input.place ?? '')
          ? 'Choose where MyPi should run.'
          : (input.message ?? '').length > CONTACT.message
            ? `Keep the message to ${CONTACT.message} characters.`
            : null)
  );
}
const today = (db: Db) =>
  Number(
    (db.prepare('SELECT COUNT(*) AS n FROM contacts WHERE created > ?').get(now() - DAY) as Row).n,
  );
/** `/contact`: the form, what comes of it, and a plain thank-you. */
export async function contactPage(
  ctx: Ctx,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
): Promise<boolean> {
  if (req.method === 'GET') {
    if (!url.searchParams.has('sent')) return (draw(res), true);
    page(
      res,
      'Thank you',
      '<h1>Thank you</h1><div class="card"><p>Your message is here. The people who run this server read it, and answer by mail.</p><p><a class="button quiet" href="/">Back to the front page</a></p></div>',
    );
    return true;
  }
  if (req.method !== 'POST') return false;
  const sent = await form(req);
  // A browser sends a new line as two characters. What nobody can see is not kept.
  const input: Input = Object.fromEntries(
    ['name', 'email', 'company', 'people', 'place'].map((name) => [
      name,
      (sent[name] ?? '').trim(),
    ]),
  );
  input.message = (sent.message ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => withoutHidden(line).trimEnd())
    .join('\n')
    .trim();
  // A program gets the same answer as a person, and nothing is kept.
  if (sent.website) return (redirect(res, '/contact?sent=1'), true);
  const problem = problemOf(input);
  if (problem) return (draw(res, input, problem), true);
  const { near, wide } = callerOf(ctx, req);
  if (
    ctx.days.of(`contact:${near}`) >= CONTACT.perNetwork ||
    ctx.days.of(`contact:${wide}`) >= CONTACT.perNetwork * 5
  )
    return (draw(res, input, 'You have written a few times today. Try again tomorrow.', 429), true);
  if (today(ctx.db) >= CONTACT.perDay)
    return (draw(res, input, 'Many people wrote today. Try again tomorrow.', 429), true);
  ctx.db
    .prepare(
      `INSERT INTO contacts(id, name, email, company, people, place, message, created)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      `c_${randomBytes(9).toString('base64url')}`,
      input.name!,
      input.email!,
      input.company!,
      input.people!,
      input.place!,
      input.message,
      now(),
    );
  for (const from of new Set([near, wide])) ctx.days.add(`contact:${from}`);
  redirect(res, '/contact?sent=1');
  return true;
}

/** How many requests wait for an answer, and when the newest came. For an operator's Today. */
export function contactsWaiting(db: Db): { n: number; newest: number } {
  const row = db
    .prepare('SELECT COUNT(*) AS n, MAX(created) AS newest FROM contacts WHERE answered IS NULL')
    .get() as Row;
  return { n: Number(row.n), newest: Number(row.newest ?? 0) };
}
/** Requests past their time: 90 days after they were marked answered, a year in any case. */
export function forgetOldContacts(db: Db, at = now()) {
  db.prepare('DELETE FROM contacts WHERE answered < ? OR created < ?').run(
    at - CONTACT.answered * DAY,
    at - CONTACT.most * DAY,
  );
}

const operator = (call: Call) => {
  if (!call.user.operator) fail(404, 'Not found.');
};
const each = { auth: 'web' as const, scope: 'self' as const, modes: ['cloud' as const] };
const GONE = 'This request is not there any more.';
export const CONTACT_ROUTES: Route[] = [
  {
    ...each,
    method: 'GET',
    path: 'admin/contacts',
    run(ctx, call) {
      operator(call);
      return {
        contacts: (
          ctx.db.prepare('SELECT * FROM contacts ORDER BY created DESC, id').all() as Row[]
        ).map((row) => ({
          id: String(row.id),
          name: String(row.name),
          email: String(row.email),
          company: String(row.company),
          people: PEOPLE[String(row.people)] ?? String(row.people),
          place: PLACES[String(row.place)] ?? String(row.place),
          message: String(row.message),
          created: Number(row.created),
          answered: row.answered === null ? null : Number(row.answered),
        })),
      };
    },
  },
  {
    // Mark one answered, or not answered after all: its 90 days begin, or stop.
    ...each,
    method: 'POST',
    path: 'admin/contacts/:contact',
    run(ctx, call) {
      operator(call);
      const answered = call.body.answered === true;
      const id = call.params.contact!;
      const done = ctx.db
        .prepare('UPDATE contacts SET answered = ? WHERE id = ?')
        .run(answered ? now() : null, id).changes;
      if (!Number(done)) fail(404, GONE);
      return { ok: true };
    },
  },
  {
    ...each,
    method: 'DELETE',
    path: 'admin/contacts/:contact',
    run(ctx, call) {
      operator(call);
      const id = call.params.contact!;
      transaction(ctx.db, () => {
        if (!Number(ctx.db.prepare('DELETE FROM contacts WHERE id = ?').run(id).changes))
          fail(404, GONE);
        // By it, a restore knows that this one was deleted (restore-keep.ts). Nothing of what it said.
        audit(ctx.db, String(call.user.id), 'contact.delete', { target: id });
      });
      return { ok: true };
    },
  },
];
