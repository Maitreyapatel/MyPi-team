import { defineConfig } from 'vitest/config';
import { existsSync, mkdirSync } from 'node:fs';
import { availableParallelism, homedir, tmpdir, userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
/** A MyPi (client) checkout: its own team tests run here against the real platform. */
const client = resolve(here('.'), process.env.MYPI_CLIENT_DIR ?? '../MyPi');
const haveClient = existsSync(join(client, 'packages', 'team', 'src', 'index.ts'));
if (!haveClient && process.env.MYPI_REQUIRE_CLIENT === '1')
  throw new Error(`No MyPi checkout at ${client}. Set MYPI_CLIENT_DIR.`);
const own = {
  '@mypi/protocol': here('./vendor/mypi-protocol/src/index.ts'),
  '@mypi/platform': here('./packages/platform/src/index.ts'),
};
// Most tests wait for a server or a program they started, so many files fit beside each other: half of a large
// computer's threads, all of a small one's. MYPI_TEST_WORKERS names another number.
const threads = availableParallelism();
const workers = Math.floor(
  Number(process.env.MYPI_TEST_WORKERS) || Math.min(24, Math.max(8, threads / 2), threads),
);
const shared = { testTimeout: 20000, maxWorkers: workers };
/** These measure time, so they run when the others are done. */
const QUIET = ['tests/platform/room.test.ts'];
/** A home of the tests' own: nothing of the person's is read or found by a test. */
const HOME = join(tmpdir(), `mypi-test-home-${userInfo().username}`);
mkdirSync(HOME, { recursive: true });
/** The released apps that are tried with this server lie where the person keeps them. */
const released =
  process.env.MYPI_CLIENT_ARCHIVES ?? join(homedir(), 'mypi-cloud', 'downloads', 'files');
export default defineConfig({
  test: {
    projects: [
      {
        // tests/e2e drive a real client, so they also see the client's shared package.
        resolve: {
          alias: {
            ...own,
            // Without one (MyPi Team's own check), the computer's page gets the shim, as in the dashboard's build.
            '@mypi/shared': haveClient
              ? join(client, 'packages', 'shared', 'src', 'index.ts')
              : here('./apps/dashboard/src/computer/shared-types.ts'),
          },
        },
        test: {
          ...shared,
          name: 'platform',
          // Without a client checkout only tests/e2e (which drive a real client) are left out.
          include: haveClient
            ? ['tests/**/*.test.ts']
            : ['tests/platform/**/*.test.ts', 'tests/dashboard/**/*.test.ts'],
          exclude: QUIET,
          // No test reaches the real cloud: the client knows none unless a test names a server.
          env: {
            HOME,
            PI_OFFLINE: '1',
            MYPI_CLOUD_URL: '',
            MYPI_CLIENT_DIR: client,
            MYPI_CLIENT_ARCHIVES: released,
          },
        },
      },
      {
        resolve: { alias: own },
        test: {
          ...shared,
          name: 'quiet',
          include: QUIET,
          maxWorkers: 1,
          sequence: { groupOrder: 1 },
          env: { HOME, PI_OFFLINE: '1', MYPI_CLOUD_URL: '' },
        },
      },
      ...(haveClient
        ? [
            {
              root: client,
              resolve: {
                alias: {
                  ...own,
                  // `research` (0.30): the team tests check what a run's prompt gets from the record.
                  // `mcp` (0.33): the repeat's test checks that no agent tool reaches its routes.
                  ...Object.fromEntries(
                    ['shared', 'memory', 'research', 'team', 'mcp'].map((name) => [
                      `@mypi/${name}`,
                      join(client, 'packages', name, 'src', 'index.ts'),
                    ]),
                  ),
                },
              },
              test: {
                ...shared,
                // The client's own sync tests, with this platform as their server.
                name: 'client-contract',
                include: ['tests/team/*.test.ts', 'tests/protocol/*.test.ts'],
                // These two drive the client's stand-in server on purpose; they have nothing to check here.
                exclude: ['tests/team/outgoing.test.ts', 'tests/team/quiet-stream.test.ts'],
                env: {
                  HOME,
                  PI_OFFLINE: '1',
                  MYPI_CLOUD_URL: '',
                  // The client's tests keep their folders in the system's temporary folder.
                  MYPI_SYNC_TEMP: '1',
                  MYPI_TEST_BACKEND: here('./tests/helpers/backend.ts'),
                },
              },
            },
          ]
        : []),
    ],
  },
});
