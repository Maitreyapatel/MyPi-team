// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// The privacy page's promises, held to the code. legal.ts says to keep the page true whenever what
// the server stores changes: these tests fail when the code moves and the page does not.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDb } from '@mypi/platform';
import { EVIDENCE_LIMITS, THREAD_LIMITS, FILE_LIMITS } from '@mypi/protocol';
import type { Db } from '../../packages/platform/src/db.js';
import { appManifest, GITHUB_CALLS } from '../../packages/platform/src/github-app.js';
import { WAITING_DAYS } from '../../packages/platform/src/github-cards.js';
import { SET_PASSWORD_FIRST } from '../../packages/platform/src/github-link.js';
import { RULE_DAYS, RULE_LIMITS } from '../../packages/platform/src/github-rules.js';
import { USE_LIMITS } from '../../packages/platform/src/note-use.js';
import { REPO_LIMIT } from '../../packages/platform/src/github-installations.js';
import { SIGN_IN_CALLS } from '../../packages/platform/src/github-signin.js';
import { startLimits } from '../../packages/platform/src/github-start.js';
import { DELIVERY_DAYS } from '../../packages/platform/src/github-sweep.js';
import { ABOUT } from '../../packages/platform/src/about.js';
import { CONTACT } from '../../packages/platform/src/contacts.js';
import {
  CHANGED,
  EXPERTS_KEPT,
  FILE_NAMES,
  privacy as privacyOf,
  terms as termsOf,
} from '../../packages/platform/src/legal.js';
import { ROOM } from '../../packages/platform/src/room.js';
import { SHARE } from '../../packages/platform/src/share.js';
import { QUOTA } from '../../packages/platform/src/teams.js';
import { tempDir } from '../helpers/tmp.js';

