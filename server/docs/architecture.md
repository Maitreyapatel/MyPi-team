# Architecture

## One server, used two ways

`packages/platform` is the only server. `createPlatform({ db, ... })` returns a request handler;
`startServer()` puts it on a port and adds daily backups.

- **`cloud` mode:** people sign up, each account gets a private workspace, and people create teams.
- **`team` mode:** one organisation, invite-only. This is what the team edition ships.

## Workspaces

Everything lives in one SQLite database. A **team** (table `teams`) groups projects and people. A
team with `personal = 1` is someone's private workspace: one person, no invites.

- Access has one gate: `role()` and `memberProjects()` in `db.ts` read the `members` table and
  nothing else. Joining an open team writes real `members` rows (marked `via = 'team'`) for each of
  its projects. A missed code path then gives too little access, never too much. A thread between
  two people (0.35) is not a project's: it has a gate of its own ([Threads](#threads)).
- A git remote is unique per team. Records are keyed by `(project, kind, uid)` and replay protection
  by `(user, op)`, so two workspaces never share a row.
- In `cloud` mode a new project goes to the caller's private workspace unless the request names a
  team. In `team` mode it goes to the organisation (`t_org`), whose projects stay invite-only.
- `POST /v1/projects/:id/move` takes a project from a private workspace into a team. Research and
  web notes wait for a teammate's OK again. The dashboard's route of that name moves nothing (0.34.2):
  a note its person keeps stands in the private workspace without a mark, so only their computer
  can leave it out. It answers with the command, in the page's words (`MOVE_WHY`, `moveCommand`).
- `POST /v1/projects/:id/merge` (0.25, `mergeProject` in `records.ts`) merges a project of your
  private workspace into another of your projects: every record moves (same rowid, new seq), and
  the old row stays with `merged_into` so your other computers follow (`me?merged=1`). Into a team,
  `keepPersonal` runs first. Refused while one of your computers does not follow merges yet
  (`tokens.follows_merges`). `memberProjects` leaves merged projects out, except for pulls.
- **A pull leaves out a deleted record that the person never had** (0.34.2, `newcomers.ts`): it went before
  they came to the team, or before its project did. The activity log must prove it; in any doubt it
  is sent, so no computer keeps a note that was deleted. The page is read and its cursors are worked out
  first, so a client goes on from the same place as before.
- `tests/platform/isolation.test.ts` walks both route tables as an outsider. A new route with a
  `project` or `team` scope is covered by it without more work.

## Files

| File                      | What it holds                                                                         |
| ------------------------- | ------------------------------------------------------------------------------------- |
| `db.ts`                   | The schema, migrations, and the two access functions every route goes through         |
| `teams.ts`                | Workspaces: create, join, leave, delete, move a project, quotas                       |
| `ctx.ts`                  | The request context, the route type, rate limits, the caller's address                |
| `api.ts`                  | The table of `/v1` routes (for the client) and the dispatcher                         |
| `projects.ts`             | Project routes: create, read, invite, roles, remove, leave, delete, move              |
| `team-routes.ts`          | Team routes for the client, and the functions the dashboard shares                    |
| `records.ts`              | Push and pull. The decision for each change comes from the protocol's `mergeOp`       |
| `auth.ts`                 | Passwords, tokens, invites, beta codes, sign-in for the CLI, device codes             |
| `pages.ts`                | Server-rendered pages: invite, sign-in, approve a computer                            |
| `cloud-pages.ts`          | Sign-up, GitHub sign-in, the `mypi login` hand-off (`/cli`), dashboard files          |
| `doors.ts`                | The front page, sign-up in its three states, sign-in, the GitHub button               |
| `signup.ts`               | Who may sign up, how many a day, and why someone new is turned away                   |
| `github-signin.ts`        | The two keys for signing in with GitHub: where they are kept, set and removed         |
| `who-runs.ts`             | Who runs this server and where to write, for the privacy page and the terms           |
| `contacts.ts`             | Reach out: the form, its limits, and the operator's side                              |
| `room.ts`                 | What one account may store, and what happens when the disk is short                   |
| `share.ts`                | What one account may take of the server's day, minute and memory                      |
| `operator-routes.ts`      | What else the Operator page shows and changes: the disk, a team's own size            |
| `app-api.ts`              | The table of `/app/api` routes (for the dashboard) and its dispatcher                 |
| `github-app.ts`           | The MyPi GitHub App: its settings, its tokens, the fixed list of GitHub calls         |
| `github-admin.ts`         | Creating the App from the Operator page, and `mypi-cloud github`                      |
| `github-installations.ts` | A team's GitHub connections, their lists, and which repositories count                |
| `github-connect.ts`       | "Connect GitHub" in a team's Settings: to GitHub and back                             |
| `github-link.ts`          | A person links their GitHub account through the App (Account → Security), and unlinks |
| `github-events.ts`        | `POST /github/webhook`: what GitHub tells the server                                  |
| `github-pulls.ts`         | What is kept about a pull request, and the lookups the card item uses                 |
| `github-start.ts`         | The starting point: the 30 days read when a repository begins to count                |
| `given-out.ts`            | What a team may read of its people's notes: in evidence, on cards, in suggestions     |
| `newcomers.ts`            | Deleted records that a pull leaves out, since the person never had them               |
| `card-clean.ts`           | One round after the update to 0.34.2 over cards that name notes a team lacks          |
| `github-cards.ts`         | The evidence card: checks, the comment and the check run, what follows events         |
| `github-rules.ts`         | Rules from reviews: `/mypi` lines read, checked, added as the reviewer, and answered  |
| `github-sweep.ts`         | The hourly sweep: delivery ids, waiting cards, readings, old requests and sign-ins    |
| `evidence-routes.ts`      | `/v1/projects/:id/evidence`: post a card, read it, send a repeat                      |
| `evidence-measure.ts`     | The Evidence panel's numbers: counts and medians, from rows only                      |
| `evidence-view.ts`        | What the dashboard shows of evidence: a run's card, and a team's panel                |
| `app-data.ts`             | What the dashboard shows: notes, run results, search, export                          |
| `memory.ts`               | Each computer's topics (`PUT /v1/topics`), and the dashboard's Memory pages           |
| `note-use.ts`             | Each computer's counts of use for shared notes (`/v1/notes/use`), and only their sums |
| `rule-weeks.ts`           | A team's two weekly lines: team rules made, and said again, for the last 12 weeks     |
| `threads.ts`              | Threads between two people of a team: every route, and who answers as someone's MyPi  |
| `thread-store.ts`         | Who sees a thread, how it is shown, counted and deleted                               |
| `thread-pull.ts`          | The pull request a request ends in: its address, judged, and that it was merged       |
| `thread-weeks.ts`         | A team's measure of its threads, and the rules by which a sum may be shown            |
| `results-measure.ts`      | What a team finished and whether it was checked: the counting, from facts only        |
| `results.ts`              | The Results page's answer: which facts one person may have, and its route             |
| `goals.ts`                | A team's board: every route, who may do what, and what a computer says of a check     |
| `goal-store.ts`           | Goals as rows: who reads them, the cursor, leaving, deleting, a project's download    |
| `goal-pulls.ts`           | Pull requests move cards: the goal of a branch, a new commit, a merge                 |
| `goal-files.ts`           | The heads-up: who said yes to names of files, the names, and from which day           |
| `restore-keep.ts`         | What a restore does not give back: ways in, deleted threads and requests              |
| `switches.ts`             | `mypi cloud off` for all of a person's computers: the switches, and what they delete  |
| `accounts.ts`             | Deleting an account at the terminal, and again after a restore                        |
| `names.ts`                | What the names of people, teams and projects may hold                                 |
| `people.ts`               | The dashboard's People: your teams' people, one teammate, your threads with them      |
| `html.ts`                 | Page helpers: the frame of a page, its policy, escaping, the session cookie, forms    |
| `look.ts`                 | The one style of the server's own pages, and the π mark                               |
| `legal.ts`                | The privacy notes and terms; `tests/platform/privacy.test.ts` holds them to the code  |
| `live.ts`                 | Server-sent events and live cards for runs at work                                    |
| `admin.ts`                | The command line: start, codes, invite, users, teams, backup                          |
| `export.ts`               | `mypi-cloud teams export`: one team into a folder of its own, GitHub rows included    |
| `lib.ts`                  | Small helpers the server owns (http, sqlite, hashing)                                 |

`apps/cloud` is the `mypi-cloud` program: the command line plus the dashboard it serves at `/app`.

## Signing in

- **A browser** holds a session cookie (`mypi_s`, 14 days). It can use `/app/api` and the pages.
- **A computer** holds a device token (a Bearer header). It can use `/v1`. Neither works for the other.
- `mypi login` opens `/cli` with a loopback address and a PKCE challenge. The signed-in person
  approves with a form (never a GET), and the terminal swaps the code for a token.
- **GitHub:** the trip keeps its state in a `flows` row whose id is also a cookie. GitHub is joined
  to an existing account only from that account's own signed-in browser, never by email. It starts only
  with a form post from a page of this server (0.35.1): `GET /auth/github` leads to the page that has the
  button. `flow.new` says that the person pressed it to make an account. Without it, someone GitHub
  knows and MyPi does not is asked first.
