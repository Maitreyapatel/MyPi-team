# Move a team from MyPi Cloud

A team that works on MyPi Cloud can move to a server of its own and keep its notes, research results,
comments and history.

## What you get from us

[Ask us](https://cloud.orqira.dev/contact) for an export of your team. You receive a folder with one file, `server.sqlite`.

- **In it:** your team, its people, its projects with their members, every note, research result,
  comment and vote, and the activity of those projects.
- **Not in it:** other teams, anyone's private workspace, passwords, sign-ins and invites.

Treat the file like a backup: anyone who has it can read your team's notes.

## Start the server on it

```sh
bin/mypi-team start --dir /path/to/folder --url https://mypi.example.com --trust-proxy
```

The server has your team's name, and the team's owners stay its owners.

## Give everyone a password

Passwords do not move. Make one link per person and send it to them:

```sh
bin/mypi-team users --dir /path/to/folder                     # who is here
bin/mypi-team users reset ann@example.com --dir /path/to/folder
```

The link works once, for one day. It opens a page where the person sets a password.

## Move each computer

On every computer that synced with the cloud:

```sh
mypi logout
mypi team login https://mypi.example.com
```

Notes already on the computer stay. Sync carries on from where it was, so nothing is doubled.

## What changes

- **Who sees a project.** Everyone keeps the projects they see today. A project shared after the move is for whoever is invited
  to it, with `mypi team invite` in its folder. When everyone here sees every project anyway, start the server with
  `--projects team`: then new ones reach the whole team too.
- **There are no private workspaces.** Repositories that synced only to a person's private
  workspace stop syncing from that computer. Their notes stay on the computer and in the cloud.
- **Everyone with an account is in the team** and can see its list of people. A guest of one project still sees only that
  project.

## Afterwards

Your team is still on MyPi Cloud until its owner deletes it in the dashboard. Check the new server
first, then delete it there.
