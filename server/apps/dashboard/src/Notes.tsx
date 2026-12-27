// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// The Notes tab: filters, search, a form to add a note, and the list. Its filters also lead to
// What was tried (0.30, `tried/Tried.tsx`).
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { PathsField } from '../../../vendor/mypi-client/apps/web/src/memories/paths.js';
import { toast } from '../../../vendor/mypi-client/apps/web/src/ui/Toast.js';
import { api, part, query } from './api.js';
import {
  deviceLabel,
  matchesFilter,
  noteLabel,
  parsePaths,
  projectKeyAllows,
  visibility,
} from './format.js';
import { go, useAction, useLoad } from './hooks.js';
import { NoteRow } from './NoteRow.js';
import { to, type NoteFilter } from './routes.js';
import type { NoteResult, NoteView, ProjectDetail, ProjectTopics } from './types.js';
import { ErrorNote, Waiting } from './ui.js';

const PAGE = 50;
const FILTERS: { key: NoteFilter; label: string }[] = [
  { key: 'active', label: 'Active' },
  { key: 'held', label: 'Needs an OK' },
  { key: 'retired', label: 'Retired' },
  { key: 'all', label: 'All' },
];
/** Kinds of project notes. Notes about you (preferences) live in your own project, never a team's. */
const TYPES = ['fact', 'convention', 'decision', 'lesson', 'command'];
const EMPTY: Record<NoteFilter, string> = {
  active:
    'No notes yet. When a coding session in this repository goes quiet, MyPi saves what it learned, and it shows up here.',
  held: 'Nothing is waiting for an OK.',
  retired: 'No retired notes.',
  all: 'No notes yet. When a coding session in this repository goes quiet, MyPi saves what it learned, and it shows up here.',
};
interface Page {
  notes: NoteView[];
  /** There may be older notes to load. */
  more: boolean;
}
interface Props {
  detail: ProjectDetail;
  status: NoteFilter;
  q: string;
  /** One topic ('' for the unsorted), as one of your computers groups the notes (0.22). */
  topic?: string | null;
  computer?: string;
  /** Counts on the tabs may have changed. */
  onChanged: () => void;
}
/**
 * The project's topics as one of your computers groups its notes (0.22): a chip per topic, and a
 * choice of computer when more than one of yours sent topics.
 */
function TopicChips({
  project,
  topic,
  computer,
}: {
  project: string;
  topic: string | null;
  computer: string;
}) {
  const topics = useLoad(
    () => api.get<ProjectTopics>(query(`projects/${part(project)}/topics`, { computer })),
    `topics:${project}:${computer}`,
  );
  const data = topics.data;
  if (!data) return null;
  if (!data.computers.length)
    return (
      <p className="small muted">
        Topics show here once MyPi on one of your computers has grouped these notes.
      </p>
    );
  const chosen = data.computer ?? '';
  const one = data.computers.length === 1 ? data.computers[0] : null;
  return (
    <nav className="topic-chips" aria-label="Topics">
      <span className="small muted">
        Topics as on{' '}
        {one ? (
          deviceLabel(one.name)
        ) : (
          <select
            aria-label="Which computer's topics"
            value={chosen}
            onChange={(event) => go(to.notes(project, 'active', '', null, event.target.value))}
          >
            {data.computers.map((c) => (
              <option key={c.id} value={c.id}>
                {deviceLabel(c.name)}
              </option>
            ))}
          </select>
        )}
        :
      </span>
      <a
        className="chip"
        href={to.notes(project, 'active', '', null, computer)}
        aria-current={topic === null ? 'true' : undefined}
      >
        All
      </a>
      {data.topics.map((t) => (
        <a
          key={t.name}
          className="chip"
          href={to.notes(project, 'active', '', t.name, computer)}
          aria-current={topic === t.name ? 'true' : undefined}
        >
          {t.name} <span className="count">{t.count}</span>
        </a>
      ))}
      {data.unsorted > 0 && (
        <a
          className="chip"
          href={to.notes(project, 'active', '', '', computer)}
          aria-current={topic === '' ? 'true' : undefined}
        >
          Unsorted <span className="count">{data.unsorted}</span>
        </a>
      )}
    </nav>
  );
}
/**
 * What a project's Knowledge shows: its notes in one state, or what its runs tried (0.30).
 * `current` is the notes' filter that is on, if any.
 */