- **A linked GitHub account** (0.34, `github-link.ts`): one `identities` row, GitHub's number and
  login, made through the App's own OAuth on both kinds of server. Its flow (kind `github-link`,
  state `link.…`) comes back to `/github/connected` beside a team's connect flows, and must
  finish as the person who started it. On MyPi Cloud the same row signs a person in with GitHub.
  So there `account/github/link` asks for the account's password when it has one, and the way
  back from `/auth/github` links nobody who is signed in and has one, unless Account → Security
  began the trip (`link` in its flow, used where there is no App). Unlinking needs only a link.
- **Changes from the dashboard** need the site's own `Origin` and an `x-mypi-csrf` header, and go
  through the same `push()` as a client's changes.

## Strangers

On MyPi Cloud anyone may make an account once an operator opens sign-up (0.35.1). The server keeps other
people's notes, does one thing at a time, and sends no mail. So this is what someone with bad intent can
try, what holds it, and what is left. Change this table with the code. `Tests` are in `tests/platform`.

| What they may try                                | What holds it                                                                                                                                                                                                                                                                                         | What is left                                                                                                                          | Tests                         |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| Many accounts                                    | One account for one GitHub account with a checked address. Ten a day from one network, 30 with invites, and N for the server (200), or 2N with a code or invite. Deleted ones count. IPv6 counts by /64 and by /48 (`callerOf`)                                                                       | Many GitHub accounts from many networks can use up a day. Nobody new comes in until the next, and nobody who is in notices            | `signup`                      |
| Somebody else's address                          | A stranger never types one: GitHub has checked it. Typed ones are for a code or an invite. No account is ever joined by its address. The real person comes in beside it, without the address (`flow.apart`)                                                                                           | Someone with an invite of their own can type an address nobody checked. It shows to people they share a project with                  | `signup`, `github`            |
| Who has an account here                          | Sign-in says the same for a wrong address and a wrong password, also once either is locked. The forms that must say it stop after 20 a day for a network (`addressProblem`)                                                                                                                           | Those 20                                                                                                                              | `signup`                      |
| A link that signs someone up, in, or into a team | A trip to GitHub, a sign-up and a join each need a press on this server's page (`sameOrigin`), and the way back needs the cookie of the browser that began. No page can be framed                                                                                                                     | A person can be talked into pressing Join. The page names the team                                                                    | `github`, `signup`            |
| Filling the disk                                 | 100 MB for one account (`room.ts`), 50,000 changes and 200 MB of answers a day (`share.ts`). Under 3 GB free nobody new comes in, under 1 GB nothing is added. Old answers to pushes are cut to 20 MB a person. Sign-ins, invites, codes for a computer and trips to GitHub have an end and are swept | Many accounts together can still get the disk to 1 GB. Then what everyone sends waits on their computers until an operator makes room | `room`                        |
| Holding the server up                            | 1,500 calls a minute for a person. Once the server worked 30 s of a minute, whoever had 10 of them waits. The check for secrets takes time by a text’s length, whatever is in it (the protocol, from 0.35.1). Downloads: 6 a minute                                                                   | One call can take a second or two. Several accounts together can make the server slow, until an operator disables them                | `room`                        |
| Filling its memory                               | Unread answers: 40 MB a person. A live stream is cut at 256 KB behind. Relayed calls: 16 MB a person. Wrong sign-ins and the counters have an end. Whoever is signed in is counted also when strangers fill the table                                                                                 |                                                                                                                                       | `room`, `signup`              |
| Using the server to send things                  | It sends no mail. Threads and notes reach only people who joined. The relay joins only one's own computer and browser                                                                                                                                                                                 | An invite page shows a team's name, in this server's look. It is text, never a link                                                   | `links`, `isolation`          |
| Reach out: spam, or code in it                   | A field no person sees, 5 a day from a network, 100 in all, 500 characters, no hidden characters. It is shown as text. A mail link holds one address whatever was typed                                                                                                                               | Someone can use up a day's 100, or give an address that is not theirs. The answer goes out by hand                                    | `contacts`, `dashboard/reply` |
| The keys for GitHub, the requests, the settings  | Operators only, from their own page. Everyone else hears that there is no such address. The secret is in one file, never in an answer, a log, the audit, a copy or an export                                                                                                                          | Whoever reads the data folder reads the keys                                                                                          | `github-signin`, `isolation`  |

**None of it is asked of someone who has an account.** `turnedAway` is called only where an account would be
made. Signing in, `mypi login`, reading, deleting, downloading and leaving go on with a full account, a
used-up day, a short disk and closed sign-up. `signup.test.ts` and `room.test.ts` hold each.

**A push that does not fit is refused as a whole,** never in part. A computer keeps every change of a call that
was refused, and sends it again with the same ids. It drops one that was refused by itself. What the
call deletes is done before it is refused, or nobody could make room (`pushWithin`).
`tests/e2e/full-account.test.ts` shows it with a real client.

The numbers are `QUOTA` in `teams.ts`, `ROOM` in `room.ts` and `SHARE` in `share.ts`.

## The dashboard

`apps/dashboard` is the web app a signed-in person uses: React, built by Vite into
`apps/dashboard/dist`. It has no server of its own. `apps/cloud` finds the built folder and passes it
to the platform as `assets`.

- **How it is served** (`cloud-pages.ts`): `index.html` answers `/app` and every `/app/...` path
  that is not a file or the API. Files come only from `/app/assets/<name>`, so the build keeps
  everything there (`base: '/app/'`, no inlined assets). Without a session the page redirects to
  `/signin`.
- **The page's CSP** is `default-src 'self'`, with `data:` allowed for images only. So there are no
  inline scripts, no inline `<style>`, no fonts as `data:`, and nothing from another site.
- **Hash routes** (`routes.ts`): the place inside the app lives after the `#`, because the server
  gives every `/app/...` path the same page. `#/` Today, `#/work?kind=&agent=&state=&project=`
  Work (runs from `GET runs`, sessions from each paired computer), `#/p/ID[/work|knowledge|settings]`
  a project (Overview without a name; `/activity` its whole list; `/knowledge?show=tried` what its
  runs tried, from `GET projects/:id/tried`), `#/p/ID/research/UID` one run's result, `#/t/SLUG` a workspace, `#/people`
  who is in your teams, `#/people/ID` a teammate, `#/threads/ID` a thread, `#/you/agent` Your MyPi (0.35,
  the client's addresses), `#/memory`, `#/search?q=`, `#/account`, `#/operator`.
  `#/research/REF` leads from a run on Today to its result here (`PROJECT/UID`) or to its
  computer's page (`LINK:TASK`). Addresses from before 0.29 (`#/sessions`, a project's `/notes`,
  `/sessions`, `/research` and `/people`) open where their page is now (`movedTo`).
