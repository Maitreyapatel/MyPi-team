// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Memory (0.22): what all your computers synced, in one place. Where you left off in each project,
// what you learned lately, what needs you, your projects, your session history and the notes you
// kept to your own computers. All of it is yours alone: teammates never see your sessions, your
// topics or which computer something came from.
import { useMemo, useState, type FormEvent } from 'react';
import { toast } from '../../../vendor/mypi-client/apps/web/src/ui/Toast.js';
import { api, part, query } from './api.js';
import { byDay, deviceLabel, plural, projectSource } from './format.js';
import { NeedsYou, type Inbox } from './Inbox.js';
import { go, useAction, useApp, useEvery, useLoad, useTitle } from './hooks.js';
import { to } from './routes.js';
import type { FoundNote, MemoryOverview, SummaryView } from './types.js';
import { Ago, ConfirmButton, ErrorNote, Section, Waiting } from './ui.js';
import { NoteList } from './WorkspaceNotes.js';

const cut = (text: string, n = 160) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);
const on = (device: string | null | undefined) => (device ? ` · on ${deviceLabel(device)}` : '');
/** ` · in Claude Code` for a session in another agent (0.23); nothing for Pi's. */
const inAgent = (agent: SummaryView['agent']) =>
  agent === 'claude-code' ? ' · in Claude Code' : agent === 'codex' ? ' · in Codex' : '';