/** A page as a person reads it: no tags, one space between words. */
const read = (html: string) =>
  html
    .replace(/<wbr>/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ');
/** The pages of MyPi Cloud as they are before an operator said who runs it. */
const NOBODY = { cloud: true, name: '', write: null };
const PRIVACY = privacyOf(NOBODY);
const TERMS = termsOf(NOBODY);
const privacy = read(PRIVACY);

describe('the privacy page', () => {
  it('says plainly that the people who operate the server can read what it stores', () => {
    // AGENTS.md, rule 5. The GitHub rows are named too.
    expect(privacy).toContain(
      'The people who operate MyPi Cloud. They can read everything stored here, notes about you, session summaries and what MyPi keeps from GitHub included: it is not end-to-end encrypted.',
    );
    expect(privacy).toContain('They cannot read your password or your sign-in tokens.');
  });

  it('names every GitHub address the server can call, and no other', () => {
    // E11: the server never asks GitHub for code or changed lines, and the page names its fixed
    // list. A new address in GITHUB_CALLS fails here until the page names it too.
    const named = [...PRIVACY.replace(/<wbr>/g, '').matchAll(/<code>(\/[^<]*)<\/code>/g)].map(
      (m) => m[1]!,
    );
    // Signing in with GitHub (cloud-pages.ts) calls three, two of them on the App's list too.
    const signIn = Object.values(SIGN_IN_CALLS).map((url) => new URL(url).pathname);
    expect(new Set(named)).toEqual(
      new Set([...Object.values(GITHUB_CALLS).map((call) => call.path), ...signIn]),
    );
    expect(named.length).toBe(new Set(named).size);
    // Every other call to GitHub in those two files goes to one of the three.
    for (const file of ['cloud-pages.ts', 'github-signin.ts']) {
      const source = readFileSync(
        new URL(`../../packages/platform/src/${file}`, import.meta.url),
        'utf8',
      );
      const calls = [...source.matchAll(/\bfetch\(\s*([^,)]*)/g)].map((m) => m[1]);
      expect(calls.length, file).toBeGreaterThan(0);
      for (const to of calls) expect(to, file).toMatch(/^SIGN_IN_CALLS\.(token|user|emails)$/);
    }
    expect(privacy).toContain(
      'The server can call only these GitHub addresses. None of them gives a repository’s files, and it never asks for a pull request’s changed lines.',
    );
    expect(privacy).toContain(
      'It cannot read a repository’s files. The server never asks GitHub for code or for a pull request’s changed lines.',
    );
  });

  it('says what the App may do, as its manifest asks GitHub', () => {
    const manifest = appManifest('https://mypi.example.com');
    // Pull requests and checks, and the metadata GitHub always adds. No "Contents".
    expect(manifest.default_permissions).toEqual({
      pull_requests: 'write',
      checks: 'write',
      metadata: 'read',
    });
    expect(privacy).toContain('The App can see pull requests and checks.');
    expect(privacy).toContain(
      'It edits only what it wrote. The only comment it deletes is its own card, when it posts that card again with a count.',
    );
    // One address on the list deletes: a card's own comment (GitHub's "Pull requests", write).
    const deletes = Object.entries(GITHUB_CALLS).filter(([, call]) => call.method === 'DELETE');
    expect(deletes.map(([name]) => name)).toEqual(['deleteComment']);
    expect(PRIVACY.replace(/<wbr>/g, '')).toContain(
      'Editing a card, or deleting it to post it again with a count: <code>/repos/{owner}/{repo}/issues/comments/{comment_id}</code>.',
    );
  });

  it('gives the numbers the code keeps to', async () => {
    const dir = await tempDir();
    const db = openDb(dir.path);
    try {
      const limits = startLimits({ db });
      expect(privacy).toContain(`from the ${limits.days} days before`);
      expect(privacy).toContain(`up to ${limits.most} of them`);
      // A repository is read again only after a day: the page says "about a day".
      expect(limits.againMs).toBe(86_400_000);
      expect(privacy).toContain('For about a day after reading a repository’s pull requests');
    } finally {
      db.close();
      await dir.cleanup();
    }
    expect(privacy).toContain(`up to ${REPO_LIMIT.toLocaleString('en-US')}.`);
    // The hourly sweep (github-sweep.ts) holds these on a quiet server too.
    expect(privacy).toContain(`goes after ${WAITING_DAYS} days, or when its author leaves`);
    expect(privacy).toContain(`Each id goes after ${DELIVERY_DAYS} days.`);
    expect(privacy).toContain('Daily copies keep deleted data for up to 14 days.');
  });

  it('says what is never kept from GitHub', () => {
    expect(privacy).toContain(
      'MyPi never keeps code, a pull request’s title or description, labels, commit messages, or who opened or merged it.',
    );
    expect(privacy).toContain(
      'Of a review, MyPi keeps only its rule lines, as above, never the rest of its text.',
    );
    expect(privacy).toContain(
      'That is every repository they can write to on that account, not only the team’s projects.',
    );
    expect(privacy).toContain(
      'MyPi uses that person’s GitHub token to check what they can reach, then drops it. It is never stored',
    );
    // Connecting a team still links no GitHub account to a MyPi account: linking is its own step.
    expect(privacy).toContain(
      'It is never stored, and connecting a team links no GitHub account to a MyPi account.',
    );
  });

  it('says what linking your GitHub account keeps, for how long, and who sees it (0.34)', () => {
    for (const sentence of [
      'The GitHub account you link, if you link one: its number and login.',
      'You can also link your own GitHub account under Account → Security.',
      'For a GitHub account you link: its number and login, beside your MyPi account. They are kept until you unlink it or delete your account.',
      'Linking needs you signed in to MyPi, then signed in to GitHub, in the same browser.',
      'Linking uses your GitHub token once, to ask GitHub who you are, then drops it. It is never stored.',
      'On MyPi Cloud, a linked GitHub account is also a way to sign in.',
      'On MyPi Cloud, it also asks for your MyPi password first, when you have one.',
      'On MyPi Cloud, signing up with GitHub links that account the same way. There, unlinking needs a password on your account first.',
      'The log also keeps when you link or unlink your GitHub account, never which account it was.',
      'Unlinking your GitHub account under Account → Security deletes its number and login. Deleting your account does too.',
      'You can unlink it as long as it is kept, also on a server whose GitHub App is gone.',
      'Only you see which GitHub account you linked.',
      'The App’s answer to your rule line gives your name in MyPi, so readers of the pull request can tell.',
      'Link or unlink your own GitHub account under Account → Security.',
      // Linking uses two addresses already on the list, named for it.
      'While someone connects a team or links their account, with their own token: /login/oauth/access_token , /user ,',
    ])
      expect(privacy).toContain(sentence);
    expect(privacy).not.toContain('or your GitHub account number');
    // MyPi Cloud refuses to unlink the only way a person signs in, in these words.
    expect(SET_PASSWORD_FIRST).toContain('Set a password above first, then unlink GitHub.');
  });

  it('says what a review’s rule lines keep, for how long, and who reads them (0.34)', () => {
    for (const sentence of [
      'Rules you add to a team from a GitHub review, as notes of yours.',
      'and answers rule lines in their reviews.',
      'Of each review on a connected repository, MyPi reads when it was written, whether it approves, and GitHub’s number for its author.',
      'It also reads whether GitHub calls that person the repository’s owner, a member of its organisation, or a collaborator. MyPi does not keep that.',
      'A “/mypi” line does nothing when its writer is on no team there, and is no owner, member or collaborator on GitHub.',
      `In a review written in the last ${RULE_DAYS} days, MyPi also reads the lines that start with “/mypi”, ${RULE_LIMITS.lines === 3 ? 'three' : RULE_LIMITS.lines} at most. It keeps no other text of a review.`,
      'A “/mypi rule” line from a linked teammate adds a team rule: a note by them, in that repository’s project.',
      'With “for the team:”, the rule goes in the team’s handbook instead.',
      'The App answers the review in one comment of its own.',
      'That answer shows the rule’s words, the reviewer’s name in MyPi, and where the rule applies. Everyone who can see the pull request on GitHub can read it.',
      'A reviewer on two teams of one repository adds the rule to both. The answer then says in how many projects.',
      'On a private repository, the answer to “/mypi again N” shows that rule’s first words. Elsewhere it gives only the number.',
      'The App’s answers to rule lines stay when a repository is made public. They show rules’ words and the reviewer’s name in MyPi.',
      'Writing the card, and answering a review’s rules: that comments address,',
      'Reading a review’s rule lines calls no address beyond this list: they come in the review events GitHub already sends.',
      'A rule from a review is a note by its reviewer, kept like any other note.',
      `A line from an owner, member or collaborator who has not linked GitHub waits ${RULE_DAYS} days for them. It is kept with its words, their GitHub number, the repository, the pull request’s number and when.`,
      'A reviewer says a rule again with “/mypi again N” for rule N on the card, or by writing the same rule.',
      'Each time a reviewer says a rule again, MyPi keeps which rule, its project, the pull request’s number and when, never who.',
      `A rule line that waits for its reviewer goes after ${RULE_DAYS} days, or as soon as they link GitHub.`,
      'It goes sooner once no connected team has a project for its repository. Removing the App does that, and so can a disconnect or deleting the project.',
      'When its reviewer links, it is added only where their team is still connected to that repository.',
      'Its author can undo it on its page in MyPi.',
      'The App’s answer to a rule line stays on GitHub as posted, also after the rule is undone. MyPi never edits or deletes it.',
      'What says a rule was said again goes with its project. It stays when the rule is undone.',
      'A rule from a review reaches the team as any note does, with its author’s name.',
      'A team sees how many times each rule was said again, and the team’s count for each week, never who said it.',
      'In MyPi, no one sees a rule line that waits for its reviewer, or the GitHub number kept with it.',
    ])
      expect(privacy).toContain(sentence);
    // The page names no new address for it: the answer is a comment, on the card's address.
    expect(privacy).not.toContain('review text');
  });

  it('says what a card’s team rules and teammates show, and only where (0.34)', () => {
    for (const sentence of [
      'On a private repository, a card may also list the team rules for its files, by first line and author.',
      'It may also name up to 2 teammates who know that part of the code, and why.',
      'On any other repository, the card says only how many team rules apply. Its hidden part holds no rule, and no teammate who knows the area.',
      'That hidden part does name the card’s author, and anyone who repeated its check.',
      // An edited comment keeps its earlier versions on GitHub: a card that showed lines is
      // deleted and posted again instead (evidence-post.test.ts holds the calls).
      'When a repository is made public, MyPi deletes each of its cards and posts it again with counts only. Its earlier versions go with it.',
      'If MyPi misses that moment, the next pull request event there does it.',
      'On a private repository, everyone who can read the pull request can open a card’s earlier versions.',
    ])
      expect(privacy).toContain(sentence);
    // The record's own limit is the page's number.
    expect(EVIDENCE_LIMITS.knows).toBe(2);
  });

  it('says when GitHub data goes: a disconnect, an uninstall, and each delete', () => {
    for (const sentence of [
      'Disconnecting a team from a GitHub account deletes that connection and its list.',
      'Once GitHub says the App was removed from an account, every team’s list for it goes',
      'Cards stay after a disconnect or an uninstall.',
      'Cards go when their project is deleted, moved into a team or merged, or when their team is deleted.',
      'Deleting a project or a team deletes what MyPi kept about its pull requests',
      'Deleting your account takes your name off the connections you made.',
      'Deleting your account also disconnects your personal GitHub account everywhere you connected it',
      'Your name becomes “Former member” on every card and research result you sent, and in those your teams keep.',
      'That covers a repeat, and the author of a note or a rule. You also leave the teammates who know an area.',
      'Your teammates’ computers get the changed research results at their next sync.',
      'Your name on someone else’s card or research result, in a team you had left before, stays.',
      'So does your name in words people wrote, such as a note, a goal or a report.',
      'A card already on GitHub keeps the names it shows until MyPi writes it again.',
      'Connecting and disconnecting also log an organisation’s name',
      'For a personal GitHub account, the log keeps only that it is personal and GitHub’s number for it, never its login.',
    ])
      expect(privacy).toContain(sentence);
  });
});

describe('the privacy page of a server of one’s own (0.35.5)', () => {
  const own = privacyOf({
    cloud: false,
    name: 'Acme IT',
    write: { text: 'it@acme.example', href: 'mailto:it@acme.example' },
  });
  const text = read(own);

  it('says nothing that is true only on MyPi Cloud', () => {
    for (const word of [
      'MyPi Cloud',
      'Cloudflare',
      'private workspace',
      'sealed',
      'Reach out',
      'mypi cloud',
      '/user/emails',
    ])
      expect(text, word).not.toContain(word);
  });

  it('says who has it and can read it, and that notes about a person never come', () => {
    expect(text).toContain('Acme IT runs this server.');
    expect(text).toContain('The makers of MyPi cannot read it.');
    expect(text).toContain('The people who run this server. They can read everything stored here');
    expect(text).toContain('Notes about you, your conversations with coding agents and your code');
    expect(text).toContain('Your MyPi’s page and rules stay on the computer where you set them.');
    // It keeps the same words where the same is true.
    for (const same of [
      'Drafts never reach',
      'Daily copies keep deleted data',
      'What MyPi keeps from GitHub',
    ])
      expect(text, same).toContain(same);
  });

  it('names every GitHub address such a server can call, and no other', () => {
    const named = [...own.replace(/<wbr>/g, '').matchAll(/<code>(\/[^<]*)<\/code>/g)].map(
      (m) => m[1]!,
    );
    expect(new Set(named)).toEqual(new Set(Object.values(GITHUB_CALLS).map((call) => call.path)));
  });
});

describe('the GitHub tables', () => {
  // The page says what each of these keeps. A new column is a new thing kept: say it on the
  // privacy page and in the runbook's "What is stored", then add it here.
  const COLUMNS: Record<string, string[]> = {
    github_installations: ['id', 'account', 'kind', 'repos', 'suspended', 'created', 'removed'],
    team_github: ['team', 'installation', 'by', 'created', 'refreshed', 'total'],
    team_github_repos: ['team', 'installation', 'repo', 'repo_id', 'by', 'proved'],
    github_deliveries: ['id', 'at'],
    github_pulls: [
      'repo_id',
      'number',
      'repo',
      'opened',
      'ready',
      'approved',
      'merged',
      'closed',
      'head',
      'branch',
      'fork',
      'draft',
      'updated',
      'before',
      'private',
    ],
    github_starts: ['repo_id', 'repo', 'started', 'finished', 'failed', 'pulls'],
    github_readings: ['repo_id', 'started'],
    // 0.34: rules from reviews. A waiting line keeps GitHub's number for its reviewer; a rule
    // said again keeps the pull request's number and when, never who.
    github_rule_waits: [
      'id',
      'subject',
      'installation',
      'repo_id',
      'repo',
      'number',
      'uid',
      'rule',
      'at',
    ],
    github_said_again: ['uid', 'project', 'number', 'at'],
    github_cards: [
      'id',
      'project',
      'repo',
      'repo_id',
      'number',
      'branch',
      'author',
      'device',
      'evidence',
      'now',
      'head',
      'status',
      'why',
      'marked',
      'notes',
      'comment',
      'check_run',
      'check_head',
      'created',
      'changed',
      'posts',
    ],
  };
  let dir: Awaited<ReturnType<typeof tempDir>>;
  let db: Db;
  beforeAll(async () => {
    dir = await tempDir();
    db = openDb(dir.path);
  });
  afterAll(async () => {
    db.close();
    await dir.cleanup();
  });

  it('hold exactly the columns the page describes', () => {
    const tables = (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '%github%'")
        .all() as { name: string }[]
    ).map((row) => row.name);
    expect(tables.sort()).toEqual(Object.keys(COLUMNS).sort());
    for (const [table, columns] of Object.entries(COLUMNS)) {
      const has = (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(
        (column) => column.name,
      );
      expect(has, table).toEqual(columns);
    }
  });

  it('have no place for a title, a text, a label or a person on GitHub', () => {
    const all = Object.values(COLUMNS).flat();
    for (const word of ['title', 'body', 'description', 'label', 'login', 'review', 'message'])
      expect(
        all.filter((column) => column.includes(word)),
        word,
      ).toEqual([]);
  });
});

describe('the front door of MyPi Cloud (0.35.1)', () => {
  it('says what an account takes from GitHub, and what is counted', () => {
    for (const sentence of [
      'With GitHub, MyPi takes four things from it: your account’s number and login, your name, and your main email address.',
      'It takes that address only when GitHub has checked that it is yours. It asks for nothing of your repositories.',
      'MyPi uses GitHub’s token for that once, then drops it. It is never stored.',
      'To slow down abuse, MyPi counts new accounts and messages by network address, for a day. That count is in memory only.',
    ])
      expect(privacy).toContain(sentence);
  });

  it('says what Reach out keeps, for how long, and who reads it, as the table holds it', async () => {
    const dir = await tempDir();
    const db = openDb(dir.path);
    try {
      const columns = db.prepare('PRAGMA table_info(contacts)').all();
      expect(columns.map((column) => column.name)).toEqual([
        'id',
        'name',
        'email',
        'company',
        'people',
        'place',
        'message',
        'created',
        'answered',
      ]);
    } finally {
      db.close();
      await dir.cleanup();
    }
    for (const sentence of [
      'MyPi keeps what you put in the form: your name, work email, company, how many people you are, where MyPi should run, and your message.',
      'Only the people who run this server can read it.',
      `It is deleted ${CONTACT.answered} days after they marked it answered, and after a year in any case.`,
      'The network address it came from is not kept with it.',
    ])
      expect(privacy).toContain(sentence);
    expect(CONTACT.most).toBe(365);
  });

  it('gives the limits of a free account as the code holds them', () => {
    const page = read(TERMS);
    for (const sentence of [
      `Room for ${ROOM.account / 1_000_000} MB in all, whichever team it is in.`,
      `Up to ${QUOTA.teamsPerPerson} teams you make, with up to ${QUOTA.membersPerTeam} people in each.`,
      `Up to ${QUOTA.projectsPerTeam} projects in a workspace, and ${QUOTA.recordsPerProject.toLocaleString('en-US')} notes and results in a project.`,
      `Up to ${SHARE.changes.toLocaleString('en-US')} changes in a day.`,
      'When an account is full, nothing in it is deleted.',
    ])
      expect(page).toContain(sentence);
    // The front page promises the same number of people.
    expect(ABOUT.front.lines).toContain(
      `A team of up to ${QUOTA.membersPerTeam}, invited with a link`,
    );
  });

  it('name who runs the server and where to write, once an operator said it', () => {
    const about = {
      cloud: true,
      name: 'Acme <Hosting>',
      write: { text: 'help@acme.example', href: 'mailto:help@acme.example' },
    };
    expect(privacyOf(about)).toContain('Acme &lt;Hosting&gt; runs MyPi Cloud.');
    expect(termsOf(about)).toContain('between you and Acme &lt;Hosting&gt;, who runs MyPi Cloud');
    for (const page of [privacyOf(about), termsOf(about)])
      expect(page).toContain('<a href="mailto:help@acme.example">help@acme.example</a>');
    // Whose law holds, once it was said.
    expect(termsOf(about)).toContain(
      'The law of the US state where Acme &lt;Hosting&gt; lives applies',
    );
    expect(termsOf({ ...about, law: 'Oregon <USA>' })).toContain(
      'The law of Oregon &lt;USA&gt; applies, unless the law where you live',
    );
    // A server for one organisation has no sign-up, no limits of an account and no such form.
    const own = { ...about, cloud: false, write: null };
    for (const page of [privacyOf(own), termsOf(own)]) {
      expect(page).toContain('runs this server.');
      expect(page).not.toMatch(/Reach out|\/contact|When you make an account|free account|liable/);
    }
  });

  it('keep to plain, short sentences', () => {
    const mine = PRIVACY.split('<b>What MyPi sends here</b>')[0]!;
    const items = [...`${mine}${TERMS}`.matchAll(/<li>(.*?)<\/li>/g)];
    expect(items.length).toBeGreaterThan(70);
    for (const [, item] of items)
      for (const sentence of read(item!).split(/(?<=[.!?])\s+/))
        expect(sentence.trim().split(/\s+/).length, sentence).toBeLessThanOrEqual(25);
  });

  // What the GDPR (articles 13 and 14), Californian law and the FTC ask such a page to say. Whoever takes
  // one of these out has to know that.
  it('say what the law asks for, on MyPi Cloud', () => {
    for (const [asks, words] of Object.entries({
      'who, and how to reach them': 'runs MyPi Cloud. Write to them here',
      'why, and on what ground': 'In law: our contract with you.',
      'the interest relied on': 'In law: our legitimate interest.',
      'where it came from': 'takes four things from it',
      'who gets it': 'Cloudflare passes on all traffic',
      'another country': 'This server is in the United States.',
      'for how long': 'As long as you have an account.',
      'to see, correct and delete it': 'see, download and delete your data, and correct',
      'to object and to restrict': 'ask us to stop using your data, to use less of it',
      'to take it along': 'You can see, download and delete your data yourself',
      'to complain': 'complain to the data protection authority',
      'what is needed': 'there can be no account',
      'no machine decides': 'No machine decides anything about you by itself.',
      'selling (CCPA)': 'Your data is not sold',
      'no worse treatment (CCPA)': 'Nobody is treated worse for asking.',
      'Do Not Track (CalOPPA)': 'Do Not Track',
      'when it changed (CalOPPA)': `Last changed ${CHANGED}`,
      'children (COPPA)': 'people of 16 and older',
      'a breach': 'If someone gets data they should not have',
    }))
      expect(read(PRIVACY), asks).toContain(words);
  });

  // "There are no others", "This server uses no AI model": what the page promises about the code.
  const SRC = join(import.meta.dirname, '..', '..', 'packages', 'platform', 'src');
  const code = readdirSync(SRC)
    .filter((name) => name.endsWith('.ts'))
    .map((name) => [name, readFileSync(join(SRC, name), 'utf8')] as const);
  it('say at the top, 14 days before, that names of files can go to the server', () => {
    const about = { cloud: true, name: 'Acme', write: null };
    const page = privacyOf(about).replace(/<[^>]+>/g, '');
    const notice = page.indexOf(`New from ${FILE_NAMES.from}: a heads-up`);
    expect(notice).toBeGreaterThan(0);
    expect(notice).toBeLessThan(page.indexOf('In short'));
    expect(page).toContain('Never what is in them.');
    expect(page).toContain('It does so only after you say yes, once for each project.');
    const days = (Date.parse(FILE_NAMES.from) - Date.parse(FILE_NAMES.said)) / 86_400_000;
    expect(days).toBeGreaterThanOrEqual(14);
    // Who runs a server for their own team tells them.
    expect(privacyOf({ ...about, cloud: false })).not.toContain('New from');
  });

  it('say at the top, 14 days before, that your experts will be kept here, and what of them (0.39)', () => {
    const about = { cloud: true, name: 'Acme', write: null };
    const page = read(privacyOf(about));
    const notice = page.indexOf(
      `New from ${EXPERTS_KEPT.from}: your experts on all your computers`,
    );
    expect(notice).toBeGreaterThan(0);
    expect(notice).toBeLessThan(page.indexOf('In short'));
    for (const sentence of [
      'For each, it keeps its name, its summary of some of your notes, which notes those are, and your choices about it.',
      'Only you see them, never a team. The people who run this server can read them.',
      'An expert goes when you delete it, or turn sync off for its project. All of them go with your account.',
      'An expert that rests on a note you kept to one computer stays on that computer.',
      `From ${EXPERTS_KEPT.from}, your experts:`,
      'Notes about you, session summaries, your experts, your topics and your computers’ names never go to a team.',
    ])
      expect(page).toContain(sentence);
    const days = (Date.parse(EXPERTS_KEPT.from) - Date.parse(EXPERTS_KEPT.said)) / 86_400_000;
    expect(days).toBeGreaterThanOrEqual(14);
    // The page changed that day, and says so at its top.
    expect(CHANGED).toBe(EXPERTS_KEPT.said);
    // A team's own server has no private space for anyone: it keeps none, and says so.
    const own = read(privacyOf({ ...about, cloud: false }));
    expect(own).not.toContain('New from');
    expect(own).toContain('Your experts: topics of your notes that you said yes to');
    expect(own).toContain('Each stays on the computer that proposed it.');
  });

  it('say that your default computer is kept, as the table holds it (0.39)', async () => {
    for (const cloud of [true, false])
      expect(read(privacyOf({ cloud, name: 'Acme', write: null }))).toContain(
        'Which of your computers is your default, where the dashboard starts work. Only you see it.',
      );
    const dir = await tempDir();
    const db = openDb(dir.path);
    try {
      // A column more is a sentence more on that page.
      expect(
        (db.prepare('PRAGMA table_info(users)').all() as { name: string }[])
          .map(({ name }) => name)
          .join(' '),
      ).toBe(
        'id email name password admin disabled failures locked_until created operator default_link',
      );
    } finally {
      db.close();
      await dir.cleanup();
    }
  });

  it('say what a team’s board keeps, as its tables hold it (0.36)', async () => {
    const about = { cloud: true, name: 'Acme', write: null };
    const plain = (html: string) => html.replace(/<[^>]+>/g, '');
    for (const page of [plain(privacyOf(about)), plain(privacyOf({ ...about, cloud: false }))]) {
      expect(page).toContain(
        'Goals on a team’s board: the sentence, when it is done, who wrote it, who has it',
      );
      expect(page).toContain('Never what a command printed.');
      expect(page).toContain('names of files your agent is about to change, and when.');
      expect(page).toContain(`Each goes after ${FILE_LIMITS.keepMs / 86_400_000} days.`);
    }
    const dir = await tempDir();
    const db = openDb(dir.path);
    try {
      const columns = (table: string) =>
        (
          db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all() as { name: string }[]
        ).map(({ name }) => name);
      // A column more is a sentence more on that page. None of these is for what a command printed, or for a file's content.
      expect(columns('goals').join(' ')).toBe(
        'id project n text why check_ origin author owner offered taken run branch passed failed pull done aside created updated seq',
      );
      expect(columns('goal_events').join(' ')).toBe('id goal at what who detail');
      expect(columns('goal_follows').join(' ')).toBe('goal user');
      expect(columns('goal_gone').join(' ')).toBe('id project author created seq');
      expect(columns('file_yes').join(' ')).toBe('project user at');
      expect(columns('file_touches').join(' ')).toBe('project user path at goal');
    } finally {
      db.close();
      await dir.cleanup();
    }
  });

  it('are right about cookies: one for the session, one for a trip to GitHub', () => {
    const names = new Set(
      code.flatMap(([, text]) =>
        [...text.matchAll(/[`'"]([\w-]+)=[^`'"]*; HttpOnly/g)].map((m) => m[1]),
      ),
    );
    expect([...names].sort()).toEqual(['mypi_flow', 'mypi_s']);
  });
  it('are right about whom this server calls: GitHub, the operator’s alert address, and itself', () => {
    const calls = code
      .filter(([, text]) => /\bfetch\(|\bctx\s*\.fetch\(|https?\.(get|request)\(/.test(text))
      .map(([name]) => name);
    expect(calls.sort()).toEqual(
      [
        'cloud-pages.ts', // GitHub: who someone is
        'deploy.ts', // this server's own /health
        'github-app.ts', // GitHub: the App
        'github-signin.ts', // GitHub: whether it knows the keys
        'links.ts', // a method of that name: relayed calls
        'main.ts', // the operator's alert address
        'link-routes.ts',
      ].sort(),
    );
  });
});

describe('the identities table', () => {
  // A linked GitHub account (0.34): GitHub's number and login, and nothing else from GitHub. The
  // page says so; a new column is a new thing kept.
  it('holds exactly what the page describes', async () => {
    const dir = await tempDir();
    const db = openDb(dir.path);
    try {
      expect(
        (db.prepare('PRAGMA table_info(identities)').all() as { name: string }[]).map(
          (column) => column.name,
        ),
      ).toEqual(['provider', 'subject', 'user', 'created', 'login']);
    } finally {
      db.close();
      await dir.cleanup();
    }
  });
});

describe('counts of use for shared notes (0.34)', () => {
  it('says what each computer sends, that only totals are shown, and when its counts go', () => {
    for (const sentence of [
      'For notes a team shares: how often each of your computers’ agents was given each one, and cited it. MyPi shows only totals.',
      'A team sees how often its notes reached and helped agents only as totals. MyPi never shows one computer’s or one person’s counts by themselves.',
      'In a small team, or when someone signs out, a member can work out one person’s part from a total.',
      'When someone leaves a team, their counts stay in its totals until they sign that computer out.',
      'Stop a computer sending how often team notes reached and helped its agents: mypi settings team-share-use off on that computer.',
      'Each computer’s newest counts replace the ones it sent before. They go when you sign it out, sign in on it again or remove it.',
      'They also go when the note, its project or your account is deleted. Turning sending off does not remove counts already sent.',
      `For one project, MyPi keeps the counts of your newest ${USE_LIMITS.signIns} sign-ins only.`,
    ])
      expect(privacy).toContain(sentence);
    // The page once said that nobody can learn one person's counts: a total can tell.
    expect(privacy).not.toContain('no one sees one computer’s or one person’s counts');
  });

  it('keeps two numbers for a sign-in and a note, and nothing else', async () => {
    // A new column is a new thing kept: say it on the page and in the runbook, then add it here.
    const dir = await tempDir();
    const db = openDb(dir.path);
    try {
      expect(
        (db.prepare('PRAGMA table_info(note_use)').all() as { name: string }[]).map(
          (column) => column.name,
        ),
      ).toEqual(['token', 'project', 'uid', 'reached', 'cited']);
    } finally {
      db.close();
      await dir.cleanup();
    }
  });
});

describe('threads between two people (0.35)', () => {
  // What the runbook's "What is stored" says is kept. A new column is a new thing kept: say it on the
  // privacy page and there, then add it here.
  const COLUMNS: Record<string, string[]> = {
    threads: [
      ...['key', 'id', 'team', 'asker', 'owner', 'kind', 'project', 'title', 'state'],
      ...['created', 'updated', 'asker_seq', 'owner_seq', 'asker_seen', 'owner_seen', 'told'],
      ...['hidden', 'question', 'pull'],
    ],
    thread_messages: ['thread', 'id', 'author', 'via', 'body', 'sources', 'at'],
    // A message taken back: its id and whose it was, never what it said.
    thread_taken: ['thread', 'id', 'author'],
    thread_claims: ['thread', 'token', 'stamp', 'rules', 'reads', 'until'],
    team_agents: ['team', 'user', 'on', 'answers', 'code', 'work', 'stamp', 'rules', 'at'],
    thread_gone: ['user', 'id', 'seq', 'started'],
    // How many changes of someone's threads there were, and who did what in which team.
    thread_numbers: ['user', 'seq'],
    thread_log: ['id', 'at', 'actor', 'action', 'team'],
    // Sums for a team and a week: no person, and no thread.
    thread_weeks: [
      ...['team', 'week', 'asked', 'by_mypi', 'passed', 'by_person', 'taken_back', 'requested'],
      ...['started', 'proposed', 'proposed_ms', 'merged', 'merged_ms'],
    ],
    // Which of those a thread raised, for as long as it is there.
    thread_counts: ['thread', 'question', 'sum', 'week'],
    // What a team's page says of weeks that are over.
    thread_shown: ['team', 'week', 'weeks', 'shown'],
  };
  it('says who reads a thread, how long it is kept, and what never comes here (0.35)', () => {
    for (const line of [
      'Only you and that teammate see a thread. The team’s owner does not.',
      'Drafts never reach MyPi Cloud, nor the fact that there is one.',
      'After that only its random id stays, so a computer that was off removes its copy.',
      `for up to ${THREAD_LIMITS.claimMs / 60_000} minutes at a time`,
      'A private note is named only as “one of your own notes”.',
      'never go to a team. Your MyPi can use one to answer a teammate only when you send that answer, or where you allowed it.',
      'That includes your threads, and your MyPi’s page and rules.',
    ])
      expect(privacy).toContain(line);
    // The old promise is nowhere.
    expect(privacy).not.toMatch(/never reach a team/);
  });
  it('hold exactly these columns, and no place for a draft', async () => {
    const dir = await tempDir();
    const db = openDb(dir.path);
    try {
      const names = (sql: string) =>
        (db.prepare(sql).all() as { name: string }[]).map((r) => r.name);
      expect(
        names(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE '%thread%' OR name LIKE '%agent%') ORDER BY name",
        ),
      ).toEqual(Object.keys(COLUMNS).sort());
      for (const [table, columns] of Object.entries(COLUMNS)) {
        expect(names(`PRAGMA table_info(${table})`), table).toEqual(columns);
        for (const word of ['draft', 'private', 'reason'])
          expect(columns.join(), table).not.toContain(word);
      }
    } finally {
      db.close();
      await dir.cleanup();
    }
  });
});

describe('when the rows of 0.34 go, as the page says', () => {
  /** Every source file of the server, by name. */
  const SRC = new URL('../../packages/platform/src/', import.meta.url);
  const sources = readdirSync(SRC)
    .filter((name) => name.endsWith('.ts'))
    .map((name) => ({ name, text: readFileSync(new URL(name, SRC), 'utf8') }));
  /** The files that delete rows of a table by name. */
  const deleting = (table: string) =>
    sources
      .filter(({ text }) => new RegExp(`DELETE FROM ${table}\\b`).test(text))
      .map(({ name }) => name);
  let dir: Awaited<ReturnType<typeof tempDir>>;
  let db: Db;
  beforeAll(async () => {
    dir = await tempDir();
    db = openDb(dir.path);
  });
  afterAll(async () => {
    db.close();
    await dir.cleanup();
  });
  const keys = (table: string) =>
    (
      db.prepare(`PRAGMA foreign_key_list(${table})`).all() as {
        table: string;
        from: string;
        on_delete: string;
      }[]
    )
      .map((key) => `${key.from} → ${key.table} ${key.on_delete}`)
      .sort();

  it('a linked account goes with its MyPi account, or when it is unlinked', () => {
    expect(keys('identities')).toEqual(['user → users CASCADE']);
  });

  it('a waiting rule line goes after its 7 days, at a link, or once no team holds its repository', () => {
    // No foreign key takes it. github-rules.ts takes it at a link and after 7 days;
    // github-installations.ts takes it at an uninstall, a disconnect or a project delete
    // (`forgetUncountedRuleWaits`, tested in review-rules.test.ts).
    expect(keys('github_rule_waits')).toEqual([]);
    expect(deleting('github_rule_waits')).toEqual(['github-installations.ts', 'github-rules.ts']);
  });

  it('what says a rule was said again goes with its project, and only with it', () => {
    expect(keys('github_said_again')).toEqual(['project → projects CASCADE']);
    expect(deleting('github_said_again')).toEqual([]);
  });

  it('a computer’s counts go with its sign-in, its project, or their note, or 20 newer sign-ins', () => {
    // A sign-in ends when the computer is signed out, signed in again or removed, or the account
    // is deleted: `tokens` rows go, and their counts with them.
    expect(keys('note_use')).toEqual(['project → projects CASCADE', 'token → tokens CASCADE']);
    // note-use.ts: those of a person's sign-ins past the newest 20 for a project.
    expect(deleting('note_use')).toEqual(['note-use.ts', 'records.ts']);
  });

  it('the App deletes only a card’s own comment, to post it again with a count', () => {
    const calling = sources
      .filter(({ text }) => text.includes("'deleteComment'"))
      .map(({ name }) => name);
    expect(calling).toEqual(['github-cards.ts']);
    const cards = sources.find(({ name }) => name === 'github-cards.ts')!.text;
    // One call, in `dropComment`, which `writeCard` runs only when lines turn to a count.
    expect([...cards.matchAll(/call\([^)]*'deleteComment'/g)]).toHaveLength(1);
    expect(cards).toContain("old?.notes === 'lines' && notes === 'count'");
  });

  it('the App writes its answer to rule lines once, and never edits it', () => {
    const rules = sources.find(({ name }) => name === 'github-rules.ts')!.text;
    const calls = [...rules.matchAll(/githubFor\([^,]+,[^,]+,\s*'(\w+)'/g)].map((m) => m[1]);
    expect(calls).toEqual(['comment']);
    expect(GITHUB_CALLS.comment.method).toBe('POST');
  });
});

describe('the terms', () => {
  it('say who can read a card on GitHub, and what a rule line becomes', () => {
    expect(read(TERMS)).toContain(
      'Connect a GitHub account only if you may. Everyone who can see a pull request can read MyPi’s card on it.',
    );
    expect(read(TERMS)).toContain(
      'A “/mypi rule” line becomes a team rule in your name. Write only what your team may keep. MyPi’s answer on GitHub shows its words.',
    );
  });
});
