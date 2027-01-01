// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
/// <reference types="vite/client" />
// The user guides, bundled at build time from vendor/mypi-client/docs/user (copied from the client).
const files = import.meta.glob('../../../vendor/mypi-client/docs/user/*.md', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;
/**
 * The reading order, as in the client's Help: what MyPi is first, reference last. Pages not listed
 * go at the end.
 */
export const ORDER = [
  'welcome',
  'get-started',
  'install',
  'today',
  'research',
  'evidence',
  'memory',
  'assistant',
  'other-agents',
  'import',
  'cloud',
  'remote',
  'sessions',
  'team',
  'board',
  'at-work',
  'packages-and-settings',
  'commands',
  'troubleshooting',
];
export const PAGES = Object.entries(files)
  .map(([path, text]) => ({
    id: path.split('/').pop()!.replace(/\.md$/, ''),
    title: /^# (.+)$/m.exec(text)?.[1] ?? path,
    text,
  }))
  .sort((a, b) => (ORDER.indexOf(a.id) + 1 || 99) - (ORDER.indexOf(b.id) + 1 || 99));
/** A team's own server: its name, its address, and where the app's installer is (0.35.5). */
export interface OwnServer {
  name: string;
  url: string;
  install: string | null;
}
/** What the server wrote into the page about itself. MyPi Cloud writes nothing. */
export function readOwn(content: string | null | undefined): OwnServer | null {
  try {
    const own = JSON.parse(content ?? 'null') as OwnServer | null;
    return own && typeof own.name === 'string' && typeof own.url === 'string' ? own : null;
  } catch {
    return null;
  }
}
/** The first guide on a team's own server. The usual one begins with an account on MyPi Cloud. */
const welcomeTo = ({ name, url, install }: OwnServer) => `# Welcome to MyPi

MyPi is one harness for the whole team: memory and autoresearch for you, and for everyone you work with. It runs on your
computer, beside the agent you already use: Claude Code, Codex, or Pi, which comes with it.

**${name}** has a MyPi server of its own, at [${url.replace(/^https?:\/\//, '')}](${url}). What the team shares is there, and nowhere else.

## Your first steps

1. **Open your invite link** and create your account. No link yet? Ask an owner of ${name}.
2. **Install MyPi** on your computer${install ? `: \`curl -fsSL ${install} | sh\`` : ''}. It runs on Linux (x64) and on Macs with Apple silicon.
   With another computer you can use the dashboard, and ask a teammate's MyPi there.
3. **Sign it in:** \`mypi team login ${url}\`
4. **Work as always** in a repository, with \`mypi\`, Claude Code or Codex. MyPi saves what is worth remembering.
5. **Share a project:** \`mypi team share\` in its folder. It shows what goes to the team, and asks first.
6. **Let teammates ask your MyPi:** \`mypi team agent on\`. They ask with \`mypi team ask NAME "…"\`.

**\`mypi login\` without an address is for MyPi Cloud,** another server. Do not use it for the work of ${name}.

## Where your data is

| What                                      | Where                                      |
| ----------------------------------------- | ------------------------------------------ |
| Your conversations, your code, model keys | Your computer only                         |
| Notes about you, session summaries        | Your computer only                         |
| Notes and results of projects you share   | This server, for the team                  |
| Questions to teammates, and their answers | This server, for the two of you            |

The people who run this server can read what it stores. The [privacy page](${url}/privacy) has the whole list.
`;
/**
 * A guide as a team's own server shows it: without what is only for MyPi Cloud, and with what is only for such a
 * server. Both are marked in the guides (tests/docs/own-server.test.ts of the app).
 */
export const forOwn = (text: string) =>
  text
    .replace(/<!-- cloud -->[\s\S]*?<!-- \/cloud -->\n?/g, '')
    .replace(/^<!-- own: (.*) -->$/gm, '$1');
/** The guides, as this server shows them: the one on MyPi Cloud is for MyPi Cloud. */
export const pagesFor = (own: OwnServer | null) =>
  own
    ? PAGES.filter((p) => p.id !== 'cloud').map((p) => ({
        ...p,
        text: p.id === 'welcome' ? welcomeTo(own) : forOwn(p.text),
      }))
    : PAGES;
/** The page a path names: /docs is the first guide; an unknown name finds nothing. */
export const pageFor = (path: string, own: OwnServer | null = null) => {
  const id = path.replace(/^\/docs\/?/, '').replace(/\/+$/, '') || PAGES[0]?.id;
  return (pagesFor(own).find((p) => p.id === id) ?? PAGES.find((p) => p.id === id)) || null;
};
