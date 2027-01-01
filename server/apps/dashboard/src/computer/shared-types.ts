// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// What the client's page imports from @mypi/shared: types, and the two pure functions it calls:
// its What was tried list's (0.30), and a team rule's line of numbers (0.34). The rest of its
// runtime stays in the client.
import type { RuleUse } from '../../../../vendor/mypi-client/packages/shared/src/types.js';

export type * from '../../../../vendor/mypi-client/packages/shared/src/types.js';
export type * from '../../../../vendor/mypi-client/packages/shared/src/research-types.js';
export { triedComparedWith } from '../../../../vendor/mypi-client/packages/shared/src/research-types.js';
export type * from '../../../../vendor/mypi-protocol/src/sessions.js';
// The evidence card's types, which the client's @mypi/shared passes on from its protocol (0.33).
export type {
  CardNow,
  CardStatus,
  CardWhy,
} from '../../../../vendor/mypi-protocol/src/evidence-card.js';
// 0.34: version 2 adds the team rules and who knows the area (feature `evidence-2`).
export type {
  Evidence,
  EvidenceKnows,
  EvidenceRule,
  EvidenceV1,
  EvidenceV2,
} from '../../../../vendor/mypi-protocol/src/evidence.js';
// 0.35: what a project's notes may be used for, and what an answer in a thread came from.
export type { AgentUse } from '../../../../vendor/mypi-protocol/src/agent.js';
export type { ThreadSource } from '../../../../vendor/mypi-protocol/src/threads.js';
/**
 * A team rule's three numbers on its row (0.34, STEP2 R9): "Reached 14 · Cited 3 · Said again 1"
 * from the team's sums, or "Reached 2 · Cited 1 on this computer". The client's own `ruleUseLine`
 * (packages/shared/src/format.ts), which is not vendored: keep the two the same, word for word.
 */
export function ruleUseLine(use: RuleUse | null | undefined): string | null {
  if (!use) return null;
  const counts = `Reached ${use.reached} · Cited ${use.cited}`;
  return use.here ? `${counts} on this computer` : `${counts} · Said again ${use.again ?? 0}`;
}

// 0.38: the Agents page (experts). The client keeps these in packages/shared/src/expert-text.ts and
// agents.ts, which import Node and are not vendored: keep them the same, word for word.
export type Agent = 'pi' | 'claude-code' | 'codex';
export const AGENT_LABEL: Record<Agent, string> = {
  pi: 'Pi',
  'claude-code': 'Claude Code',
  codex: 'Codex',
};
const PREFIXES = { 'claude-code': 'claude:', codex: 'codex:' } as const;
/** Which agent a session id, or a note source (`session:<id>`, `tool:<agent>`), came from. */
export function agentOf(ref: string | null | undefined): Agent | null {
  if (!ref) return null;
  const id = ref.replace(/^session:/, '');
  for (const agent of ['claude-code', 'codex'] as const)
    if (id.startsWith(PREFIXES[agent]) || ref === `tool:${agent}`) return agent;
  return ref.startsWith('session:') ? 'pi' : null;
}
// 0.40: the Import page, and whose a session is. The client's agents.ts again, word for word.
/** What an import reads besides the agents MyPi works with. */
export type ImportedAgent = 'opencode' | 'chatgpt' | 'claudeai';
/** Whose session it is: an agent MyPi works with, or what an import read. */
export type SourceAgent = Agent | ImportedAgent;
export const IMPORTED_LABEL: Record<ImportedAgent, string> = {
  opencode: 'OpenCode',
  chatgpt: 'ChatGPT',
  claudeai: 'Claude.ai',
};
export const sourceLabel = (source: string): string =>
  source in IMPORTED_LABEL
    ? IMPORTED_LABEL[source as ImportedAgent]
    : (AGENT_LABEL[source as Agent] ?? source);
/** Who a session or a note's source (`session:<id>`) came from, by its id's prefix. */
export function sourceOf(ref: string | null | undefined): SourceAgent | null {
  const id = (ref ?? '').replace(/^session:/, '');
  for (const imported of Object.keys(IMPORTED_LABEL) as ImportedAgent[])
    if (id.startsWith(`${imported}:`)) return imported;
  return agentOf(ref);
}
export type * from './imports.js';
export { forgetWords, keptWords } from './imports.js';
export type ExpertState = 'proposed' | 'used' | 'aside';
export interface Expert {
  id: number;
  scope: string;
  topic: number;
  name: string;
  slug: string;
  summary: string;
  from?: number[];
  state: ExpertState;
  reason: string | null;
  notes: number;
  sessions: number;
  first: number | null;
  last: number | null;
  fresh: number;
  changed: { name: boolean; summary: boolean };
  lost: boolean;
  unnamed?: true;
  created: number;
  decided: number | null;
  /**
   * From another of your computers (0.39, STEP2B). Its id here is below zero; its notes are found by their uids, and its
   * summary is what that computer wrote. Its person may still say yes, set it aside or rename it here.
   */
  received?: true;
  /** It rests on a note kept to this computer, so it stays here and goes to none of your other computers (0.39). */
  here?: true;
}
export interface ExpertNote {
  id: number;
  type: string;
  text: string;
  source: string;
  created: number;
  updated: number;
  pinned: boolean;
  author: string | null;
}
export type ExpertView = Expert & {
  projectName: string;
  sessionsUsed: number;
  shown?: boolean;
  topicSummary?: string;
  /** Its record in your own project on the server, once it went or came (0.39): MyPi Cloud lists it once. */
  uid?: string;
};
export interface ExpertsView {
  experts: ExpertView[];
  waiting: number;
  project: string | null;
}
