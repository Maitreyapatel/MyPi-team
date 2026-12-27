// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Notes on a workspace's own page (0.20): a team's Handbook tab, and About you in your private
// workspace. Both list one project's active notes, the way a project's Notes tab does.
import { useMemo } from 'react';
import { toast } from '../../../vendor/mypi-client/apps/web/src/ui/Toast.js';
import { api, part, query } from './api.js';
import { aboutYou, matchesFilter, plural, visibility } from './format.js';
import { useAction, useApp, useLoad } from './hooks.js';
import { NoteRow } from './NoteRow.js';
import { to } from './routes.js';
import { AddNote } from './Notes.js';
import type { NoteResult, NoteView, OwnProject, TeamDetail } from './types.js';
import { ErrorNote, Section, Waiting } from './ui.js';

const PAGE = 100;
interface Page {
  notes: NoteView[];
  /** There may be older notes to load. */
  more: boolean;
}
interface ListProps {
  project: string;
  who: { owner: boolean; personal: boolean };
  names: Map<string, string>;
  /** Which of the project's notes belong here. */
  keep?: (note: NoteView) => boolean;
  empty: string;
  /** A form above the list, to add a note; `team`: a convention is a "team rule" there. */
  add?: { placeholder: string; hint: string; team: boolean };
  /** Counts on the page may have changed. */
  onChanged: () => void;
  /** More of what to ask the server for (for example `scope: 'kept'` in your own project). */
  params?: Record<string, string>;
}
const all = () => true;
export function NoteList({
  project,
  who,
  names,
  keep = all,
  empty,
  add,
  onChanged,
  params = {},
}: ListProps) {
  const base = `projects/${part(project)}/notes`;
  const fetchPage = (before?: number): Promise<Page> =>
    api
      .get<{
        notes: NoteView[];
      }>(query(base, { ...params, status: 'active', limit: PAGE, before }))
      .then((r) => ({ notes: r.notes, more: r.notes.length === PAGE }));
  const list = useLoad<Page>(
    () => fetchPage(),
    `workspace-notes:${project}:${JSON.stringify(params)}`,
  );
  const older = useAction();
  const shown = (note: NoteView) => matchesFilter(note, 'active') && keep(note);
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
    const reloading = result.replaced ? list.reload() : undefined;
    if (!result.replaced && page) {
      const next = result.deleted || !result.note ? null : result.note;
      list.set({
        ...page,
        notes: page.notes.flatMap((note) =>
          note.uid !== old.uid ? [note] : next && matchesFilter(next, 'active') ? [next] : [],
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
    if (list.data) list.set({ ...list.data, notes: [note, ...list.data.notes] });
    toast('Note added.');
    onChanged();
  };
  const notes = list.data?.notes.filter(shown) ?? [];
  return (
    <>
      {add && (
        <AddNote
          project={project}
          placeholder={add.placeholder}
          hint={add.hint}
          team={add.team}
          onAdded={onAdded}
        />
      )}
      {!list.data ? (
        <Waiting error={list.error} retry={() => void list.reload()} />
      ) : (
        <>
          <ErrorNote text={list.error} />
          {notes.length ? (
            <ul className="notes">
              {notes.map((note) => (
                <NoteRow
                  key={note.uid}
                  note={note}
                  project={project}
                  who={who}
                  names={names}
                  onResult={onResult}
                />
              ))}
            </ul>
          ) : (
            !list.data.more && <p className="empty">{empty}</p>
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
    </>
  );
}
/** A team's handbook: notes for the whole team. Owners and admins act as its owners. */
export function Handbook({ detail, onChanged }: { detail: TeamDetail; onChanged: () => void }) {
  const { team, members, handbook } = detail;
  const names = useMemo(() => new Map(members.map((m) => [m.id, m.name])), [members]);
  if (!handbook) return null;
  return (
    <Section title="Handbook">
      <p>Notes for the whole team, recalled in every project it shares.</p>
      <p className="muted small">
        A team rule may say where it applies, such as <code>tests/**</code>. An agent gets it when
        it edits there.
      </p>
      <p className="muted small">
        {visibility(team, 'handbook')} Members add and change their own notes. Owners and admins can
        also remove anyone’s.
      </p>
      <NoteList
        project={handbook.id}
        who={{ owner: team.role !== 'member', personal: false }}
        names={names}
        empty="The handbook is empty. Add a note here, or from MyPi on a computer."
        add={{
          placeholder: 'A team rule, decision or lesson for the whole team',
          hint: 'The note reaches the coding agents in every project of the team.',
          team: true,
        }}
        onChanged={onChanged}
      />
    </Section>
  );
}
/** What your computers keep in your own project: how much, and the notes about you. */
export function AboutYou({ own, onChanged }: { own: OwnProject; onChanged: () => void }) {
  const { me } = useApp();
  const names = useMemo(() => new Map([[me.user.id, me.user.name]]), [me.user]);
  return (
    <Section title="About you">
      <p className="muted small">
        {plural(own.aboutYou, 'note about you', 'notes about you')} · {own.kept} kept from projects
        · {plural(own.summaries, 'session summary', 'session summaries')}
      </p>
      <p>
        Only you see these. They reach your other computers, and never go to a team. Your MyPi can
        use one to answer a teammate only when you send that answer, or where you allowed it. The
        people who run this server can read them.
      </p>
      <p className="muted small">
        To stop a computer sending them here, run <code>mypi cloud me off</code> on it.
      </p>
      <p className="small">
        Your sessions and kept notes are on Memory: <a href={to.history()}>session history</a> ·{' '}
        <a href={to.kept()}>kept to your computers</a>.
      </p>
      <NoteList
        project={own.id}
        who={{ owner: true, personal: true }}
        names={names}
        keep={aboutYou}
        empty="No notes about you yet. Your coding agent saves your preferences as it learns them."
        onChanged={onChanged}
      />
    </Section>
  );
}