/** Where you left off in one project: your latest session there. */
function LeftOff({ s }: { s: SummaryView }) {
  const name = s.project?.name ?? s.scopeName ?? 'A project';
  return (
    <li className="card leftoff">
      <h3>
        {s.project ? <a href={to.project(s.project.id)}>{name}</a> : name}
        <span className="small muted">
          {' '}
          · <Ago at={s.at} />
          {on(s.device)}
          {inAgent(s.agent)}
        </span>
      </h3>
      <p>{cut(s.goal || s.summary, 200)}</p>
      {s.nextStep && (
        <p className="next">
          <strong>Next:</strong> {s.nextStep}
        </p>
      )}
      {s.openThreads.length > 0 && (
        <ul className="threads" aria-label="Still open">
          {s.openThreads.slice(0, 6).map((thread, i) => (
            <li key={i} className="chip">
              {cut(thread, 80)}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}
function Recent({ notes }: { notes: FoundNote[] }) {
  if (!notes.length) return <p className="muted">Nothing new yet.</p>;
  return (
    <ul className="rows">
      {notes.map((note) => (
        <li key={`${note.project}:${note.uid}`} className="row">
          <span className="row-main">
            <span>{cut(note.text, 140)}</span>
            <span className="small muted">
              {note.projectName} · <Ago at={note.created} />
              {on(note.device)}
            </span>
          </span>
          <span className="row-side">
            <a className="button small" href={to.notes(note.project)}>
              Open
            </a>
          </span>
        </li>
      ))}
    </ul>
  );
}
export function MemoryHome() {
  useTitle('Knowledge');
  const { me } = useApp();
  const data = useLoad(() => api.get<MemoryOverview>('memory'), 'memory');
  const inbox = useLoad(() => api.get<Inbox>('inbox'), 'memory-inbox');
  // New notes and sessions arrive while the page is open.
  useEvery(30_000, () => {
    void data.reload();
    void inbox.reload();
  });
  const personal = me.teams.find((t) => t.personal);
  if (!data.data) return <Waiting error={data.error} retry={() => void data.reload()} />;
  const { own, leftOff, projects, recent, computers } = data.data;
  return (
    <div className="memory-page">
      <div className="page-head">
        <h1>Knowledge</h1>
        <p className="muted">
          {personal
            ? 'What your computers learned, from all of them. Only you see your sessions, topics and computers.'
            : 'What your team’s computers learned in the projects you share. Only you see your topics and computers.'}
        </p>
      </div>
      {own && (
        <p className="memory-links">
          {personal && (
            <a className="button" href={to.team(personal.slug, 'about')}>
              About you · {own.aboutYou}
            </a>
          )}
          <a className="button" href={to.kept()}>
            Kept to your computers · {own.kept}
          </a>
          <a className="button" href={to.history()}>
            Session history · {own.summaries}
          </a>
        </p>
      )}
      <ErrorNote text={data.error} />
      {own && (
        <Section title="Where you left off">
          {leftOff.length ? (
            <ul className="cards leftoffs">
              {leftOff.map((s) => (
                <LeftOff key={s.uid} s={s} />
              ))}
            </ul>
          ) : (
            <p className="muted">
              Your session summaries show up here once your computers sync them.
            </p>
          )}
        </Section>
      )}
      {inbox.data && <NeedsYou inbox={inbox.data} onChanged={() => void inbox.reload()} />}
      <Section title="Learned recently">
        <Recent notes={recent} />
      </Section>
      <Section title={`Projects · ${projects.length}`}>
        <ul className="cards">
          {projects.map((p) => (
            <li key={p.id}>
              <a className="card" href={to.project(p.id)}>
                <strong>{p.name}</strong>
                <span className="small muted">
                  {p.team.personal ? 'private' : p.team.name} · {projectSource(p.remote)}
                </span>
                <span className="small">
                  {plural(p.notes, 'note')}
                  {p.sessions ? ` · ${plural(p.sessions, 'session')}` : ''}
                  {p.runs ? ` · ${plural(p.runs, 'run')}` : ''}
                </span>
                {p.updated && (
                  <span className="small muted">
                    Active <Ago at={p.updated} />
                  </span>
                )}
              </a>
            </li>
          ))}
        </ul>
      </Section>
      {computers.length > 0 && (
        <Section title="Your computers">
          <ul className="rows">
            {computers.map((c, i) => (
              <li key={i} className="row">
                <span className="row-main">
                  <span>{deviceLabel(c.name)}</span>
                  <span className="small muted">
                    Last seen <Ago at={c.used} />
                    {c.client ? ` · ${c.client.replace(/^mypi\//, 'MyPi ')}` : ''}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}

/** One session: what you set out to do, what happened, what you decided, what is still open. */
function Session({ s, onForget }: { s: SummaryView; onForget: () => Promise<void> }) {
  const action = useAction();
  return (
    <li className="card session">
      <h3>
        {s.goal || cut(s.summary, 90) || 'A session'}
        <span className="small muted">
          {' '}
          ·{' '}
          {s.project ? (
            <a href={to.project(s.project.id)}>{s.project.name}</a>
          ) : (
            (s.scopeName ?? 'about you')
          )}
          {' · '}
          <Ago at={s.at} />
          {on(s.device)}
          {inAgent(s.agent)}
        </span>
      </h3>
      {s.summary && (
        <details>
          <summary>What happened</summary>
          <p className="session-text">{s.summary}</p>
        </details>
      )}
      {s.decisions.length > 0 && (
        <>
          <p className="small muted">Decided</p>
          <ul className="session-list">
            {s.decisions.map((d, i) => (
              <li key={i}>{d}</li>
            ))}
          </ul>
        </>
      )}
      {s.openThreads.length > 0 && (
        <ul className="threads" aria-label="Still open">
          {s.openThreads.map((t, i) => (
            <li key={i} className="chip">
              {cut(t, 80)}
            </li>
          ))}
        </ul>
      )}
      {s.nextStep && (
        <p className="next">
          <strong>Next:</strong> {s.nextStep}
        </p>
      )}
      <p className="session-actions">
        <ConfirmButton
          small
          danger
          label="Forget"
          question="Forget this session? It is removed from all your computers."
          yes="Forget it"
          busy={action.busy}
          onConfirm={() => void action.run(onForget)}
        />
      </p>
      <ErrorNote text={action.error} />
    </li>
  );
}
interface Page {
  summaries: SummaryView[];
  more: boolean;
}
/** Your sessions, newest first, by day: all of them, or one project's. */
function SessionList({ project = '', q = '' }: { project?: string; q?: string }) {
  const load = (before?: number) =>
    api.get<Page>(query('memory/summaries', { project, q, limit: 30, before }));
  const list = useLoad<Page>(() => load(), `summaries:${project}:${q}`);
  const older = useAction();
  const groups = useMemo(() => byDay(list.data?.summaries ?? []), [list.data]);
  if (!list.data) return <Waiting error={list.error} retry={() => void list.reload()} />;
  const forget = (uid: string) => async () => {
    await api.post(`memory/summaries/${part(uid)}`, { action: 'delete' });
    list.set({ ...list.data!, summaries: list.data!.summaries.filter((s) => s.uid !== uid) });
    toast('Session forgotten on all your computers.');
  };
  const showOlder = () =>
    older.run(async () => {
      const page = list.data!;
      const last = page.summaries.at(-1);
      if (!last) return;
      const next = await load(last.at);
      const seen = new Set(page.summaries.map((s) => s.uid));
      list.set({
        summaries: [...page.summaries, ...next.summaries.filter((s) => !seen.has(s.uid))],
        more: next.more,
      });
    });
  if (!list.data.summaries.length)
    return (
      <p className="empty">
        {q ? 'No sessions match these words.' : 'No session summaries here yet.'}
      </p>
    );
  return (
    <>
      {groups.map((g) => (
        <section key={g.day} className="day" aria-label={g.day}>
          <h2 className="section-title">{g.day}</h2>
          <ul className="sessions">
            {g.items.map((s) => (
              <Session key={s.uid} s={s} onForget={forget(s.uid)} />
            ))}
          </ul>
        </section>
      ))}
      {list.data.more && (
        <p className="more">
          <button aria-disabled={older.busy} onClick={() => void showOlder()}>
            Show older sessions
          </button>
        </p>
      )}
      <ErrorNote text={older.error} />
    </>
  );
}
export function MemoryHistory({ project, q }: { project: string; q: string }) {
  useTitle('Session history');
  const overview = useLoad(() => api.get<MemoryOverview>('memory'), 'memory');
  const [draft, setDraft] = useState(q);
  const search = (event: FormEvent) => {
    event.preventDefault();
    go(to.history(project, draft.trim()));
  };
  const projects = (overview.data?.projects ?? []).filter((p) => p.sessions > 0);
  return (
    <>
      <nav className="crumbs small" aria-label="Where you are">
        <a href={to.memory()}>Knowledge</a>
      </nav>
      <div className="page-head">
        <h1>Session history</h1>
        <p className="muted">
          A summary of each session on your computers: what you set out to do, what you decided and
          what is still open.
        </p>
      </div>
      <form className="filters" role="search" onSubmit={search}>
        <label className="sr-only" htmlFor="history-project">
          Project
        </label>
        <select
          id="history-project"
          value={project}
          onChange={(event) => go(to.history(event.target.value, q))}
        >
          <option value="">All projects</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} ({p.sessions})
            </option>
          ))}
        </select>
        <label className="sr-only" htmlFor="history-q">
          Search your sessions
        </label>
        <input
          id="history-q"
          type="search"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="Search your sessions"
        />
        <button>Search</button>
      </form>
      <SessionList key={`${project}:${q}`} project={project} q={q} />
    </>
  );
}
/** Notes you kept to your own computers, from projects that may also be a team's. */
export function MemoryKept() {
  useTitle('Kept to your computers');
  const data = useLoad(() => api.get<MemoryOverview>('memory'), 'memory');
  const own = data.data?.own;
  return (
    <>
      <nav className="crumbs small" aria-label="Where you are">
        <a href={to.memory()}>Knowledge</a>
      </nav>
      <div className="page-head">
        <h1>Kept to your computers</h1>
        <p className="muted">
          Notes you kept out of a team&apos;s project. They reach your other computers, never a
          teammate.
        </p>
      </div>
      {!data.data ? (
        <Waiting error={data.error} retry={() => void data.reload()} />
      ) : own ? (
        <NoteList
          project={own.id}
          who={{ owner: true, personal: true }}
          names={new Map()}
          params={{ scope: 'kept' }}
          empty="You have not kept any notes to your computers."
          onChanged={() => void data.reload()}
        />
      ) : (
        <p className="muted">This server has no private workspace.</p>
      )}
    </>
  );
}
