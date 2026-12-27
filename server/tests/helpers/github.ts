// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// "Sign in with GitHub" with GitHub itself replaced: no network, and no real key. The app's secret, the
// codes and the tokens are made here, for each run.
import { randomBytes } from 'node:crypto';
import { pressGitHub } from './cloud.js';

const random = (prefix: string) => `${prefix}${randomBytes(12).toString('hex')}`;
/** Someone on GitHub, as GitHub tells of them. */
export interface Someone {
  id: number;
  login: string;
  name: string | null;
  emails: { email: string; primary: boolean; verified: boolean }[];
}
/** The two keys of an OAuth app, as GitHub shows them: made here, for one test. */
export const newKeys = () => ({
  id: random('Ov23li').slice(0, 20),
  secret: random('') + random(''),
});
export function standInGitHub(keys = newKeys()) {
  /** What a code or a token stands for. A code is good once. */
  const codes = new Map<string, Someone>();
  const tokens = new Map<string, Someone>();
  let last = 4_000;
  const hub = {
    keys,
    /** Every call: its method, its address, and what it carried. */
    calls: [] as { method: string; url: string; body: string; auth: string }[],
    /** Every secret that was handed out, to look for where it must not be. */
    secrets: [keys.secret],
    /** GitHub is not there, or answers with nothing useful to one address. */
    down: '' as '' | 'all' | 'emails',
    /** The callback address the app has at GitHub. Empty: whichever is asked for. */
    callback: '',
  };
  return Object.assign(hub, {
    person(login: string, more: Partial<Someone> & { email?: string; verified?: boolean } = {}) {
      const { email = `${login}@example.com`, verified = true, ...rest } = more;
      const someone: Someone = {
        id: ++last,
        login,
        name: login[0]!.toUpperCase() + login.slice(1),
        emails: [
          { email: `other-${login}@example.com`, primary: false, verified: true },
          { email, primary: true, verified },
        ],
        ...rest,
      };
      return Object.assign(someone, {
        /** What GitHub sends back with them when they press "Authorize". */
        code() {
          const code = random('code-');
          codes.set(code, someone);
          hub.secrets.push(code);
          return code;
        },
      });
    },
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const body = String(init?.body ?? '');
      const auth = String((init?.headers as Record<string, string>)?.authorization ?? '');
      hub.calls.push({ method: init?.method ?? 'GET', url, body, auth });
      if (hub.down === 'all') throw new TypeError('fetch failed');
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), {
          status,
          headers: { 'content-type': 'application/json' },
        });
      if (url === 'https://github.com/login/oauth/access_token') {
        const sent = JSON.parse(body) as Record<string, string>;
        if (sent.client_id !== hub.keys.id || sent.client_secret !== hub.keys.secret)
          return json({ error: 'incorrect_client_credentials' });
        if (hub.callback && sent.redirect_uri !== hub.callback)
          return json({ error: 'redirect_uri_mismatch' });
        const who = codes.get(sent.code ?? '');
        if (!who) return json({ error: 'bad_verification_code' });
        codes.delete(sent.code!);
        const token = random('gho_');
        tokens.set(token, who);
        hub.secrets.push(token);
        return json({ access_token: token, scope: 'user:email', token_type: 'bearer' });
      }
      const who = tokens.get(auth.replace('Bearer ', ''));
      if (!who) return json({ message: 'Bad credentials' }, 401);
      if (url === 'https://api.github.com/user')
        return json({ id: who.id, login: who.login, name: who.name, email: null });
      if (url === 'https://api.github.com/user/emails')
        return hub.down === 'emails' ? json({ message: 'Not Found' }, 404) : json(who.emails);
      return json({ message: 'Not Found' }, 404);
    }) as typeof fetch,
    /** Press the button and come back from GitHub as `who`, in one browser. */
    async trip(
      base: string,
      who: { code: () => string },
      fields: Record<string, string> = {},
      cookie = '',
      headers: Record<string, string> = {},
    ) {
      const start = await pressGitHub(base, fields, cookie, headers);
      if (!start.to)
        return { ...start, back: start.res, session: '', text: await start.res.text() };
      const back = await fetch(
        `${base}/auth/github/callback?${new URLSearchParams({ code: who.code(), state: start.state })}`,
        {
          redirect: 'manual',
          headers: { cookie: [start.flow, cookie].filter(Boolean).join('; '), ...headers },
        },
      );
      const session = back.headers
        .getSetCookie()
        .find((c) => c.startsWith('mypi_s='))
        ?.split(';')[0];
      return { ...start, back, session: session ?? '', text: await back.text() };
    },
  });
}
export type GitHubStandIn = ReturnType<typeof standInGitHub>;
