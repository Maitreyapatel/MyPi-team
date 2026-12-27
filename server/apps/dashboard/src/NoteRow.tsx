// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// One note: votes, labels, text, what you may do with it, and its comments. A convention in a
// team's project or handbook is a "team rule" (0.34): it shows where it applies and, once
// computers sent any, the team's three numbers. Only its author changes where it applies.
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ruleUseLine } from '@mypi/shared';
import { AppliesTo, PathsField } from '../../../vendor/mypi-client/apps/web/src/memories/paths.js';
import { api, part } from './api.js';
import { Comments } from './Comments.js';
import {
  deviceLabel,
  noteActions,
  noteBadges,
  noteLabel,
  parsePaths,
  pathsChanged,
  pathsText,
  plural,
  takesPaths,
  type NoteActionKey,
} from './format.js';
import { useAction, useApp } from './hooks.js';
import type { NoteResult, NoteView } from './types.js';
import { Ago, ConfirmButton, ErrorNote } from './ui.js';

interface Props {
  note: NoteView;
  project: string;
  who: { owner: boolean; personal: boolean };
  /** Names of the project's people by id (a conflict names its author by id). */
  names: Map<string, string>;
  /** May return a promise: the list is being read again. */
  onResult: (old: NoteView, result: NoteResult, message?: string) => void | Promise<void>;
}
const DONE: Partial<Record<NoteActionKey, string>> = {
  ok: 'Note OKed. It now reaches everyone.',
  keep: 'Kept the current text.',
  pin: 'Note pinned.',
  unpin: 'Note unpinned.',
  retire: 'Note retired.',
  restore: 'Note restored.',
  edit: 'Note changed.',
  correct: 'Correction sent. The old note is marked as replaced.',
  delete: 'Note deleted.',
};
export function NoteRow({ note, project, who, names, onResult }: Props) {
  const [mode, setMode] = useState<'edit' | 'correct' | null>(null);
  const [draft, setDraft] = useState('');
  const [paths, setPaths] = useState('');
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState(note.comments);
  const action = useAction();
  const { me } = useApp();
  const id = useId();
  const path = `projects/${part(project)}/notes/${part(note.uid)}`;
  const can = noteActions(note, who);
  const post = (body: Record<string, unknown>) => api.post<NoteResult>(path, body);
  const act = (key: NoteActionKey, body: Record<string, unknown>) =>
    action.run(async () => onResult(note, await post(body), DONE[key]));
  const vote = (value: number) =>
    action.run(async () => onResult(note, await api.post<NoteResult>(`${path}/vote`, { value })));
  const row = useRef<HTMLLIElement>(null);
  const giveBack = useRef(false);
  useEffect(() => {
    // When the form closes, the keyboard's focus returns to the button that opened it.
    if (mode === null && giveBack.current) {
      giveBack.current = false;
      row.current?.querySelector<HTMLElement>('[data-opens-form]')?.focus();
    }
  }, [mode]);
  const startEdit = (next: 'edit' | 'correct') => {
    setDraft(note.text);
    setPaths(pathsText(note.paths));
    setMode(next);
    action.clear();
  };
  const closeForm = () => {
    giveBack.current = true;
    setMode(null);
  };
  // Where a team rule applies is edited with its words, in the same form.
  const where = takesPaths(note);
  const moved = where && pathsChanged(note.paths, paths);
  const save = (event: FormEvent) => {
    event.preventDefault();
    const key = mode ?? 'edit';
    void action
      .run(async () =>
        onResult(
          note,
          await post({
            action: 'edit',
            text: draft.trim(),
            before: note.text,
            ...(moved ? { paths: parsePaths(paths) } : {}),
          }),
          DONE[key],
        ),
      )
      .then((ok) => ok && closeForm());
  };
  const conflict = note.conflict;
  const other = conflict?.field === 'text' ? String(conflict.value ?? '') : '';
  // The other edit may be the reader's own (made on another computer).
  const by =
    conflict?.by === me.user.id ? 'you' : conflict?.by ? names.get(conflict.by) : undefined;
  /** Take the other edit as the text, then clear the marker. */
  const useOther = () =>
    action.run(async () => {
      await post({ action: 'edit', text: other, before: note.text });
      await onResult(note, await post({ action: 'keep' }), 'Note changed.');
    });
  const author = note.mine ? 'You' : note.author.name;
  const team = !who.personal;
  const use =
    team && note.type === 'convention' && note.use
      ? ruleUseLine({ ...note.use, here: false })
      : null;
  return (
    <li ref={row} className={`note ${note.status}`}>
      <div className="note-row">
        <div className="votes" role="group" aria-label="Votes">
          <button
            className="vote"
            aria-label="Vote up: this note is useful"
            aria-pressed={note.myVote === 1}
            aria-disabled={action.busy}
            onClick={() => void vote(note.myVote === 1 ? 0 : 1)}
          >
            ▲
          </button>
          <span className="vote-count" title={plural(note.votes, 'vote')}>
            <span className="sr-only">Score </span>
            {note.votes}
          </span>
          <button
            className="vote"
            aria-label="Vote down: this note is not useful"
            aria-pressed={note.myVote === -1}
            aria-disabled={action.busy}
            onClick={() => void vote(note.myVote === -1 ? 0 : -1)}
          >
            ▼
          </button>
        </div>
        <div className="note-body">
          <div className="note-meta">
            <span className={`badge ${note.type}`}>{noteLabel(note.type, team)}</span>
            {noteBadges(note).map((badge) => (
              <span key={badge.key} className={`badge ${badge.tone}`}>
                {badge.label}
              </span>
            ))}
            {note.topic && <span className="badge topic">{note.topic}</span>}
            {note.scopeName && <span className="badge">from {note.scopeName}</span>}
            <span className="note-by">
              {author} · <Ago at={note.created} />
              {note.device ? ` · on ${deviceLabel(note.device)}` : ''}
            </span>
          </div>
          {mode ? (
            <form className="note-edit" onSubmit={save}>
              <label className="field-label" htmlFor={`${id}-edit`}>
                {mode === 'edit' ? 'Change your note' : `Suggest a correction to ${author}’s note`}
              </label>
              <textarea
                id={`${id}-edit`}
                rows={3}
                maxLength={600}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                autoFocus
              />
              {where && <PathsField value={paths} onChange={setPaths} />}
              {mode === 'correct' && (
                <p className="small muted">
                  Your correction becomes a new note of yours. The old note stays as it is, marked
                  as replaced.
                </p>
              )}
              <div className="actions">
                <button
                  className="primary"
                  disabled={!draft.trim() || (draft.trim() === note.text && !moved)}
                  aria-disabled={action.busy}
                >
                  {mode === 'edit' ? 'Save' : 'Send correction'}
                </button>
                <button type="button" onClick={closeForm}>
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <>
              <p className="note-text">{note.text}</p>
              <AppliesTo paths={note.paths} />
              {use && <p className="note-use small muted">{use}</p>}
            </>
          )}
          {note.held && note.mine && !who.personal && (
            <p className="small muted">A teammate has to OK this note. You cannot OK your own.</p>
          )}
          {conflict && (
            <div className="notice warn conflict">
              {conflict.field === 'text' ? (
                <>
                  <p>
                    Two edits were made at the same time. The text above was kept.
                    {by ? ` The other edit, by ${by}:` : ' The other edit:'}
                  </p>
                  <blockquote className="quote">{other}</blockquote>
                </>
              ) : (
                <p>Two notes were suggested to replace this one at the same time.</p>
              )}
              <div className="actions">
                <button
                  aria-disabled={action.busy}
                  onClick={() => void act('keep', { action: 'keep' })}
                >
                  {conflict.field === 'text' ? 'Keep the current text' : 'Keep the current choice'}
                </button>
                {note.mine && other && (
                  <button aria-disabled={action.busy} onClick={() => void useOther()}>
                    Use the other text
                  </button>
                )}
              </div>
            </div>
          )}
          <ErrorNote text={action.error} />
          {!mode && (
            <div className="actions note-actions">
              {can.includes('ok') && (
                <button
                  className="primary"
                  aria-disabled={action.busy}
                  onClick={() => void act('ok', { action: 'ok' })}
                >
                  OK this note
                </button>
              )}
              {can.includes('pin') && (
                <button
                  aria-disabled={action.busy}
                  onClick={() => void act('pin', { action: 'pin' })}
                >
                  Pin
                </button>
              )}
              {can.includes('unpin') && (
                <button
                  aria-disabled={action.busy}
                  onClick={() => void act('unpin', { action: 'unpin' })}
                >
                  Unpin
                </button>
              )}
              {can.includes('edit') && (
                <button data-opens-form onClick={() => startEdit('edit')}>
                  Edit
                </button>
              )}
              {can.includes('correct') && (
                <button data-opens-form onClick={() => startEdit('correct')}>
                  Suggest a correction
                </button>
              )}
              {can.includes('retire') && (
                <button
                  aria-disabled={action.busy}
                  onClick={() => void act('retire', { action: note.mine ? 'retire' : 'wrong' })}
                >
                  {note.mine ? 'Retire' : 'Mark as wrong'}
                </button>
              )}
              {can.includes('restore') && (
                <button
                  aria-disabled={action.busy}
                  onClick={() => void act('restore', { action: 'restore' })}
                >
                  Restore
                </button>
              )}
              {can.includes('delete') && (
                <ConfirmButton
                  label="Delete"
                  question="Delete this note for everyone?"
                  yes="Yes, delete"
                  danger
                  busy={action.busy}
                  onConfirm={() => void act('delete', { action: 'delete' })}
                />
              )}
              <button
                className="link comments-toggle"
                aria-expanded={open}
                onClick={() => setOpen(!open)}
              >
                {count ? plural(count, 'comment') : 'Comment'}
              </button>
            </div>
          )}
          {open && <Comments project={project} on={`note:${note.uid}`} onCount={setCount} />}
        </div>
      </div>
    </li>
  );
}
