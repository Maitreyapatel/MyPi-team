// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Search: notes across every project you can see, each with its project.
import { useEffect, useState } from 'react';
import { api, query } from './api.js';
import { noteBadges, plural } from './format.js';
import { go, useLoad, useTitle } from './hooks.js';
import { to } from './routes.js';
import type { FoundNote } from './types.js';
import { Ago, Waiting } from './ui.js';

function Results({ q }: { q: string }) {
  const found = useLoad(
    () => api.get<{ notes: FoundNote[] }>(query('search', { q })).then((r) => r.notes),
    `search:${q}`,
  );
  if (!found.data) return <Waiting error={found.error} retry={() => void found.reload()} />;
  if (!found.data.length)
    return (
      <p className="empty">
        No notes match these words. Search looks at whole words and their beginnings.
      </p>
    );
  return (
    <>
      <p className="muted small" role="status">
        {plural(found.data.length, 'note')} found. The best matches come first.
      </p>
      <ul className="notes">
        {found.data.map((note) => (
          <li key={`${note.project}/${note.uid}`} className={`note ${note.status}`}>
            <div className="note-meta">
              <span className={`badge ${note.type}`}>{note.type}</span>
              {noteBadges(note).map((badge) => (
                <span key={badge.key} className={`badge ${badge.tone}`}>
                  {badge.label}
                </span>
              ))}
              <span className="note-by">
                {note.mine ? 'You' : note.author.name} · <Ago at={note.created} />
              </span>
            </div>
            <p className="note-text">{note.text}</p>
            <p className="small found-in">
              In <a href={to.notes(note.project, 'active', q)}>{note.projectName || 'a project'}</a>
            </p>
          </li>
        ))}
      </ul>
    </>
  );
}
export function Search({ q }: { q: string }) {
  useTitle(q ? `Search: ${q}` : 'Search');
  const [text, setText] = useState(q);
  useEffect(() => setText(q), [q]);
  return (
    <>
      <div className="page-head">
        <h1>Search</h1>
        <p className="muted">
          {q
            ? `Notes that match “${q}”, in every project you can see.`
            : 'Find notes in all your projects by the words in them.'}
        </p>
      </div>
      <form
        className="notes-search search-form"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          go(to.search(text.trim()));
        }}
      >
        <input
          aria-label="Search notes in all your projects"
          type="search"
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="Search notes"
          autoComplete="off"
        />
        <button>Search</button>
      </form>
      {q && <Results key={q} q={q} />}
    </>
  );
}
