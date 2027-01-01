// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// What the dashboard API answers with. Copied from packages/platform (app-api.ts, app-data.ts,
// team-routes.ts): the app never imports the server's code.
import type {
  Evidence,
  ExpertRecord,
  ProgressResponse,
  TeamAgent,
  TeamWorkspace,
  Thread,
  ThreadDetail,
} from '@mypi/protocol';

export type { TeamWorkspace };
export type TeamRole = TeamWorkspace['role'];
export interface Me {
  user: { id: string; name: string; email: string; operator: boolean; password: boolean };
  teams: TeamWorkspace[];
  server: {
    name: string;
    mode: 'cloud' | 'team';
    version: string;
    url: string;
    /** The address of the client's one-line installer, when this server offers one. */
    install?: string | null;
    /** Whether computers can be used from here (0.35.5). An older server does not say. */
    remote?: boolean;
  };
  github: {
    /** "Sign in with GitHub" exists here (MyPi Cloud only). */
    enabled: boolean;
    /** A GitHub account is linked to this person. */
    connected: boolean;
    /** Linking through the server's GitHub App is offered here (0.34). */
    link: boolean;
    /** The linked account's login, once the server knows it (0.34). */
    login?: string;
  };
  /** Where work starts from here (0.39): the id of one of this person's links (`LinkView.id`). Null: none chosen. */
  defaultComputer: string | null;
}
/** One of your experts, as `GET /app/api/agents` lists it (0.39, experts.ts). */
export interface AgentRow {
  uid: string;
  updated: number;
  /** The name of the computer that made it, as it signed in. Null: not known here. */
  computer: string | null;
  data: ExpertRecord;
}
/** `GET /app/api/agents`: whether the server keeps experts yet, from when on (a time) while not, and yours. */
export interface AgentsAnswer {
  open: boolean;
  from: number | null;
  experts: AgentRow[];
}
export interface Person {
  id: string;
  name: string;
  role: string;
  joined: number;
}
export interface OpenInvite {
  id: string;
  role: string;
  created: number;
  expires: number;
  by: string | null;
}
export interface TeamProject {
  id: string;
  name: string;
  remote: string;
  created: number;
  notes: number;
  runs: number;
  updated: number | null;
}
export interface TeamDetail {
  team: TeamWorkspace;
  members: Person[];
  invites: OpenInvite[];
  /** Repositories and folders: not your own project, not the handbook. */
  projects: TeamProject[];
  /** In your private workspace, once a computer with MyPi 0.20 synced. */
  me?: OwnProject | null;
  /** In a team, once someone's MyPi asked for it, when you may read it. */
  handbook?: Handbook | null;
  /**
   * In a team on MyPi Cloud (0.35.1): how many people it has, how many it may have, and why nobody can
   * be added now.
   */
  size?: { n: number; most: number; full: string | null };
}
/** Your own project in your private workspace (0.20), with what is in it. */
export interface OwnProject {
  id: string;
  /** Notes about you. */
  aboutYou: number;
  /** Notes you kept from a project when it moved into a team. */
  kept: number;
  /** Session summaries. */
  summaries: number;
}
/** A team's handbook (0.20): notes for the whole team, recalled in every project it shares. */
export interface Handbook {
  id: string;
  notes: number;
}
export interface InviteLink {
  id: string;
  link: string;
  expires: number;
}
export interface ProjectDetail {
  project: {
    id: string;
    name: string;
    remote: string;
    role: 'owner' | 'member' | null;
    members: number;
    team: string;
    personal: boolean;
  };
  team: TeamWorkspace;
  members: Person[];
  counts: { notes: number; held: number; runs: number; sessions?: number };
}
/** Two changes made at once: the stored value stays, the other one is kept here. */
export interface Conflict {
  field?: string;
  value?: unknown;
  by?: string;
  at?: number;
}
export interface NoteView {
  uid: string;
  project: string;
  text: string;
  type: string;
  status: string;
  source: string;
  held: boolean;
  conflict: Conflict | null;
  supersededBy: string | null;
  author: { id: string; name: string };
  mine: boolean;
  votes: number;
  myVote: number;
  comments: number;
  version: number;
  created: number;
  updated: number;
  /** In your own project: the project key a kept note came from ('' for a note about you). */
  scope?: string;
  scopeName?: string | null;
  /** Which of your computers added it (its sign-in label; 'web': the dashboard). Yours only. */
  device?: string;
  /** Its topic as the chosen computer of yours groups it (null: unsorted), when asked for. */
  topic?: string | null;
  /** The places in the repository it applies to (0.34), when it names any. */
  paths?: string[];
  /**
   * A team rule's three numbers (0.34): the sums from every computer, and how often a reviewer
   * said it again. Only on a convention in a team's project or handbook, once there is any.
   */
  use?: { reached: number; cited: number; again: number };
}
export type FoundNote = NoteView & { projectName: string };
/** One session summary of yours (0.22). */
export interface SummaryView {
  uid: string;
  goal: string;
  summary: string;
  decisions: string[];
  openThreads: string[];
  nextStep: string | null;
  started: number | null;
  ended: number | null;
  /** When it happened. */
  at: number;
  source: string;
  scope: string;
  scopeName: string | null;
  project: { id: string; name: string } | null;
  device: string | null;
  /** The agent it was in (0.23): Claude Code or Codex; null for Pi. */
  agent?: 'claude-code' | 'codex' | null;
}
export interface MemoryProject {
  id: string;
  name: string;
  remote: string;
  team: { id: string; name: string; personal: boolean };
  notes: number;
  runs: number;
  sessions: number;
  updated: number | null;
}
/** The Memory page (GET memory). */
export interface MemoryOverview {
  own: { id: string; aboutYou: number; kept: number; summaries: number } | null;
  leftOff: SummaryView[];
  projects: MemoryProject[];
  recent: FoundNote[];
  computers: { name: string; used: number; client: string | null }[];
}
/** A project's topics as one of your computers groups its notes (GET projects/:id/topics). */
export interface ProjectTopics {
  computers: { id: string; name: string; updated: number; notes: number }[];
  computer: string | null;
  topics: { name: string; count: number; position: number | null }[];
  unsorted: number;
}
export interface NoteResult {
  note?: NoteView | null;
  replaced?: string;
  deleted?: boolean;
}
/** A run's result as its author's computer summarised it. Every field may be missing. */
export interface RunData {
  /** A live run whose owner takes teammates' suggestions as directions (0.26). */
  steer?: boolean;
  name?: string | null;
  goal?: string | null;
  state?: string | null;
  metric?: string | null;
  direction?: string | null;
  baseline?: number | null;
  best?: number | null;
  experiments?: unknown;
  kept?: unknown;
  verdict?: string | null;
  branch?: string | null;
  /** Who did the experiments (0.23): `claude-code/opus`, `codex/default`, a Pi model. */
  agent?: string | null;
  /** `optimize`, `build` or `explore` (0.29). The server does not check a live card's. */
  kind?: string | null;
  playbook?: unknown;
  findings?: unknown;
  /** Its measured attempts (0.30), newest first, on a result's own page only. */
  tried?: TriedView[];
  report?: string | null;
  finished?: number | null;
  /**
   * Its evidence record (0.33), on a result's own page only. A record the server's check refuses
   * is left out, so the page has none. Version 2 (0.34) adds the team rules for its files.
   */
  evidence?: Evidence;
}
/** One measured attempt a run record carries (0.30), as the server shapes it for the pages. */
export interface TriedView {
  n: number;
  cause: string | null;
  change: string;
  expected: number | null;
  measured: number | null;
  base: number | null;
  result: 'kept' | 'discarded' | 'rejected';
  gain: number | null;
  agent: string | null;
  model: string | null;
  /** The title of the idea the attempt was assigned, when it had one. */
  idea: string | null;
  at: number;
}
/** An attempt in a project's What was tried (GET projects/:id/tried), with its run and who ran it. */
export interface ProjectTriedView extends TriedView {
  run: {
    uid: string;
    name: string | null;
    metric: string | null;
    direction: 'minimize' | 'maximize' | null;
  };
  by: { id: string; name: string; mine: boolean };
}
export interface RunView {
  uid: string;
  project: string;
  author: { id: string; name: string };
  mine: boolean;
  updated: number;
  comments: number;
  data: RunData;
}
/** A result's own page (GET projects/:id/runs/:uid). */
export interface RunPageView {
  run: RunView;
  comments: CommentView[];
  /** The card posted for its evidence (0.33): the pull request and the comment's address. */
  card?: { pr: number; url: string | null } | null;
}
/** A run at work. `author` is a person's id. */
export interface LiveCard {
  project: string;
  uid: string;
  author: string;
  card: RunData;
  at: number;
}
export interface CommentView {
  uid: string;
  author: { id: string; name: string };
  mine: boolean;
  at: number;
  text: string;
}
export interface ActivityRow {
  seq: number;
  at: number;
  action: string;
  target: string | null;
  actor: string | null;
}
export interface Device {
  id: string;
  label: string;
  created: number;
  used: number;
  /** `mypi/0.16.0`: what it last said it runs (computers before MyPi 0.16 say nothing). */
  client: string | null;
}
export interface BetaCode {
  label: string;
  uses: number;
  used: number;
  created: number;
  expires: number | null;
}
/** The MyPi GitHub App on this server (GET admin/github). Names and addresses, never a secret. */
export interface GithubAppStatus {
  set: boolean;
  name: string | null;
  slug: string | null;
  /** Where its settings came from: the server's environment, or the files the button wrote. */
  source: 'env' | 'files' | null;
  /** Whether other GitHub accounts may install it; null when the server does not know. */
  public: boolean | null;
  /** Why the App is off, when its settings are there but cannot be used. */
  problem: string | null;
  /** Something GitHub said about a set App, such as a key it does not accept. */
  warning: string | null;
  /** The App's settings on GitHub, and the address a team installs it from. */
  settings: string | null;
  install: string | null;
  /** The GitHub it lives on: github.com, or a company's own. */
  host: string;
  /** When GitHub last sent an event, and the last one the server could not handle (which kind). */
  events: { last: number | null; failed: number | null; failedEvent: string | null } | null;
  /**
   * The 30 days read when a repository begins to count: how many repositories are read, being
   * read and failed, and why the newest failure happened.
   */
  starts: { done: number; reading: number; failed: number; reason: string | null } | null;
}
/** One GitHub account a team is connected to: the MyPi GitHub App as installed there. */
export interface GithubConnection {
  /** GitHub's number for that installation, as digits. */
  installation: string;
  account: string;
  kind: 'user' | 'organisation';
  /** Whether it covers every repository of the account, or the ones its owner selected. */
  repos: 'all' | 'selected';
  since: number;
  /** Who connected it; null once that account is deleted. */
  by: string | null;
  suspended: boolean;
  /** GitHub said the App was removed from this account. */
  removed: boolean;
  /**
   * How many repositories the team's list holds for it: the ones a person who connected it, or
   * read its list again, could write to on GitHub. Only they are served. Their names are not sent.
   */
  covers: number;
  /** When the list was last read; null if it never was. */
  refreshed: number | null;
  /** How many repositories GitHub said that person could reach, at that reading. */
  total: number | null;
  /** That reading stopped at the limit (`TeamGithub.limit`). */
  partial: boolean;
  /** Where the account's owner changes or removes the App on GitHub. */
  manage: string | null;
}
/** A team's GitHub connections (GET teams/:team/github). Names and times, never a token. */
export interface TeamGithub {
  /** Whether this server has a GitHub App at all. */
  app: boolean;
  host: string;
  /** As many repositories as one reading of a list keeps. */
  limit: number;
  connections: GithubConnection[];
  /** The team's projects that are repositories on that GitHub, and the connection serving each. */
  projects: {
    id: string;
    name: string;
    remote: string;
    installation: string | null;
    /**
     * Why no connection serves it. An owner is told which: `not-covered` is "its account is
     * connected, but the repository is not on the team's list". Every other member gets
     * `not-served`, whatever the reason.
     */
    reason: 'no-app' | 'not-connected' | 'suspended' | 'not-covered' | 'not-served' | null;
  }[];
}
/** Who may make an account on MyPi Cloud (0.35.1): everyone, whoever has a code or an invite, nobody. */
export type WhoMay = 'open' | 'code' | 'closed';
export interface SignupStatus {
  /** What was chosen, and what holds: codes are needed while Open lacks something. */
  who: WhoMay;
  now: WhoMay;
  missing: ('github' | 'name')[];
  /** New accounts in 24 hours: the most there may be, and how many there were. */
  perDay: number;
  today: number;
  /** False: behind a proxy, the server was not told where to read people's addresses. */
  seesCallers: boolean;
}
/** `GET setup`: what a person did already, for Get started. */
export interface Setup extends ProgressResponse {
  /** A teammate can get an answer from their MyPi (0.35.1). */
  answers?: boolean;
}
/** Who runs the server and where to write, as the privacy page and the terms show it. */
export interface WhoRunsIt {
  name: string;
  write: string;
  /** The state or country whose law the terms follow. Empty: not said. */
  law: string;
}
/** A team that may have more people, or fewer, than any team. */
export interface TeamSize {
  slug: string;
  name: string;
  people: number;
  most: number;
}
/** The keys for signing in with GitHub (GET admin/github-signin). Never the secret. */
export interface GithubSignInStatus {
  set: boolean;
  /** Where they came from: the server's environment, or this page. */
  source: 'env' | 'file' | null;
  id: string | null;
  callback: string;
  /** Why keys that are there cannot be used. */
  problem: string | null;
  /** People who have no password: without GitHub they cannot sign in. */
  only: number;
  /** After saving: whether GitHub said that it knows them. */
  checked?: boolean;
  /** After removing: whether that turned open sign-up back to codes. */
  closed?: boolean;
}
/** What someone wrote through Reach out (GET admin/contacts). For operators only. */
export interface ContactRequest {
  id: string;
  name: string;
  email: string;
  company: string;
  people: string;
  place: string;
  message: string;
  created: number;
  answered: number | null;
}
/** How much an account stores, of how much (GET account/room). Null: no such limit. */
export interface Room {
  used: number;
  most: number;
}
export interface Overview {
  accounts: number;
  newAccounts: number;
  teams: number;
  projects: number;
  notes: number;
  runs: number;
  activeComputers: number;
  /** The MyPi versions on computers used this week. */
  clients: { client: string; computers: number }[];
  codes: BetaCode[];
  /** Each folder that gets the daily copy: its last copy, or when and why it failed. */
  backups: {
    target: string;
    ok: boolean;
    at: number;
    error?: string;
    lastCopy?: number;
  }[];
  whoRuns: WhoRunsIt;
  /** On MyPi Cloud: who may sign up, how full the disk is (in bytes), teams with a size of their own. */
  signup?: SignupStatus;
  disk?: { data: number; free: number | null; forNew: number; forAll: number };
  teamSizes?: TeamSize[];
}
/** A median in hours, or null when fewer than five pull requests make it; and how many do. */
export interface EvidenceMedian {
  hours: number | null;
  count: number;
}
/**
 * The pull requests opened in a window. Each is in one of `approved`, `open`, `drafts` and
 * `closed`, so they add up to `opened`.
 */
