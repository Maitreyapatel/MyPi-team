#!/usr/bin/env node
// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Stands in for a browser in tests: opens an invite page, creates an account, follows the hand-off.
const url = new URL(process.argv[2]);
// "Sign in this computer?": the signed-in person (FAKE_COOKIE) approves, and the hand-off follows.
if (url.pathname === '/cli') {
  const approved = await fetch(url.origin + '/cli', {
    method: 'POST',
    redirect: 'manual',
    headers: {
      origin: url.origin,
      cookie: process.env.FAKE_COOKIE ?? '',
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ ...Object.fromEntries(url.searchParams), action: 'approve' }),
  });
  const back = approved.headers.get('location');
  if (back) await fetch(back);
  process.exit(back ? 0 : 1);
}
const page = await fetch(url);
if (!page.ok) process.exit(1);
const fields = {
  action: 'create',
  name: process.env.FAKE_NAME ?? 'Alice',
  email: process.env.FAKE_EMAIL ?? 'alice@example.com',
  password: 'correct horse battery',
};
for (const key of ['cb', 'state', 'challenge', 'label'])
  fields[key] = url.searchParams.get(key) ?? '';
const res = await fetch(url.origin + url.pathname, {
  method: 'POST',
  redirect: 'manual',
  headers: { origin: url.origin, 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(fields),
});
const next = res.headers.get('location');
if (next) await fetch(next);
