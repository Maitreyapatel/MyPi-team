// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Invite people to MyPi Cloud itself: a link that makes an account, with no team or project.
// Each person may invite a few (the server keeps the count and says when there is no room).
import { useState, type FormEvent } from 'react';
import { toast } from '../../../vendor/mypi-client/apps/web/src/ui/Toast.js';
import { api, part } from './api.js';
import { day, expiry } from './format.js';
import { useAction, useApp, useLoad } from './hooks.js';
import type { InviteLink } from './types.js';
import { ConfirmButton, CopyField, ErrorNote, Section, Used, Waiting } from './ui.js';

interface Quota {
  used: number;
  limit: number;
  /** Operators are not held to the limit (they still see it). */
  exempt: boolean;
}
interface Mine {
  quota: { personal: Quota; team: Quota };
  invites: {
    id: string;
    created: number;
    expires: number;
    used: number | null;
    joined: string | null;
  }[];
}
const DAYS = [1, 3, 7, 14, 30];
export function InvitePeople() {
  const { me } = useApp();
  const [days, setDays] = useState(7);
  const [made, setMade] = useState<InviteLink | null>(null);
  const mine = useLoad(() => api.get<Mine>('invites'), 'my-invites');
  const action = useAction();
  if (me.server.mode !== 'cloud') return null;
  const create = (event: FormEvent) => {
    event.preventDefault();
    void action.run(async () => {
      setMade(await api.post<InviteLink>('invites', { days }));
      await mine.reload();
    });
  };
  const cancel = (id: string) =>
    void action.run(async () => {
      await api.del(`invites/${part(id)}`);
      if (made?.id === id) setMade(null);
      toast('Invite cancelled. Its link no longer works.');
      await mine.reload();
    });
  const quota = mine.data?.quota;
  const full = !!quota && !quota.personal.exempt && quota.personal.used >= quota.personal.limit;
  return (
    <Section title="Invite people">
      {!mine.data || !quota ? (
        <Waiting error={mine.error} retry={() => void mine.reload()} />
      ) : (
        <>
          <Used label="People" used={quota.personal.used} most={quota.personal.limit} />
          <Used label="Team and project invites" used={quota.team.used} most={quota.team.limit} />
          <p className="muted small">
            An invite link makes one account, with nothing shared yet. To work together, invite from
            a team’s Invites tab instead (those count as team invites). A link that expires unused,
            or that you cancel, frees its place.
            {quota.personal.exempt && ' You run this server, so the limits do not stop you.'}
          </p>
          <form className="form-row" onSubmit={create}>
            <label htmlFor="person-days" className="field-label">
              Works for
            </label>
            <select
              id="person-days"
              value={days}
              onChange={(event) => setDays(Number(event.target.value))}
            >
              {DAYS.map((n) => (
                <option key={n} value={n}>
                  {n === 1 ? '1 day' : `${n} days`}
                </option>
              ))}
            </select>
            <button className="primary" aria-disabled={action.busy || full}>
              Create invite link
            </button>
          </form>
          <ErrorNote text={action.error} />
          {made && (
            <div className="card kept made">
              <CopyField label="New invite link" value={made.link} />
              <p className="small">
                Copy it now. It is shown only once, and it expires on {day(made.expires)}.
              </p>
            </div>
          )}
          {mine.data.invites.length > 0 && (
            <ul className="rows" aria-label="Your invites">
              {mine.data.invites.map((invite) => (
                <li key={invite.id} className="row">
                  <span className="row-main">
                    <strong>
                      {invite.used ? `${invite.joined ?? 'Someone'} joined` : 'Open link'}
                    </strong>
                    <span className="small muted">
                      Made on {day(invite.created)}
                      {invite.used
                        ? ` · joined on ${day(invite.used)}`
                        : ` · ${expiry(invite.expires)}`}
                    </span>
                  </span>
                  {!invite.used && (
                    <span className="row-side">
                      <ConfirmButton
                        label="Cancel"
                        question="Cancel this invite?"
                        yes="Yes, cancel it"
                        small
                        busy={action.busy}
                        onConfirm={() => cancel(invite.id)}
                      />
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Section>
  );
}
