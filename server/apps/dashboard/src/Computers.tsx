// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Account → Computers: each signed-in computer once, with the memories on it you can use from
// here (remote use), whether this browser is paired with them, and signing a computer out.
import { useEffect, useState } from 'react';
import { toast } from '../../../vendor/mypi-client/apps/web/src/ui/Toast.js';
import type { LinkView } from '../../../vendor/mypi-protocol/src/remote.js';
import { api, part } from './api.js';
import { allTrusted, forgetBrowser, type Trusted } from './computer/keys.js';
import { setupCommands } from './format.js';
import { useAction, useApp, useLoad } from './hooks.js';
import { computerName, deviceName } from './shell.js';
import { useMakeDefault } from './start/Start.js';
import type { Device } from './types.js';
import { Ago, ConfirmButton, CopyField, ErrorNote, Section, Waiting } from './ui.js';

type Computer = Device & { memories: LinkView[] };
/** Whether a computer runs a MyPi from before remote use (0.17). */
const olderThan017 = (client: string | null) => {
  const m = /^mypi\/(\d+)\.(\d+)\./.exec(client ?? '');
  return !client || (!!m && Number(m[1]) === 0 && Number(m[2]) < 17);
};
function Memory({ view, paired }: { view: LinkView; paired: boolean }) {
  const { me } = useApp();
  const makeDefault = useMakeDefault();
  // Where MyPi Cloud starts work (0.39): one of them, for every browser of yours.
  const isDefault = me.defaultComputer === view.id;
  return (
    <li className="row">
      <span className="row-main">
        <span>
          <span className={view.online ? 'side-dot on' : 'side-dot'} aria-hidden="true" />{' '}
          {view.memory || 'Personal'}
        </span>
        <span className="small muted">
          {view.online ? (
            'online'
          ) : (
            <>
              offline · last seen <Ago at={view.lastSeen} />
            </>
          )}
          {view.mode === 'view' && ' · viewing only'}
          {isDefault && ' · your default, where work starts'}
        </span>
      </span>
      <span className="row-side">
        {!isDefault && view.mode !== 'off' && (
          <button
            className="small link"
            onClick={() => void makeDefault({ link: view.id, name: computerName(view) })}
          >
            Make default
          </button>
        )}
        {view.mode === 'off' ? (
          <span className="small muted">
            Off. Turn it on there: <code>mypi remote on</code>
          </span>
        ) : paired ? (
          <a className="button small primary" href={`/app/computer/${encodeURIComponent(view.id)}`}>
            Open
          </a>
        ) : (
          <a className="button small" href={`/app/pair?for=${encodeURIComponent(view.id)}`}>
            Pair this browser
          </a>
        )}
      </span>
    </li>
  );
}
export function Computers() {
  const { me } = useApp();
  const list = useLoad(
    () => api.get<{ remote: boolean; computers: Computer[] }>('computers'),
    'computers',
  );
  const [paired, setPaired] = useState<Trusted[] | null>(null);
  useEffect(() => {
    void allTrusted().then(setPaired, () => setPaired([]));
  }, []);
  const action = useAction();
  const signOut = (device: Device) =>
    void action.run(async () => {
      await api.del(`devices/${part(device.id)}`);
      toast(`${deviceName(device.label)} is signed out.`);
      await list.reload();
    });
  const trusted = new Map((paired ?? []).map((p) => [p.link, p.computerKey]));
  const { install, signIn } = setupCommands(me.server);
  return (
    <div className="stack-lg">
      <Section title="Your computers">
        <ErrorNote text={action.error} />
        {!list.data ? (
          <Waiting error={list.error} retry={() => void list.reload()} />
        ) : list.data.computers.length ? (
          <ul className="computers">
            {list.data.computers.map((device) => (
              <li key={device.id} className="card computer-card">
                <div className="computer-head">
                  <span className="row-main">
                    <strong>{deviceName(device.label)}</strong>
                    <span className="small muted">
                      {device.client ? device.client.replace(/^mypi\//, 'MyPi ') : 'MyPi'} · used{' '}
                      <Ago at={device.used} />
                    </span>
                  </span>
                  <ConfirmButton
                    label="Sign out"
                    question={`Sign ${deviceName(device.label)} out? It stops syncing until you sign it in again.`}
                    yes="Yes, sign it out"
                    small
                    busy={action.busy}
                    onConfirm={() => signOut(device)}
                  />
                </div>
                {device.memories.length ? (
                  <ul className="rows">
                    {device.memories.map((view) => (
                      <Memory
                        key={view.id}
                        view={view}
                        paired={trusted.get(view.id) === view.key}
                      />
                    ))}
                  </ul>
                ) : (
                  list.data?.remote && (
                    <p className="small muted">
                      {olderThan017(device.client) ? (
                        <>
                          To use it from here, update MyPi there: <code>mypi upgrade</code>
                        </>
                      ) : (
                        <>
                          To use it from here, run <code>mypi remote on</code> there.
                        </>
                      )}
                    </p>
                  )
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">No computer is signed in yet.</p>
        )}
      </Section>
      <Section title="Add a computer">
        <p className="muted small">
          Run {install ? 'these in its terminal' : 'this in its terminal'}.
        </p>
        {install && <CopyField label="1. Install MyPi" value={install} />}
        <CopyField label={install ? '2. Sign it in' : 'Sign it in'} value={signIn} />
      </Section>
      {!!paired?.length && (
        <Section title="This browser">
          <p className="muted small">
            Paired with {paired.length === 1 ? 'one memory' : `${paired.length} memories`}.
            Forgetting it here means pairing again to use them.
          </p>
          <div>
            <ConfirmButton
              label="Forget this browser"
              question="Forget this browser's pairing on every computer?"
              yes="Yes, forget it"
              busy={false}
              onConfirm={() =>
                void forgetBrowser().then(() => {
                  setPaired([]);
                  void list.reload();
                })
              }
            />
          </div>
        </Section>
      )}
    </div>
  );
}
