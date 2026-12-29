# Who can read what

This is the short version. Your server's own page, `https://mypi.example.com/privacy`, has the whole list.

You run this server, so we cannot read it. It calls no one by itself. It talks to GitHub once you connect it, and to an
address for alerts if you set one (`MYPI_ALERT_URL`).

**What stays on each person's computer:** their conversations with agents, their source files, their model keys, and the notes
MyPi keeps about them. A report, or an answer someone sends, can quote small pieces of code. What someone writes down in a
shared project is shared, also when it is about a colleague.

## What the people who run it can read

Whoever has the server's database file can read this:

- **The team's work:** project notes, research reports, comments and votes, and each project's name and git address.
- **The activity log:** who did what, and when. Not what a note says.
- **The people:** names, email addresses, and a name for each signed-in computer. Of a computer that signs in with a code, its
  network address, for about a day. Passwords and sign-ins are stored as hashes.
- **The team's board:** each goal, who has it, its branch and commits, and whether its check passed. Never what a check printed.
- **Names of files** that someone's agent is about to change, only after that person said yes for a project. Never what is in
  them. A name goes after 3 days.
- **Threads between two people** who ask each other's MyPi: every message, what an answer came from, and the times. On
  the dashboard only the two of them see a thread. An answer can hold the words of a private note, but only when its owner
  sent it or allowed it.
- **Each person's MyPi:** whether it is on and what it takes. Their rules stay on their computer. The server has only a
  checksum, to notice when they change.
- **How often** each team note reached a computer's agents and helped. The team sees only the totals.

With [the GitHub App](install.md#evidence-cards-on-github-optional) connected, also this:

- the connected account's name and its repositories. Of a pull request: its number, branch, times and evidence card,
  never its code or its title;
- each person's linked GitHub account: its number and login;
- the `/mypi` rule lines of a review, and never the rest of it. A line from someone who has not linked GitHub waits up to 7
  days, with their GitHub number.

The App's key lies beside the database, in `github-app/`. Only the server's user can read it.

## What only passes through

With [remote use](install.md#remote-use-optional-off-by-default) on, people open their own computer's MyPi in this server's
dashboard. What they look at passes through the server and is not kept. You could read it on the way, and where they allowed
typing, act as them on their computer.

## Deleting

What someone deletes is gone from the server at once, and from the daily copies after 14 days. Copies from before an upgrade
or a restore, and copies you make by hand, go after 30. What you copied elsewhere is yours to delete.
