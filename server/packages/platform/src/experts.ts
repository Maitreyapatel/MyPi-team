// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Your experts on all your computers (0.39, STEP2B, feature `experts`): records of kind `expert` in a person's own `me:`
// project, never in a team's. `mergeOp` decides what a push does to one. This file says from when they are kept, gives a
// computer all of its person's at once, and lets the dashboard list them and change what their person chooses.
//
// On MyPi Cloud none is kept before the day the privacy page named (`EXPERTS_KEPT` in legal.ts). A team's own server
// counts from its start, but it has no `me:` project for anybody, so it keeps none, and does not list the feature.
//
// Every value of legal.ts is read inside a function: legal.ts imports room.ts, which imports this file.
import {
  EXPERT_RECORD_STATES,
  patchProblem,
  type ExpertRecord,
  type PushOp,
  type TeamRecord,
} from '@mypi/protocol';
import { webPush } from './app-data.js';
import { fail, type Call, type Ctx, type Route } from './ctx.js';
import { now, type Db, type Row } from './db.js';
import { EXPERTS_KEPT } from './legal.js';
import { ownProject } from './memory.js';
import { toRecord } from './records.js';

/** From when on this server keeps people's experts. */
export const expertsFrom = (mode: Ctx['mode']): number =>
  mode === 'cloud' ? Date.parse(`${EXPERTS_KEPT.from} UTC`) : 0;
export const expertsOpen = (ctx: Pick<Ctx, 'expertsFrom'>): boolean => now() >= ctx.expertsFrom;
/**
 * Why an op is refused before anything else, or null: an expert, before the day. Such an answer is not kept, so the same op
 * may come again once the day is there.
 */
export const notYet =
  (ctx: Pick<Ctx, 'expertsFrom'>) =>
  (op: PushOp): string | null =>
    op?.kind === 'expert' && !expertsOpen(ctx)
      ? `This server keeps experts from ${EXPERTS_KEPT.from}.`
      : null;

/**
 * What `@name` is matched against: `slugOf` of the app (`packages/shared/src/expert-text.ts`), word for word. The platform
 * builds from its own folder, so it has a copy; tests/platform/experts.test.ts holds it to the app's examples.
 */
export const slugOf = (name: string): string =>
  [
    ...name
      .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
      .toLowerCase()
      .normalize('NFKD')
      .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
      .normalize('NFC')
      .replace(/[^\p{L}\p{N}\p{M}]+/gu, '-')
      .replace(/^-+|-+$/g, ''),
  ]
    .slice(0, 60)
    .join('')
    .replace(/-+$/, '');
/** The `@name` of a name, or `expert` for one of no letter or digit; none without a name. */
const slugFor = (name: string | null) => (name === null ? null : slugOf(name) || 'expert');
/** The `@name` an expert is shown with, also before its person named it. */
const shownSlug = (data: Partial<ExpertRecord>) =>
  data.slug ?? slugOf(data.name ?? data.topicName ?? '');
/** One line of words, at most `most` long, without half of a character at its end. */
const words = (text: string, most: number) =>
  text
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, most)
    .replace(/[\uD800-\uDBFF]$/, '')
    .trim();

/** One expert as the dashboard lists it (`GET /app/api/agents`). */
export interface AgentRow {
  uid: string;
  updated: number;
  /** The name of the computer that made it, as it signed in. Null: not known here. */
  computer: string | null;
  data: ExpertRecord;
}
export interface AgentsAnswer {
  /** Whether this server keeps experts yet. */
  open: boolean;
  /** While not: from when on, as a time. */
  from: number | null;
  experts: AgentRow[];
}
const rowOf = (row: Row): AgentRow => ({
  uid: String(row.uid),
  updated: Number(row.updated),
  computer: row.device && row.device !== 'web' ? String(row.device) : null,
  data: JSON.parse(String(row.data)) as ExpertRecord,
});
/** This person's live experts, newest first; of one project, when `scope` names its key. */
const liveExperts = (db: Db, own: string, scope?: string) =>
  (scope === undefined
    ? db
        .prepare(
          "SELECT * FROM records WHERE project = ? AND kind = 'expert' AND deleted = 0 ORDER BY updated DESC, uid",
        )
        .all(own)
    : db
        .prepare(
          `SELECT * FROM records WHERE project = ? AND kind = 'expert' AND deleted = 0
             AND json_extract(data, '$.scope') = ? ORDER BY updated DESC, uid`,
        )
        .all(own, scope)) as Row[];
const liveExpert = (db: Db, own: string, uid: string) =>
  db
    .prepare(
      "SELECT * FROM records WHERE project = ? AND kind = 'expert' AND uid = ? AND deleted = 0",
    )
    .get(own, uid) as Row | undefined;
const me = (call: Call) => String(call.user.id);

