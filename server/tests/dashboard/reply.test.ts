// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { describe, expect, it } from 'vitest';
import { teamOf } from '../../apps/dashboard/src/format.js';
import { ABOUT } from '../../packages/platform/src/about.js';
import { PEOPLE, PLACES } from '../../packages/platform/src/contacts.js';
import {
  agreement,
  CODE_DAYS,
  mailLink,
  replyText,
} from '../../apps/dashboard/src/operator/reply.js';
import type { ContactRequest } from '../../apps/dashboard/src/types.js';

// The answer an operator copies into a mail, for a request a stranger wrote.
const request = (more: Partial<ContactRequest> = {}): ContactRequest => ({
  id: 'c_1',
  name: 'Chen',
  email: 'chen@acme.example',
  company: 'Acme',
  people: '11 to 50',
  place: 'On MyPi Cloud',
  message: 'We have our own machines.\n\nCan MyPi run there?',
  created: new Date(2026, 11, 22).getTime(),
  answered: null,
  ...more,
});
const BASE = 'https://cloud.example';

describe('the answer to a request', () => {
  it('quotes what they wrote', () => {
    const text = replyText(request(), '', BASE);
    expect(
      text.startsWith('Hello Chen,\n\nthank you for writing about MyPi.\n\nYou wrote on '),
    ).toBe(true);
    expect(text).toContain('> Acme · 11 to 50 people · On MyPi Cloud');
    expect(text.endsWith('> We have our own machines.\n>\n> Can MyPi run there?')).toBe(true);
    expect(text).not.toContain('code');
    // With nothing written, what they chose is still there.
    expect(replyText(request({ message: '' }), '', BASE).endsWith('On MyPi Cloud')).toBe(true);
  });

  it('has the code and its link, once one was made', () => {
    const text = replyText(request(), 'MYPI-ABCD-EFGH', BASE);
    expect(text).toContain('Here is a code for MyPi Cloud: MYPI-ABCD-EFGH\n');
    expect(text).toContain(`within ${CODE_DAYS} days: ${BASE}/signup?code=MYPI-ABCD-EFGH\n`);
  });

  it('sends someone with up to ten people and a server of their own straight to the code', () => {
    const text = replyText(request({ people: PEOPLE['10']!, place: PLACES.own! }), '', BASE);
    expect(text).toContain('You can start now. MyPi Team is free for up to 10 people');
    expect(text).toContain(ABOUT.team);
    expect(text).not.toContain('agreement');
  });

  it('has the agreement for more than ten people on a server of their own', () => {
    const who = { name: 'Dara Example', law: 'Oregon, USA' };
    for (const [people, most] of [
      [PEOPLE['50']!, '50'],
      [PEOPLE['250']!, '250'],
      [PEOPLE.more!, '[number]'],
    ] as const) {
      const text = replyText(request({ people, place: PLACES.own! }), '', BASE, who);
      expect(text, people).toContain(agreement('Acme', people, who));
      expect(text, people).toContain('Between Dara Example (“we”) and Acme (“you”)');
      expect(text, people).toContain(
        `with up to ${most} people. It costs nothing during the beta.`,
      );
      expect(text, people).toContain('The law of Oregon, USA applies.');
    }
    // What the server does not know stands there to be filled in, never as an empty place.
    const bare = replyText(request({ place: PLACES.own! }), '', BASE);
    expect(bare).toContain('Between [your name] (“we”)');
    expect(bare).toContain('The law of [state, USA] applies.');
    // Someone on MyPi Cloud, or with a code, gets none of it.
    expect(replyText(request(), '', BASE, who)).not.toContain('agreement');
    expect(replyText(request({ place: PLACES.own! }), 'MYPI-ABCD-EFGH', BASE, who)).not.toContain(
      'agreement for more',
    );
  });

  it('opens a mail to one person, whatever they typed as their address', () => {
    const link = mailLink(request({ company: 'Acme & Sons' }), 'One\nTwo');
    expect(link).toBe(
      'mailto:chen@acme.example?subject=MyPi%20for%20Acme%20%26%20Sons&body=One%0D%0ATwo',
    );
    for (const email of [
      'x?bcc=everyone@acme.example',
      'x@acme.example?cc=dara@acme.example',
      'x@acme.example&bcc=dara@acme.example',
      'x@acme.example,dara@acme.example',
      'x%0Abcc:dara@acme.example',
    ]) {
      const url = new URL(mailLink(request({ email }), 'Hello'));
      expect([...url.searchParams.keys()], email).toEqual(['subject', 'body']);
      expect(decodeURIComponent(url.pathname)).toBe(email);
      expect(url.pathname, email).not.toMatch(/[?&,\s]/);
    }
  });
});

describe('a team as an operator names it', () => {
  it('is read from its page’s address, or as it is', () => {
    for (const typed of [
      'acme-robotics',
      ' acme-robotics ',
      `${BASE}/app#/t/acme-robotics`,
      `${BASE}/app#/t/acme-robotics/people`,
      '#/t/acme-robotics?x=1',
    ])
      expect(teamOf(typed), typed).toBe('acme-robotics');
  });
});
