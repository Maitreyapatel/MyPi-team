// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// A thread with a teammate (0.35, `#/threads/<id>`): who said what, a person or their MyPi, with what each
// answer came from, and a box for your own words. The client's own page (vendored people/Thread.tsx)
// with the server's data. A draft is only on its person's computer: this page says where one may
// be, in the same words whether or not there is one. What was typed stays until it was sent.
import { useCallback, useEffect, useRef } from 'react';
import {
  threadHead,
  threadWord,
} from '../../../../vendor/mypi-client/apps/web/src/people/model.js';
import {
  LeftWords,
  Message,
  OwnWordsForm,
  Problem,
  Sure,
  Where,
} from '../../../../vendor/mypi-client/apps/web/src/people/parts.js';
import {
  sentTyped,
  setTyped,
  useTyped,
} from '../../../../vendor/mypi-client/apps/web/src/people/typed.js';
import { toast } from '../../../../vendor/mypi-client/apps/web/src/ui/Toast.js';
import { ago } from '../../../../vendor/mypi-client/apps/web/src/util.js';
import { WordBadge } from '../../../../vendor/mypi-client/apps/web/src/words.js';
import type {
  ThreadLine,
  ThreadMessageView,
} from '../../../../vendor/mypi-client/packages/shared/src/types.js';
import { cleanLines } from '../../../../vendor/mypi-protocol/src/agent.js';
import { api, orGone, part } from '../api.js';
import { go, useAction, useApp, useEvery, useLoad, useTitle } from '../hooks.js';
import { to } from '../routes.js';
import { useTodayState } from '../today/load.js';
import type { ThreadPage as Page } from '../types.js';
import { ErrorNote, Waiting } from '../ui.js';
import { YourComputer } from './computers.js';
import { arrived, EVERY, lineOf, mayHaveDraft, messagesOf, sendId } from './model.js';

/** While an answer is on its way, the page looks this often. */
const SOON = 5_000;
const ownKey = (thread: string) => `own:${thread}`;

/** Your own words: an answer, or more to what you asked. It is always here, and empty until you write. */
function OwnWords({ line, act }: { line: ThreadLine; act: Act }) {
  const { id, mine, needsYou, with: who } = line;
  const key = ownKey(id);
  const [typed, setText] = useTyped(key);
  const text = typed?.text ?? '';
  const action = useAction();
  const send = () =>
    void action.run(async () => {
      const body = { text: cleanLines(text), via: 'person' };
      await act(
        () => api.post(`threads/${part(id)}/messages`, { id: sendId('tm', key, body), ...body }),
        true,
      );
      arrived(key);
      sentTyped(key, text);
      toast(`Sent to ${who.name}.`);
    });
  return (
    <OwnWordsForm
      label={needsYou ? 'Your answer' : `Write to ${who.name}`}
      placeholder={
        mine ? 'More about it, or another question' : `Only what you write here goes to ${who.name}`
      }
      text={text}
      onText={(next) => setText(next ? { text: next } : null)}
      onSend={send}
      busy={action.busy}
      error={action.error}
    />
  );
}
/** Where work for a teammate is, for the person who was asked. What they do next is at their computer. */
const STAGE: Partial<Record<string, string>> = {
  passed: 'Nothing starts unless you say so.',
  waiting: 'Nothing starts unless you say so.',
  working: 'Your MyPi is working on it. Watch it, or stop it, on',
  checked: 'The work passed its check. See it, and open the pull request, on',
  failed: 'The work did not pass its check. See why on',
};
function Work({ line: t, onNo }: { line: ThreadLine; onNo: () => Promise<unknown> }) {
  const words = STAGE[t.state];
  if (t.kind !== 'work' || t.mine || !words || (t.state === 'waiting' && !t.needsYou)) return null;
  return (
    <div className="work-ask">
      <p>
        {words}
        {!t.needsYou && (
          <>
            {' '}
            <YourComputer route="threads/get" hash={to.thread(t.id)} />.
          </>
        )}
      </p>
      {(t.needsYou || t.state === 'checked') && (
        <Sure label="Not now" question={`Tell ${t.with.name} “Not now”?`} onYes={onNo} />
      )}
    </div>
  );
}
/** Do something to the thread, then show it as it is. `said`: the keyboard goes to what was said. */
type Act = (work: () => Promise<unknown>, said?: boolean) => Promise<void>;

