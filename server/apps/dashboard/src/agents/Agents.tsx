// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Agents in the middle of MyPi Cloud (0.39, STEP2B): Your MyPi on top, then your experts of all your computers. Those the
// server keeps work with every computer off; those only on a computer come while it is on. Start opens a session with an
// expert on your default computer (start/Start.tsx).
import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { restsOn, STATE_WORD } from '../../../../vendor/mypi-client/apps/web/src/agents/model.js';
import { toast } from '../../../../vendor/mypi-client/apps/web/src/ui/Toast.js';
import type { LinkView } from '../../../../vendor/mypi-protocol/src/remote.js';
import { api, messageOf, part } from '../api.js';
import type { ExpertsView } from '../computer/shared-types.js';
import { go, useLoad, useTitle } from '../hooks.js';
import { useOpenable } from '../people/computers.js';
import { computerPage, to } from '../routes.js';
import { hostFor, projectsOn, within } from '../sessions/fleet.js';
import { folderOn } from '../start/folder.js';
import { StartMenu } from '../start/Start.js';
import type { Place } from '../start/model.js';
import { useTodayState } from '../today/load.js';
import type { AgentsAnswer } from '../types.js';
import { computerScopes, scopesOf, type Scopes } from '../work/rows.js';
import {
  agentItems,
  firstWords,
  partsOf,
  projectsOf,
  whereOf,
  type AgentItem,
  type AgentState,
  type ComputerExperts,
  type Keys,
} from './model.js';

type Project = { id: string; name: string; remote: string };
/** Your experts: the server's, and those of your computers that are on and that it has not. */
export function useAgents() {
  const answer = useLoad(() => api.get<AgentsAnswer>('agents'), 'agents');
  const projects = useLoad(
    () => api.get<{ projects: Project[] }>('projects').then((r) => r.projects),
    'agents-projects',
  );
  const open = useOpenable('experts');
  const { views } = useTodayState();
  const [scopes, setScopes] = useState<Scopes>(new Map());
  const [computers, setComputers] = useState<ComputerExperts[]>([]);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (projects.data) void scopesOf(projects.data).then(setScopes, () => {});
  }, [projects.data]);
  const key = open.map((o) => o.link).join();
  useEffect(() => {
    let over = false;
    void Promise.all(
      open.map(async ({ link, name }): Promise<ComputerExperts | null> => {
        const view = views.find((v) => v.id === link);
        if (!view) return null;
        try {
          const [list, own] = await Promise.all([
            within(hostFor(view).call('experts', { every: true }) as Promise<ExpertsView>),
            projectsOn(view),
          ]);
          return { link, name, experts: list.experts, scopes: computerScopes(own, scopes) };
        } catch {
          return null;
        }
      }),
    ).then((said) => {
      if (!over) setComputers(said.filter((c): c is ComputerExperts => !!c));
    });
    return () => void (over = true);
  }, [key, scopes, tick]);
  const keys: Keys = useMemo(
    () => new Map((projects.data ?? []).map((p) => [p.remote, { id: p.id, name: p.name }])),
    [projects.data],
  );
  const items = useMemo(
    () => agentItems(answer.data?.experts ?? [], keys, computers),
    [answer.data, keys, computers],
  );
  const reload = useCallback(() => {
    void answer.reload();
    setTick((n) => n + 1);
  }, [answer]);
  return { answer, items, reload, views, several: open.length > 1 || computers.length > 1 };
}

/** The app's words for one whose topic is gone (apps/web/src/agents/Agents.tsx). */
const lostWords = (item: Pick<AgentItem, 'state'>) =>
  item.state === 'used'
    ? 'Its topic is gone from Knowledge, so it no longer comes along. Set it aside.'
    : 'Its topic is gone from Knowledge.';