export function KnowledgeFilters({
  detail,
  current,
}: {
  detail: ProjectDetail;
  current: NoteFilter | 'tried' | null;
}) {
  const { project, counts } = detail;
  return (
    <nav className="tabs filter-tabs" aria-label="What to show">
      {FILTERS.map(({ key, label }) => (
        <a
          key={key}
          href={to.notes(project.id, key)}
          aria-current={current === key ? 'true' : undefined}
        >
          {label}
          {key === 'held' && counts.held > 0 && <span className="count warn">{counts.held}</span>}
        </a>
      ))}
      <a href={to.tried(project.id)} aria-current={current === 'tried' ? 'true' : undefined}>
        What was tried
      </a>
    </nav>
  );
}
/** The form that adds a note: on a project's Notes tab, and in a team's handbook. */
export function AddNote({
  project,
  placeholder,
  hint,
  team,
  onAdded,
}: {
  project: string;
  placeholder: string;
  /** Who sees the note, under the form. */
  hint: string;
  /** A team's project or handbook: a convention is a "team rule" here (0.34). */
  team: boolean;
  onAdded: (note: NoteView) => void;
}) {
  const [text, setText] = useState('');
  const [type, setType] = useState('fact');
  const [paths, setPaths] = useState('');
  const action = useAction();
  const id = useId();
  const box = useRef<HTMLTextAreaElement>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void action.run(async () => {
      const path = `projects/${part(project)}/notes`;
      // A rule may say where it applies (0.34); empty is everywhere.
      const where = type === 'convention' ? parsePaths(paths) : [];
      const result = await api.post<NoteResult>(path, {
        text: text.trim(),
        type,
        ...(where.length ? { paths: where } : {}),
      });
      setText('');
      setPaths('');
      // Ready for the next note (the button turns off while the box is empty).
      box.current?.focus();
      if (result.note) onAdded(result.note);
    });
  };
  return (
    <form className="card add-note" onSubmit={submit}>
      <label htmlFor={`${id}-text`} className="field-label">
        Add a note
      </label>
      <textarea
        ref={box}
        id={`${id}-text`}
        rows={2}
        maxLength={600}
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder={placeholder}
      />
      <div className="add-note-row">
        <label htmlFor={`${id}-type`} className="small muted">
          Kind
        </label>
        <select id={`${id}-type`} value={type} onChange={(event) => setType(event.target.value)}>
          {TYPES.map((kind) => (
            <option key={kind} value={kind}>
              {noteLabel(kind, team)}
            </option>
          ))}
        </select>
        <button className="primary" disabled={!text.trim()} aria-disabled={action.busy}>
          Add note
        </button>
      </div>
      {type === 'convention' && <PathsField value={paths} onChange={setPaths} />}
      <p className="small muted">{hint}</p>
      <ErrorNote text={action.error} />
    </form>
  );
}
export function Notes({ detail, status, q, topic = null, computer = '', onChanged }: Props) {
  const { project, team, members } = detail;
  const base = `projects/${part(project.id)}/notes`;
  /** The list's address: its filter, and a topic ('' asks for the unsorted, so it is added as is). */
  const listPath = (before?: number) => {
    const path = query(base, { status, limit: PAGE, before, computer });
    return topic === null ? path : `${path}${path.includes('?') ? '&' : '?'}topic=${part(topic)}`;
  };
  const fetchPage = (before?: number): Promise<Page> =>
    api
      .get<{ notes: NoteView[] }>(q ? query(base, { q }) : listPath(before))
      .then((r) => ({ notes: r.notes, more: !q && r.notes.length === PAGE }));
  const list = useLoad<Page>(
    () => fetchPage(),
    `notes:${project.id}:${status}:${q}:${topic ?? '*'}:${computer}`,
  );
  const older = useAction();
  const [draft, setDraft] = useState(q);
  useEffect(() => setDraft(q), [q]);
  const names = useMemo(() => new Map(members.map((m) => [m.id, m.name])), [members]);
  const who = { owner: project.role === 'owner', personal: team.personal };
  const shown = (note: NoteView) => !!q || matchesFilter(note, status);

  const showOlder = () =>
    older.run(async () => {
      const page = list.data;
      const last = page?.notes.at(-1);
      if (!page || !last) return;
      const next = await fetchPage(last.updated);
      const seen = new Set(page.notes.map((note) => note.uid));
      list.set({
        notes: [...page.notes, ...next.notes.filter((note) => !seen.has(note.uid))],
        more: next.more,
      });
    });
  /** Put the server's answer for one note into the list. A message means the counts changed. */
  const onResult = (old: NoteView, result: NoteResult, message?: string) => {
    const page = list.data;
    // A correction made a new note and changed the old one: read the list again, and let the
    // caller wait for it.
    const reloading = result.replaced ? list.reload() : undefined;
    if (!result.replaced && page) {
      const next = result.deleted || !result.note ? null : result.note;
      list.set({
        ...page,
        notes: page.notes.flatMap((note) =>
          note.uid !== old.uid ? [note] : next && shown(next) ? [next] : [],
        ),
      });
    }
    if (message) {
      toast(message);
      onChanged();
    }
    return reloading;
  };
  const onAdded = (note: NoteView) => {
    if (list.data && shown(note)) list.set({ ...list.data, notes: [note, ...list.data.notes] });
    toast('Note added.');
    onChanged();
  };
  const search = (event: FormEvent) => {
    event.preventDefault();
    go(to.notes(project.id, status, draft.trim()));
  };
  return (
    <section aria-label="Notes">
      <div className="notes-bar">
        <KnowledgeFilters detail={detail} current={q ? null : status} />
        <form className="notes-search" role="search" onSubmit={search}>
          <label className="sr-only" htmlFor="notes-q">
            Search the notes of this project
          </label>
          <input
            id="notes-q"
            type="search"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="Search these notes"
          />
          <button>Search</button>
        </form>
      </div>
      {!q && status === 'active' && (
        <TopicChips project={project.id} topic={topic} computer={computer} />
      )}
      {q ? (
        <p className="muted small">
          Notes that match “{q}”, in any state.{' '}
          <a href={to.notes(project.id, status)}>Clear search</a>
        </p>
      ) : (
        status === 'held' && (
          <p className="muted small">
            Notes learned from a run or the web wait here until a teammate OKs them. You cannot OK
            your own note.
          </p>
        )
      )}
      {!q && (status === 'active' || status === 'all') && projectKeyAllows(project.remote).add && (
        <AddNote
          project={project.id}
          placeholder={`A fact, ${noteLabel('convention', !team.personal)}, decision, lesson or command about this project`}
          team={!team.personal}
          hint={
            project.remote.startsWith('handbook:')
              ? `${visibility(team, 'handbook')} The note also reaches the coding agents in every project of the team.`
              : `${visibility(team)} The note also reaches the coding agents that work in this project.`
          }
          onAdded={onAdded}
        />
      )}
      {!list.data ? (
        <Waiting error={list.error} retry={() => void list.reload()} />
      ) : (
        <>
          <ErrorNote text={list.error} />
          {list.data.notes.length ? (
            <ul className="notes">
              {list.data.notes.map((note) => (
                <NoteRow
                  key={note.uid}
                  note={note}
                  project={project.id}
                  who={who}
                  names={names}
                  onResult={onResult}
                />
              ))}
            </ul>
          ) : (
            <p className="empty">{q ? 'No notes match these words.' : EMPTY[status]}</p>
          )}
          {list.data.more && (
            <p className="more">
              <button aria-disabled={older.busy} onClick={() => void showOlder()}>
                Show older notes
              </button>
            </p>
          )}
          <ErrorNote text={older.error} />
        </>
      )}
    </section>
  );
}
