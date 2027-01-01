// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Work → Start a session (0.39, STEP2B): a project, the first words, and your default computer, or another that is on. The
// session opens on that computer's page; its folder is found there by the project's key.
import { useState } from 'react';
import { toast } from '../../../../vendor/mypi-client/apps/web/src/ui/Toast.js';
import { api } from '../api.js';
import { useLoad } from '../hooks.js';
import { computerPage } from '../routes.js';
import { hostFor, within } from '../sessions/fleet.js';
import { folderOn } from '../start/folder.js';
import { StartMenu } from '../start/Start.js';
import type { Place } from '../start/model.js';
import { useTodayState } from '../today/load.js';

type Project = { id: string; name: string; remote: string };
/** The form, below Work's heading; `onClose` folds it again. */
export function StartSession({ onClose }: { onClose: () => void }) {
  const [project, setProject] = useState('');
  const [words, setWords] = useState('');
  const { views } = useTodayState();
  const projects = useLoad(
    () => api.get<{ projects: Project[] }>('projects').then((r) => r.projects),
    'start-projects',
  );
  const chosen = projects.data?.find((p) => p.id === project);
  const onStart = async (place: Place) => {
    const view = views.find((v) => v.id === place.link);
    if (!view || !chosen) throw new Error('Pick a project first.');
    const host = hostFor(view);
    const cwd = await folderOn(
      host,
      { projectKey: chosen.remote, localScope: null },
      { name: place.name, version: view.version },
    );
    if (!cwd) throw new Error(`${place.name} has no folder of ${chosen.name}.`);
    const started = (await within(
      host.call('sessions/new', { cwd, ...(words.trim() ? { text: words.trim() } : {}) }),
      60_000,
    )) as { session: string };
    toast(`A session started on ${place.name}.`);
    location.assign(computerPage(place.link, `#/sessions/${encodeURIComponent(started.session)}`));
  };
  return (
    <form className="work-start-session card" onSubmit={(e) => e.preventDefault()}>
      <label>
        <span>Project</span>
        <select value={project} onChange={(e) => setProject(e.target.value)}>
          <option value="">Pick one</option>
          {(projects.data ?? []).map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span>First words</span>
        <input
          value={words}
          placeholder="What should the agent do? Name an expert with @name."
          onChange={(e) => setWords(e.target.value)}
        />
      </label>
      <div className="agent-acts">
        <StartMenu
          route="sessions/new"
          what="Start"
          disabled={!chosen}
          onStart={onStart}
          fallback={
            <span className="small muted">
              Starting needs a computer of yours that is on, and paired with this browser.
            </span>
          }
        />
        <button type="button" className="link" onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}
