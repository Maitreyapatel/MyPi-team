# The server's code

This is the MyPi server, 0.37.0, as it runs MyPi Cloud and every team server. The folder is written for each
release and checked against `lock.json`. So please report what you find in an issue, and do not change files here.

```sh
pnpm install
pnpm check      # build, types, lint, tests
```

Tests with a real MyPi app need a checkout of [MyPi](https://github.com/Maitreyapatel/MyPi) and its own
`pnpm install`: `MYPI_CLIENT_DIR=/path/to/MyPi pnpm check`. Without one they are left out.

How it is built: [docs/architecture.md](docs/architecture.md). License: [LICENSE](LICENSE).
