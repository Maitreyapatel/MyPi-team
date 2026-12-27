// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Invite links of a team: make one (shown once), see the open ones, cancel one.
import { useState, type FormEvent } from 'react';
import { toast } from '../../../vendor/mypi-client/apps/web/src/ui/Toast.js';
import { api, part } from './api.js';
import { day, expiry, when } from './format.js';
import { useAction } from './hooks.js';
import type { InviteLink, OpenInvite, TeamDetail, TeamWorkspace } from './types.js';
import { ConfirmButton, CopyField, ErrorNote, Section, Used, WithReachOut } from './ui.js';

const DAYS = [1, 3, 7, 14, 30];
interface Props {
  team: TeamWorkspace;
  invites: OpenInvite[];
  /** On MyPi Cloud: how many people the team has, and may have. */
  size?: TeamDetail['size'] | undefined;
  onChanged: () => void;
}
export function Invites({ team, invites, size, onChanged }: Props) {
  const [role, setRole] = useState('member');
  const [days, setDays] = useState(7);
  const [made, setMade] = useState<InviteLink | null>(null);
  const action = useAction();
  const base = `teams/${part(team.id)}/invites`;
  const create = (event: FormEvent) => {
    event.preventDefault();
    void action.run(async () => {
      setMade(await api.post<InviteLink>(base, { role, days }));
      onChanged();
    });
  };
  const cancel = (invite: OpenInvite) =>
    void action.run(async () => {
      await api.del(`${base}/${part(invite.id)}`);
      if (made?.id === invite.id) setMade(null);
      toast('Invite cancelled. Its link no longer works.');
      onChanged();
    });
  // Said here, before someone runs into it: a link into a full team lets nobody in.
  const full = !!size?.full;
  return (
    <Section title="Invite links">
      {size && (
        <Used
          label="People in this team"
          used={size.n}
          most={size.most}
          says={`${size.n} of ${size.most}`}
        />
      )}
      {size?.full && (
        <p className="notice warn" role="status">
          <WithReachOut text={size.full} />
        </p>
      )}
      <p className="muted small">
        Send a link to one person. It works once.{' '}
        {team.open === false
          ? `Whoever opens it joins ${team.name}. They see a project once someone invites them to it.`
          : `Whoever opens it joins ${team.name} and can see its projects.`}
      </p>
      <form className="form-row" onSubmit={create}>
        <label htmlFor="invite-role" className="field-label">
          Joins as
        </label>
        <select id="invite-role" value={role} onChange={(event) => setRole(event.target.value)}>
          <option value="member">member</option>
          <option value="admin">admin (can invite and remove people)</option>
        </select>
        <label htmlFor="invite-days" className="field-label">
          Works for
        </label>
        <select
          id="invite-days"
          value={days}
          onChange={(event) => setDays(Number(event.target.value))}
        >
          {DAYS.map((n) => (
            <option key={n} value={n}>
              {n === 1 ? '1 day' : `${n} days`}
            </option>
          ))}
        </select>
        <button className="primary" disabled={full} aria-disabled={action.busy}>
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
      {invites.length ? (
        <ul className="rows" aria-label="Open invite links">
          {invites.map((invite) => (
            <li key={invite.id} className="row">
              <span className="row-main">
                <strong>Joins as {invite.role}</strong>
                <span className="small muted" title={when(invite.expires)}>
                  Made {invite.by ? `by ${invite.by}` : 'on the server'} on {day(invite.created)} ·{' '}
                  {expiry(invite.expires)}
                </span>
              </span>
              <span className="row-side">
                <ConfirmButton
                  label="Cancel"
                  question="Cancel this invite?"
                  yes="Yes, cancel it"
                  small
                  busy={action.busy}
                  onConfirm={() => cancel(invite)}
                />
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted small">No open invite links.</p>
      )}
    </Section>
  );
}