- **Work and a project's id on a computer.** A session names its project by the computer's id
  (`git:` and a hash of the key, as the client's `localProjectId`). The dashboard works that id out
  from the project's key in the browser, so a session and the server's results share one project.
- **One shell** (client ADR 0008): the client's `Shell` (vendored), drawn from a model the
  dashboard builds in `shell.ts` from the person, their computers (`GET links`), their projects
  (`GET projects`) and Today's count. A rail on the left, a bar along the bottom from 760 px down.
  There is no Ask MyPi on the dashboard: only a computer can answer. Short messages are the
  client's toasts.
- **One API client** (`api.ts`), and nothing else calls `fetch` (apart from the computer page's
  relay, below). Reads send the session cookie to this site only. Every change sends JSON and the
  `x-mypi-csrf` header. An error shows the server's own `error.message`. A 401 sends the browser
  to `/signin?next=/app`. The only things kept in the browser are its pairing key (IndexedDB) and
  its theme (`localStorage['mypi.theme']`).
- **No server code in the browser.** The app copies the response shapes into `types.ts` and
  imports types only from `@mypi/protocol`.
- **The client's page code is used as it is.** Where a piece takes only props, the dashboard draws
  it with its own data: the run words, Work's rows, and What was tried (`TriedList`, 0.30). The
  client's grouping of attempts reads its database, so `tried/rows.ts` copies it, and a test
  compares the two. `@mypi/shared` is `src/computer/shared-types.ts`: the client's types, and the
  one pure function its What was tried list calls.
- **The look** is the client's theme, light and dark, copied into
  `vendor/mypi-client/apps/web/src/theme`. The app imports it and adds layout in `layout.css` and
  `pages.css`, with colours only from the client's `tokens.css` (`pnpm check:colours`).
- **Light or dark:** the system's setting, unless the person chose one on Account. The client's
  public folder is Vite's `publicDir`, so `assets/theme.v1.js` is served at
  `/app/assets/theme.v1.js`. Each page loads it before its stylesheet, so a choice applies before
  the first paint. It is cached for a year: a change needs a new name (`theme.v2.js`).
- **The server decides.** `noteActions()` in `format.ts` only keeps buttons off the screen that
  the server would refuse; a teammate's note is never edited, a correction is a new note.

## Get started

Today on the dashboard and each computer's own Today show the same steps with the same ticks
(the client's `GetStartedCard`, fed here by `GET setup`; `progress.ts`,
table `progress`, one row per person). Since 0.32 there are three: install, an agent to do the
work (`connect`) and a repository and a goal (`research`). The server keeps all six ids of
earlier clients. A step is done once the server or any of the person's computers saw it.
Computers report what they saw (`POST /v1/progress`: session, learn, connect, research); the
server sees the install, projects, notes, teammates, invites and runs itself. Only a computer
ticks `connect`. Steps only turn on. Hiding Get started anywhere hides it everywhere; the
dashboard can show it again. The words come from the client
(`vendor/mypi-client/packages/shared/src/quickstart.ts`); `today/start.ts` adds this server's
install line and sign-in. The goal step links to the first-run page (`#/start`) of the first
online computer that answered Today and offers this browser `research/goals` and
`research/launch`, as "Find a goal on <computer>". When none does, but an online computer this
browser is not paired with offers both, the step asks to pair with it (`/app/pair`).

## Today

`GET /app/api/today?since=` (`today.ts`) answers what the server keeps: teammates' notes held for
an OK, conflicts, comments on your notes and runs, hand-offs to you or your project, your runs that
failed, runs at work (live cards) and results that ended, with what changed in your projects. Also
threads (0.35): one that waits for you, and an answer you have not seen. Team records and threads
keep the client's ids (`held:UID`, `conflict:UID`, `comment:UID`, `handoff:UID`, `ask:THREAD`, `answer:THREAD`). The
platform keeps its own copy of the client's Today types; the type check compares their fields.

The page merges it with each paired, online computer's own `today` through the relay
(`today/merge.ts`, tested in `tests/dashboard/today.test.ts`):

- A computer's items come first, and an id shows once, with the actions of its first copy. Ids a
  computer makes up (`question:`, `approval:`, `failed:`, `review:`, and `watch:` from 0.31) get
  its link inside, its `#/` addresses become its cloud page, and only the actions it offers this
  browser stay. A watch stays on its computer: its item opens that computer's `#/watch/ID`.
- Dismissals live on the computers. Once one answered, the server's copies of team records are left
  out; with none answering they show, marked as from the server.
- Threads are read and dismissed on the server (`seen`), so its copies always count. A computer that
  lists the same thread wins, since it may have a draft to send or drop. When two do, the one with the
  draft wins (`threads/drop` among its actions).
- A computer before 0.28 has no `today`: its waiting and live sessions (`sessions/list`) show.
- An action goes where its item came from: that computer's relay host, or the dashboard's API.

## Remote use

A person can open their own computer's MyPi here, from browsers they paired at that computer
(client ADR 0002). Nothing it shows is stored on this server.

- **Links** (`links.ts`, `link-routes.ts`, table `links`): one row per memory that turned remote
  use on. A memory registers, and opens its stream (`GET /v1/links/ID/stream`), only with a
  signature over a fresh challenge, by its own key. Results and feed batches come only from its
  current stream.
- **Calls** (`POST /app/api/links/ID/call`) are relayed as opaque signed envelopes and answered at
  once when quick; otherwise "pending", with the answer announced on the browser's stream
  (`GET /app/api/stream`) and fetched once. Feeds are tied to one browser stream.
- **Pairing** (`/app/pair`, served without a session): a code request is filed by a hash of its
  secret and fetched only by it; a one-click pairing is announced by the computer. The server
  never sees the secret.
- **Limits of its own:** per memory and per sign-in, apart from the sync API's; caps on what the
  hub holds at once. Revoking a sign-in ends its streams at once.
- **The page:** `/app/computer/ID` (`computer.html`) is the client's own page
  (`vendor/mypi-client/apps/web`), mounted in one root with `src/computer/relay.ts` as its host and
  the cloud's places, computers and account as its frame (`cloudFrame` in `shell.ts`). Until it
  opens, its panels show in the client's `Shell` with the dashboard's model.
- **Sessions (0.18):** a computer's Pi sessions are the feed topic `session` (relay `feed()`),
  history comes by call (`sessions/get`), so large transcripts never sit in a browser stream.
  `src/sessions/fleet.ts` keeps one stream and one host per computer for the page, and reads
  `sessions/list` from each paired, online computer for the Sessions page (and for Today, from a
  computer before 0.28). A browser that does not read its stream gets
  `event: behind` before it is closed (2 MiB); unread stream bytes count toward the hub's total.
- Off for a team server unless started with `--remote`.

To look at it with demo data: `pnpm build`, then `node scripts/dev-seed.mjs`. It starts the platform
in cloud mode with a scratch folder under `.local/` and prints a sign-in.

## What GitHub tells the server

A team's owner connects a GitHub account (`github-connect.ts`, tables `github_installations`,
`team_github`, `team_github_repos`). From then on GitHub's events arrive at `POST /github/webhook`
(`github-events.ts`), which is its own branch of the handler in `platform.ts`: a route table's
dispatcher parses the body first, and GitHub signs the exact bytes.

- **Order of work:** read the raw bytes (1 MB), compare the HMAC in constant time (`hmacHex` and
  `sameText` in `lib.ts`), and only then parse. Nothing of a payload is logged, on any path.
- **One transaction per delivery:** the delivery's id goes into `github_deliveries` (kept 14
  days) and the handler runs. A second arrival does nothing. When the handler throws, both are
  undone, GitHub gets 200, and the log and the `meta` row `github_events` say that it happened.
- **Neither the delivery id nor a time is signed,** so an old body can arrive again under a new
  id. The comment at the top of `github-events.ts` says what each kind of event may do. `savePull`
  keeps GitHub's own `updated_at` and ignores anything older; `saveApproval` only ever moves a
  first approval earlier.
- **An event about an installation is a hint.** Nothing about an installation is taken from a
  body. After the answer, `installationAsked` asks GitHub as the App (the `installation` call
  of the fixed list) and keeps that: 404 is removed, `suspended_at` is suspended, anything else
  works. One question a minute for one installation at most, kept in memory per database, and
  only for an installation a team connected.
- **An installation that covers selected repositories** (0.33, B5 finding F1): when that answer
  says it works, `trimToSelected` lists what it reaches (`installationRepos`, its own token) and
  takes every other number off its lists, through `offTheLists`. Connecting and refreshing
  (`github-connect.ts`) call it too. GitHub's `installation_repositories` event for all → selected
  names nothing removed. It never adds; a failed or cut reading (past `REPO_PAGES`) takes nothing
  off; a row proved while it read stays.
- **So is `repository` with `publicized`** (0.33), under the same checks as a pull request event.
  After the answer, `afterPublic` in `github-cards.ts` asks `pull` for each card showing notes as
  `lines`, once a minute for one repository at most (the same gate, `hint`). No new call.
- **Private means `visibility: private`** where GitHub says `visibility` (`isPrivate`): internal
  is not private. Only where it does not say does the `private` flag decide.
- **A repository is known by GitHub's number** (`repo_id`), kept beside its name on a list and
  beside its key on every kept row. A name can pass to another repository; the number cannot.
