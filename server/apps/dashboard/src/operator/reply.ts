// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// The answer to a request through Reach out, ready to copy into a mail (0.35.1). The server sends no mail:
// an operator answers from their own mailbox. Pure functions, tested in tests/dashboard.
import { ABOUT } from '../../../../packages/platform/src/about.js';
import { day } from '../format.js';
import type { ContactRequest, WhoRunsIt } from '../types.js';

/** Days a code made for a request works. It makes one account. */
export const CODE_DAYS = 30;
/** The form's answers these words follow (contacts.ts). */
const OWN_SERVER = 'On our own server';
const FREE = 'Up to 10';
/** The most people of an answer. Of more than 250, only they can say how many. */
const MOST: Record<string, string> = { '11 to 50': '50', '51 to 250': '250' };
/**
 * The agreement for more than ten people on a server of their own, while MyPi is a beta (0.35.5). The license
 * gives ten; this gives the rest. What is not known here stands in square brackets, to fill in by hand.
 */
export function agreement(company: string, people: string, who: Pick<WhoRunsIt, 'name' | 'law'>) {
  return [
    'MyPi Team Server: agreement for more than 10 people, during the beta',
    `Between ${who.name || '[your name]'} (“we”) and ${company} (“you”), from the day you accept.`,
    '',
    `1. You may use MyPi Team Server in production for your organization’s own work, with up to ${MOST[people] ?? '[number]'} people. It costs nothing during the beta.`,
    '2. For everything this agreement does not say, the license of the version you use holds. You do not offer the server to others.',
    '3. This agreement ends 90 days after we tell you in writing that the beta is over. Each side can end it earlier, with 30 days’ written notice.',
    '4. After the beta you need a paid license for more than 10 people. We tell you its price when we tell you that the beta ends. You owe nothing for the beta.',
    '5. Your data stays on your server. We cannot see it. What you send us when you ask for help is used only to help you.',
    '6. We help as well as we can, without promised times.',
    '7. The software comes as it is, without any warranty, as far as the law allows. As far as the law allows, we are not liable for lost data, lost profit or indirect damage. In all, we are liable for at most what you paid us in the last 12 months, or 50 US dollars if that is more.',
    '8. Neither side uses the other’s name in public without a written yes.',
    `9. The law of ${who.law || '[state, USA]'} applies.`,
    '',
    'To accept, answer “We agree”, with the name of your organization, your own name and your role.',
  ].join('\n');
}
/** What someone who wants a server of their own needs to know: that it is free for them, or the agreement. */
function ownServer({ company, people }: ContactRequest, who: Pick<WhoRunsIt, 'name' | 'law'>) {
  const where = `The code, and how to install it: ${ABOUT.team}`;
  if (people === FREE)
    return ['You can start now. MyPi Team is free for up to 10 people on your own server.', where];
  return [
    'You can test MyPi Team on your own server now, with as many people as you like. For real work with more than 10, please read this agreement.',
    where,
    '',
    agreement(company, people, who),
  ];
}
/** The words of an answer: the code with its link when one was made, then what they wrote. */
export function replyText(
  request: ContactRequest,
  code: string,
  base: string,
  who: Pick<WhoRunsIt, 'name' | 'law'> = { name: '', law: '' },
): string {
  const { name, company, people, place, message, created } = request;
  return [
    `Hello ${name},`,
    '',
    'thank you for writing about MyPi.',
    ...(code
      ? [
          '',
          `Here is a code for MyPi Cloud: ${code}`,
          `It makes one account, within ${CODE_DAYS} days: ${base}/signup?code=${encodeURIComponent(code)}`,
          'Then make a team there, and invite the others with a link.',
        ]
      : place === OWN_SERVER
        ? ['', ...ownServer(request, who)]
        : []),
    '',
    `You wrote on ${day(created)}:`,
    `> ${company} · ${people} people · ${place}`,
    ...(message ? message.split('\n').map((line) => `> ${line}`.trimEnd()) : []),
  ].join('\n');
}
/**
 * A link that opens the answer in the operator's mail program. What a stranger typed as their address
 * cannot add anyone to it: all but its @ is encoded.
 */
export const mailLink = (request: ContactRequest, text: string) =>
  `mailto:${encodeURIComponent(request.email).replaceAll('%40', '@')}?subject=${encodeURIComponent(
    `MyPi for ${request.company}`,
  )}&body=${encodeURIComponent(text.replaceAll('\n', '\r\n'))}`;
