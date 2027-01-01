// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// The privacy notes and the terms, in plain language: cards with a title and a list of sentences. Keep
// them true: when what the server stores changes, change these. tests/platform/privacy.test.ts
// holds some of them to the code: the GitHub addresses, the GitHub tables' columns, `identities`,
// `note_use` and `contacts`, the limits named here, and the 0.34 sentences.
//
// Both are functions, since an operator says who runs this server and where to write (who-runs.ts),
// and the numbers are the code's own.
import { ABOUT } from './about.js';
import { CONTACT } from './contacts.js';
import type { Ctx } from './ctx.js';
import { esc } from './html.js';
import { COPY_DAYS } from './lib.js';
import { megabytes, ROOM } from './room.js';
import { SHARE } from './share.js';
import { QUOTA } from './teams.js';
import { whereToWrite, whoRuns } from './who-runs.js';

/** Whose server it is, and who runs it, as an operator said it. */
export interface About {
  /** MyPi Cloud, where anyone may come. Else a server for one organisation. */
  cloud: boolean;
  /** Empty: not said yet. */
  name: string;
  write: { text: string; href: string } | null;
  /** Whose law the terms follow: a state or a country. Empty: not said. */
  law?: string;
}
const aboutOf = (ctx: Ctx): About => ({
  cloud: ctx.mode === 'cloud',
  name: whoRuns(ctx.db).name,
  law: whoRuns(ctx.db).law,
  write: whereToWrite(ctx),
});
/** `/privacy` and `/terms`, as this server shows them. */
export const privacyPage = (ctx: Ctx) => privacy(aboutOf(ctx));
export const termsPage = (ctx: Ctx) => terms(aboutOf(ctx));

const number = (n: number) => n.toLocaleString('en-US');
const list = (items: string[]) => `<ul>${items.map((item) => `<li>${item}</li>`).join('')}</ul>`;
/**
 * A sentence that is not the same everywhere: on MyPi Cloud, and on a server of one's own (0.35.5). Null: it is
 * not said there, because it would not be true.
 */
type Said = string | { cloud: string | null; own: string | null };
const said = (about: About, items: Said[]) =>
  list(
    items.flatMap((item) => {
      const text = typeof item === 'string' ? item : about.cloud ? item.cloud : item.own;
      return text === null ? [] : [text];
    }),
  );
/** GitHub addresses in code, with a place to break the line before each slash but the first. */
const addresses = (paths: string[]) =>
  paths.map((path) => `<code>${path.replace(/(?!^)\//g, '<wbr>/')}</code>`).join(', ');

/** A card: its title, and its sentences. */
const card = (title: string, items: string[]) =>
  `<div class="card"><b>${title}</b>${list(items)}</div>`;
/** Who runs this server and where to write, once an operator said it. */
const whoCard = ({ name, write }: About) =>
  name
    ? card('Who runs this server', [
        `${esc(name)} runs this server.`,
        ...(write
          ? [`Write to them here: <a href="${esc(write.href)}">${esc(write.text)}</a>`]
          : []),
      ])
    : '';

/**
 * The day either page last changed in what it says. For a change that matters to people, write it at the
 * top of the page 14 days before it holds: both pages promise that.
 */
export const CHANGED = '2 January 2027';
const whoRunsIt = ({ name }: About) => (name ? esc(name) : 'The people who run this server');
const writeTo = ({ write }: About) =>
  write
    ? `<a href="${esc(write.href)}">${esc(write.text)}</a>`
    : '<a href="/contact">Reach out</a>';

// What follows is for MyPi Cloud, where strangers sign up (0.35.1). It covers what the GDPR (articles 13
// and 14), Californian law and the FTC's guidance ask a page like this to say. A server an
// organisation runs for itself has its own rules for that.

const inShort = (about: About) =>
  card('In short', [
    `${whoRunsIt(about)} runs MyPi Cloud. Write to them here: ${writeTo(about)}`,
    'It keeps your account, the notes you sync, and what you and your teammates write to each other in MyPi.',
    'Your code and your conversations with coding agents stay on your computer.',
    'The people who run it can read what it keeps.',
    'Your data is not sold, not given to advertisers, and not used to train models.',
    'You can see, download and delete your data yourself, at any time.',
  ]);
const whyItIsKept = () =>
  card('Why it is kept', [
    'To give you what you signed up for: your account, your notes on every computer, and your team. (In law: our contract with you.)',
    'To keep the service safe: sign-ins, network addresses, limits and the activity log. (In law: our legitimate interest.)',
    'Because you turned something on, such as GitHub, remote use or your MyPi. You can turn each off again. (In law: our contract with you.)',
    'Because you wrote to us, to answer you. (In law: our legitimate interest.)',
    'Without a name, an email address and a way to sign in there can be no account. Everything else is up to you.',
    'No machine decides anything about you by itself. This server uses no AI model.',
    'One cookie keeps you signed in. Another goes along for ten minutes when you go to GitHub and back. There are no others.',
    'Nobody follows you to other sites. So a browser’s “Do Not Track” changes nothing here.',
  ]);
