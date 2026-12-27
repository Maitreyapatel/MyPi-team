# Upgrade

An upgrade pauses the server for a few seconds. Clients keep their changes while it is down and
send them when it is back, so nothing written on a computer is lost.

The notes of a release say so when it changes the shape of the data. Most do not; those can go back to the release before with
no restore. `DIR` in these commands is the data folder, which `start` names.

## What the server does by itself

- **A copy before every change to the data's shape,** in `DIR/backups`, named
  `server-before-vN-TIME.sqlite` (the last five, for 30 days). If the copy fails, for example on a full
  disk, the server changes nothing and does not start.
- **It refuses data it cannot use.** An older release started on data a newer one changed says so
  and names the copy from before. It never runs on such data.
- **One server per data folder.** A second one, or a restore, is refused while one runs.
- **A stop finishes the requests in flight** (up to 10 seconds) before the database closes.

## The plain program

1. **Check the release.** Read its [notes](https://github.com/Maitreyapatel/MyPi-team/releases). Check the archive against its `.sha256` file:
   `sha256sum -c mypi-team-X.Y.Z.tar.gz.sha256`.
2. **Back up.** `bin/mypi-team backup --dir DIR --to /somewhere/else` writes a copy now.
3. **Unpack the new release beside the old one.** Keep the old folder: it is your way back.
4. **Switch.** Stop the service, point it at the new folder (a symlink such as
   `/opt/mypi-team/current` makes this one command), start it.
5. **Check.** `curl -fsS https://NAME/health` reports the new version. Sign in once.

**Going back:** stop, point the service at the old folder, start. If the old release says the
data was upgraded by a newer one, restore the copy it names (below), then start it.

## Docker

The image carries the release's version as its tag, set by `MYPI_TEAM_VERSION` in `.env`. Every release's
image stays there, so going back is setting the old number.

1. **Check the release** and read its notes.
2. **Back up to the host:** `docker compose exec mypi-team mypi-team backup`,
   then `docker compose cp mypi-team:/data/backups ./backups-before-X.Y.Z`.
3. **Get the new image:** set `MYPI_TEAM_VERSION=X.Y.Z` in `.env`, then `docker compose pull`.
4. **Switch:** `docker compose up -d`. Compose stops the old container (it has 30 seconds to
   finish) and starts the new one.
5. **Check:** `curl -fsS https://NAME/health` reports the new version.

**Going back:** set `MYPI_TEAM_VERSION` to the old version and `docker compose up -d`.

**Never run `docker compose down -v`.** The `-v` deletes the `data` volume, and every note in it.

## Restore

```sh
bin/mypi-team backups --dir DIR                 # the copies, newest first
# stop the server, then:
bin/mypi-team restore NAME --dir DIR            # a name from the list, or a path
# start the server
```

In Docker: `docker compose stop mypi-team`, then
`docker compose run --rm --entrypoint mypi-team mypi-team restore NAME`,
then `docker compose start mypi-team`.

Restore keeps the current data aside first, as `server-before-restore-TIME.sqlite`. Changes made after the copy are gone from
the server. Computers on MyPi 0.16 or newer notice the restore and send the notes and results the copy lacks. Questions to
teammates and their answers from after the copy do not come back.

## From a MyPi 0.13 team server (`mypi server start`)

The team server used to ship inside the MyPi client. Its data folder works as it is:

1. Stop the old server (`mypi server …` on MyPi 0.13).
2. Start MyPi Team on the same data folder:
   `bin/mypi-team start --dir ~/.local/share/mypi/server` (add the `--url` you used before).
3. Keep the copy it wrote to `DIR/backups` until you are happy.

What changes:

- Everyone, every project and every note is kept. People sign in with the same password.
- There is now one organisation that holds all projects. Projects stay invite-only, as before.
- People who were server admins become owners of the organisation.
- Notes that were deleted before the upgrade no longer keep their text.
- There is a web dashboard at `/app`.
- The admin command is `bin/mypi-team` (`invite`, `users`, `backup`), not `mypi server`.

Do not point a 0.13 server at the folder again afterwards: it cannot read the new shape.

The app on people's computers keeps working: MyPi Team answers MyPi 0.13 and newer.

## Your people's computers

From MyPi 0.16, people upgrade with `mypi upgrade`. It reads a list of releases signed with the MyPi
release key and installs only what that list names. To tell your people's computers when a new
MyPi is out, put the signed list (`latest.json` from the MyPi download address) on a server they can
reach, then start the server with `--client-release FILE --client-download URL`. `mypi doctor`
then says when a newer MyPi is out, and the operator page shows which MyPi each computer runs.
