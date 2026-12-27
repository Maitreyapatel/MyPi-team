// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// What MyPi is, in one place. The server pages and the dashboard show the same words.
// Plain data, no imports: the dashboard bundles this file too.
export const ABOUT = {
  lead: 'One harness for the whole team: memory and autoresearch for you, and for everyone you work with.',
  /** What works today, one line each. */
  points: [
    {
      title: 'Personal memory',
      text: 'Remembers how you work, in Claude Code, Codex and Pi. No teammate sees it.',
    },
    { title: 'Team memory', text: 'Decisions, rules and past attempts, ready for everyone.' },
    { title: 'Autoresearch', text: 'Set a goal. Get back ideas that were tried and measured.' },
    {
      title: 'Your MyPi',
      text: 'A bot of your own. It answers teammates, and takes on work you approve.',
    },
    {
      title: 'Evidence on pull requests',
      text: 'What was checked, and what was not, before anyone reads the code.',
    },
    { title: 'Rules said once', text: 'Write a rule in a review, and it reaches the whole team.' },
  ],
  /** The front page of MyPi Cloud. `strong` ends the title, in the accent's colour. */
  front: {
    title: 'Your memory, your team,',
    strong: 'one place.',
    lines: [
      'Your memory on every computer you use',
      'A team of up to 10, invited with a link',
      'Research runs, answers and work in one dashboard',
    ],
    free: 'Free during the beta. Your code and conversations stay on your computer.',
  },
  privacy:
    'Your conversations, code and model keys stay on your computer. Notes about you and session summaries sync only to your private workspace, never to a team. Your MyPi can use one to answer a teammate only when you send that answer, or where you allowed it. The people who run this server can read what it stores.',
  /** The same on a team's own server, which has no private workspaces (0.35.5). */
  privacyOwn:
    'Your conversations, code and model keys stay on your computer, and so do notes about you and session summaries. What you share with the team is on this server. Your MyPi can use a note about you to answer a teammate only when you send that answer, or where you allowed it. The people who run this server can read what it stores.',
  /** The app's one-line installer. A server that names no other shows this one. */
  app: 'https://mypi.orqira.dev/install.sh',
  /** The server for one's own machine: its code, and how to install it (0.35.5). */
  team: 'https://github.com/Maitreyapatel/MyPi-team',
  /** Where the full introduction lives (the public guides), and where someone new begins. */
  guide: '/docs/welcome',
  start: '/docs/get-started',
} as const;