/** Yes, not now, a name, its own words: on the server when it keeps it, else on its computer. */
async function change(
  item: AgentItem,
  views: LinkView[],
  body: { state?: AgentState; name?: string | null; own?: string | null },
) {
  if (item.uid) return api.post(`agents/${part(item.uid)}`, body);
  const view = item.on && views.find((v) => v.id === item.on!.link);
  if (!view || !item.on) throw new Error('Its computer is not on now.');
  const { own, ...rest } = body;
  return within(
    hostFor(view).call('experts/change', {
      id: item.on.id,
      ...rest,
      ...(own !== undefined ? { summary: own } : {}),
    }),
  );
}
export async function decide(
  item: AgentItem,
  views: LinkView[],
  state: AgentState,
  done: () => void,
) {
  try {
    await change(item, views, { state });
    toast(
      state === 'used'
        ? `${item.name} comes along in ${item.projectName} now, on all your computers.`
        : state === 'aside'
          ? `${item.name} is set aside. It no longer comes along.`
          : `${item.name} no longer comes along by itself.`,
    );
    done();
  } catch (error) {
    toast(messageOf(error));
  }
}

/** Start a session with an expert: its `@name` and the person's words, in its project's folder on the computer chosen. */
export function StartWith({ item, views }: { item: AgentItem; views: LinkView[] }) {
  const [words, setWords] = useState('');
  const onStart = async (place: Place) => {
    const view = views.find((v) => v.id === place.link);
    if (!view) throw new Error(`${place.name} is not on now.`);
    const host = hostFor(view);
    const cwd = await folderOn(host, item, { name: place.name, version: view.version });
    if (!cwd) throw new Error(`${place.name} has no folder of ${item.projectName}.`);
    const started = (await within(
      host.call('sessions/new', { cwd, text: firstWords(item, words) }),
      60_000,
    )) as { session: string };
    toast(`A session with @${item.slug} started on ${place.name}.`);
    location.assign(computerPage(place.link, `#/sessions/${encodeURIComponent(started.session)}`));
  };
  // Only on the computer that has it, while only it has it.
  const route = 'sessions/new';
  return (
    <form className="agent-start" onSubmit={(e: FormEvent) => e.preventDefault()}>
      <label className="sr-only" htmlFor={`start-${item.key}`}>
        What should it work on?
      </label>
      <input
        id={`start-${item.key}`}
        placeholder={`What should @${item.slug} work on?`}
        value={words}
        onChange={(e) => setWords(e.target.value)}
      />
      <OnlyOn item={item}>
        <StartMenu
          route={route}
          what="Start"
          onStart={onStart}
          end
          fallback={
            <span className="small muted">
              Starting needs a computer of yours that is on, and paired with this browser.
            </span>
          }
        />
      </OnlyOn>
    </form>
  );
}
/** One only on a computer starts there: the menu offers no other. */
function OnlyOn({ item, children }: { item: AgentItem; children: ReactNode }) {
  if (!item.on) return <>{children}</>;
  return (
    <a className="button" href={computerPage(item.on.link, `#/agents/${item.on.id}`)}>
      Open on {item.on.name}
    </a>
  );
}

/** One expert in the list. */
function AgentCard({
  item,
  all,
  several,
  views,
  reload,
}: {
  item: AgentItem;
  all: boolean;
  several: boolean;
  views: LinkView[];
  reload: () => void;
}) {
  const [starting, setStarting] = useState(false);
  const facts = [restsOn(item), all && item.projectName, whereOf(item, several)]
    .filter(Boolean)
    .join(' · ');
  const page = item.uid
    ? to.expert(item.uid)
    : computerPage(item.on!.link, `#/agents/${item.on!.id}`);
  return (
    <li className="card expert-card" id={`agent-${item.key}`}>
      <div className="expert-head">
        <a className="expert-name" href={page}>
          {item.name}
        </a>
        {item.slug && <code className="expert-slug">@{item.slug}</code>}
      </div>
      <p className="small muted">{facts}</p>
      {item.summary ? (
        <p className="expert-summary">{item.summary}</p>
      ) : (
        <p className="small muted">No summary yet.</p>
      )}
      {item.reason && <p className="small muted">{item.reason}</p>}
      {item.lost && <p className="small muted">{lostWords(item)}</p>}
      <div className="agent-acts">
        {item.state !== 'used' && !item.lost && (
          <button className="primary" onClick={() => void decide(item, views, 'used', reload)}>
            Use it
          </button>
        )}
        {(item.state === 'proposed' || (item.state === 'used' && item.lost)) && (
          <button onClick={() => void decide(item, views, 'aside', reload)}>Not now</button>
        )}
        {item.state === 'used' && item.slug && !item.lost && !starting && (
          <button onClick={() => setStarting(true)}>Start a session…</button>
        )}
      </div>
      {starting && <StartWith item={item} views={views} />}
    </li>
  );
}

