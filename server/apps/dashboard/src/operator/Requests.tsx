// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Operator → Reach out (0.35.1): what people wrote through the form, newest first. An operator answers from
// their own mailbox: the text is ready to copy, with a code in it when one was made.
import { useRef, useState } from 'react';
import { toast } from '../../../../vendor/mypi-client/apps/web/src/ui/Toast.js';
import { api, part } from '../api.js';
import { day, plural } from '../format.js';
import { useAction, useApp, useLoad } from '../hooks.js';
import type { ContactRequest, WhoRunsIt } from '../types.js';
import { Ago, ConfirmButton, ErrorNote, Section, Waiting } from '../ui.js';
import { CODE_DAYS, mailLink, replyText } from './reply.js';

/** The answer as text, to change here and copy. */
function Reply({
  request,
  code,
  who,
}: {
  request: ContactRequest;
  code: string;
  /** Who gives the agreement for a larger team on its own server, and whose law holds. */
  who: WhoRunsIt | undefined;
}) {
  const { me } = useApp();
  const ready = replyText(request, code, me.server.url, who);
  // What was changed here stays, until a code is made: then the text begins anew with it.
  const [typed, setTyped] = useState<{ for: string; text: string } | null>(null);
  const text = typed?.for === ready ? typed.text : ready;
  const area = useRef<HTMLTextAreaElement>(null);
  const [state, setState] = useState('');
  const copy = async () => {
    area.current?.select();
    try {
      await navigator.clipboard.writeText(text);
      setState('Copied.');
    } catch {
      setState('Selected. Press Ctrl+C to copy.');
    }
  };
  return (
    <div className="stack">
      <label className="field">
        <span className="field-label">Answer to {request.email}</span>
        <textarea
          ref={area}
          rows={Math.min(16, text.split('\n').length + 1)}
          value={text}
          onChange={(event) => setTyped({ for: ready, text: event.target.value })}
        />
      </label>
      <div className="actions">
        <button className="primary" onClick={() => void copy()}>
          Copy
        </button>
        <a className="button" href={mailLink(request, text)}>
          Open in my mail program
        </a>
      </div>
      <span className="small muted" role="status">
        {state}
      </span>
    </div>
  );
}
function Request({
  request,
  closed,
  who,
  onChanged,
}: {
  request: ContactRequest;
  who: WhoRunsIt | undefined;
  /** New accounts are closed: a code would not work now. */
  closed: boolean;
  onChanged: () => Promise<void>;
}) {
  const action = useAction();
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('');
  const at = `admin/contacts/${part(request.id)}`;
  const mark = (answered: boolean) =>
    void action.run(async () => {
      await api.post(at, { answered });
      await onChanged();
    });
  const remove = () =>
    void action.run(async () => {
      await api.del(at);
      toast('Deleted.');
      await onChanged();
    });
  const makeCode = () =>
    void action.run(async () => {
      const made = await api.post<{ code: string }>('admin/codes', {
        label: `${request.name}, ${request.company}`.slice(0, 80),
        uses: 1,
        days: CODE_DAYS,
      });
      setCode(made.code);
      setOpen(true);
    });
  return (
    <li className="card request">
      <p className="request-top">
        <strong>{request.name}</strong>
        <span>{request.company}</span>
        <span className="small muted">
          <Ago at={request.created} />
        </span>
      </p>
      <p className="small muted">
        {request.email} · {request.people} people · {request.place}
      </p>
      {request.message && <blockquote className="quote">{request.message}</blockquote>}
      <div className="actions">
        <button aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Hide the answer' : 'Write an answer'}
        </button>
        {!code && (
          <button aria-disabled={action.busy} onClick={makeCode}>
            Make a code
          </button>
        )}
        <button aria-disabled={action.busy} onClick={() => mark(!request.answered)}>
          {request.answered ? 'Not answered' : 'Answered'}
        </button>
        <ConfirmButton
          label="Delete"
          question="Delete this request?"
          yes="Yes, delete it"
          danger
          busy={action.busy}
          onConfirm={remove}
        />
      </div>
      {code && (
        <p className="small" role="status">
          The code is {code}. It makes one account within {CODE_DAYS} days, and is shown only here.
          {closed && ' New accounts are closed, so it works only once you change that below.'}
        </p>
      )}
      <ErrorNote text={action.error} />
      {open && <Reply request={request} code={code} who={who} />}
      {request.answered && (
        <p className="small muted">Answered on {day(request.answered)}. It goes 90 days later.</p>
      )}
    </li>
  );
}
export function Requests({ closed, who }: { closed: boolean; who: WhoRunsIt | undefined }) {
  const loaded = useLoad(
    () => api.get<{ contacts: ContactRequest[] }>('admin/contacts'),
    'contacts',
  );
  const all = loaded.data?.contacts;
  const list = (requests: ContactRequest[], label: string) => (
    <ul className="cards" aria-label={label}>
      {requests.map((request) => (
        <Request
          key={request.id}
          request={request}
          closed={closed}
          who={who}
          onChanged={loaded.reload}
        />
      ))}
    </ul>
  );
  const waiting = all?.filter((request) => !request.answered) ?? [];
  const answered = all?.filter((request) => request.answered) ?? [];
  return (
    <Section title="Reach out">
      {!all ? (
        <Waiting error={loaded.error} retry={() => void loaded.reload()} />
      ) : (
        <>
          <p className="muted small">
            {waiting.length ? `${plural(waiting.length, 'request')} without an answer. ` : ''}
            This server sends no mail: answer from your own mailbox. Only operators see this.
          </p>
          {waiting.length > 0 && list(waiting, 'Requests')}
          {answered.length > 0 && (
            <details>
              <summary>Answered ({answered.length})</summary>
              {list(answered, 'Answered requests')}
            </details>
          )}
          {!all.length && <p className="muted small">Nobody has written yet.</p>}
        </>
      )}
    </Section>
  );
}
