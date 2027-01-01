# For an agent that works here

MyPi Team is the MyPi server for a team's own machine. People and their agents come here for one of two things.

## Setting it up, or looking after one

- [README.md](README.md) has the two ways to start it. [docs/install.md](docs/install.md) has every setting,
  [docs/upgrade.md](docs/upgrade.md) the way to a new version and back.
- **Make a backup first** when you upgrade, restore or move it: [docs/backup.md](docs/backup.md). The data folder holds what people
  wrote, so never delete it.
- Invite links and sign-in tokens are secrets. Keep them out of files, logs and chats.
- It is free for up to 10 people who use it: [docs/license.md](docs/license.md). Say so before a team grows past that.

## Changing it

- **`server/` is an export** of the server that also runs MyPi Cloud. We change that code at its source, and it comes here with the
  next release. `server/lock.json` holds the checksum of each file, and `npm run check` names every one that differs.
- Everything around it is made here: `bin/`, `Dockerfile`, `compose.yaml`, `compose.own-proxy.yaml`, `docs/`, `scripts/` and `tests/`.
- `npm run check` compares, builds and starts the server. `node scripts/pack.mjs && node scripts/try-archive.mjs` packs it and starts
  the archive in an empty place without a network.
- The version stands in `package.json`, `README.md`, `.env.example`, `CHANGELOG.md`, `LICENSE` and `server/`. The check compares them.
- Plain words, at most 25 in a sentence. The code is public under the [Business Source License](LICENSE), which is not an open source
  license.
- We take ideas and bug reports, but no code yet: [CONTRIBUTING.md](CONTRIBUTING.md) says why.