export interface EvidenceNumbers {
  opened: number;
  approved: number;
  /** Not approved, not a draft, not closed. */
  open: number;
  drafts: number;
  /** Closed or merged without an approval. */
  closed: number;
  /** How many carry a posted card, and how many of those read complete. */
  cards: number;
  complete: number;
  /** Hours from opened (or marked ready) to the first approval. */
  withCard: EvidenceMedian;
  withoutCard: EvidenceMedian;
}
/** One repository of a team's Evidence panel (GET teams/:team/evidence). */
export interface RepoEvidence {
  /** The project's key, `github.com/acme/api`, and its `owner/name`. */
  repo: string;
  name: string;
  /** Your projects that are this repository. */
  projects: string[];
  /** The window counted: the last 30 days, or since the repository began to count. */
  from: number;
  to: number;
  numbers: EvidenceNumbers;
  /** The starting point: the 30 days before the repository began to count. */
  start: {
    state: 'none' | 'reading' | 'done' | 'failed';
    from: number | null;
    to: number | null;
    opened: number | null;
    median: EvidenceMedian | null;
    /** Why the last reading did not finish, in the server's words. */
    failed: string | null;
    /** When a new reading may begin, while that is later than now. */
    again: number | null;
  };
}
/** A team's Evidence panel (GET teams/:team/evidence). */
export interface TeamEvidence {
  app: boolean;
  connected: boolean;
  days: number;
  repos: RepoEvidence[];
}
/** One week of a team's two lines (GET teams/:team/rules, 0.34). */
export interface RuleWeek {
  /** Its Monday at 00:00 UTC; the last week is the one under way. */
  from: number;
  /** Team rules made that week, and times a reviewer said a rule again. */
  made: number;
  again: number;
}
/** A team's two weekly lines, the last 12 weeks, oldest first. Numbers only, never a name. */
export interface RuleWeeks {
  weeks: RuleWeek[];
}
export interface Named {
  id: string;
  name: string;
}
/** A thread with a teammate (0.35), as the pages list it. It never says whether there is a draft. */
export interface ThreadHead extends Thread {
  /** The project it is about, when you are in it. */
  place: Named | null;
  /** You were asked, and no computer of yours is answering it now. */
  needsYou: boolean;
  /** You asked, and there is news since you last looked. */
  unread: boolean;
}
/** One thread with its messages (GET threads/:thread). */
export type ThreadPage = ThreadDetail & ThreadHead;
/** One of your teams, its people, and what your own MyPi does there. */
export interface PeopleTeam {
  team: Named;
  people: TeamAgent[];
  yours: { on: boolean; answers: boolean; code: boolean; work: boolean };
}
/** Your teams' people, and your threads that go on or have news (GET people). */
export interface PeopleView {
  teams: PeopleTeam[];
  threads: ThreadHead[];
}
/** One sum of a team's threads: each week's, the last one last, and all of them together. */
export interface ThreadSum {
  /** About how many; null: too few questions, or too few people behind them, to say. */
  weeks: (number | null)[];
  all: number | null;
}
/** A team's measure of its threads (GET teams/:team/thread-weeks, 0.35), the same for everyone in it. */
export interface ThreadWeeks {
  /** Each week's Monday at 00:00 UTC: the five before the one under way. */
  weeks: number[];
  /** Null in a team of fewer than three people; `merged` is null until the team connects GitHub. */
  sums: Record<
    | 'asked'
    | 'by_mypi'
    | 'passed'
    | 'by_person'
    | 'taken_back'
    | 'requested'
    | 'started'
    | 'proposed'
    | 'merged',
    ThreadSum | null
  > | null;
  /** Of ten questions, about how many a MyPi answered, and that answer stood. */
  ofTen: number | null;
  /** Whole hours from a request to its pull request, on average. */
  hours: number | null;
}
/** A note a teammate shared, word for word. */
export interface SharedNote {
  uid: string;
  text: string;
  at: number;
  project: Named;
}
/** A teammate, as far as you both can read (GET people/:person). */
export interface PersonView extends Named {
  you: boolean;
  teams: (Pick<TeamAgent, 'on' | 'answers' | 'work'> & {
    team: Named;
    /** The projects of the team that you are both in. */
    projects: { key: string; name: string }[];
  })[];
  shared: SharedNote[];
  /** They shared more than these. */
  more: boolean;
  threads: ThreadHead[];
}
