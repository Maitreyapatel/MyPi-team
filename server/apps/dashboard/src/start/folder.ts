// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// A project's folder on a computer of yours (0.39), where a session from MyPi Cloud starts. The computer names a folder's
// project by its team address once linked, else by its own id (`git:…`, `root:…`): both sides are compared by that id.
import { folderOf } from '../agents/model.js';
import { within, type hostFor } from '../sessions/fleet.js';
import { localScope } from '../work/rows.js';
import { atLeast } from './model.js';

export async function folderOn(
  host: ReturnType<typeof hostFor>,
  project: { projectKey: string | null; localScope: string | null },
  computer: { name: string; version: string },
): Promise<string | null> {
  const { projects } = (await within(host.call('sessions/projects', {}))) as {
    projects: { root: string; key?: string }[];
  };
  const local = new Map(
    await Promise.all(
      projects.flatMap((p) =>
        p.key ? [localScope(p.key).then((id) => [p.key!, id] as const)] : [],
      ),
    ),
  );
  const ids = [
    project.projectKey,
    project.localScope,
    project.projectKey ? await localScope(project.projectKey) : null,
  ];
  const found = folderOf(ids, projects, local);
  // A MyPi before 0.39 names no folder's project: it cannot be found from here.
  if (!found && !atLeast(computer.version, '0.39.0') && projects.every((p) => !p.key))
    throw new Error(`${computer.name} runs an older MyPi. To start there from here: mypi upgrade`);
  return found;
}