/** `#/agents`: Your MyPi, then for the project chosen its proposals, its experts and those set aside. */
export function AgentsPage({ project }: { project: string | null }) {
  useTitle('Agents');
  const { answer, items, reload, views, several } = useAgents();
  const projects = projectsOf(items);
  const parts = partsOf(items, project);
  const all = !project && projects.length > 1;
  const closed = answer.data && !answer.data.open && answer.data.from;
  const list = (shown: AgentItem[]) => (
    <ul className="cards">
      {shown.map((item) => (
        <AgentCard
          key={item.key}
          item={item}
          all={all}
          several={several}
          views={views}
          reload={reload}
        />
      ))}
    </ul>
  );
  return (
    <section className="agents-page">
      <header className="project-head">
        <h1>Agents</h1>
      </header>
      <a className="card agents-mypi" href={to.yourMyPi()}>
        <strong>Your MyPi</strong>
        <span className="small muted">
          It answers your teammates for you, from what you let it use.
        </span>
      </a>
      {closed && (
        <p className="notice small">
          MyPi Cloud keeps your experts from{' '}
          {new Date(answer.data!.from!).toLocaleDateString(undefined, { dateStyle: 'long' })}. Until
          then, these come from your computers that are on.
        </p>
      )}
      {answer.error && <p className="notice error">{answer.error}</p>}
      {!answer.data && !answer.error && <p className="muted">Loading…</p>}
      {answer.data && !items.length && (
        <div className="empty">
          <p>No experts yet.</p>
          <p>
            MyPi groups each project’s notes into topics. A topic with 3 notes from 2 sessions is
            proposed here as an expert. Those of a computer show while it is on.
          </p>
        </div>
      )}
      {items.length > 0 && (
        <>
          {(projects.length > 1 || project) && (
            <label className="agents-project">
              <span>Project</span>
              <select value={project ?? ''} onChange={(e) => go(to.agents(e.target.value || null))}>
                <option value="">All projects</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <section aria-labelledby="agents-proposed">
            <h2 id="agents-proposed">Proposed</h2>
            <p className="small muted">
              MyPi found these in your notes. None comes along in a session before you say Use it.
            </p>
            {parts.proposed.length ? (
              list(parts.proposed)
            ) : (
              <p className="empty">Nothing proposed now.</p>
            )}
          </section>
          <section aria-labelledby="agents-used">
            <h2 id="agents-used">Your experts</h2>
            <p className="small muted">
              Each comes along at the start of a session in its project, on all your computers.
              @name in a prompt brings all it knows.
            </p>
            {parts.used.length ? list(parts.used) : <p className="empty">None in use yet.</p>}
          </section>
          {parts.aside.length > 0 && (
            <details className="agents-aside">
              <summary>Set aside ({parts.aside.length})</summary>
              {list(parts.aside)}
            </details>
          )}
        </>
      )}
    </section>
  );
}

/** `#/agents/UID`: one expert the server keeps, its name, what agents see first, and a session with it. */
export function ExpertPage({ uid }: { uid: string }) {
  const { answer, items, reload, views, several } = useAgents();
  const item = items.find((i) => i.uid === uid);
  useTitle(item?.name ?? 'Agents');
  const [renaming, setRenaming] = useState<string | null>(null);
  const [words, setWords] = useState<string | null>(null);
  if (!item)
    return answer.data ? (
      <section className="agents-page">
        <p className="notice warn">
          This expert is not here, or it went. <a href={to.agents()}>Agents</a>
        </p>
      </section>
    ) : (
      <p className="muted">Loading…</p>
    );
  const row = answer.data!.experts.find((r) => r.uid === uid)!;
  const save = async (body: { name?: string | null; own?: string | null }, done: () => void) => {
    try {
      await change(item, views, body);
      done();
      reload();
    } catch (error) {
      toast(messageOf(error));
    }
  };
  return (
    <section className="agents-page expert-page">
      <header className="project-head">
        <div>
          <p className="muted small">
            <a href={to.agents()}>Agents</a> ·{' '}
            <a href={to.agents(item.project)}>{item.projectName}</a>
          </p>
          {renaming === null ? (
            <h1>{item.name}</h1>
          ) : (
            <form
              className="agent-acts expert-rename"
              onSubmit={(e) => {
                e.preventDefault();
                void save({ name: renaming }, () => setRenaming(null));
              }}
            >
              <label className="sr-only" htmlFor="expert-name">
                Name
              </label>
              <input
                id="expert-name"
                value={renaming}
                maxLength={60}
                onChange={(e) => setRenaming(e.target.value)}
                autoFocus
              />
              <button className="primary" disabled={!renaming.trim() || renaming === item.name}>
                Save
              </button>
              <button type="button" onClick={() => setRenaming(null)}>
                Cancel
              </button>
            </form>
          )}
          <p className="expert-line">
            <span
              className={`badge ${item.state === 'used' ? 'good' : item.state === 'aside' ? 'muted' : ''}`}
            >
              {STATE_WORD[item.state]}
            </span>
            {item.slug && <code>@{item.slug}</code>}
            <span className="muted small">
              {[restsOn(item), whereOf(item, several)].filter(Boolean).join(' · ')}
            </span>
          </p>
        </div>
        <div className="agent-acts">
          {item.lost ? null : item.state === 'used' ? (
            <button onClick={() => void decide(item, views, 'proposed', reload)}>
              Stop using it
            </button>
          ) : (
            <button className="primary" onClick={() => void decide(item, views, 'used', reload)}>
              Use it
            </button>
          )}
          {(item.state === 'proposed' || (item.state === 'used' && item.lost)) && (
            <button onClick={() => void decide(item, views, 'aside', reload)}>Set aside</button>
          )}
          {renaming === null && <button onClick={() => setRenaming(item.name)}>Rename</button>}
        </div>
      </header>
      {item.reason && <p className="notice small">{item.reason}</p>}
      <section aria-labelledby="expert-first">
        <div className="expert-part">
          <h2 id="expert-first">What agents see first</h2>
          {words === null && <button onClick={() => setWords(item.summary)}>Change</button>}
        </div>
        {words === null ? (
          <>
            <p className="expert-summary">{item.summary || 'Nothing yet.'}</p>
            {row.data.own !== null && (
              <button className="link small" onClick={() => void save({ own: null }, () => {})}>
                Give it MyPi’s words again
              </button>
            )}
          </>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save({ own: words }, () => setWords(null));
            }}
          >
            <label className="sr-only" htmlFor="expert-summary">
              What agents see first
            </label>
            <textarea
              id="expert-summary"
              rows={5}
              maxLength={600}
              value={words}
              onChange={(e) => setWords(e.target.value)}
            />
            <p className="small muted">After you change it, MyPi no longer rewrites it.</p>
            <div className="agent-acts">
              <button className="primary" disabled={!words.trim()}>
                Save
              </button>
              <button type="button" onClick={() => setWords(null)}>
                Cancel
              </button>
            </div>
          </form>
        )}
      </section>
      <section aria-labelledby="expert-knows">
        <h2 id="expert-knows">What it knows</h2>
        <p className="small muted">
          {restsOn(item)}. MyPi on {item.madeOn ?? 'the computer that made it'} writes its summary
          again when they change. Each note is on that computer’s Agents page.
        </p>
      </section>
      {item.lost && <p className="notice warn">{lostWords(item)}</p>}
      {item.state === 'used' && item.slug && !item.lost && (
        <section aria-labelledby="expert-start">
          <h2 id="expert-start">A session with it</h2>
          <StartWith item={item} views={views} />
        </section>
      )}
    </section>
  );
}