/** The `@name` from its topic's name, unless that name may not be read on its computers: then it waits for a name. */
const topicSlug = (old: ExpertRecord) => (old.named === false ? null : slugFor(old.topicName));
/**
 * The part of an expert that its person chooses, after a change from the dashboard: `{ state?, name?, own? }`. The part
 * travels whole, with a time later than the one it had (expert.ts in the protocol).
 */
function chosen(db: Db, own: string, uid: string, old: ExpertRecord, body: Row) {
  if (!['state', 'name', 'own'].some((key) => key in body))
    fail(400, 'Send a state, a name or your own words.');
  const next = {
    state: old.state,
    decided: old.decided,
    name: old.name,
    slug: old.slug,
    own: old.own,
  };
  if ('state' in body) {
    if (!(EXPERT_RECORD_STATES as readonly unknown[]).includes(body.state))
      fail(400, 'Say used, proposed or aside.');
    // Without its topic it cannot be taken into use, nor wait as a proposal (the app's `changeExpert`).
    if (old.lost === true && body.state !== 'aside' && body.state !== old.state)
      fail(409, 'Its topic is gone from Knowledge: it can only be set aside.');
    if (body.state !== old.state) {
      next.state = body.state as ExpertRecord['state'];
      next.decided = next.state === 'proposed' ? null : now();
    }
  }
  if (body.name === null) {
    // Its topic's name again. In use, it is called by that.
    next.name = null;
    next.slug = next.state === 'used' ? topicSlug(old) : null;
  } else if ('name' in body) {
    const name = typeof body.name === 'string' ? words(body.name, 80) : '';
    if (!name) fail(400, 'Give the expert a name.');
    const slug = slugFor(name)!;
    const clash = liveExperts(db, own, old.scope).find(
      (row) => row.uid !== uid && shownSlug(JSON.parse(String(row.data)) as ExpertRecord) === slug,
    );
    if (clash) fail(409, `Another expert of this project is called @${slug}.`);
    next.name = name;
    next.slug = slug;
  }
  // Taken into use, it needs an `@name`.
  if (next.state === 'used' && old.state !== 'used' && next.slug === null)
    next.slug = next.name === null ? topicSlug(old) : slugFor(next.name);
  if ('own' in body) {
    if (body.own !== null && typeof body.own !== 'string')
      fail(400, 'Send your own words, or null for none.');
    next.own = typeof body.own === 'string' ? words(body.own, 600) || null : null;
  }
  const patch = { ...next, chosenAt: Math.max(now(), Number(old.chosenAt ?? 0) + 1) };
  const problem = patchProblem('expert', patch);
  if (problem) fail(400, problem);
  return patch;
}

/** For a computer: all of its person's experts at once, those deleted too, so one that upgrades later has every one. */
export const EXPERT_ROUTES: Route[] = [
  {
    method: 'GET',
    path: 'experts',
    auth: 'device',
    scope: 'self',
    run(ctx, { user }): { records: TeamRecord[] } {
      const own = expertsOpen(ctx) ? ownProject(ctx.db, String(user.id)) : null;
      if (!own) return { records: [] };
      const rows = ctx.db
        .prepare("SELECT * FROM records WHERE project = ? AND kind = 'expert' ORDER BY seq")
        .all(own) as Row[];
      return { records: rows.map(toRecord) };
    },
  },
];
/** For the dashboard: its person's own experts, and what they choose about each. */
export const APP_EXPERT_ROUTES: Route[] = [
  {
    // `?project=KEY`: only the experts of that project.
    method: 'GET',
    path: 'agents',
    auth: 'web',
    scope: 'self',
    run(ctx, call): AgentsAnswer {
      const open = expertsOpen(ctx);
      const own = open ? ownProject(ctx.db, me(call)) : null;
      const scope = call.query.get('project') || undefined;
      return {
        open,
        from: open ? null : ctx.expertsFrom,
        experts: own ? liveExperts(ctx.db, own, scope).map(rowOf) : [],
      };
    },
  },
  {
    // Yes, not now, a name of one's own or the topic's again, one's own words: `{ state?, name?, own? }`.
    method: 'POST',
    path: 'agents/:uid',
    auth: 'web',
    scope: 'self',
    run(ctx, call): { expert: AgentRow } {
      if (!expertsOpen(ctx))
        fail(
          409,
          `Your experts are kept here from ${EXPERTS_KEPT.from}. Until then, change them on the computer that has them.`,
        );
      const uid = call.params.uid!;
      const own = ownProject(ctx.db, me(call));
      const row = own ? liveExpert(ctx.db, own, uid) : undefined;
      if (!own || !row) return fail(404, 'No such expert.');
      const patch = chosen(
        ctx.db,
        own,
        uid,
        JSON.parse(String(row.data)) as ExpertRecord,
        call.body,
      );
      webPush(ctx, me(call), [{ kind: 'expert', uid, project: own, patch }]);
      return { expert: rowOf(liveExpert(ctx.db, own, uid)!) };
    },
  },
];
