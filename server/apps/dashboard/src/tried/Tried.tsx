// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// What was tried (0.30): a project's measured attempts on its Knowledge tab. The list is the
// client's own (`TriedList`, props only); the server's rows become its rows in `rows.ts`.
import { TriedList } from '../../../../vendor/mypi-client/apps/web/src/project/Tried.js';
import { api, part } from '../api.js';
import { useLoad } from '../hooks.js';
import { KnowledgeFilters } from '../Notes.js';
import { to } from '../routes.js';
import type { ProjectDetail, ProjectTriedView } from '../types.js';
import { Waiting } from '../ui.js';
import { groupTried, projectTried } from './rows.js';

/** A project's Knowledge with What was tried: dead ends first, then kept changes. */
export function ProjectTried({ detail }: { detail: ProjectDetail }) {
  const project = detail.project.id;
  const list = useLoad(
    () => api.get<{ tried: ProjectTriedView[] }>(`projects/${part(project)}/tried`),
    `tried:${project}`,
  );
  const findings = list.data ? groupTried(projectTried(project, list.data.tried)) : [];
  return (
    <section className="project-tried" aria-label="What was tried">
      <div className="notes-bar">
        <KnowledgeFilters detail={detail} current="tried" />
      </div>
      <p className="muted small">
        Every attempt a run measured here in the last 90 days, grouped by its cause. A new run reads
        the dead ends first, then the kept changes.
      </p>
      {!list.data ? (
        <Waiting error={list.error} retry={() => void list.reload()} />
      ) : findings.length ? (
        <TriedList findings={findings} runHref={(row) => to.run(project, row.task)} />
      ) : (
        <p className="empty">
          Nothing was tried here yet. Runs fill this list as they measure attempts, on computers
          with MyPi 0.30 or newer.
        </p>
      )}
    </section>
  );
}
