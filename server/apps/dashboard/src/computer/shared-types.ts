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