const whoElse = () =>
  card('Who else handles it', [
    'Your teammates, for what you share with them.',
    'Cloudflare passes on all traffic to this server, and can read it on the way.',
    'GitHub, when you sign in with it or connect it. It also keeps the sealed daily copies, which it cannot open.',
    'Nobody else, unless the law makes us.',
    'This server is in the United States. If you live elsewhere, your data comes there, because the service runs there.',
  ]);
const howLong = () =>
  card('How long', [
    'As long as you have an account. What you delete is gone from this server at once.',
    `Copies keep it a little longer: daily ones for ${COPY_DAYS.daily} days, one from before an update or a restore for ${COPY_DAYS.before}.`,
    'What you shared with a team, and goals you wrote on its board, stay with the team when you leave, shown as “Former member”.',
    'The activity log stays: what was done, by which account, and when. The names of deleted people, teams and projects leave it.',
    'The other parts of this page say when each thing goes.',
  ]);
const yourRights = (about: About) =>
  card('Your rights', [
    'In the dashboard you can see, download and delete your data, and correct your notes and your name.',
    `To change your email address, or for anything the dashboard cannot do, write to us: ${writeTo(about)}`,
    'You can ask us to stop using your data, to use less of it, or to explain what we keep. In many countries that is your right. Here it is everyone’s.',
    'We answer within 30 days. We may ask you to sign in, to be sure that it is you.',
    'Nobody is treated worse for asking.',
    'If you think we do something wrong, tell us. You can also complain to the data protection authority where you live.',
  ]);
const ageAndTrouble = () =>
  card('Age, and when something goes wrong', [
    'MyPi Cloud is for people of 16 and older. When we learn that an account belongs to someone younger, we delete it.',
    'If someone gets data they should not have, we write to the people it concerns, at the address of their account.',
    'We also tell the authorities where the law asks for it.',
  ]);
const whenItChanges = () =>
  card('When this page changes', [
    'The date at its top changes.',
    'For a change that matters to you, this page says so at its top 14 days before.',
  ]);

/**
 * MyPi Cloud takes names of files (0.36, the board's heads-up) `from` this day, and none before. The page has `said` so since
 * 0.35.9, at least 14 days before, as it promises.
 */
export const FILE_NAMES = { said: '28 December 2026', from: '13 January 2027' };
const comingSoon = () =>
  card(`New from ${FILE_NAMES.from}: a heads-up when two people change the same file`, [
    'For that, MyPi will send the names of files that your agent is about to change in a team’s project, and when. Never what is in them.',
    'It does so only after you say yes, once for each project. You can take that back at any time.',
    'Only the people of that project see the names, and the people who run this server can read them.',
    'A name is deleted after 3 days without a change.',
  ]);

/**
 * MyPi Cloud keeps people's experts (0.39, STEP2B A5, experts.ts) `from` this day, and none before. The page says so
 * from `said`, at least 14 days before, as it promises. A team's own server has no private space for a person: it keeps
 * none, and its page says so.
 */
export const EXPERTS_KEPT = { said: '2 January 2027', from: '16 January 2027' };
const expertsSoon = () =>
  card(`New from ${EXPERTS_KEPT.from}: your experts on all your computers`, [
    'An expert is a topic of a project’s notes that MyPi proposed. Its summary goes to your agents once you say yes.',
    'MyPi will keep your experts here, so that all your computers have them.',
    'For each, it keeps its name, its summary of some of your notes, which notes those are, and your choices about it.',
    'Your choices are whether you use it, a name of your own, and your own words about it.',
    'An expert that rests on a note you kept to one computer stays on that computer.',
    'Only you see them, never a team. The people who run this server can read them.',
    'An expert goes when you delete it, or turn sync off for its project. All of them go with your account.',
  ]);

/** On MyPi Cloud (0.35.1): what an account begins with, and what someone writes through Reach out. */
const newPeople = () =>
  card('When you make an account', [
    'With GitHub, MyPi takes four things from it: your account’s number and login, your name, and your main email address.',
    'It takes that address only when GitHub has checked that it is yours. It asks for nothing of your repositories.',
    'MyPi uses GitHub’s token for that once, then drops it. It is never stored.',
    'With a code or an invite, you can type a name, an email address and a password instead. MyPi keeps the password only as a hash.',
    'Your teammates see your name. People who share a project with you can see your email address too.',
    'To slow down abuse, MyPi counts new accounts and messages by network address, for a day. That count is in memory only.',
  ]) +
  card('When you write through Reach out', [
    'MyPi keeps what you put in the form: your name, work email, company, how many people you are, where MyPi should run, and your message.',
    'Only the people who run this server can read it. They answer you by mail, from their own mailbox.',
    `It is deleted ${CONTACT.answered} days after they marked it answered, and after a year in any case. They can delete it sooner.`,
    'The network address it came from is not kept with it.',
  ]);

