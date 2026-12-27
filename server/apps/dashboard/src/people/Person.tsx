// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// A teammate (0.35, `#/people/<id>`): your threads with them, what they shared where you both read, and
// the box to ask their MyPi or to request work from them. The client's own page (vendored
// people/Person.tsx) with the server's data.
import { useState } from 'react';
import { takesWords, whose } from '../../../../vendor/mypi-client/apps/web/src/people/model.js';
import {
  AskForm,
  Mark,
  QuotedNote,
  ThreadRows,
  type AskWhat,
} from '../../../../vendor/mypi-client/apps/web/src/people/parts.js';
import { sentTyped, useTyped } from '../../../../vendor/mypi-client/apps/web/src/people/typed.js';
import { cleanLines } from '../../../../vendor/mypi-protocol/src/agent.js';
import { api, orGone, part } from '../api.js';
import { go, useAction, useApp, useEvery, useLoad, useTitle } from '../hooks.js';
import { to } from '../routes.js';
import type { PersonView, ThreadPage } from '../types.js';
import { ErrorNote, Waiting } from '../ui.js';
import { addressOf, arrived, EVERY, lineOf, sendId } from './model.js';

/** Where a teammate's box keeps what was typed, until it was sent. */
export const askKey = (person: string) => `ask:${person}`;
/** The threads shown at first. */
const LATEST = 8;

/**
 * Ask their MyPi, or request work. What is typed stays until it was sent, also on another page. A
 * question they cannot be asked says so in the box's place.
 */
function AskBox({ person }: { person: PersonView }) {
  const { id, name } = person;
  const key = askKey(id);
  const [typed, setTyped] = useTyped(key);
  const text = typed?.text ?? '';
  const [sending, setSending] = useState<AskWhat['kind']>('ask');
  const action = useAction();
  const teams = person.teams
    .filter((t) => t.on)
    .map(({ team, work, projects }) => ({ ...team, work, projects }));
  const send = ({ kind, team, project, typed: byHand }: AskWhat) => {
    setSending(kind);
    const about = byHand ? addressOf(project) : project;
    const body = { to: id, kind, text: cleanLines(text), ...(about && { project: about }) };
    void action.run(async () => {
      const { id: thread } = await api.post<ThreadPage>(`teams/${part(team)}/threads`, {
        id: sendId('th', key, { team, ...body }),
        ...body,
      });
      arrived(key);
      sentTyped(key, text);
      go(to.thread(thread));
    });
  };
  return (
    <AskForm
      name={name}
      teams={teams}
      text={text}
      onText={(next) => setTyped(next ? { text: next } : null)}
      onSend={send}
      busy={action.busy ? sending : null}
      error={action.error}
    />
  );
}
export function PersonPage({ id }: { id: string }) {
  const { me } = useApp();
  const person = useLoad(() => orGone(api.get<PersonView>(`people/${part(id)}`)), `person:${id}`);
  useEvery(EVERY, () => void person.reload());
  const [all, setAll] = useState(false);
  const { data, error } = person;
  useTitle(data && 'name' in data ? data.name : 'People');
  const crumb = (
    <p className="crumb small">
      <a href={to.people()}>People</a>
    </p>
  );
  if (!data || 'gone' in data)
    return (
      <section className="people">
        {(data || error) && crumb}
        {data ? (
          <p className="notice warn">{data.gone}</p>
        ) : (
          <Waiting error={error} retry={() => void person.reload()} />
        )}
      </section>
    );
  if (data.you)
    return (
      <section className="people">
        {crumb}
        <p className="notice">
          That is you. <a href={to.yourMyPi()}>Your MyPi</a> has its own page.
        </p>
      </section>
    );
  const { name, teams, shared, more } = data;
  const threads = data.threads.map((t) => lineOf(t, me.user.id, me.teams));
  const places = [...new Set(shared.map((n) => n.project.id))];
  return (
    <section className="people person">
      <header className="person-head">
        {crumb}
        <div className="person-name">
          <Mark name={name} />
          <h1>{name}</h1>
        </div>
        {teams.map((t) => (
          <p key={t.team.id} className="muted">
            {t.team.name} · <span className={t.on ? 'good' : undefined}>{takesWords(t)}</span>
          </p>
        ))}
        <ErrorNote text={error} />
      </header>
      <div className="person-parts">
        <section className="today-part" aria-labelledby="person-threads">
          <h2 id="person-threads">Your threads</h2>
          {threads.length ? (
            <>
              <ThreadRows threads={all ? threads : threads.slice(0, LATEST)} hrefOf={to.thread} />
              {!all && threads.length > LATEST && (
                <p>
                  <button className="link small" onClick={() => setAll(true)}>
                    Show the older ones
                  </button>
                </p>
              )}
            </>
          ) : (
            <p className="muted">None yet.</p>
          )}
        </section>
        <section className="today-part" aria-labelledby="person-shared">
          <h2 id="person-shared">What {name} shared</h2>
          {shared.length ? (
            <>
              <ul className="shared-notes">
                {shared.map((n) => (
                  <li key={`${n.project.id} ${n.uid}`}>
                    <a href={to.note(n.project.id, n.uid)}>
                      <QuotedNote text={n.text} project={n.project.name} at={n.at} />
                    </a>
                  </li>
                ))}
              </ul>
              {more && places.length === 1 && (
                <p className="small">
                  <a href={to.notes(places[0]!)}>More in {shared[0]!.project.name}</a>
                </p>
              )}
            </>
          ) : (
            <p className="muted">
              {teams.some((t) => t.projects.length)
                ? 'Nothing yet, in the projects you are both in.'
                : `You and ${name} are in no project together. ${whose(name)} MyPi can still answer you.`}
            </p>
          )}
        </section>
      </div>
      <div className="ask-place">
        <AskBox person={data} />
      </div>
    </section>
  );
}
