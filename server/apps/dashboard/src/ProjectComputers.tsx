// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// A project's Settings (0.29): the computers of yours that sync it, each with a link to the project's
// page there (decision T1: each app keeps its own id; a computer gives the project an id of its
// own). Asked through the hub, as Work asks for sessions; nothing is stored on the server.
import { useEffect, useState } from 'react';
import type { LinkView } from '../../../vendor/mypi-protocol/src/remote.js';
import { api, messageOf } from './api.js';
import { computerPage } from './routes.js';
import { hostFor, paired, within } from './sessions/fleet.js';
import { computerName } from './shell.js';
import type { ProjectDetail } from './types.js';
import { Section, Waiting } from './ui.js';
import { useLocalScope } from './work/Work.js';

type Seen =
  /** `scope`: the computer's own id for the project, when it says it (0.29). */
  | { view: LinkView; state: 'has'; scope?: string }
  | { view: LinkView; state: 'not' | 'off' | 'offline' | 'unpaired' | 'old' }
  | { view: LinkView; state: 'error'; message: string };
/** Each computer of yours, and whether it syncs the project (its `cloud/status`). */
function useComputersWith(project: string) {
  const [seen, setSeen] = useState<Seen[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let stopped = false;
    const ask = async (view: LinkView): Promise<Seen> => {
      if (view.mode === 'off') return { view, state: 'off' };
      if (!(await paired(view))) return { view, state: 'unpaired' };
      if (!view.online) return { view, state: 'offline' };
      if (!view.ops.includes('cloud/status')) return { view, state: 'old' };
      try {
        const status = (await within(hostFor(view).call('cloud/status', {}))) as {
          projects?: { id: string; scope?: string }[];
        };
        const found = status.projects?.find((p) => p.id === project);
        if (!found) return { view, state: 'not' };
        return { view, state: 'has', ...(found.scope && { scope: found.scope }) };
      } catch (e) {
        return { view, state: 'error', message: messageOf(e) };
      }
    };
    api.get<{ links: LinkView[] }>('links').then(
      async ({ links }) => {
        const answers = await Promise.all(links.map(ask));
        if (!stopped) setSeen(answers);
      },
      (e: unknown) => !stopped && setError(messageOf(e)),
    );
    return () => {
      stopped = true;
    };
  }, [project]);
  return { seen, error };
}
/** `scope`: the project's id worked out from its key, for a computer before 0.29 (it does not say). */
function State({ seen, scope }: { seen: Seen; scope: string | null }) {
  const { view } = seen;
  switch (seen.state) {
    case 'has': {
      const id = seen.scope ?? scope;
      return id ? (
        <a className="button small" href={computerPage(view.id, `#/p/${encodeURIComponent(id)}`)}>
          Open it there
        </a>
      ) : null;
    }
    case 'not':
      return <span className="small muted">does not sync it</span>;
    case 'off':
      return <span className="small muted">remote use is off</span>;
    case 'offline':
      return <span className="small muted">offline</span>;
    case 'unpaired':
      return (
        <a className="small" href={`/app/pair?for=${encodeURIComponent(view.id)}`}>
          Pair this browser to check
        </a>
      );
    case 'old':
      return (
        <span className="small muted">
          update MyPi there to check: <code>mypi upgrade</code>
        </span>
      );
    case 'error':
      return <span className="small muted">{seen.message}</span>;
  }
}
export function ProjectComputers({ detail }: { detail: ProjectDetail }) {
  const { project } = detail;
  const { seen, error } = useComputersWith(project.id);
  const scope = useLocalScope(project.remote);
  return (
    <Section title="On your computers">
      {!seen ? (
        <Waiting error={error} />
      ) : seen.length ? (
        <>
          <p className="muted small">
            Each computer that syncs this project has a page for it, with its sessions and runs.
          </p>
          <ul className="rows">
            {seen.map((s) => (
              <li key={s.view.id} className="row">
                <span className="row-main">
                  <strong>{computerName(s.view)}</strong>
                </span>
                <span className="row-side">
                  <State seen={s} scope={scope} />
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="muted">
          None of your computers can be used from here yet. At a computer:{' '}
          <code>mypi remote on</code>
        </p>
      )}
    </Section>
  );
}