export function ThreadPage({ id }: { id: string }) {
  const { me } = useApp();
  const thread = useLoad(() => orGone(api.get<Page>(`threads/${part(id)}`)), `thread:${id}`);
  const { data, reload } = thread;
  const page = data && !('gone' in data) ? data : null;
  const line = page && lineOf(page, me.user.id, me.teams);
  useEvery(line?.state === 'waiting' ? SOON : EVERY, () => void reload());
  useTitle(line ? threadHead(line) : 'People');
  const [own] = useTyped(ownKey(id));
  const action = useAction();
  const messages = useRef<HTMLOListElement>(null);
  const { reload: readToday } = useTodayState();
  /** Today lists threads too. In a moment, so a computer that is online has heard of it as well. */
  const news = useCallback(() => void setTimeout(() => void readToday(), 1000), [readToday]);
  const act: Act = async (work, said = false) => {
    await work();
    await reload();
    news();
    if (said)
      requestAnimationFrame(() =>
        [...(messages.current?.querySelectorAll<HTMLElement>('[data-message]') ?? [])]
          .at(-1)
          ?.focus(),
      );
  };
  // Read: it is no news any more, here and on every computer of yours.
  const unread = page?.unread === true;
  const seq = page?.seq;
  useEffect(() => {
    if (!unread) return;
    const looked = () => {
      void reload();
      news();
    };
    void api.post(`threads/${part(id)}/seen`, { seq }).then(looked, () => {});
  }, [unread, seq, id, reload, news]);
  const people = <a href={to.people()}>People</a>;
  if (!page || !line)
    return (
      <section className="people">
        {(data || thread.error) && <p className="crumb small">{people}</p>}
        {data && 'gone' in data ? (
          <p className="notice warn">{data.gone}</p>
        ) : (
          <Waiting error={thread.error} retry={() => void reload()} />
        )}
        {own && <LeftWords text={own.text} onClear={() => setTyped(ownKey(id), null)} />}
      </section>
    );
  const { with: who } = line;
  const nameOf = (m: ThreadMessageView) => (m.mine ? me.user.name : who.name);
  const forget = () =>
    action.run(async () => {
      await api.del(`threads/${part(id)}`);
      setTyped(ownKey(id), null);
      toast('Deleted, for both of you.');
      news();
      go(to.person(who.id));
    });
  return (
    <section className="people thread">
      <header className="thread-head">
        <p className="crumb small">
          {people} <span aria-hidden="true">›</span> <a href={to.person(who.id)}>{who.name}</a>
        </p>
        <h1>{threadHead(line)}</h1>
        <p className="thread-sub">
          <WordBadge word={threadWord(line)} />
          <span className="muted">
            {[line.team.name, line.project && `about ${line.project.name}`, ago(line.created)]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </p>
      </header>
      <ErrorNote text={thread.error} />
      <ol className="said-list" ref={messages} aria-label="Messages" aria-live="polite">
        {messagesOf(page, me.user.id).map((m) => (
          <Message
            key={m.id}
            message={m}
            name={nameOf(m)}
            work={line.kind === 'work'}
            actions={
              m.canTakeBack && (
                <Sure
                  loses
                  look="link small"
                  label="Take back"
                  question={`Take this back? ${who.name} will no longer see it.`}
                  yes="Take back"
                  onYes={() =>
                    action.run(async () => {
                      await act(() => api.del(`threads/${part(id)}/messages/${part(m.id)}`));
                      toast('Taken back.');
                    })
                  }
                />
              )
            }
          />
        ))}
        <Where line={line} />
      </ol>
      <Work
        line={line}
        onNo={() =>
          action.run(() =>
            act(() =>
              api.post(`threads/${part(id)}/state`, { from: line.state, state: 'declined' }),
            ),
          )
        }
      />
      {mayHaveDraft(page, me.user.id) && (
        <p className="notice small">
          Your MyPi may have a {line.kind === 'work' ? 'plan' : 'draft'} on{' '}
          <YourComputer route="threads/get" hash={to.thread(id)} />.
        </p>
      )}
      {line.state !== 'closed' && <OwnWords line={line} act={act} />}
      <Problem>{action.error}</Problem>
      <footer className="thread-foot actions">
        <Sure
          loses
          look="danger"
          label="Delete thread"
          question={
            own
              ? `Delete this thread for you and ${who.name}, with what you typed here? It cannot be undone.`
              : `Delete this thread for you and ${who.name}? It cannot be undone.`
          }
          yes="Delete"
          onYes={forget}
        />
      </footer>
    </section>
  );
}
