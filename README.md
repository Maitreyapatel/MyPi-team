# MyPi Team

The MyPi server for your own team, on your own machine. Its code is public, and it is **free for up to 10 people**.

[MyPi](https://github.com/Maitreyapatel/MyPi) gives a team one harness for its coding agents. It runs on each person's
computer, beside Claude Code, Codex or Pi. This server is where the team comes together:

- **Team memory:** decisions, rules and lessons reach everyone's agents.
- **Results of research runs:** what was tried, what was measured, and what failed.
- **A board** with the team's goals. A card moves when its check passes, or when its pull request is merged.
- **Ask a teammate's MyPi** for an answer or for work. Each person decides what theirs may do.
- **Evidence on pull requests** and rules from reviews, once you connect GitHub.
- **A web dashboard** for all of it.

You would rather not run a server? [MyPi Cloud](https://cloud.orqira.dev) is the same server, run for you. It is free
during the beta, also for up to 10 people.

## Start the server

You need a machine your people can reach, and an address with HTTPS. Only looking? Unpack the archive below on your own
computer, run `bin/mypi-team start`, and open the link it prints.

**With Docker.** Caddy comes with it and gets the HTTPS certificate:

```sh
base=https://raw.githubusercontent.com/Maitreyapatel/MyPi-team/v0.40.0
curl -fsSLO $base/compose.yaml && curl -fsSL $base/.env.example -o .env
# open .env and set your address and your team's name, then:
docker compose up -d
docker compose logs mypi-team
```

A proxy of your own already? Use [compose.own-proxy.yaml](compose.own-proxy.yaml) in place of `compose.yaml`; `MYPI_PORT` in `.env`
sets the port it listens on.

**Without Docker,** with Node 24.22 or newer. The server listens on port 8420 (`--port` for another), behind your own HTTPS proxy:

```sh
base=https://github.com/Maitreyapatel/MyPi-team/releases/download/v0.40.0
curl -fsSLO $base/mypi-team-0.40.0.tar.gz && curl -fsSLO $base/mypi-team-0.40.0.tar.gz.sha256
sha256sum -c mypi-team-0.40.0.tar.gz.sha256 && tar -xzf mypi-team-0.40.0.tar.gz
cd mypi-team-0.40.0
bin/mypi-team start --name "Acme" --url https://mypi.example.com --trust-proxy
```

It runs until you press Ctrl+C. [Install](docs/install.md) has the lines for a service and for HTTPS.

## Bring your team

1. **Become the owner.** The first start prints a link. Open it and create your account.
2. **Invite people** in the dashboard: Teams → Open → Invites. In a second terminal, `bin/mypi-team invite` does the same. Each
   link is for one person. With Docker: `docker compose exec mypi-team mypi-team invite`.
3. **On each computer, yours too:** install the app and sign it in to your server. It runs on Linux (x64) and on Macs with Apple
   silicon. From any other computer, people can use the dashboard.

   ```sh
   curl -fsSL https://mypi.orqira.dev/install.sh | sh
   mypi team login https://mypi.example.com
   ```

   `mypi login` without an address goes to MyPi Cloud, not to your server.
4. **In a project's git repository:** share it, and let the team ask your MyPi.

   ```sh
   mypi remember "Staging runs on port 4310"
   mypi team share
   mypi team agent on
   ```

5. **Ask a teammate's MyPi:** `mypi team ask NAME "Which port does staging use?"` It answers from the notes they shared, with the
   agent they are signed in to, while their computer is on. Notes they write later reach the team after 10 minutes.

More: [install](docs/install.md) · [upgrade](docs/upgrade.md) · [backups](docs/backup.md) ·
[move a team from MyPi Cloud](docs/move-from-cloud.md) · [who can read what](docs/privacy.md)

## Free for up to 10 people

- Up to 10 people of your organization may use it for real work, however large the organization is. So you may also use it
  at your job.
- Testing it is free for everyone, with any number of people. Real work counts as use, also while you only try it out.
- More than 10? [Write to us](https://cloud.orqira.dev/contact). It is free during the beta, and paid later.
- You may read the code, change it and pass it on. You may not run it for others, sell it, or put it into a product.
- Each version becomes open source (Apache 2.0) four years after it is published.

[The license in plain words](docs/license.md) says more. What counts is [LICENSE](LICENSE), the Business Source License 1.1.
The MyPi app on people's computers is open source, under MIT.

## What differs from MyPi Cloud

| | MyPi Cloud | Your own server |
| --- | --- | --- |
| Who runs it, and can read what it stores | We do | You do |
| Notes about you | Follow you to all your computers | Stay on the computer where they were made |
| Teams | Many | One |
| Updates, HTTPS, copies elsewhere | We do it | You do it. It keeps a daily copy on the machine by itself |
| Cards on GitHub | One button | You make your own GitHub App, also with a button |

## Good to know

- It is a beta. Fixes come with the newest release only. To hear of one, press Watch → Custom → Releases on this page: your
  server calls nobody, so it cannot tell you.
- The server talks to GitHub once you connect it. By itself it calls nobody else.
- We help as well as we can in [issues](https://github.com/Maitreyapatel/MyPi-team/issues), without promised times. We
  cannot see your server.
- Ideas and bug reports are welcome. We take no code yet: [why](CONTRIBUTING.md).
- Found a security problem? [Tell us in private](SECURITY.md).

The code is in [server/](https://github.com/Maitreyapatel/MyPi-team/tree/main/server). To build it yourself: `node scripts/build.mjs`,
with pnpm 10.
