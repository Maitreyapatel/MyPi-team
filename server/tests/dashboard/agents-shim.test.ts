// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  AGENT_LABEL,
  agentOf,
  forgetWords,
  IMPORTED_LABEL,
  keptWords,
  sourceLabel,
  sourceOf,
} from '../../apps/dashboard/src/computer/shared-types.js';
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

// The Import page (0.40) and the names of imported sessions: the client's imports.ts and three more of its agents.ts.
const SOURCES = [
  ...REFS,
  'session:opencode:ses_1',
  'chatgpt:conv-1',
  'session:claudeai:c1',
  'opencodex:1',
];
describe("the Import page's words", () => {
  it('names what an import read', () => {
    expect(SOURCES.slice(-4).map((ref) => sourceOf(ref))).toEqual([
      'opencode',
      'chatgpt',
      'claudeai',
      null,
    ]);
    expect(['opencode', 'chatgpt', 'claudeai', 'codex', 'pi', 'other'].map(sourceLabel)).toEqual([
      'OpenCode',
      'ChatGPT',
      'Claude.ai',
      'Codex',
      'Pi',
      'other',
    ]);
  });

  const source = resolve(CLIENT, 'packages/shared/src/imports.ts');
  it.skipIf(!existsSync(source))("is the client's imports.ts, word for word", () => {
    const ours = readFileSync(
      fileURLToPath(new URL('../../apps/dashboard/src/computer/imports.ts', import.meta.url)),
      'utf8',
    )
      .split('\n')
      .filter((line) => !line.startsWith('// '))
      .join('\n')
      .replace("from './shared-types.js'", "from './agents.js'");
    const theirs = readFileSync(source, 'utf8')
      .split('\n')
      .filter((line) => !line.startsWith('// '))
      .join('\n');
    expect(ours).toBe(theirs);
  });

  const built = resolve(CLIENT, 'packages/shared/dist/agents.js');
  const words = resolve(CLIENT, 'packages/shared/dist/imports.js');
  it.skipIf(!existsSync(built) || !existsSync(words))("says it as the client's own", async () => {
    const client = (await import(pathToFileURL(built).href)) as {
      sourceOf: typeof sourceOf;
      sourceLabel: typeof sourceLabel;
      IMPORTED_LABEL: typeof IMPORTED_LABEL;
    };
    const clientWords = (await import(pathToFileURL(words).href)) as {
      keptWords: typeof keptWords;
      forgetWords: typeof forgetWords;
    };
    for (const ref of SOURCES) expect(sourceOf(ref)).toBe(client.sourceOf(ref));
    for (const s of ['opencode', 'chatgpt', 'claudeai', 'codex', 'pi', 'x'])
      expect(sourceLabel(s)).toBe(client.sourceLabel(s));
    expect(IMPORTED_LABEL).toEqual(client.IMPORTED_LABEL);
    const kept = { notes: 2, sessions: 1, batch: 'b', had: 1 };
    expect(keptWords(kept)).toBe(clientWords.keptWords(kept));
    const forgot = { notes: 1, notesStayed: 1, sessions: 2, stayed: 1, batch: 'b' };
    expect(forgetWords(forgot)).toBe(clientWords.forgetWords(forgot));
  });
});
