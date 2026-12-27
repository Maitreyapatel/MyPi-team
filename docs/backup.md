# Backups

The team's data is one SQLite file: `DIR/server.sqlite`. `DIR` is the data folder, which `start` names. A GitHub App's key is
beside it, in `DIR/github-app`. The copies leave it out, so copy that folder yourself.

- **Daily copies.** The server keeps 14 daily copies in `DIR/backups`. The first one is made a day after the first start, so make
  one by hand once your team is in.
- **A second place.** `--backup-to /mnt/other-disk/mypi` adds the same daily copy somewhere else.
  Put it on another disk, and copy it off the machine with your usual backup tool.
- **A copy now:** `bin/mypi-team backup`. It has the time (UTC) in its name, replaces no other, and goes after 30 days. With
  `--to FOLDER` it is written elsewhere, and stays.
- **Before every change to the data's shape,** the server copies it first
  (`server-before-vN-TIME.sqlite`, the last five).
- **The second place must exist.** A disk that is not mounted shows up as an error in the log, not
  as copies on the wrong disk.
- **When a copy fails,** the log says so. Set `MYPI_ALERT_URL` before `start`, and the server also posts one line to that address.
- `bin/mypi-team backups` lists the copies, newest first.

## Restore

1. Stop the server.
2. `bin/mypi-team restore NAME --dir DIR` (a name from `backups`, or a path). It refuses while a
   server runs, checks the copy, and keeps the current data aside first.
3. Start the server.

Changes made after the copy are gone from the server. But whoever was signed out, removed or deleted since then still is, and
notes and results come back by themselves: computers on MyPi 0.16 or
newer notice the restore, and send what the copy lacks. Questions to teammates and their answers from after the copy do not
come back. Docker: see [upgrade.md](upgrade.md).

## What was deleted

A deleted note or account stays in older copies until they go. Daily copies go after 14 days. Copies from before an upgrade
or a restore, and those made by hand in `DIR/backups`, go after 30. What you copied elsewhere is yours to delete.
