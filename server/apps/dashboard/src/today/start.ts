// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Get started on the dashboard: the client's three steps (0.32), in its words, and on MyPi Cloud one for
// the team and one for being asked by it (0.35.1), ticked where the server or any computer saw a step done. Pure; tests/dashboard/format.test.ts covers it.
// - The install step has this server's lines: its installer, when it names one, and signing in.
// - "Pick a repository and a goal" opens a computer's first-run page (`#/start`) when one is online
//   and lets this browser start a run there: "Find a goal on <computer>". When none does, but one
//   online would once this browser is paired with it, the step says so and links to pairing. With
//   none online, the step says `mypi try`, as the client does.
// - Only a computer ticks "An agent to do the work": the server cannot see one (progress.ts).
import type { GetStarted } from '../../../../vendor/mypi-client/packages/shared/src/types.js';
import {
  askedStep,
  quickstart,
} from '../../../../vendor/mypi-client/packages/shared/src/quickstart.js';
import type { LinkView } from '../../../../vendor/mypi-protocol/src/remote.js';
import { setupCommands } from '../format.js';
import { computerPage, pairPage, to } from '../routes.js';
import { computerName } from '../shell.js';
import type { Me, Setup } from '../types.js';
import type { ComputerToday } from './merge.js';

/** The routes the client's first-run page needs: measure goals, then start a run. */
const START_ROUTES = ['research/goals', 'research/launch'];
/**
 * Where Get started's goal step leads: a computer (its link and name) whose first-run page this
 * browser can open, or, with `pair`, one it could open once this browser is paired with it.
 */
export interface GoalPlace {
  link: string;
  name: string;
  pair?: true;
}

/**
 * The computer whose first-run page Get started opens: your default when it can (0.39), else the first online computer,
 * in Today's order, that lets this browser measure goals and start a run (the routes the client's `#/start` needs).
 */
export function startsOn(
  computers: Pick<ComputerToday, 'link' | 'name' | 'can'>[],
  defaultLink: string | null = null,
): GoalPlace | null {
  const can = (c: Pick<ComputerToday, 'can'>) => START_ROUTES.every((route) => c.can(route));
  const found =
    computers.find((c) => c.link === defaultLink && can(c)) ?? computers.find((c) => can(c));
  return found ? { link: found.link, name: found.name } : null;
}
/**
 * With no computer to start on here: the first online computer this browser is not paired with
 * (`paired[i]` for `views[i]`) that offers those routes, so pairing lets this browser pick a goal.
 */
export function pairsFor(
  views: Pick<LinkView, 'id' | 'computer' | 'memory' | 'online' | 'mode' | 'ops'>[],
  paired: boolean[],
): GoalPlace | null {
  const found = views.find(
    (view, i) =>
      view.online &&
      !paired[i] &&
      view.mode !== 'off' &&
      START_ROUTES.every((route) => view.ops.includes(route)),
  );
  return found ? { link: found.id, name: computerName(found), pair: true } : null;
}

/**
 * Where a team is made (0.35.1). Only MyPi Cloud has it: another server is a team's own. It is there beside
 * the other steps and never keeps the card by itself: who works alone has nobody to invite.
 */
const TEAM: Omit<GetStarted['steps'][number], 'done'> = {
  id: 'cloud',
  label: 'Your team',
  how: 'Make a team and send each person a link. Then share the projects you work on together.',
  commands: [{ command: 'mypi team share', where: 'in a repository' }],
  href: to.teams(),
  hrefLabel: 'Make a team',
  doc: 'team',
};
/** On a team's own server the team is there: who may invite sends the links (0.35.5). */
const OWN_TEAM: typeof TEAM = {
  ...TEAM,
  how: 'Send each person a link. Then share the projects you work on together.',
  href: to.team('org', 'invites'),
  hrefLabel: 'Invite people',
};
/** Get started for this server, with `goal` (from startsOn or pairsFor) for the goal step. */
export function cloudStart(
  server: Me['server'],
  progress: Setup,
  goal: GoalPlace | null = null,
  /** They are in a team, beside their private workspace. */
  inTeam = false,
  /** They may invite people to it. */
  invites = false,
): GetStarted {
  const { install, signIn } = setupCommands(server);
  const steps: GetStarted['steps'] = quickstart(
    'mypi',
    server.install ?? `${server.url}/install.sh`,
  ).map((step) => ({
    ...step,
    // This server's own lines: its installer (when it names one) and signing in to it.
    ...(step.id === 'install' && {
      how: 'Install MyPi, then sign this computer in. Your browser opens to confirm it is you.',
      commands: [...(install ? [{ command: install }] : []), { command: signIn }],
    }),
    ...(step.id === 'research' &&
      goal &&
      (goal.pair
        ? {
            how: `${step.how} Pair this browser with ${goal.name} to pick a goal from here.`,
            href: pairPage(goal.link),
            hrefLabel: 'Pair',
          }
        : {
            href: computerPage(goal.link, '#/start'),
            hrefLabel: `Find a goal on ${goal.name}`,
          })),
    done: progress.done.includes(step.id),
  }));
  const team = server.mode === 'cloud' ? TEAM : invites ? OWN_TEAM : null;
  if (steps.some((step) => !step.done))
    steps.splice(
      2,
      0,
      ...(team ? [{ ...team, done: progress.done.includes('cloud') }] : []),
      ...(inTeam ? [{ ...askedStep('mypi'), done: !!progress.answers }] : []),
    );
  return { dismissed: progress.hidden, steps };
}
