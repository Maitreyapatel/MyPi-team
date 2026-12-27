// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Pairing this browser with a memory on a computer. Two ways, one check: a secret only the person
// carries from one screen to the other proves this browser's key to the computer, and the
// computer's key to this browser. This server routes the pairing but never sees the secret.
//   One click (the computer's own browser): the address's # part holds the memory, the secret
//   and the computer's key. It never reaches the server.
//   A code (any other device): this page shows a code; the person types it at the computer.
import {
  browserProof,
  computerProof,
  formatPairCode,
  newPairCode,
  pairLookup,
  readPairFragment,
  sameProof,
} from '../../../../vendor/mypi-protocol/src/remote.js';
import { browserKey, browserLabel, trust, trusted } from '../computer/keys.js';
import { el, show } from '../computer/panel.js';
import { watchTheme } from '../../../../vendor/mypi-client/apps/web/src/theme/theme.js';
import '../../../../vendor/mypi-client/apps/web/src/theme/tokens.css';
import '../../../../vendor/mypi-client/apps/web/src/theme/base.css';
import '../../../../vendor/mypi-client/apps/web/src/theme/components.css';
import '../computer/computer.css';

// A theme chosen in another tab of this site applies here too.
watchTheme();
const page = document.getElementById('pair')!;
const say = (...children: (Node | string)[]) => show(page, ...children);
const KEPT = 'mypi.pair';
const call = async <T>(method: string, path: string, body?: unknown) => {
  const res = await fetch(`/app/api/${path}`, {
    method,
    credentials: 'same-origin',
    headers: {
      'content-type': 'application/json',
      ...(method === 'GET' ? {} : { 'x-mypi-csrf': '1' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return {
    status: res.status,
    body: (await res.json().catch(() => ({}))) as T & { error?: { message: string } },
  };
};
const open = (link: string) => location.replace(`/app/computer/${encodeURIComponent(link)}`);
const failed = (text: string) =>
  say(
    el('h1', {}, 'Not paired'),
    el('p', {}, text),
    el('p', {}, el('a', { href: '/app' }, 'Back to the dashboard')),
  );

/** One click: answer the pairing the computer opened, and check its answer. */
async function oneClick(fragment: { link: string; secret: string; key: string }) {
  const known = await trusted(fragment.link).catch(() => undefined);
  if (known?.computerKey === fragment.key) return open(fragment.link);
  say(el('h1', {}, 'Pairing this browser…'));
  const me = await browserKey();
  const lookup = await pairLookup(fragment.secret);
  const answer = await call<{ link: string; computerKey: string; label: string; mac: string }>(
    'POST',
    `requests/${lookup}/answer`,
    {
      key: me.key,
      label: browserLabel(),
      mac: await browserProof(fragment.secret, lookup, me.key),
    },
  );
  if (answer.status !== 200)
    return failed(answer.body.error?.message ?? 'The computer did not answer.');
  const expected = await computerProof(
    fragment.secret,
    lookup,
    me.key,
    fragment.key,
    fragment.link,
  );
  // The answer must come from the computer whose key was in the address.
  if (
    answer.body.link !== fragment.link ||
    answer.body.computerKey !== fragment.key ||
    !sameProof(expected, answer.body.mac)
  )
    return failed('The answer did not come from your computer, so this browser was not paired.');
  await trust({
    link: fragment.link,
    computerKey: fragment.key,
    label: answer.body.label,
    at: Date.now(),
  });
  open(fragment.link);
}
/** A code: show it, and wait until it is typed at the computer. */
async function byCode() {
  const me = await browserKey();
  const code = newPairCode();
  const lookup = await pairLookup(code);
  const filed = await call('POST', 'requests', {
    lookup,
    key: me.key,
    label: browserLabel(),
    mac: await browserProof(code, lookup, me.key),
  });
  if (filed.status !== 200) return failed(filed.body.error?.message ?? 'Could not start pairing.');
  const shown = formatPairCode(code);
  say(
    el('h1', {}, 'Pair this browser'),
    el('p', {}, 'At the computer, in a terminal, type:'),
    el('p', { class: 'cloud-code', 'data-code': code }, shown),
    el('p', {}, el('code', {}, `mypi remote pair ${shown}`)),
    el(
      'p',
      { class: 'muted small' },
      'The code works once, for 10 minutes. Never type it anywhere else.',
    ),
  );
  const until = Date.now() + 10 * 60_000;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 2000));
    const polled = await call<{
      waiting?: boolean;
      paired?: { link: string; computerKey: string; label: string; mac: string };
    }>('GET', `requests/${lookup}`);
    if (polled.status === 404) return failed('The code expired. Make a new one.');
    const paired = polled.body.paired;
    if (!paired) continue;
    // Only the computer the code was typed at can make this proof.
    const expected = await computerProof(code, lookup, me.key, paired.computerKey, paired.link);
    if (!sameProof(expected, paired.mac))
      return failed('The answer did not come from your computer, so this browser was not paired.');
    await trust({
      link: paired.link,
      computerKey: paired.computerKey,
      label: paired.label,
      at: Date.now(),
    });
    say(el('h1', {}, `Paired with ${paired.label}`), el('p', {}, 'Opening it…'));
    return open(paired.link);
  }
  failed('The code expired. Make a new one.');
}
async function start() {
  if (!window.isSecureContext)
    return failed('Pairing needs this server’s https address (browsers only allow it there).');
  // A one-click address: keep its # part for this tab only, and take it off the address bar.
  const fragment = readPairFragment(location.hash);
  if (fragment) {
    sessionStorage.setItem(KEPT, location.hash.slice(1));
    history.replaceState(null, '', location.pathname);
  }
  const me = await call('GET', 'me');
  if (me.status === 401) return location.assign('/signin?next=/app/pair');
  const kept = sessionStorage.getItem(KEPT);
  sessionStorage.removeItem(KEPT);
  const found = kept ? readPairFragment(kept) : null;
  return found ? oneClick(found) : byCode();
}
void start().catch((error: unknown) => failed(String((error as Error).message ?? error)));
