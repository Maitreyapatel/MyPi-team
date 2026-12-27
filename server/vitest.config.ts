import { defineConfig } from 'vitest/config';
import { existsSync } from 'node:fs';
import { availableParallelism } from 'node:os';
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
const shared = { testTimeout: 20000, maxWorkers: Math.min(8, availableParallelism()) };
export default defineConfig({
  test: {
    projects: [
      {
        // tests/e2e drive a real client, so they also see the client's shared package.
        resolve: {
          alias: {
            ...own,
            ...(haveClient
              ? { '@mypi/shared': join(client, 'packages', 'shared', 'src', 'index.ts') }
              : {}),
          },
        },
        test: {
          ...shared,
          name: 'platform',
          // Without a client checkout only tests/e2e (which drive a real client) are left out.
          include: haveClient
            ? ['tests/**/*.test.ts']
            : ['tests/platform/**/*.test.ts', 'tests/dashboard/**/*.test.ts'],
          // No test reaches the real cloud: the client knows none unless a test names a server.
          env: { PI_OFFLINE: '1', MYPI_CLOUD_URL: '', MYPI_CLIENT_DIR: client },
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
