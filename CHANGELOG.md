# Changelog

## 0.40.0

- **A computer's page has Import, from the app 0.40:** it says to import on that computer itself, since conversations never
  leave it.
- **A port of your choice in Docker:** `MYPI_PORT` in `.env` goes to the server, to Caddy and to the health check.
  `compose.own-proxy.yaml` runs without Caddy, on `127.0.0.1` and that port, for a proxy you have.
- **`start` says in words when its port is wrong or in use,** and what to do. `--port` and `PORT` take a whole number from 1 to 65535.
- The data stays as it is: nothing new is stored, and 0.39.0 runs on it too.

## 0.39.0

- **Agents is a place of its own,** beside Work and Knowledge, with the experts of your computers that are on. A computer's page leads
  there.
- **Start on your default computer:** a session with an expert, a session from Work, a run from the board and Get started's goal. The
  first start asks which one.
- **Experts stay on each computer:** a team's own server has no private space for them, so it keeps none.
- The data moves to step 19, by itself at the first start: one new field, each person's default computer. A copy is made before.

## 0.38.0

- **A computer's page has Agents:** Your MyPi and the experts of that computer, for one with MyPi 0.38. An older one says it does
  not offer them.
- The data stays as it is: nothing new is stored, and 0.37.0 runs on it too.

## 0.37.0

- **Results, a page for the team:** what was finished and whether its check passed on exactly the merged commit, what got better, what is
  checked and waits, how long reviews took, and what was learned. MyPi puts no name on it.
- **Evidence, team rules and questions moved there** from the team's Projects tab.
- The data stays as it is: nothing new is stored, and 0.36.0 runs on it too.

## 0.36.0

- **A board for the team:** goals with "Done when". A card moves when its check passes in someone's session or run, or when its pull
  request is merged. Nobody drags one.
- **A heads-up when two people's agents change the same file.** It is off until each person says yes for a project. Then names of files
  go to this server for 3 days, never what is in them.
- The data moves to step 18, by itself at the first start. A copy is made before. MyPi from 0.33.0 on works with it.

## 0.35.5

The first public version. It is the same server that runs MyPi Cloud, for one team on its own machine.

- **The code is public,** under the Business Source License 1.1. It is free for up to 10 people.
- **A ready image** for Intel and ARM, and an archive for any system with Node 24.
- From the eleventh person on, owners read on Today where to write to us. Nobody is locked out.
- **Data from an older server** (`mypi server` of MyPi 0.13, or an early MyPi Team) is copied and upgraded at the first start.