/** The first card on a server of one's own: who has it, and what never comes here. */
const ownInShort = () =>
  card('In short', [
    'This server is run by your organisation, on its own machine. The makers of MyPi cannot read it.',
    'It keeps what the team shares: notes of its projects, results of research runs, and threads between two people.',
    'Notes about you, your conversations with coding agents and your code stay on your computer.',
    'The people who run it can read what it keeps.',
  ]);

export const privacy = (about: About) =>
  (about.cloud
    ? `<h1>Privacy</h1><p class="muted">Last changed ${CHANGED}.</p>` +
      expertsSoon() +
      comingSoon() +
      inShort(about) +
      yourRights(about) +
      whyItIsKept() +
      whoElse() +
      howLong() +
      ageAndTrouble() +
      newPeople()
    : '<h1>Privacy</h1><p class="muted">Beta.</p>' + whoCard(about) + ownInShort()) +
  '<div class="card"><b>What MyPi sends here</b>' +
  (about.cloud
    ? '<p>Sign in once, and each project you use MyPi in syncs to your private workspace. Only you see it there, until you move it into a team.</p>'
    : '<p>The projects you share with the team sync here. Other projects stay on your computer.</p>') +
  said(about, [
    'The name of each project, and how it is known: its git address, or an id when it has none.',
    {
      cloud:
        'For a project you switch off: a fingerprint of it, so that all your computers know. Never its name or its address.',
      own: null,
    },
    'Project notes: short facts, decisions, lessons and commands your coding agent learned about a project.',
    {
      cloud:
        'With each note in your private workspace: when its words, its type, its state and its paths were last changed. So your computers agree on what is newest.',
      own: null,
    },
    {
      cloud:
        'Notes you corrected or marked wrong do not go along when their project goes to a team. What they said is kept for 30 days, for your own computers alone.',
      own: null,
    },
    {
      cloud:
        'Notes about you: your preferences and how you like to work. They stay in your private workspace and never go to a team. Your MyPi can use one to answer a teammate only when you send that answer, or where you allowed it.',
      own: null,
    },
    {
      cloud:
        'Session summaries: what a session was about, what was decided and where it stopped. They stay in your private workspace too, and your MyPi uses them by the same rule.',
      own: null,
    },
    'Research results: a summary, a report, and the run’s evidence of what was checked. A report can quote small pieces of code.',
    'That evidence is kept as your computer sent it, with first lines of notes the run relied on. Teammates read only those of notes the team has.',
    'Which agent did a research run’s experiments (Pi, Claude Code or Codex, and its model), shown with its result.',
    'The progress of a research run while it works: its goal, the number and the latest ideas tried. It is removed when the run ends.',
    'Notes in a team’s handbook, and votes and comments you make on notes and research results.',
    'For notes a team shares: how often each of your computers’ agents was given each one, and cited it. MyPi shows only totals.',
    'Hand-offs you send to a team project: the goal, what was done and the next step of one session. You see each one before it goes.',
    'Evidence to post on a pull request, and repeats of its check, only for projects where you said yes. The GitHub part below says more.',
    {
      cloud:
        'Threads with teammates through your MyPis, and your MyPi’s page and rules. Their own part below says more.',
      own: 'Threads with teammates through your MyPis. Their own part below says more.',
    },
    'Goals on a team’s board: the sentence, when it is done, who wrote it, who has it, and what happened to it.',
    'Of a goal you took: its run, its branch, and whether its one check passed, when, on which commit, and the number. Never what a command printed.',
    'A team’s page of results is worked out from goals, runs, team notes and pull requests when someone opens it. It is kept nowhere, and MyPi puts no name on it.',
    {
      cloud: `From ${FILE_NAMES.from}, for projects where you say yes: names of files your agent is about to change, and when. Each goes after 3 days. When you take your yes back, they are deleted here at once, and on a teammate’s computer when it next connects.`,
      own: 'For projects where you say yes: names of files your agent is about to change, and when. Never their content. Each goes after 3 days. When you take your yes back, they are deleted here at once, and on a teammate’s computer when it next connects.',
    },
    'Topics: the names your computers give groups of notes. Only you see them.',
    {
      cloud: `From ${EXPERTS_KEPT.from}, your experts: a name, a summary of some of your notes, which notes those are, and your choices about it. Only you see them.`,
      own: null,
    },
    {
      cloud: 'Which of your computers added each note or summary. Only you see it.',
      own: 'Which of your computers added each note. Only you see it.',
    },
    'Your name, email address, and a password hash once you set one.',
    'The GitHub account you link, if you link one: its number and login. The GitHub part below says more.',
    'Rules you add to a team from a GitHub review, as notes of yours. The GitHub part below says more.',
    'A label for each computer you sign in. For one that signs in with a code, also its network address, for about a day.',
    'Which of your computers is your default, where the dashboard starts work. Only you see it.',
  ]) +
  '</div><div class="card"><b>What is never stored here</b>' +
  said(about, [
    'Your conversations with coding agents, and their archive on your computer.',
    {
      cloud: null,
      own: 'Notes about you, and summaries of your sessions. Your MyPi can use one to answer a teammate only when you send that answer, or where you allowed it.',
    },
    {
      cloud: null,
      own: 'Your experts: topics of your notes that you said yes to, with their summaries. Each stays on the computer that proposed it.',
    },
    'Your code. A research report, or an answer you send, can quote small pieces of it. An evidence card names changed files, never their content.',
    'Notes that seem to contain a key, a token or a password. They are stopped on your computer, and refused here.',
    'Your model keys and logins.',
  ]) +
  '</div><div class="card"><b>Remote use (off unless you turn it on)</b>' +
  said(about, [
    'You can open your own computer from the dashboard, in browsers you pair at that computer.',
    {
      cloud:
        'What it shows then (its memory, research details, settings) is read from your computer while you look. It passes through MyPi Cloud and Cloudflare, who can read it in transit. What passes through is not kept here.',
      own: 'What it shows then (its memory, research details, settings) is read from your computer while you look. It passes through this server, and whoever runs it can read it in transit. What passes through is not kept here.',
    },
    'With sessions on, the Pi sessions you watch pass through the same way. That is what you and the agent wrote, the commands it ran, and their output. Output can include any file it read. Your computer masks keys, tokens and passwords before they leave it, as well as it can. A password written as plain words passes.',
    'Your computer keeps a log of what paired browsers did. We keep a record of linked computers and pairings, never what passes through.',
  ]) +
  '</div><div class="card"><b>Your MyPi and your teammates’ (off unless you turn it on)</b>' +
  '<p>In a team, people can ask each other’s MyPi for an answer or for work. Your MyPi answers from your own computer, by your rules.</p>' +
  said(about, [
    'A thread holds what you and one teammate write to each other there, and the answers, with what each came from.',
    'It also keeps its two people, team, title, project, state and times. For work, it keeps the pull request’s address.',
    'Only you and that teammate see a thread. The team’s owner does not.',
    'A thread is kept until either of you deletes it, leaves the team or deletes their account, or until the team is deleted.',
    'After that only its random id stays, so a computer that was off removes its copy.',
    'An answer can quote a note you shared. The quote stays when the note is deleted.',
    'A private note is named only as “one of your own notes”. Its words are there only when the answer says them.',
    {
      cloud:
        'Drafts never reach MyPi Cloud, nor the fact that there is one. The plan for work stays on your computer too.',
      own: 'Drafts never reach this server, nor the fact that there is one. The plan for work stays on your computer too.',
    },
    {
      cloud: 'Your MyPi’s page and rules are kept in your private workspace.',
      own: 'Your MyPi’s page and rules stay on the computer where you set them.',
    },
    'For each team, MyPi keeps whether your MyPi is on, what it takes, when your rules last changed, and a fingerprint of them.',
    'Teammates see whether it is on and what it takes, never when you were last here.',
    'While your MyPi answers, MyPi keeps which of your computers is doing it, for up to 6 minutes at a time.',
    'MyPi keeps how far you have read a thread, for all your computers. The other person never learns it.',
    'When you take back a message, MyPi keeps only its random id and that it was yours, until the thread goes.',
    'MyPi keeps weekly totals for a team: questions, how they were answered, and work asked for, begun and merged.',
    'They name nobody, show from three people on, are a little off on purpose, and stay when threads go.',
    'The activity log keeps that you wrote in, moved or deleted a thread, in which team and when. Never with whom.',
    'Your own download has your threads. A team’s download has none.',
  ]) +
  '</div><div class="card"><b>GitHub (off unless a team connects it, or you link your account)</b>' +
  (about.cloud
    ? '<p>A team’s owner can connect a GitHub account to the team, and you can connect one to your private workspace. Here, a team also means a private workspace.</p>'
    : '<p>A team’s owner can connect a GitHub account to the team.</p>') +
  '<p>You can also link your own GitHub account under Account → Security. Then MyPi knows which GitHub account is yours.</p>' +
  '<p>The MyPi GitHub App then posts evidence cards on that team’s pull requests, and answers rule lines in their reviews.</p>' +
  said(about, [
    'The App can see pull requests and checks. For each team, its card is one comment on a pull request, and one check on its newest commit.',
    'It edits only what it wrote. The only comment it deletes is its own card, when it posts that card again with a count.',
    'It cannot read a repository’s files. The server never asks GitHub for code or for a pull request’s changed lines.',
    'GitHub’s answers also hold titles, other comments, and who wrote, reviewed or merged what. MyPi keeps none of that, apart from rules from reviews.',
    'Of each review on a connected repository, MyPi reads when it was written, whether it approves, and GitHub’s number for its author.',
    'It also reads whether GitHub calls that person the repository’s owner, a member of its organisation, or a collaborator. MyPi does not keep that.',
    'In a review written in the last 7 days, MyPi also reads the lines that start with “/mypi”, three at most. It keeps no other text of a review.',
    'A “/mypi rule” line from a linked teammate adds a team rule: a note by them, in that repository’s project.',
    'With “for the team:”, the rule goes in the team’s handbook instead.',
    'A “/mypi” line does nothing when its writer is on no team there, and is no owner, member or collaborator on GitHub.',
    'The App answers the review in one comment of its own.',
    'That answer shows the rule’s words, the reviewer’s name in MyPi, and where the rule applies. Everyone who can see the pull request on GitHub can read it.',
    'A reviewer on two teams of one repository adds the rule to both. The answer then says in how many projects.',
    'On a private repository, the answer to “/mypi again N” shows that rule’s first words. Elsewhere it gives only the number.',
    'A card shows who sent it, the checks and their results, and what nobody checked. A hidden part of the comment holds the evidence record.',
    'Everyone who can see the pull request on GitHub can read its card, the hidden part included.',
    'Team notes the work relied on show by first line and author only on a private repository. Elsewhere the card gives a count.',
    {
      cloud:
        'A card names only notes the team has on this server. Any other note counts as a private one, and so does every note of a private workspace.',
      own: 'A card names only notes the team has on this server. Any other note counts as a private one.',
    },
    'When a card names a note its team no longer has, the next pull request event there replaces the card. The old one is deleted.',
    'On a private repository, a card may also list the team rules for its files, by first line and author.',
    'It may also name up to 2 teammates who know that part of the code, and why.',
    'On any other repository, the card says only how many team rules apply. Its hidden part holds no rule, and no teammate who knows the area.',
    'That hidden part does name the card’s author, and anyone who repeated its check.',
    'When a repository is made public, MyPi deletes each of its cards and posts it again with counts only. Its earlier versions go with it.',
    'If MyPi misses that moment, the next pull request event there does it.',
    'The App’s answers to rule lines stay when a repository is made public. They show rules’ words and the reviewer’s name in MyPi.',
    'On a private repository, everyone who can read the pull request can open a card’s earlier versions.',
  ]) +
  '<p>The server can call only these GitHub addresses. None of them gives a repository’s files, and it never asks for a pull request’s changed lines.</p>' +
  said(about, [
    `The App itself: ${addresses(['/app-manifests/{code}/conversions', '/app', '/app/installations/{installation_id}', '/app/installations/{installation_id}/access_tokens'])}.`,
    {
      cloud: `While someone makes an account with GitHub, with their own token, for their address: ${addresses(['/user/emails'])}. Signing in uses the first two of the next line.`,
      own: null,
    },
    `While someone connects a team or links their account, with their own token: ${addresses(['/login/oauth/access_token', '/user', '/user/installations', '/user/installations/{installation_id}/repositories'])}.`,
    `Which repositories an account’s App still covers, when its owner chose only some: ${addresses(['/installation/repositories'])}.`,
    `Reading pull requests: ${addresses(['/repos/{owner}/{repo}/pulls', '/repos/{owner}/{repo}/pulls/{number}', '/repos/{owner}/{repo}/pulls/{number}/commits', '/repos/{owner}/{repo}/pulls/{number}/reviews', '/repos/{owner}/{repo}/issues/{number}/comments'])}.`,
    `Writing the card, and answering a review’s rules: that comments address, ${addresses(['/repos/{owner}/{repo}/check-runs', '/repos/{owner}/{repo}/check-runs/{check_run_id}'])}.`,
    `Editing a card, or deleting it to post it again with a count: ${addresses(['/repos/{owner}/{repo}/issues/comments/{comment_id}'])}.`,
  ]) +
  '<p>Reading a review’s rule lines calls no address beyond this list: they come in the review events GitHub already sends.</p>' +
  '</div><div class="card"><b>What MyPi keeps from GitHub</b>' +
  said(about, [
    'For each connection: the GitHub account’s name and kind, the team, who connected it and when.',
    'On a personal GitHub account, that name is the person’s GitHub login. MyPi keeps it beside the MyPi account that connected it.',
    'The names and GitHub numbers of the repositories the connecting person can write to there, up to 3,000. MyPi keeps who showed each one, and when.',
    'That is every repository they can write to on that account, not only the team’s projects.',
    'MyPi uses that person’s GitHub token to check what they can reach, then drops it. It is never stored, and connecting a team links no GitHub account to a MyPi account.',
    'For a GitHub account you link: its number and login, beside your MyPi account. They are kept until you unlink it or delete your account.',
    'Linking needs you signed in to MyPi, then signed in to GitHub, in the same browser.',
    {
      cloud: 'On MyPi Cloud, it also asks for your MyPi password first, when you have one.',
      own: null,
    },
    'Linking uses your GitHub token once, to ask GitHub who you are, then drops it. It is never stored.',
    {
      cloud:
        'On MyPi Cloud, a linked GitHub account is also a way to sign in. On a company’s own MyPi server it is not.',
      own: 'A linked GitHub account is not a way to sign in here.',
    },
    {
      cloud:
        'On MyPi Cloud, signing up with GitHub links that account the same way. There, unlinking needs a password on your account first.',
      own: null,
    },
    'MyPi keeps pull request facts only for a repository on a team’s list that is also one of that team’s projects.',
    'For each, it keeps the number, branch name, newest commit, and whether it is a draft or from a fork.',
    'It also keeps whether the repository is private, and when the pull request was opened, marked ready, first approved, merged, closed and last changed.',
    'When a repository begins to count, MyPi reads its pull requests from the 30 days before. It keeps the same for up to 300 of them, and when it read them.',
    'For each card: its repository, pull request and branch, the evidence record, and who sent it from which computer.',
    'MyPi also keeps the commit and changed files on that computer when the card was sent, by path and content id. It keeps how the card was judged, and GitHub’s ids for its comment and check.',
    'A record holds a run’s goal, check commands and results, measured numbers, what was tried, a second opinion, and changed files’ paths and content ids.',
    'It also holds first lines of team notes it relied on with their authors, the sender’s agent and model, and who repeated the check.',
    'GitHub’s id for each event it sends, so none is handled twice. Each id goes after 14 days.',
    'MyPi’s activity log keeps who connected, refreshed or disconnected a GitHub account, and when. It also keeps who first posted, replaced or repeated a card.',
    'Connecting and disconnecting also log an organisation’s name, which stays in the log after the connection goes.',
    'For a personal GitHub account, the log keeps only that it is personal and GitHub’s number for it, never its login.',
    'The log also keeps when you link or unlink your GitHub account, never which account it was.',
    'A rule from a review is a note by its reviewer, kept like any other note. Only a reviewer who linked GitHub and is on the team adds one.',
    'A line from an owner, member or collaborator who has not linked GitHub waits 7 days for them. It is kept with its words, their GitHub number, the repository, the pull request’s number and when.',
    'A reviewer says a rule again with “/mypi again N” for rule N on the card, or by writing the same rule.',
    'Each time a reviewer says a rule again, MyPi keeps which rule, its project, the pull request’s number and when, never who.',
    'MyPi never keeps code, a pull request’s title or description, labels, commit messages, or who opened or merged it.',
    'Of a review, MyPi keeps only its rule lines, as above, never the rest of its text.',
  ]) +
  '</div><div class="card"><b>When GitHub data goes</b>' +
  said(about, [
    'Disconnecting a team from a GitHub account deletes that connection and its list. What MyPi kept about those repositories’ pull requests goes too, unless another team counts them.',
    'Once GitHub says the App was removed from an account, every team’s list for it goes, with what MyPi kept about its pull requests.',
    'The connection stays in the team’s Settings, marked, with its account’s name and who connected it, until an owner disconnects it.',
    'When someone stops being a team’s owner, the repositories they showed leave that team’s list.',
    'Cards stay after a disconnect or an uninstall. MyPi does not write them on GitHub again unless the team connects again.',
    'Cards go when their project is deleted, moved into a team or merged, or when their team is deleted.',
    'A card that waits for its pull request goes after 30 days, or when its author leaves the project.',
    'Deleting a project or a team deletes what MyPi kept about its pull requests, unless another team counts that repository. A deleted team’s connections and lists go too.',
    'Deleting your account takes your name off the connections you made. The repositories you showed leave every list.',
    'Deleting your account also disconnects your personal GitHub account everywhere you connected it, as an owner’s disconnect would.',
    'Unlinking your GitHub account under Account → Security deletes its number and login. Deleting your account does too.',
    'You can unlink it as long as it is kept, also on a server whose GitHub App is gone.',
    'Your posted cards stay with their teams, as your notes do. Cards still waiting for a pull request go.',
    'Your name becomes “Former member” on every card and research result you sent, and in those your teams keep.',
    'That covers a repeat, and the author of a note or a rule. You also leave the teammates who know an area.',
    'Your teammates’ computers get the changed research results at their next sync.',
    'Your name on someone else’s card or research result, in a team you had left before, stays.',
    'So does your name in words people wrote, such as a note, a goal or a report.',
    'A card already on GitHub keeps the names it shows until MyPi writes it again.',
    'For about a day after reading a repository’s pull requests, MyPi keeps its GitHub number and that time, so it is not read twice.',
    'A rule line that waits for its reviewer goes after 7 days, or as soon as they link GitHub.',
    'It goes sooner once no connected team has a project for its repository. Removing the App does that, and so can a disconnect or deleting the project.',
    'When its reviewer links, it is added only where their team is still connected to that repository.',
    'A rule from a review goes as any note does. Its author can undo it on its page in MyPi.',
    'The App’s answer to a rule line stays on GitHub as posted, also after the rule is undone. MyPi never edits or deletes it.',
    'What says a rule was said again goes with its project. It stays when the rule is undone.',
  ]) +
  '</div><div class="card"><b>Who can read it</b>' +
  said(about, [
    'You, on all your computers.',
    {
      cloud:
        'The members of a team, for the projects in that team and its handbook. Notes about you, session summaries, your experts, your topics and your computers’ names never go to a team.',
      own: 'The members of a project, for that project, and of the team, for its handbook. Your topics and your computers’ names are only for you.',
    },
    'You and one teammate, for a thread. Your MyPi can use one to answer a teammate only when you send that answer, or where you allowed it.',
    'A team sees how often its notes reached and helped agents only as totals. MyPi never shows one computer’s or one person’s counts by themselves.',
    'In a small team, or when someone signs out, a member can work out one person’s part from a total.',
    'When someone leaves a team, their counts stay in its totals until they sign that computer out.',
    'A team’s members see its GitHub connections: each account’s name, who connected it, when, and how many repositories are on its list.',
    'In MyPi, no one sees the names on a list, owners included.',
    'Only you see which GitHub account you linked. The App’s answer to your rule line gives your name in MyPi, so readers of the pull request can tell.',
    'The members of a project can download what MyPi keeps about its pull requests, and its posted cards without the computer that sent each.',
    'Everyone who can see a pull request on GitHub can read its card.',
    'A rule from a review reaches the team as any note does, with its author’s name. The App’s answer on GitHub shows its words.',
    'A team sees how many times each rule was said again, and the team’s count for each week, never who said it.',
    'In MyPi, no one sees a rule line that waits for its reviewer, or the GitHub number kept with it.',
    {
      cloud:
        'The people who operate MyPi Cloud. They can read everything stored here, notes about you, session summaries and what MyPi keeps from GitHub included: it is not end-to-end encrypted.',
      own: 'The people who run this server. They can read everything stored here, your threads and what MyPi keeps from GitHub included: it is not end-to-end encrypted.',
    },
    { cloud: 'That includes your threads, and your MyPi’s page and rules.', own: null },
    'They cannot read your password or your sign-in tokens.',
  ]) +
  '</div><div class="card"><b>Your choices</b>' +
  said(about, [
    'Use MyPi with no account. Then nothing is sent here: your notes, summaries and research stay on your computer.',
    {
      cloud: null,
      own: 'Share a project, or leave it: <code>mypi team share</code> and <code>mypi team leave</code> in its folder.',
    },
    'Your MyPi is off for each team until you turn it on. You change its rules only at your own computer.',
    'Delete a thread, or take back what you wrote in it, on its page in MyPi.',
    {
      cloud:
        'Stop a computer sending notes about you and session summaries: <code>mypi cloud me off</code> on that computer.',
      own: null,
    },
    {
      cloud:
        'Turn sync off for one private project, on all your computers: <code>mypi cloud off</code>. Its copy here is deleted, with its session summaries and the notes you kept to yourself.',
      own: null,
    },
    'Your computer sends evidence to post only for a project where you said yes. You change that answer only at that computer.',
    'Stop a computer sending how often team notes reached and helped its agents: <code>mypi settings team-share-use off</code> on that computer.',
    'Each computer’s newest counts replace the ones it sent before. They go when you sign it out, sign in on it again or remove it.',
    'They also go when the note, its project or your account is deleted. Turning sending off does not remove counts already sent.',
    'For one project, MyPi keeps the counts of your newest 20 sign-ins only.',
    'A team owner can disconnect GitHub in the team’s Settings. An account’s owner can remove the App on GitHub.',
    'Link or unlink your own GitHub account under Account → Security.',
    'Undo or change a rule you added from a review on its page in MyPi.',
    'Download everything in a workspace from the dashboard.',
    {
      cloud:
        'Delete your account from the dashboard. Your private workspace goes with it, notes about you and session summaries included.',
      own: 'Delete your account from the dashboard. What you shared stays with the team, as “Former member”.',
    },
    'Daily copies keep deleted data for up to 14 days. A copy from before an update or a restore keeps it for up to 30.',
    {
      cloud:
        'A sealed daily copy goes to a private place at GitHub, for up to 14 days too. GitHub cannot open it.',
      own: 'Your organisation may keep further copies of this server elsewhere. Ask the people who run it.',
    },
  ]) +
  '</div>' +
  (about.cloud ? whenItChanges() : '') +
  '<p class="muted"><a href="/">Back</a> · <a href="/terms">Terms</a></p>';

