// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Comments on a note or a research result: the thread and a form to add one.
import { useId, useRef, useState, type FormEvent } from 'react';
import { api, part, query } from './api.js';
import { useAction, useLoad } from './hooks.js';
import type { CommentView } from './types.js';
import { Ago, ErrorNote, Waiting } from './ui.js';

interface Props {
  project: string;
  /** `note:UID` or `run:UID`. */
  on: string;
  /** Comments that came with the page (a run's result brings its own). */
  initial?: CommentView[];
  onCount?: (count: number) => void;
}
export function Comments({ project, on, initial, onCount }: Props) {
  const base = `projects/${part(project)}/comments`;
  const list = useLoad(
    () =>
      initial
        ? Promise.resolve(initial)
        : api.get<{ comments: CommentView[] }>(query(base, { on })).then((r) => r.comments),
    `comments:${project}:${on}`,
  );
  const [text, setText] = useState('');
  const action = useAction();
  const id = useId();
  const box = useRef<HTMLTextAreaElement>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void action.run(async () => {
      const result = await api.post<{ comments: CommentView[] }>(base, { on, text: text.trim() });
      list.set(result.comments);
      onCount?.(result.comments.length);
      setText('');
      box.current?.focus();
    });
  };
  return (
    <div className="comments">
      {!list.data ? (
        <Waiting error={list.error} retry={() => void list.reload()} />
      ) : list.data.length ? (
        <ul className="comment-list">
          {list.data.map((comment) => (
            <li key={comment.uid}>
              <span className="small muted">
                {comment.mine ? 'You' : comment.author.name} · <Ago at={comment.at} />
              </span>
              <p className="comment-text">{comment.text}</p>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted small">No comments yet.</p>
      )}
      <form className="comment-form" onSubmit={submit}>
        <label className="sr-only" htmlFor={id}>
          Write a comment
        </label>
        <textarea
          ref={box}
          id={id}
          rows={2}
          maxLength={2000}
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="Write a comment"
        />
        <button disabled={!text.trim()} aria-disabled={action.busy}>
          Comment
        </button>
      </form>
      <ErrorNote text={action.error} />
    </div>
  );
}
