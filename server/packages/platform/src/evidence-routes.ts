// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// The evidence card's routes (0.33, `evidence-post`): a member's computer sends a record, asks
// what became of its card, or sends a repeat it measured. The work is in github-cards.ts.
import { evidenceV1, type EvidenceStateAnswer, type EvidenceV1 } from '@mypi/protocol';
import { fail, type Route } from './ctx.js';
import {
  cardOfBranch,
  cardOfNumber,
  cardOfPull,
  cardState,
  forgetOldWaiting,
  memberProject,
  postEvidence,
  repeatEvidence,
} from './github-cards.js';
import { installationFor } from './github-installations.js';
import { evidenceJudge } from './given-out.js';
import { costOf, needRoom } from './room.js';

/**
 * The answer to `GET projects/:id/evidence?pr=N`: the state, and for the repeat (C7) the record
 * the server keeps and whether the asking computer sent it. `?branch=` answers have neither.
 */
export interface EvidencePullAnswer extends EvidenceStateAnswer {
  /**
   * The card's record as the server keeps it, as version 1 (0.34): a repeat reads only version 1's
   * fields, and a 0.33 computer takes no other. Null when the pull request has no card.
   */
  evidence: EvidenceV1 | null;
  /** This computer sent the card's evidence: a repeat must come from another. */
  mine: boolean;
}
/** About 96 KB: a record is at most 24 000 characters, and `now` lists at most 200 files. */
const MOST_BODY = 96 * 1024;
const PR = /^[1-9]\d{0,9}$/;

export const EVIDENCE_ROUTES: Route[] = [
  {
    method: 'POST',
    path: 'projects/:id/evidence',
    auth: 'device',
    scope: 'project',
    maxBody: MOST_BODY,
    run(ctx, { user, token, params, body }) {
      needRoom(ctx, user, costOf(body.evidence, body.now));
      return postEvidence(ctx, String(user.id), String(token.id), params.id!, body);
    },
  },
  {
    method: 'POST',
    path: 'projects/:id/evidence/repeat',
    auth: 'device',
    scope: 'project',
    maxBody: 16 * 1024,
    run: (ctx, { user, token, params, body }) =>
      repeatEvidence(ctx, String(user.id), String(token.id), params.id!, body),
  },
  {
    method: 'GET',
    path: 'projects/:id/evidence',
    auth: 'device',
    scope: 'project',
    run(ctx, { user, token, params, query }): EvidenceStateAnswer | EvidencePullAnswer {
      const me = String(user.id);
      const project = params.id!;
      memberProject(ctx, project, me);
      forgetOldWaiting(ctx.db);
      const branch = query.get('branch');
      const pr = query.get('pr');
      if ((branch === null) === (pr === null))
        return fail(400, 'Ask for one branch or one pull request.');
      if (branch !== null) {
        if (!branch || branch.length > 255) return fail(400, 'Name a branch.');
        // This person's own card for the branch: the computer acts only on its own.
        return cardState(ctx, cardOfBranch(ctx.db, project, me, branch));
      }
      if (!PR.test(pr!) || Number(pr) > 2_000_000_000)
        return fail(400, 'Give the pull request as a whole number.');
      // The card on that pull request, whoever sent it: under the repository number the
      // project is served under now, or its newest when it is not served.
      const served = installationFor(ctx, project);
      const card =
        served.reason === null
          ? cardOfPull(ctx.db, project, served.repoId, Number(pr))
          : cardOfNumber(ctx.db, project, Number(pr));
      return {
        ...cardState(ctx, card),
        // Without version 2's lists: a 0.33 computer refuses a record it does not know, and
        // would find no card to repeat. The stored record keeps them. Only notes the team has are
        // named (0.34.2): a card from before that may hold others.
        evidence: card?.evidence ? evidenceV1(evidenceJudge(ctx.db)(project, card.evidence)) : null,
        mine: !!card && card.device === String(token.id),
      };
    },
  },
];