- **Which repositories count** (`countedAs` and `countedThrough` in `github-installations.ts`):
  the event's name and number are on a team's list for the event's installation, a project of
  that same team has the repository as its key (compared without git's port, `plainKey`), and
  its owner is that installation's account. Everything else is answered 200 and not kept. A list
  row that holds the name for another number is stale, and goes. `forgetUncounted` removes the
  rows of a repository once no team counts it; it is called wherever a list, a connection, a team
  or a project goes. `installationRemoved` empties an installation's lists once GitHub says it
  is gone.
- **Tables** (schema step 9, see [The GitHub tables](#the-github-tables)): `github_pulls` (one row per pull request, under `repo_id` and
  `number`: times, newest commit, branch, and the flags `fork`, `draft`, `before`, `private`),
  `github_starts` (one row per repository: its starting point), `github_readings` (a
  repository's number and when its last reading began, for 24 hours), `github_deliveries`. No
  title, text, label or person.
- **The starting point** (`github-start.ts`) reads the 30 days before a repository began to
  count, through `githubFor` and the two list calls `pulls` and `pullReviews`. It runs after the
  request that began it, from queues kept in memory per database, and resumes at start. Its
  calls have a budget: a repository once in 24 hours (`github_readings`), one reading at a time
  and 1,000 calls an hour for an installation, two calls at once over all, installations in
  turn. A refusal pauses that installation only. The cards' calls count in the same hour
  (`spendInstallation`), and stop at 3,000 (`startLimits().cards`).
- **Tokens** for installations live in memory (`github-app.ts`), only for an installation a team
  is connected to: `githubFor` makes no call for any other, and `dropForgottenTokens` runs
  wherever an installation is forgotten, and every hour (`github-sweep.ts`).
- **Writes after a wait:** `connectInstallation` and `reachesNothing` check inside their
  transaction that the person still owns the team (`NotAnOwner` otherwise).
- **A list holds what the team's owners showed** (0.33). `formerOwner` takes a person's rows off
  a team's lists when they stop being an owner (`leaveTeam`, a role change, `users unadmin`).
  `forgetConnector` takes a deleted account's rows off every list. A reading of a list also
  drops rows whose `by` is null or no owner. `canWrite`: a list keeps only what its person can
  write to (`push`, `maintain` or `admin`).
- **For the card item:** `onPull(handler)` is told after an event changed a row; `pullFor`,
  `pullByNumber` and `teamPulls` read what is kept, for one team (`github-pulls.ts`).
  `installationFor` gives the number the team was shown: compare it with what GitHub answers
  (a pull request's `base.repo.id`) before acting.

## The evidence card

A computer sends an `Evidence` record (version 1, or 2 from 0.34) and its code now
(`POST /v1/projects/:id/evidence`, `evidence-routes.ts`); `github-cards.ts` does the rest. The
renderer is the vendored `evidence-card.ts`: the server never posts text a computer wrote.

- **Version 2** (`EvidenceV2`, feature `evidence-2`, always offered): `rules` (up to 5 team rules
  for the changed files: number, uid, first line, author, paths, and whether the agent had it)
  and `knows` (up to 2 teammates, and why). The protocol's `evidenceProblem` checks both. A 0.34
  computer sends version 2 only to a server that offers `evidence-2`, so an older server gets
  version 1; a 0.33 computer sends version 1 here. `renderCard` lists both only when notes are
  `lines`; with `count` it says how many rules apply, and the hidden record keeps `v: 2` with
  empty lists. The table keeps the full record. `GET /v1/projects/:id/evidence?pr=` answers
  `evidenceV1(card.evidence)`: a 0.33 computer's check knows only version 1, and still finds the
  card to repeat. `forgetNameInCards` turns a deleted rule author into "Former member" and drops
  them from `knows`.

- **Only notes the team has** (0.34.2, `given-out.ts`). Released clients put first lines of notes a
  person keeps into evidence. `evidenceJudge` keeps a line of `relied.shared` only when it is the
  first line of a live note (not deleted, not held) of the project or its team's handbook, cut by
  the protocol's own `fitEvidence`. Else it counts in `relied.private`. A rule stays only by its
  `uid` and its first line together; the others are numbered again. In a private workspace no note is
  a team's, so a card there names none. A retired or replaced note is still one the team has.
- **Where it is judged:** when a card arrives (`postEvidence`), in `writeCard`, and wherever evidence is
  given out: `pull`, `GET evidence`, a run's page, both downloads, the team export. A run's record is kept
  as its computer sent it, and that computer is answered with it: the sync rules every server must
  pass say so (`scenarios.ts`). `recordJudge` is for records; it also takes the reason out of a
  suggestion of an older MyPi ("… is out of date (…)"), already on arrival. A new way out of the
  server must ask it too. Threads, the pages of people
  and the weekly numbers give out no evidence and no comment: a source is held to the live note when
  it arrives (`sourcesOf`), and a person's page reads the notes themselves.
- **A card that names others** (`namesOthers`) is never edited, since GitHub shows a comment's earlier
  versions: `dropComment`, then a new one. The next event of its pull request does it. Once after the
  update `card-clean.ts` does it for all: the ids are worked out at the first start and kept in `meta`
  (`cards-to-clean`), one card every 25 seconds, within `spendInstallation`, for 30 days at most.

- **One answer for everything:** membership (`role`) first, then one `installationFor` answer
  gives the installation, owner, repository and GitHub's number. Every call goes through
  `githubFor` and the fixed list: `pulls`, `pull`, `pullCommits`, `comments`, `comment`,
  `editComment`, `deleteComment`, `checkRun`, `editCheckRun`.
- **Before a write:** the pull request's `base.repo.id` equals that number; `writeCard` asks
  `installationFor` again and compares it. A fork's pull request is refused. The computer's
  commit must be in the pull request (its newest commit, the kept row's, or `pullCommits`, three
  pages); else 409 with `code: 'not-pushed'` (`ErrorBody.error.code`, `fail`'s third argument).
- **The comment** is edited only when it is in the pull request's list and `writtenByApp`
  (author type `Bot`, login `slug[bot]`, `performed_via_github_app` this App's id when GitHub
  names one). Else a marked comment of this App's that no other project's row holds is
  adopted, else one is made. A card whose kept row says `lines` and is written now with `count`
  is never edited: `dropComment` deletes the comment (`deleteComment`; a 404 is gone already),
  and a new one is made and its id kept. Any other failure of the delete logs a line and throws,
  so the row still says `lines` and the next event tries again. GitHub shows an edited comment's
  earlier versions to anyone who can read it. The check run's summary (`cardSummary`) holds the
  word, the reasons' first lines and "Not checked", never a note, a rule or a name.
- **Judged** with `{by: 'computer'}` when the pull request's newest commit is the computer's and
  the record's commit is in the pull request, else `{by: 'server', head, after}` (`after: null`
  for a commit not in it). Notes are `lines` only when the `pull` answer and the kept row both
  say private. The title is passed to the renderer and dropped.
- **What a post keeps** (`asPosted`): the member's name on this server as `who.person`, no
  repeat of its own (`keepRepeats` carries the card's over), and `not-repeated` among the gaps.
  A `made` more than 5 minutes ahead of the server's clock is refused (`MADE_AHEAD_MS`). A
  record whose check failed may replace one that shows a pass (`replaceProblem`).
- **Writes for one pull request take turns,** whatever the project (`inLine`, keyed by
  `pullLine`, in memory per database). Hourly limits (`CARD_LIMITS`: person, team, and pull
  request in a project) are counters in memory too. `call` spends the installation's hour first
  (`OverBudget`, answered 429).
- **After an event:** `listenForPulls` registers one `onPull` handler for the process. It acts
  for the teams `countedThrough(repo, installation)` names, in projects holding a card of
  their own: opened, reopened or ready posts a waiting card; `synchronize` judges and marks;
  an event that does not say private posts `lines` cards again with a count (`linesToCount`,
  closed pull requests' too: delete, then post). `onRepository` does the same after `publicized`. `cardsIdle` is
  for tests.
- **Table** (schema step 10, see [The GitHub tables](#the-github-tables)): `github_cards`. A unique index for a pull request's row in a
  project, and one for a waiting row of a project, branch and author.
- **Lifecycle:** the project's foreign key (project and team deletes), `forgetProjectCards`
  (move, merge), `forgetWaitingOf` (leaving a project), `forgetAuthorCards` and
  `forgetNameInCards` (account delete: the name becomes "Former member" in kept records),
  `forgetOldWaiting` (30 days: at each call, and in the hourly sweep), and `exportTeam` (no
  device).

## Rules from reviews

A reviewer's `/mypi` lines in a GitHub review become team rules (0.34, `github-rules.ts`). The
review event is the one the App already gets; nothing new is asked of GitHub.

- **Read in the event's transaction:** `pullEvent` (`github-events.ts`) hands a `submitted` review
  of any state to `rulesFromReview`, under the same checks as an approval. `readReview` keeps a
  review of the last 7 days, by a person (not `Bot`, not `slug[bot]`), and `mypiLines` takes up to
  three `/mypi` lines outside blocks of code and HTML comments. `parseLine` is a fixed,
  hand-written grammar. `ruleProblem` refuses length, hidden characters (`hasHidden`), secrets
  (`findSecret`) and personal wording (`looksPersonal`, with the author's names once known).
- **Who and where:** the reviewer is the `identities` row whose `subject` is GitHub's number.
  `targetsOf` takes each project with the repository's key in a team that `countedThrough` names
  for this installation and number, where `role` says the reviewer is a member. `for the team:`
  goes to each such team's handbook (`ensureHandbook`); a private workspace has none.
- **Strangers:** with no target, a review is read on only when its `author_association` is one of
  `INSIDERS` (OWNER, MEMBER, COLLABORATOR; read, never kept). A missing or unknown word is a
  stranger's, and `rulesFromReview` gives null: no answer, no row, no counter. Insiders on no team
  have counters of their own (`overGuests`), for waiting lines and for answers.
- **Added once:** through `push` as the reviewer, device `github`, op id equal to the uid
  (`ruleUid`: the review's id, the line's place, and an HMAC of those and the project under
  `meta.rule_key`, a key each server makes for itself, so no member can take the id first). A
  record with that uid in any state stops it. The hour's limits are looked at next
  (`limitsSpent`), and only then is the line compared with the project's conventions, of which
  there may be 20,000. `sameRule` compares words after case, punctuation and articles: a match is
  kept in `github_said_again` instead.
- **Not linked:** `github_rule_waits`, by GitHub's number. `addWaitingRules` runs at a link
  (`githubLinked`, and GitHub sign-in in `cloud-pages.ts`) without limits or an answer;
  `forgetOldRuleWaits` takes rows past 7 days (each link, and the hourly sweep). The table has no
  foreign key: `forgetUncountedRuleWaits` (github-installations.ts) takes the rows of a place
  (installation, key, `repo_id`) that `countedThrough` no longer gives. It runs inside
  `forgetUncounted` and `forgetNumbers`, and in `installationRemoved`: so at an uninstall, a
  disconnect, a project's delete or move, a team's or an account's delete, and a shorter list. A
  suspended installation keeps its rows. At a link each row goes, added or not: `targetsOf` finds
  no project where the team no longer counts the repository.
- **After the answer to GitHub:** `afterRules` nudges the projects that changed (`Live.send`
  finds a handbook's readers with one query, `readersOf`, which tests hold to `role`) and writes
  one comment through `comment`, which starts with `RULE_MARKER` (never `CARD_MARKER`). Limits:
  `overHour` counters (`RULE_LIMITS`), then `spendInstallation`. Answered reviews are remembered in memory; `rulesIdle` is for tests. The
  answer is never edited or deleted: `githubFor` is called here only with `comment`.
- **`/mypi again N`** reads rule N of the pull request's card through `cardRules(evidence)`, which
  expects `rules: [{uid}]`: a version 2 card's rules, by their number. Cards of version 1 have
  none. The answer shows the counted rule's first words only where the event calls the repository
  private (`RulePlace.private`).
- **Several places:** a line that went to two teams' projects is one item of the answer with a
  link for each (`links`).
- **Said again:** `github_said_again` rows go only with their project (foreign key), so they
  outlive their rule. `readSums` gives them only for a live note; `rule-weeks.ts` counts them all.
  `tests/platform/privacy.test.ts` holds the foreign keys and that only `github-rules.ts` and
  `github-installations.ts` delete a waiting row.
- **The note's page:** `GET /app/api/projects/:id/notes/:uid` (`getNote`, members only), shown
  at `#/p/:id/knowledge/:uid` (`NotePage.tsx`). A note's view carries its `paths`.

## Counts of use for shared notes

How often a shared note reached an agent and was cited (0.34, feature `note-use`, `note-use.ts`).

- **In:** `POST /v1/notes/use` takes a computer's own totals, checked by the protocol's
  `noteUseProblem` (500 a call, each 0 to 1,000,000), one call a minute for a sign-in (its own
  counter, `limitKey`). A uid counts only as a live note in a team's project or handbook the
  caller reads (`memberProjects`, `teams.personal = 0`); any other is passed over without a word.
- **Kept:** one `note_use` row (step 13, additive) for a sign-in, a project and a uid, replaced by
  the next totals. So a computer that sends everything again (after a new sign-in, or a restore's
  new epoch) counts once. The rows go with the sign-in (`tokens`, foreign key), the project, and
  in `write` when the note is deleted.
- **Out:** only sums (`readSums`): reached and cited over every sign-in, and `again`, the note's
  rows in `github_said_again`. The POST answers for the projects its notes are in, and
  `GET /v1/projects/:id/notes/use` for one project (none for a private one). A team's download
  carries them per project (`exportProjects`).
- **What a sum costs:** a row for each sign-in and note, so a million or more in a large project. A
  page or a note asks for its own uids only (`useOf`). A whole project's sums are kept in memory
  for a minute (`keptSums`; `USE_LIMITS` caps the projects and the sums kept), and a POST reads
  its own notes again on top of them. A sign-in reads one project's sums twice a minute; the count
  is for each project, because a client reads all of its projects in a row, once an hour. The
  index `note_use_note` holds the numbers, so no row of the table is read. A POST drops the rows
  of that person's sign-ins past the newest 20 with counts for the project (`keepNewest`).
- **What a sum tells:** in a small team, or by what it loses at a sign-out, one person's part. The
  privacy page says so.
- **Not in an export:** `mypi-cloud teams export` copies no counts, as no sign-in goes.

## Threads

What one person of a team asks another, through their MyPis, and the answers (0.35, feature
`threads`). The words, the sizes and the one table of moves are the protocol's (vendored
`threads.ts`); `threads.ts` here has the handlers, one set for `/v1` and `/app/api`, and
`thread-store.ts` what is kept. Schema step 14 in `db.ts` says what each column is for.

- **Two people, one gate:** a thread is for its `asker` and its `owner` (the person asked), while
  both are in the team. `threadOf` is the first thing every handler calls, and answers 404 in one
  sentence for everyone else and for a thread that does not exist. The list, the export and the
  detail use the same condition (`YOURS`). `Live.tell(user, 'thread', {id})` reaches one person's
  streams, never a project's.
- **An id says nothing of someone else's thread.** The asker's side makes the id, so it is unique
  for one asker (`UNIQUE(id, asker)`), with `key` as the row's own number. Refusing an id that
  another thread has would say that there is one. So whoever sends it gets a thread of their own,
  marked `hidden` when the person they ask already had that id. That person never sees it, and
  the one who sent it is told nothing.
- **A project the asker cannot see:** `project` is a key, taken and shown as they named it, known
  here or not. The person asked reads it only when it is a project of this team they are in
  (`projectFor`). It is refused only when the asker is in that project and the other is not.
- **A message moves its thread itself,** in the same transaction, where the table has the move:
  the asker's to `waiting`, the asked person's or their MyPi's to `answered`. A `state` call after a
  message is not needed, and is refused with `moved-on`. A bare move to `answered` or `proposed` is
  refused with 400: it would say that there is an answer or a pull request, and show none.
- **After a take-back the last message that is left decides** (`afterTakeBack`), whoever took one back:
  `answered` when it is the asked person's or their MyPi's, `proposed` when it is the one with the
  pull request, else `passed` for a thread that was answered. So a follow-up the asker takes back
  leaves the person asked nothing to do. `working`, `checked`, `proposed`, `declined`, `failed` and
  `closed` stay as they are. An answer that stands again is no news to an asker who had read it
  (`threads.told`). A restore does the same for what was taken back since the copy.
- **Work** (kind `work`) moves by the same table. What only the computer knows (`working`, `checked`,
  `failed`, `declined` for a run its person stopped) is taken from a computer of the person asked,
  never from a page. `from` must be the state the thread is in, so of two computers that press Start
  at once, one gets it and the other `moved-on`.
- **The pull request** (`thread-pull.ts`): the one message a MyPi writes about work. It is taken only
  from `checked`, while its person's MyPi is on, moves the thread to `proposed`, and names no source. Its
  text is an address and nothing else, or the client's one sentence with it ("The pull request is
  open: ADDRESS"). The server keeps that sentence as its own, so no other word is said in that MyPi's
  name. The address is https, at a project of this team that the person asked is in, whichever
  project the asker named, and a number. Host and path are compared with the project's key to the
  letter. `threads.pull` keeps it, for "merged" and for the next one. The page makes its one link of the
  sentence itself (the client's `Message` with `work`, `pullRequestUrl`), as at a computer.
- **Merged:** GitHub's `pull_request` event that says so (github-events.ts) raises the sum of the
  request whose `pull` it is, once, in the teams whose own connection covers the repository. When the
  address comes later than the event, the kept row of the pull request says it. GitHub is asked
  nothing. The thread does not change. A repository that was renamed since is not matched.
- **A message taken back stays out.** `thread_taken` keeps its id and whose it was, for as long as
  the thread. Sent again late, by a computer that never heard that it had arrived, it answers as
  the first send did, with the thread as it is now.
- **How far each has looked** (`POST threads/:thread/seen`): `asker_seen` and `owner_seen`, each read
  only by that person (`Thread.seen`). It only grows, up to the thread's own `seq`. It is no
  change of the thread: no `seq`, no `updated`, no line in the log, and `GET threads` does not list it.
  The live event goes to the caller's own computers, which read the thread again.
- **Who answers as a MyPi** (`via: 'mypi'`): a computer's sign-in, never a browser's, that holds
  the thread. `claimThread` gives it for 6 minutes with one `INSERT … ON CONFLICT … WHERE`. It
  begins in `waiting`, and the same computer may renew it in `passed`, while it writes a draft. It
  compares the rules (`areNewest`): the stamp with the newest any computer sent, and the print
  with `rulesPrint` over the person's own `agent` records in their `me:` project, those taken
  back included. With no such record, the print that came with that stamp. `mayAnswerAlone`
  compares them again when the answer arrives, with the switch, and what the asker reads (`reads`)
  with what the claim said. New words from the asker end the claim, since what was being written
  had not read them. What a person writes needs no claim.
- **Rules from the future are refused** (the protocol's `isAhead`): a time in an `agent` record, or a stamp,
  more than a day past the server's clock. The newest wins, so one dated years ahead could never be
  taken back. The answer is 400 (in a push, that op's own refusal) with the code `clock-ahead` (`CLOCK_AHEAD`).
- **At most 1,000 `agent` records a person** (`LIMITS.agentRecords`), those taken back counted. One that is
  there may always change. `rulesOf` reads and prints them once a change, by their number and their
  newest `seq`, not at every claim.
- **A late word:** a move only a computer makes (such as `passed`) is refused with `claimed` while
  another computer holds the thread.
- **`reads`** in a claim's answer: the projects of this team, and its handbook, that both people
  read. One that only the asker is in is left out, since its id would tell the other of it.
- **Sources** (`sourcesOf`): a quoted note must be a live, shared, not held note of the asked person
  in this team, word for word; its project's name and date are written here. An answer that went
  by itself also needs one source at least, no file, and rules here that open each source to that
  asker (`openedBy`). Where this server holds no rules, it takes the computer's word.
- **The switch** (`PUT teams/:team/agent`, computers only): one with an older stamp changes nothing.
  `GET teams/:team/agents` gives names and what each MyPi takes. Never a stamp, or when anyone was
  last here.
- **Cursor:** `seq` is a number of the reader's own: how many changes of their threads there were
  (`thread_numbers`). The two people of a thread have different ones for the same change. It was the
  number of the change's audit row, which `GET pull` answers with to everyone signed in: they could tell
  that two others had written to each other. A thread's change now raises no number that anyone else
  reads. It only grows, also after a restore, which raises all of them and what new ones begin at
  (`thread_base` in `meta`). `thread_gone` holds a deleted thread's id for each of the two, for
  computers that were off. A person's page and rules are records, so they raise what `pull` says as
  any note does.
- **A restore** (`restore-keep.ts`) takes the newest switches and stamps, and what was deleted
  or taken back since the copy, from the data it replaces. Else a computer that was off since the copy would
  hold the newest rules again. It also keeps away whoever lost a way in since.
- **The log** (`thread_log`) names the actor, the action and the team. It is a table of its own, for the
  same reason as the numbers. No page and no answer has it.
- **When they go:** `leaveThreads` (leaving or removed), `forgetTeamThreads`, `forgetAccountThreads`
  (by hand: an account's row in `users` stays), and `forgetLeft` at the server's start, for someone
  who left while an older release ran on this data.
- **Sums** (`thread_weeks`): raised with the change they count, once for a question or a request, in the
  week it happens. So a week that is over is final. `thread_counts` holds which sums each question of
  a thread raised, for as long as the thread is there.
- **The measure** (`thread-weeks.ts`, `GET /app/api/teams/:team/thread-weeks`, the team's Results page):
  the five weeks before this one, for everyone in a team of three or more alike. Exact sums never
  leave the server, since in a small team they say what one person did: each knows their own threads
  and can subtract them. A sum is shown when three people asked, three were asked, and three of what
  it counts are left without any one person's threads. A small number by chance is added, then it is
  rounded to five. Chance also makes some sums wait for more. Whatever is shown or left out also fits
  one more of anybody's, so no number has a known end.
- **What the page says is worked out once** (`thread_shown`): at the first look after a week is over, for
  that week and for the five together. It is never worked out again, also after a restore. A number
  that moved while someone looked could be moved by them: a few questions asked on purpose told
  where it turned, and so what others had asked meanwhile. `thread-weeks.test.ts` puts itself in the
  place of a teammate who knows the rules. Add no sum, filter or total beside these without a test
  there.
- **The share** counts answers of a MyPi that were not taken back, of all questions, from 10 on.
- **The dashboard's pages** (`people.ts`, `ThreadHead` in `thread-store.ts`; `apps/dashboard/src/people`):
  drawn with the client's own parts (vendored `people/parts.tsx` and `model.ts`), so a thread reads the
  same on both. `GET people` has your teams' people and your open threads, `GET people/ID` a teammate:
  your threads with them, and the newest live notes they wrote in projects you both read
  (`memberProjects` of each). It counts nothing about a person and says nothing of when they were here.
- **No page hints at a draft.** The server is never told of one. `needsYou` reads the claim only while a thread
  is in `waiting`; in `passed`, where a computer may hold it to write a draft, it is always true. The page says
  "Your MyPi may have a draft on …" ("a plan" for a request) from the thread alone (`mayHaveDraft`),
  and asks no computer. A
  test compares every page with a claim and without, and `team-threads.test.ts` with a real draft and
  after it is dropped.
- **What is typed** stays in the tab's memory only (the client's `typed.ts`). A send that is repeated
  has the same id (`sendId`), so it is there once.
- **Tested with whole clients:** the client's own `tests/team/threads.test.ts` runs against this
  server in the `client-contract` project, and `tests/e2e/team-threads.test.ts` runs two real
  background services and the command line, with a stand-in model.
- **`agent` records** (feature `agent-page`, MyPi Cloud only): ordinary records, kept by the
  protocol's `mergeOp` in the person's own `me:` project only.

## The board

Goals of a team's projects (0.36, features `goals` and `files`). What a goal holds, the column of its card and who may do
what are pure functions of the protocol (`packages/protocol/src/goals.ts`, vendored), so both dashboards, the
terminal and this server say the same.

- **A column is kept nowhere.** `columnOf` reads it from the facts: an owner, a check that passed, a pull request.
  Nobody moves a card, and no route does.
- **A computer says one thing of a goal** (`PUT /v1/goals/:goal/told`): whether its one check passed, when, on which
  branch and commit, the number, and what its run is at. Only the owner's sign-ins may. The dashboard has no such
  route. A number is compared with what the goal asks for here.
- **The newest result counts, whenever it arrives.** A computer says how long ago it was, so its clock does not matter. A
  result that is older than the last one, or from before the goal was taken or opened again, is left out.
- **The goal's own branch.** While its pull request is open, a result on another branch is about other work, unless a run
  was started for the goal.
- **Pull requests** (`followPull`): only of a repository that the goal's team counts, never from a fork, and none that was
  over before the goal was taken. `pull.was` keeps the commits it held before: a check of one of them says nothing of
  the newest. Of two on one branch the goal keeps the first until it is closed.
- **Who reads a project reads its goals.** For everyone else a goal gives the same 404 as none, before a body is judged
  (`goalOf`). Numbers of goals count per project, so they tell nobody of other projects.
- **Hearing of changes:** `GET /v1/goals?since=&reads=` gives what changed after a cursor. `reads` is a print of the
  caller's projects and the people in them. When it is another one, or another data epoch, they ask from the beginning. The
  live event `goal` carries ids alone.
- **Names of files** (`file_touches`): only with `file_yes` of that person for that project, only to others who said yes,
  gone after 3 days or when the yes is taken back. MyPi Cloud takes none before `FILE_NAMES.from` in `legal.ts`. What
  sounds like a secret is refused here too (`filePathProblem`).

Step 18 of `STEPS` (additive; `SCHEMA_COMPAT` stays 2, so 0.35.9 runs on the data):

| Table          | Holds                                                            | Goes                                                                    |
| -------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `goals`        | A goal and its facts                                             | Its writer or an owner deletes it; with its project                     |
| `goal_events`  | What happened to it, at most 100 lines                           | With the goal                                                           |
| `goal_follows` | Who hears when it is done                                        | With the goal or the account, or when they leave the project            |
| `goal_gone`    | Ids of deleted goals, so that a computer that was off drops them | With the project                                                        |
| `goal_numbers` | The last number given in a project                               | With the project                                                        |
| `file_yes`     | Who said yes to names of files, for one project                  | When they take it back, leave, or delete their account                  |
| `file_touches` | A file's name, whose agent, when, and for which goal             | After 3 days (`forgetOldFiles`), with the yes, the project, the account |

Leaving a project frees what somebody had there, and an account that is deleted too, by hand: its row in `users` stays. A
restore takes no name of a file and gives no yes back that was taken back since. Goals' change numbers jump ahead, as
threads' do.

## Experts on all your computers (0.39)

An expert is a topic of a project's notes that its person said yes to (STEP2B; ADR 0016 in the app). From 0.39 it is a record of kind
`expert` in its person's own `me:` project, so all their computers and the dashboard have it. Never in a team's project: `mergeOp`
refuses that, as it refuses a summary there. `experts.ts` holds the rest.

- **The day.** MyPi Cloud keeps none before `EXPERTS_KEPT.from` in `legal.ts`, 14 days after the privacy page said so
  (`ctx.expertsFrom`). Before it, a push of one is refused with the date, and that answer is not kept, so the op may come again.
  The feature `experts` is listed from then, on MyPi Cloud only: a team's own server has no `me:` project for anybody.
- **Two parts.** What its computer wrote (`writtenAt`) and what its person chose (`chosenAt`). Of each, the newer one counts.
- **Pull.** `GET /v1/pull?experts=1` brings them. Without it, a page leaves them out, and its cursors still go past them: an app
  before 0.39 gets exactly what it got. `GET /v1/experts` gives a computer all of its person's at once, the deleted ones too.
- **The dashboard** (`GET /app/api/agents?project=KEY`, `POST /app/api/agents/:uid`) lists its person's live experts and changes
  the chosen part only, through `webPush`, with a `chosenAt` later than the one before. A new name may not be an `@name` that
  another expert of the project is shown with. `slugOf` is a copy of the app's.
- **Turning sync off for a project** takes its experts from here, with its summaries and kept notes (`switches.ts`).
- **Your default computer** (`users.default_link`, step 19, additive): one of your links, where the dashboard starts work
  (`PUT /app/api/me/default-computer`, `defaultComputer` in `GET /app/api/me`). It is forgotten when that link goes.
- **Agents in the rail** (`src/agents/`): the server's experts, then those of computers that are on through the relay
  (`experts {every:true}`), each once by its uid. A computer's own expert that never went (before the day, kept there,
  sync off) opens on that computer's page. Projects are matched with Work's maps (`scopesOf`, `computerScopes`).
- **Starts** (`src/start/`): `planStart` puts the default first; with none and several computers, the first start asks.
  Agents, Work's **Start a session**, the board's `StartRun` and `startsOn` of Get started use it. A session finds its
  folder by the project's key in `sessions/projects` (an optional `key` since app 0.39).

## Team rules on the dashboard

A convention in a team's project or handbook is a "team rule" on screen (0.34, STEP2 R6, R12);
its type keeps its name.

- **Its row** (`NoteRow.tsx`; Knowledge, the handbook, the note's page) shows `paths` (vendored
  `AppliesTo`) and `use`, the sums of `useOf` (`withUse` in `app-data.ts`, only on
  conventions, in `listNotes`, `getNote` and `searchNotes`). The line is the shim's `ruleUseLine`.
- **Where it applies** (feature `note-paths`): the note action `paths`, `edit` with `paths`, and
  `paths` on a new note, all through `push`, so the vendored `mergeOp` refuses anyone but the
  author. A correction carries the original's paths unless it gives its own. `pathsOf` checks
  them with the protocol's `pathsProblem`; `null` or an empty list clears them.
- **The two weekly lines:** `GET /app/api/teams/:team/rules` (`rule-weeks.ts`, members only):
  12 weeks from Monday 00:00 UTC, the last one under way. `made` counts live conventions by
  `records.created`, `again` the rows of `github_said_again`, both in the team's projects and
  handbook the caller is a member of. Numbers only, no schema step. Drawn by `TeamRules.tsx` on
  the team's Results page (the Projects tab until 0.37), with a table view.

## What a team finished

The Results page (0.37, `#/results/TEAM`, `GET /app/api/teams/:team/results?weeks=1|4|12&project=ID`) answers from rows that are
kept anyway. Nothing is stored for it, so there is no schema step, and what is deleted is gone from it.

- **Two files.** `results.ts` reads the facts one person may have: the team's projects they are in (`memberProjects`), and no
  others. `results-measure.ts` joins and counts them, with no database and no clock.
- **A merged pull request is always a line.** Only a goal that is done shares that line with it, and only on strong grounds: the
  server says it is the goal's (`goals.pull`), it holds the very commit that passed, or it was opened from the goal's branch within
  two days after somebody pressed Done. A goal at work never takes one away. (Looser rules lost merges: two reviews found that.)
- **Runs and cards go by the commit** they covered. A run without one goes with the first pull request of its branch.
- **A goal that was opened again** is not finished. What was merged for it stays, and its line says so (`goal_events`).
- **"Checked" is about the merged commit:** the goal's `passed.commit`, the head a complete card was written for, or the commit a
  confirmed run covers has to be the pull request's `head`. Anything earlier is "in part", and so is everything else when the
  goal's own check failed last, or a teammate could not repeat it. A number counts only for the commit it was measured on.
- **What is not known is said:** projects whose pull requests the server does not hear of (`unseen`), and those it began to hear of
  lately (`began`). "No check known" is not "not checked": nobody told the server, or it holds a newer word since.
- **Taken back** is read from the branch that GitHub's Revert button makes, `revert-N-NAME`. No title of a pull request is kept.
- **Pull requests from before a repository began to count** (`github_starts.started`) are not in it: nobody could check them here.
- **Nobody is named.** The answer has no person's id beside a line, and `plainBranch` takes a name off the front of a branch. A
  run's own id begins with its person's, as in every address of a run.
- **The sums of threads are not in this answer.** They have rules of their own (`thread-weeks.ts`), and never follow a period or a
  project.
- `results-lives.test.ts` counts made-up lives of a team twice, once from the life and once from its rows. `results-walk.test.ts` walks
  at random through real calls. `results-truth.test.ts` and `results-joins.test.ts` hold what a reviewer broke.

## Evidence on the dashboard

The dashboard shows evidence in two places (0.33). Neither asks GitHub anything.

- **A run's Evidence section** comes from the run's own record. `runView` keeps `evidence` in a
  run's full view only, and drops it when `evidenceProblem` refuses it. Lists never carry it.
- **Its words are the card's.** The page calls the vendored `cardSummary` with `{by:'record'}`
  and splits its lines into text and code (`evidence.ts`, `plainParts`). Nothing is drawn as
  HTML or markdown, and the only link is the card's own comment on GitHub.
- **The run's card** (`runCard` in `evidence-view.ts`) is the person's posted card for the run's
  branch in that project, for the same `ref`. A waiting card, or another project's, gives none.
- **A team's Evidence panel** is on its Results page, for each repository; in a private workspace after the projects
  (`GET /app/api/teams/:team/evidence`). It reads `team_github`, `teamRepos`, `teamPulls`,
  `teamStartingPoints`, and posted `github_cards`, for the asking person's own projects only.
- **The numbers** (`measure` in `evidence-measure.ts`) take rows and a window, and nothing else.
  Hours run from `ready` (or `opened`, when approved before ready) to the first approval. A
  median of fewer than 5 is not given; the page says "Too few to say". An approved pull request
  counts with a card only when its first card (`github_cards.created`) came before the approval
  (`hasCard`).
- **The window** is the last 30 days, never from before a repository began to count. The starting
  point is the 30 days before it began, from the same kept rows, once its reading is done.
- **"Read again"** (`POST /app/api/teams/:team/evidence/again`, owners) asks for a failed
  starting point through `startingPointAgain`, within its 24-hour budget.

## The GitHub tables

Steps 8 to 10 of `STEPS` in `db.ts` (0.33, all additive; `SCHEMA_COMPAT` stays 2). What a row
holds is what the privacy page says MyPi keeps from GitHub: change the page, the run book's "What is
stored" and the column list in `tests/platform/privacy.test.ts` with any column. No table holds a token, a key, a title, a text, a label, or a person on GitHub.

The one exception is a person's own linked account: step 11 (0.34, additive) adds `login` to
`identities`, beside GitHub's number. It goes when the person unlinks it or deletes their account,
and `tests/platform/privacy.test.ts` holds its columns too.

Step 12 (0.34, additive) holds rules from reviews. A waiting line keeps GitHub's number for its reviewer, for 7 days at most, and its words. Every
step of 0.34 is in [The steps of 0.34](#the-steps-of-034).

| Table                  | Step | One row                                                                                                                                    | Goes                                                                                                                                                                                                         |
| ---------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `github_installations` | 8    | An installation: GitHub's number (`id`), the account's name and kind, `repos`, `suspended`, `removed`                                      | `forgetUnusedInstallations`, once no `team_github` row names it                                                                                                                                              |
| `team_github`          | 8    | A team's connection: `team`, `installation`, `by` (null once that account is deleted), `created`, `refreshed`, `total`                     | `disconnectInstallation`; the team (foreign key); `forgetOwnAccounts` (account delete: a personal account it connected); removed, it gives way when the team connects a new installation of the same account |
| `team_github_repos`    | 8    | One repository on a connection's list: `owner/name`, `repo_id`, `by`, `proved`                                                             | Its connection (foreign key); `offTheLists`: a refresh, `formerOwner`, `forgetConnector`, `installationRemoved`, `repositoryGone`, `repositoryLeft`, a stale name (`countedAs`)                              |
| `github_deliveries`    | 9    | A delivery's id and when it was taken                                                                                                      | `forgetOldDeliveries`, after 14 days: as a delivery is taken, and in the hourly sweep                                                                                                                        |
| `github_pulls`         | 9    | A pull request: `repo_id`, `number`, the key, its times, `head`, `branch`, `fork`, `draft`, `updated`, `before`, `private`                 | `forgetUncounted` and `forgetNumbers`, once no team counts the repository                                                                                                                                    |
| `github_starts`        | 9    | A repository's starting point: `repo_id`, the key, `started`, `finished`, `failed`, `pulls`                                                | As `github_pulls`                                                                                                                                                                                            |
| `github_readings`      | 9    | A repository's number and when its last reading began                                                                                      | `forgetOldReadings`, after 24 hours: at each delivery, each start, and in the hourly sweep                                                                                                                   |
| `github_rule_waits`    | 12   | A rule line waiting for its reviewer to link GitHub: `subject`, installation, `repo_id`, key, `number`, `uid`, `rule`, `at`                | `addWaitingRules` (at a link), `forgetOldRuleWaits` after 7 days (each link, hourly sweep), `forgetUncountedRuleWaits` once no team counts its repository through its installation                           |
| `github_said_again`    | 12   | A rule said again on a pull request: `uid`, `project`, `number`, `at`; never who                                                           | The project (foreign key)                                                                                                                                                                                    |
| `github_cards`         | 10   | A card: project, key, `repo_id`, `number` (null while waiting), branch, author, device, `evidence`, `now`, how it was judged, GitHub's ids | The project (foreign key); `forgetProjectCards` (move, merge); `forgetWaitingOf`; `forgetAuthorCards` and `forgetNameInCards` (account delete); `forgetOldWaiting`                                           |

- **Account delete** (`deleteAccount` in `app-api.ts`, `users delete` in `admin.ts`):
  `forgetNameInCards` first, while the account is still in its teams: its own cards in any
  team, and its teams' cards. `forgetNameInRuns` (`records.ts`) does the same to the evidence in
  run records, as a new version of each, written as that account's change (`updated_by`): a
  teammate's computer then pulls the record, and with it the account's name as it is now
  (`PullResponse.users`). Then its private workspace goes (`deleteAccount` also deletes the
  teams it was alone in), then `forgetOwnAccounts` (its personal GitHub accounts, from every
  team), `forgetConnector`, `forgetUnusedInstallations`, `forgetAuthorCards` and
  `forgetUncounted`. A running server drops forgotten tokens (`dropForgottenTokens`).
- **The hourly sweep** (`sweepGithub`, started in `platform.ts` with or without an App):
  `forgetOldDeliveries`, `forgetOldWaiting`, `forgetOldReadings`, `forgetOldRuleWaits`, then
  `dropForgottenTokens`.
- **Team delete** (`deleteTeam`): the foreign keys take its connections, lists, projects and
  cards; `forgetUnusedInstallations` and `forgetUncounted` follow.
- **Project delete** (`forgetProject`): its cards by foreign key; `forgetUncounted` for its key.
- **Disconnect and uninstall:** `disconnectInstallation`, and `installationRemoved` once GitHub
  says the installation is gone. Neither touches `github_cards`.
- **The audit** keeps `github.connect`, `github.refresh`, `github.disconnect` and `evidence.*`
  rows for good. Connect and disconnect hold an organisation's name; for a personal account,
  `"kind":"user"` and the installation's number only (`accountOf`). No delete path changes them.

## The steps of 0.34

Steps 11 to 13 of `STEPS` (all additive; `SCHEMA_COMPAT` stays 2). The work on paths, the three
numbers, the weekly lines and the card's version 2 added none: it reads these rows, `records` and
`github_cards`. The privacy page says what each row keeps, and `tests/platform/privacy.test.ts`
holds the columns and the foreign keys.

| Step | Table                | One row                                                                                                      | Goes                                                                                                                                                                                                                                                    |
| ---- | -------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 11   | `identities` (login) | A linked GitHub account: `provider`, `subject` (GitHub's number), `user`, `created`, and `login`             | `unlinkAccount`; `linkAccount` when another account replaces it; the account (foreign key)                                                                                                                                                              |
| 12   | `github_rule_waits`  | A rule line waiting for its reviewer: `subject`, installation, `repo_id`, key, `number`, `uid`, `rule`, `at` | `addWaitingRules` at a link; `forgetOldRuleWaits` after 7 days; `forgetUncountedRuleWaits` at an uninstall, a disconnect or a project delete, once no team counts the repository                                                                        |
| 12   | `github_said_again`  | A rule said again: `uid`, `project`, `number`, `at`; never who                                               | The project (foreign key)                                                                                                                                                                                                                               |
| 13   | `note_use`           | A sign-in's totals for a note: `token`, `project`, `uid`, `reached`, `cited`; no time                        | The sign-in (`tokens`, foreign key: signed out, signed in again from 0.34, a computer removed, the account deleted); the project (foreign key); the note deleted (`write`); 20 newer sign-ins of that person with counts for the project (`keepNewest`) |

## The step of 0.35.1

Step 15 of `STEPS` (additive; `SCHEMA_COMPAT` stays 2, so 0.35.0 runs on the data).

| What                                          | Holds                                                                                                                 | Goes                                                                                        |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `contacts`                                    | A request through Reach out: `name`, `email`, `company`, `people`, `place`, `message`, `created`, `answered`          | `forgetOldContacts` (hourly): 90 days after `answered`, a year after `created`. An operator |
| `teams.people_max`                            | A team's own number of people. Null: as many as any team (`QUOTA.membersPerTeam`)                                     | An operator sets it back                                                                    |
| `records_author`, `tokens_user`, `applied_at` | Indexes: what a person stores, their sign-ins, and the oldest answers to pushes, each without reading the whole table |                                                                                             |

Who may sign up (`signup`) and who runs the server (`who_runs`) are rows of `meta`. A restore keeps the newest of
both (`keepDoor`). `tests/platform/front-door-data.test.ts` upgrades data written by 0.35.0
(`tests/fixtures/server-0.35.0.sqlite`) and counts every table.

## Projects that are switched off

`mypi cloud off` holds on all of a person's computers (0.35.8, feature `switches`, cloud mode only).

- **The last word about a project:** a row in `switches` (schema step 17, additive; `SCHEMA_COMPAT` stays 2):
  whose, a fingerprint of the project (`projectMark` in the protocol: the account's id and the key), off or
  on, and when it was said. The newest word counts, whichever computer brings it (`newerWord`). The server
  keeps neither the project's address nor its name. `GET /v1/me` lists the words, with this server's clock and
  the name of its data (`epoch`); `POST /v1/switches` adds some. A word says how long ago it was said, and may
  name the project by its id here: its key may be another by now than the one that computer knows.
- **A word that only holds** was said of the project under another name (`hold`): nobody makes the project,
  but one that is there stays.
- **Off, it is gone from here** (`setSwitches`): the project of the private workspace, and what `me:` has of it,
  the summaries and the kept notes with that `scope`. Those rows are deleted without a trace: a deleted
  record would tell the person's computers "forgotten", and they keep what they have.
- **Nothing goes unread:** the word says up to where that computer has read each project, and `me:` (`seen`, the
  `cursors` of `GET /v1/pull`). When a record that would go is newer, or its project is not named, nothing is
  done and the answer is 409 with the code `not-read`. The dashboard asks nobody.
- **Nobody brings it back:** `POST /v1/projects` and `POST /v1/projects/:id/key` refuse it for the private
  workspace (`refuseOff`, code `switched-off`), from an older MyPi too, and `mergeOp` refuses its notes and
  summaries in `me:`. When a team of theirs has the project, it is the team's: its summaries and kept
  notes go to `me:` as ever (`offInMe`).
- **On again, several computers bring the same notes.** Each change of a note in a private workspace says how old
  each of its parts is (`PushOp.ages`), and `records.times` keeps since when each is so (`parts.ts` in the
  protocol). In a project that was off once, `mergeOp` takes of each part the newer one. A whole note from an older
  MyPi has no ages: there it does not replace one that differs (`exists`). Everywhere else notes merge as before. A
  computer that asks with `times=1` gets the times with `GET /v1/pull`.
- **"Stop syncing" on the dashboard** turns the switch off for a private project.
- **A restore** (`keepSwitches`) takes the newest switches and deletes again what the copy brought back. A
  computer that finds its switch missing sends it again.
- **At each start** (`clearOff`) goes what an older release, which knows no switches, let back in meanwhile.

## What is deleted is gone

The privacy page says so, and `tests/platform/gone.test.ts` looks for deleted words in every table (0.35.1). A new
place that keeps words has to pass it. Two places kept some until then:

- **Answers to pushes** (`applied`, 30 days, so that a call sent twice is done once). They held the record as it
  was, also after a change or a delete. Now `of` names the project, the kind and the uid. A repeated call gets
  the record as it is now (`answerAgain`), or none for someone who is not in the project any more. 0.35.0
  answers such a row without a record, and the computer pulls it.
- **The activity log** (`audit`). It keeps who did what and when. The name of a project or a team, and what the
  computers of an account were called, go with it (`unnameProject`, `unnameTeam`).

`forgetAnswered` and `unnameGone` do the same at each start for what an older release wrote.

Copies are apart from this. They keep it for 14 days, or 30 for one from before an update (`COPY_DAYS`).

## Upgrades

`db.ts` keeps version 1 exactly as 0.13 created it; version 2 (workspaces) starts from that. The
upgrade runs with foreign keys off, checks every link afterwards, and keeps a copy from before in
`backups/`. `tests/platform/upgrade.test.ts` upgrades a database written by 0.13 itself
(`tests/fixtures/server-0.13.sqlite`).

## The contract

The client and the server share `@mypi/protocol`: wire types, limits, the field table, the secret
scanner, version constants, the merge rules (`mergeOp`) and a table of scenarios.

This repository holds a copy in `vendor/mypi-protocol`:

```sh
pnpm vendor:sync                 # copy from ../MyPi (or MYPI_CLIENT_DIR) as it is now
pnpm vendor:sync --tag v0.14.0   # copy and insist the checkout is exactly that tag
pnpm vendor:check                # compare the copies with vendor/lock.json
```

`vendor/lock.json` records the tag, the commit and a hash per file. A release must point at a tag:
`node scripts/vendor-sync.mjs --check --strict`.

## Tests

- `tests/platform`: sign-in, records, limits, safety, cloud mode, GitHub (stubbed), isolation,
  and the upgrade from 0.13.
- `tests/e2e`: a real client's command line against the platform.
- `tests/dashboard`: the dashboard's pure logic (routes, wording and rules, the API client). No
  browser is needed.
- **The client's own tests.** The `client-contract` project in `vitest.config.ts` runs
  `tests/team` and `tests/protocol` from the MyPi checkout with this server as their backend
  (`tests/helpers/backend.ts`): in `team` mode, and in `cloud` mode for the tests that ask for
  private workspaces.
- `tests/e2e/cloud-cli.test.ts`: the client's real command line signs in (the browser step is a
  script that approves at `/cli`), syncs a repository, moves it to a team, and a teammate joins.
