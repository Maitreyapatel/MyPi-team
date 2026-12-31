// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AGENT_LABEL, agentOf } from '../../apps/dashboard/src/computer/shared-types.js';
import { CLIENT } from '../helpers/cli.js';

// The Agents page of a computer (0.38) names the program each of an expert's notes came from. It
// imports `agentOf` and `AGENT_LABEL` from @mypi/shared, whose runtime is not vendored: the shim keeps a copy.
const REFS = [
  'session:claude:3f2a',
  'session:codex:019a',
  'session:pi-7',
  'tool:claude-code',
  'tool:codex',
  'tool:pi',
  'claude:3f2a',
  'research:run-1',
  'import',
  '',
  null,
  undefined,
];

describe("the Agents page's names of programs", () => {
  it('says which program a note came from', () => {
    expect(REFS.map((ref) => agentOf(ref))).toEqual([
      'claude-code',
      'codex',
      'pi',
      'claude-code',
      'codex',
      null,
      'claude-code',
      null,
      null,
      null,
      null,
      null,
    ]);
    expect(AGENT_LABEL).toEqual({ pi: 'Pi', 'claude-code': 'Claude Code', codex: 'Codex' });
  });

  const built = resolve(CLIENT, 'packages/shared/dist/agents.js');
  it.skipIf(!existsSync(built))("says it as the client's own", async () => {
    const client = (await import(pathToFileURL(built).href)) as {
      agentOf: typeof agentOf;
      AGENT_LABEL: typeof AGENT_LABEL;
    };
    for (const ref of REFS) expect(agentOf(ref)).toBe(client.agentOf(ref));
    expect(AGENT_LABEL).toEqual(client.AGENT_LABEL);
  });
});
