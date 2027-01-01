# Install

## What you need

- A machine your people can reach: a small VM (the server takes about 150 MB of memory), or a host on your VPN.
- Node 24.22 or newer, or Docker.
- An address with HTTPS. Sign-ins and notes must not cross a network in plain text.

## Without Docker

Get the archive and its checksum from the [releases](https://github.com/Maitreyapatel/MyPi-team/releases), check it with
`sha256sum -c mypi-team-X.Y.Z.tar.gz.sha256`, and unpack it. In the new folder:

```sh
bin/mypi-team start --name "Acme" --url https://mypi.example.com --trust-proxy
```

It runs until you press Ctrl+C, so type the other commands in a second terminal. `start` says where the data is. That folder is
called `DIR` in these guides.

| Option              | What it does                                                                     |
| ------------------- | -------------------------------------------------------------------------------- |
| `--url URL`         | The address people use. Invite links and sign-in pages are built from it.        |
| `--name NAME`       | Your team's name on the pages.                                                   |
| `--dir DIR`         | Where the data is (default `~/.local/share/mypi/server`).                        |
| `--port N`          | The port to listen on (default 8420).                                            |
| `--host ADDRESS`    | The address to listen on (default 127.0.0.1; 0.0.0.0 for every interface).       |
| `--trust-proxy`     | Trust the `X-Forwarded-*` headers of the HTTPS proxy in front.                   |
| `--ip-header NAME`  | A header your proxy sets with the caller's address.                              |
| `--cert`, `--key`   | Serve HTTPS itself, with your certificate.                                       |
| `--projects WHO`    | Who sees a shared project: `team`, or `invited`. See [People](#people).          |
| `--backup-to DIR`   | A second folder for the daily copy (another disk).                               |
| `--people N`        | How many people your agreement with us is for, if you have one.                  |

Commands such as `invite`, `users` and `backup` need a server that was started at least once. They never create a data
folder and never upgrade one; only `start` does. Add `--dir DIR` when it is not the default. `bin/mypi-team help` lists
them all.

To build the server yourself from its code, run `node scripts/build.mjs` in a clone (Node 24.22 and pnpm 10). Then
`bin/mypi-team` runs what you built.

### Keep it running

As a systemd service, with a user of its own. Once:

```sh
sudo useradd --system --create-home --home-dir /var/lib/mypi-team mypi
sudo mkdir -p /opt/mypi-team
sudo tar -xzf mypi-team-X.Y.Z.tar.gz -C /opt/mypi-team
sudo ln -sfn /opt/mypi-team/mypi-team-X.Y.Z /opt/mypi-team/current
```

Then `/etc/systemd/system/mypi-team.service`, with your address:

```ini
[Unit]
Description=MyPi Team
After=network-online.target
# Five failed starts in two minutes: stop trying (look at journalctl -u mypi-team).
StartLimitIntervalSec=120
StartLimitBurst=5

[Service]
ExecStart=/opt/mypi-team/current/bin/mypi-team start --dir /var/lib/mypi-team --name "Acme" --url https://mypi.example.com --trust-proxy
# A service may find another Node than your terminal does. `command -v node` says where yours is.
Environment=MYPI_NODE=/usr/local/bin/node
Restart=on-failure
RestartSec=3
# A stop lets requests in flight finish (up to 10 s) before the database closes.
TimeoutStopSec=30
User=mypi

[Install]
WantedBy=multi-user.target
```

```sh
sudo systemctl enable --now mypi-team
sudo journalctl -u mypi-team                    # the first start prints the owner's link
sudo -u mypi /opt/mypi-team/current/bin/mypi-team invite --dir /var/lib/mypi-team
```

`/opt/mypi-team/current` is a link to the unpacked release, so an upgrade is one switch (see [upgrade.md](upgrade.md)).

## Docker

Take [compose.yaml](../compose.yaml) and [.env.example](../.env.example) from the release you want. Name the second one
`.env`, and set your address, your team's name and the version in it. Then:

```sh
docker compose up -d
docker compose logs mypi-team   # the first start prints the owner's invite link
```

- The image is `ghcr.io/maitreyapatel/mypi-team`, for Intel and ARM. GitHub builds it from this repository.
- Caddy stands in front. It gets the HTTPS certificate, so ports 80 and 443 have to reach this machine.
- **A proxy of your own** in place of Caddy: take [compose.own-proxy.yaml](../compose.own-proxy.yaml) too, and add
  `-f compose.own-proxy.yaml` to each `docker compose` command. The server listens on `127.0.0.1`, on `MYPI_PORT` from `.env`
  (8420 unless you set it). Your proxy sends your address there, as under [HTTPS](#https).
- `MYPI_PORT` is the server's port in both files. The image's health check follows it.
- The data lives in the `data` volume (`/data` in the container).
- Admin commands: `docker compose exec mypi-team mypi-team users`, and so on.
- Your own image from this code: `docker build -t mypi-team .` in a clone.

## HTTPS

Pick one:

- **A proxy in front** that has a certificate. Start the server with `--trust-proxy`. With [Caddy](https://caddyserver.com) it is
  one line, and Caddy gets the certificate by itself: `caddy reverse-proxy --from mypi.example.com --to 127.0.0.1:8420`.
  Another proxy has to pass on `Host`, and to set `X-Forwarded-For` and `X-Forwarded-Proto`.
- **Your own certificate:** `--cert fullchain.pem --key privkey.pem`.
- **A private network** such as Tailscale: `tailscale serve --bg 8420`, and use its https address.

## People

| Do this                             | Command                                |
| ----------------------------------- | -------------------------------------- |
| Invite someone                      | `bin/mypi-team invite`                 |
| See who is here                     | `bin/mypi-team users`                  |
| Someone forgot their password       | `bin/mypi-team users reset EMAIL`      |
| Cut someone off at once             | `bin/mypi-team users disable EMAIL`    |
| Make someone an owner               | `bin/mypi-team users owner EMAIL`      |
| Delete an account (notes stay)      | `bin/mypi-team users delete EMAIL`     |

Invite links work once. One made here lasts 3 days (`--days N`), one from the dashboard 7. An owner or admin sees all open links
there, and can cancel them.
In Docker, run these inside the container: `docker compose exec mypi-team mypi-team invite`.

**Who may do what:**

- **Owner:** everything in the team, and who else is an owner or admin. The first person is one.
- **Admin:** invites and removes people. An owner makes someone one in the dashboard.
- **Member:** shares projects, and works in them.
- **Operator:** sets up GitHub for this server. It comes on top of the others: `bin/mypi-team users operator EMAIL`.

**Who sees a shared project:** everyone in the team, as on MyPi Cloud. With `--projects invited`, only who was invited to that
project, with `mypi team invite` in its folder. That goes for owners too.

From the eleventh person on, owners read on Today that MyPi Team is free for up to 10, and where to
[write to us](https://cloud.orqira.dev/contact). Nobody is locked out, and the server tells no one. With an agreement, start it
with `--people N`.

Send new people the first guide with their link: `https://mypi.example.com/docs/welcome` on your own server says what MyPi is
and what to do first. No account is needed to read it.

## Evidence cards on GitHub (optional)

MyPi's GitHub App posts each person's evidence card, and a check, on their pull requests. It may read and write pull requests
and checks, and read a repository's name. It has no access to files, and the server never asks for the changed lines of a pull
request.

1. Make yourself an operator: `bin/mypi-team users operator EMAIL`.
2. Sign in, open Operator, and press "Create the GitHub App". GitHub asks you to confirm, then
   hands the App's key to this server. Nothing is copied by hand.
3. A team's owner presses "Connect GitHub" in the team's Settings, and picks the repositories.
4. To write team rules in reviews (`/mypi rule …`), each reviewer links their GitHub account once: Account → Security. That is
   no way to sign in here.

- **Press the button at the server's public `https` address.** GitHub must also reach
  `https://mypi.example.com/github/webhook`. A server reached only through your VPN cannot hear
  from GitHub.
- **The App is made in the GitHub account you confirm with,** and only that account can install
  it. For your organisation, transfer the App there in its settings on GitHub, under Advanced.
- **Keep a copy of the App's files.** The button writes its key and secrets to `github-app/` in
  the data folder (`/data/github-app` in Docker). They are not in the backups.
- **An App you made yourself:** set `MYPI_GITHUB_APP_ID`, `_SLUG`, `_KEY_FILE`, `_WEBHOOK_SECRET`, `_CLIENT_ID` and
  `_CLIENT_SECRET` before `start`. **GitHub Enterprise Server:** `MYPI_GITHUB_API` and `MYPI_GITHUB_WEB`.
  `bin/mypi-team github status` says which App is set, and never prints a secret.

## Remote use (optional, off by default)

Remote use lets each person open their own computer's MyPi in this server's dashboard, from
browsers they pair at that computer. What it shows passes through this server and is never stored. Turn it on with `--remote` on `start` (or
`MYPI_SERVER_REMOTE=on`).

Think before you do. You run this server, so you could act on people's computers through it: a paired browser does what the
server's pages tell it, and research runs run code. People are told so when they turn it on.

People can also watch their Pi coding sessions here, and type into them if they say yes at their computer. The sessions pass through this server while they look: what they and
the agent wrote, the commands it ran and their output, which can include their files. You can
read that in transit, and with typing on, act as them on their computer. Nothing of it is
stored. The server needs an `https` address: browsers only allow
pairing there.
