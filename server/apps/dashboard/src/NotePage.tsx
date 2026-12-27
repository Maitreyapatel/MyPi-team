// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// One note on a page of its own (0.34), at `#/p/<project>/knowledge/<uid>`. A rule a reviewer adds
// from a GitHub review links here: the note, where in the repository it applies, who it is by, and
// what you may do with it, as the project's Knowledge tab has it (NoteRow).
import { useMemo, useState } from 'react';
import { toast } from '../../../vendor/mypi-client/apps/web/src/ui/Toast.js';
import { api, part } from './api.js';
import { useLoad } from './hooks.js';
import { NoteRow } from './NoteRow.js';
import { to } from './routes.js';
import type { NoteResult, NoteView, ProjectDetail } from './types.js';
import { Waiting } from './ui.js';

interface Props {
  detail: ProjectDetail;
  uid: string;
  onChanged: () => void;
}
export function NotePage({ detail, uid, onChanged }: Props) {
  const { project, team, members } = detail;
  const note = useLoad(
    () => api.get<{ note: NoteView }>(`projects/${part(project.id)}/notes/${part(uid)}`),
    `note:${project.id}:${uid}`,
  );
  const [gone, setGone] = useState(false);
  const names = useMemo(() => new Map(members.map((m) => [m.id, m.name])), [members]);
  const who = { owner: project.role === 'owner', personal: team.personal };
  const back = (
    <p className="small">
      <a href={to.notes(project.id)}>← All notes in this project</a>
    </p>
  );
  // A change shows at once; a deleted note leaves the page saying so.
  const onResult = (_old: NoteView, result: NoteResult, message?: string) => {
    if (result.deleted || !result.note) setGone(true);
    else note.set({ note: result.note });
    if (message) {
      toast(message);
      onChanged();
    }
  };
  if (!note.data)
    return (
      <>
        {back}
        <Waiting error={note.error} retry={() => void note.reload()} />
      </>
    );
  const shown = note.data.note;
  if (gone)
    return (
      <>
        {back}
        <p className="muted">This note was deleted.</p>
      </>
    );
  const author = shown.mine ? 'you' : shown.author.name;
  const rule = shown.type === 'convention';
  // A convention in a team is a "team rule" on screen (0.34); the type keeps its name.
  const what = rule ? (team.personal ? 'A rule' : 'A team rule') : 'A note';
  // Where it applies is under its text (NoteRow); a note with no places applies everywhere.
  const everywhere = shown.paths?.length
    ? ''
    : `Applies ${project.remote.startsWith('handbook:') ? 'in every project of the team' : 'everywhere in this project'}. `;
  const whose = shown.mine ? 'Only you' : `Only ${shown.author.name}`;
  return (
    <section className="note-page" aria-labelledby="note-page-title">
      {back}
      <h2 id="note-page-title">
        {what} by {author}
      </h2>
      <p className="small muted">
        {everywhere}
        {rule
          ? `${whose} can change its words and where it applies.`
          : `${whose} can change its words.`}
      </p>
      <ul className="notes">
        <NoteRow note={shown} project={project.id} who={who} names={names} onResult={onResult} />
      </ul>
    </section>
  );
}
