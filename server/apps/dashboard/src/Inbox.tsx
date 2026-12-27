// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// What waits for you, from what the server keeps (GET inbox): notes waiting for your OK, notes with
// two versions, and comments on what you wrote. The Memory page lists it; Today has its own list.
import { toast } from '../../../vendor/mypi-client/apps/web/src/ui/Toast.js';
import { api, part } from './api.js';
import { useAction } from './hooks.js';
import { to } from './routes.js';
import type { LiveCard } from './types.js';
import { Ago, ErrorNote, Section } from './ui.js';

interface NoteItem {
  project: string;
  projectName: string;
  uid: string;
  text: string;
  author: string;
  updated: number;
}
export interface Inbox {
  waiting: NoteItem[];
  conflicts: NoteItem[];
  comments: {
    project: string;
    projectName: string;
    on: { kind: string; uid: string };
    onText: string;
    text: string;
    author: string;
    at: number;
  }[];
  running: (LiveCard & { projectName: string })[];
  recent: {
    at: number;
    action: string;
    project: string;
    projectName: string;
    actor: string | null;
  }[];
}
const cut = (text: string, n = 90) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

export function NeedsYou({ inbox, onChanged }: { inbox: Inbox; onChanged: () => void }) {
  const action = useAction();
  const ok = (note: NoteItem) =>
    void action.run(async () => {
      await api.post(`projects/${part(note.project)}/notes/${part(note.uid)}`, { action: 'ok' });
      toast('Note OK’d.');
      onChanged();
    });
  const count = inbox.waiting.length + inbox.conflicts.length + inbox.comments.length;
  return (
    <Section title={count ? `Needs you · ${count}` : 'Needs you'}>
      <ErrorNote text={action.error} />
      {!count && <p className="muted">Nothing is waiting for you.</p>}
      <ul className="rows">
        {inbox.waiting.map((note) => (
          <li key={`w:${note.project}:${note.uid}`} className="row">
            <span className="row-main">
              <span>{cut(note.text)}</span>
              <span className="small muted">
                {note.author} · {note.projectName} · waits for an OK
              </span>
            </span>
            <span className="row-side">
              <button
                className="small primary"
                aria-disabled={action.busy}
                onClick={() => ok(note)}
              >
                OK
              </button>
              <a className="button small" href={to.notes(note.project, 'held')}>
                Look
              </a>
            </span>
          </li>
        ))}
        {inbox.conflicts.map((note) => (
          <li key={`c:${note.project}:${note.uid}`} className="row">
            <span className="row-main">
              <span>{cut(note.text)}</span>
              <span className="small muted">{note.projectName} · two versions</span>
            </span>
            <span className="row-side">
              <a className="button small" href={to.notes(note.project)}>
                Choose
              </a>
            </span>
          </li>
        ))}
        {inbox.comments.map((comment) => (
          <li key={`m:${comment.project}:${comment.at}:${comment.author}`} className="row">
            <span className="row-main">
              <span>“{cut(comment.text)}”</span>
              <span className="small muted">
                {comment.author} on “{cut(comment.onText, 40)}” · <Ago at={comment.at} />
              </span>
            </span>
            <span className="row-side">
              <a
                className="button small"
                href={
                  comment.on.kind === 'run'
                    ? to.run(comment.project, comment.on.uid)
                    : to.notes(comment.project)
                }
              >
                Open
              </a>
            </span>
          </li>
        ))}
      </ul>
    </Section>
  );
}