/** On MyPi Cloud (0.35.1): the limits as the code holds them (teams.ts, room.ts, share.ts, signup.ts). */
const freeAccount = () =>
  card('What a free account on MyPi Cloud has', [
    `Room for ${megabytes(ROOM.account)} in all, whichever team it is in.`,
    `Up to ${QUOTA.teamsPerPerson} teams you make, with up to ${QUOTA.membersPerTeam} people in each.`,
    `Up to ${QUOTA.projectsPerTeam} projects in a workspace, and ${number(QUOTA.recordsPerProject)} notes and results in a project.`,
    `Up to ${number(SHARE.changes)} changes in a day.`,
    'When an account is full, nothing in it is deleted. What is new waits on your computer until there is room.',
    'For more people or more room, <a href="/contact">reach out to us</a>.',
    'MyPi Cloud takes in only so many new accounts in a day. It may stop taking new ones for a while.',
  ]);

/** The terms of MyPi Cloud, card by card. */
const cloudTerms = (about: About) =>
  card('In short', [
    `These terms are between you and ${name(about)}, who runs MyPi Cloud. You accept them by creating an account.`,
    'MyPi Cloud is a free beta. What you put here stays yours. Share only what you may, and do no harm.',
    `Write to us here: ${writeTo(about)}`,
  ]) +
  card('What you get', [
    `MyPi Cloud is free during the beta, for one person or a team of up to ${QUOTA.membersPerTeam}. It can change, be slow, or be down.`,
    'Later, teams will pay. We tell you at least 30 days before, and nobody is charged without saying yes.',
    'A larger team needs an agreement with us: <a href="/contact">reach out</a>.',
    `A server of your own has <a href="${ABOUT.team}">its own license</a>. It is free for up to 10 people.`,
    'The MyPi app on your computer has its own license, the MIT License. It works without MyPi Cloud.',
  ]) +
  freeAccount() +
  card('Your account', [
    'You are 16 or older. Each person has one account, and no program makes accounts.',
    'What happens with your account is up to you. Keep your sign-in safe, and tell us when someone else has it.',
  ]) +
  card('What you put here', [
    'It stays yours. You let us keep it, copy it and show it, only to run MyPi Cloud for you and the people you share it with.',
    'Only sync what you may share. If your employer limits where project knowledge may go, check first.',
    'What you shared with a team stays with the team when you leave.',
    'Connect a GitHub account only if you may. Everyone who can see a pull request can read MyPi’s card on it.',
    'A “/mypi rule” line becomes a team rule in your name. Write only what your team may keep. MyPi’s answer on GitHub shows its words.',
  ]) +
  card('What you may not do', [
    'Break the law, or other people’s rights.',
    'Try to read other people’s workspaces, get around a limit, or break the service. If you find a hole, tell us in private.',
    'Store or send harmful software, or use MyPi Cloud to store files.',
    'Sell MyPi Cloud on, or offer it to others as your own service.',
  ]) +
  card('Work done by agents', [
    'MyPi has agents answer questions and change code, on people’s own computers and with their own models.',
    'Agents make mistakes. Check what you merge, run or rely on.',
  ]) +
  card('Ending it', [
    'You can leave at any time and take your data with you.',
    'We may close an account that breaks these terms or harms others. When we can, we tell you first, so you can download your data.',
    'We may end the beta. Then we tell you at least 30 days before.',
  ]) +
  card('What we cannot promise', [
    'As far as the law allows, MyPi Cloud comes as it is, without any warranty.',
    'We try hard not to lose data, and we keep daily copies. Keep using MyPi on your computer: your notes stay there too.',
    'As far as the law allows, we are not liable for lost data, lost profit or indirect damage.',
    'In all, we are liable for at most what you paid us in the last 12 months, or 50 US dollars if that is more.',
    'Some countries give people rights that no terms can take away. These terms do not try to.',
  ]) +
  card('Law and changes', [
    `${about.law ? `The law of ${esc(about.law)}` : `The law of the US state where ${name(about)} lives`} applies, unless the law where you live protects you better.`,
    'The date at the top changes with these terms. For a change that matters, this page says so at its top 14 days before.',
    'If you do not agree with a change, you can leave before it holds.',
  ]);
const name = (about: About) => (about.name ? esc(about.name) : 'the person');

export const terms = (about: About) =>
  (about.cloud
    ? `<h1>Terms</h1><p class="muted">Last changed ${CHANGED}.</p>` + cloudTerms(about)
    : '<h1>Terms</h1><p class="muted">Beta.</p>' +
      whoCard(about) +
      card('Using this server', [
        'Your organisation runs this server for its people. Its own rules hold here.',
        'Only sync what you may share. If your employer limits where project knowledge may go, check first.',
        'Do not try to read what was not shared with you, or to break the service.',
      ])) + '<p class="muted"><a href="/">Back</a> · <a href="/privacy">Privacy</a></p>';
