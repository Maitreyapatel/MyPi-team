// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// A computer's page in the cloud: the same app as `mypi ui`, with its data from that computer
// through the server, signed by this browser's paired key. The client draws the shell around it,
// with the cloud's places, computers and account in its frame (one React root). Before the page
// opens (no such computer, remote use off, a browser to pair, the computer offline), a panel shows
// in the same shell, drawn here with the dashboard's model.
import type { ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { mountMyPi, type Mounted } from '../../../../vendor/mypi-client/apps/web/src/app.js';
import { Shell } from '../../../../vendor/mypi-client/apps/web/src/shell/Shell.js';
import { watchTheme } from '../../../../vendor/mypi-client/apps/web/src/theme/theme.js';
import type { LinkView, PresenceFrame } from '../../../../vendor/mypi-protocol/src/remote.js';
import { cloudFrame, cloudModel, computerName, serverName } from '../shell.js';
import type { Me } from '../types.js';
import { trusted } from './keys.js';
import { ago } from './panel.js';
import { openStream, relayHost } from './relay.js';
import './computer.css';

// From the start: the panels shown before the computer's page mounts follow the theme too.
watchTheme();
const root = document.getElementById('root')!;
const link = decodeURIComponent(location.pathname.split('/')[3] ?? '');
let me: Me | null = null;
let views: LinkView[] = [];
let panels: Root | null = null;
let shown: ReactNode[] = [];
/** Show a panel in the cloud's shell, in place of the computer's page. */
function panel(...children: ReactNode[]) {
  shown = children;
  panels ??= createRoot(root);
  const model = cloudModel({
    me,
    views,
    projects: null,
    today: null,
    route: { page: 'missing' },
    here: link,
  });
  panels.render(
    <Shell model={model}>
      <div className="cloud-panel">{children}</div>
    </Shell>,
  );
}

async function start() {
  if (!window.isSecureContext)
    return panel(
      <h1 key="h">This needs https</h1>,
      <p key="p">Open this server through its https address to use your computers from here.</p>,
    );
  const [res, who] = await Promise.all([
    fetch('/app/api/links', { credentials: 'same-origin' }),
    fetch('/app/api/me', { credentials: 'same-origin' }),
  ]);
  if (res.status === 401 || who.status === 401)
    // Back to the same place after signing in (an alert opens Today here): the # part goes along.
    return location.assign(`/signin?next=${encodeURIComponent(location.pathname)}${location.hash}`);
  if (who.ok) me = (await who.json()) as Me;
  views = ((await res.json().catch(() => ({}))) as { links?: LinkView[] }).links ?? [];
  const view = views.find((v) => v.id === link);
  if (!view)
    return panel(
      <h1 key="h">No such computer</h1>,
      <p key="p">
        It may have been signed out. <a href="/app#/account/computers">Your computers</a>
      </p>,
    );
  const name = computerName(view);
  document.title = `${name} · ${serverName(me)}`;
  if (view.mode === 'off')
    return panel(
      <h1 key="h">Remote use is off on {name}</h1>,
      <p key="p">
        Turn it on at that computer: <code>mypi remote on</code>
      </p>,
    );
  const mine = await trusted(view.id).catch(() => undefined);
  if (!mine || mine.computerKey !== view.key)
    return panel(
      <h1 key="h">Pair this browser with {name}</h1>,
      <p key="p">
        Each browser is paired once, at the computer. Only paired browsers read its memory or start
        anything there.
      </p>,
      <div key="a" className="cloud-actions">
        <a className="button primary" href={`/app/pair?for=${encodeURIComponent(view.id)}`}>
          Pair this browser
        </a>
      </div>,
    );
  const stream = openStream();
  let app: Mounted | null = null;
  const frame = () => cloudFrame(me, views, link);
  // The rail's dots follow every computer, this one too.
  stream.on('presence', (data) => {
    const p = data as unknown as PresenceFrame;
    views = views.map((v) => (v.id === p.link ? { ...v, online: p.online } : v));
    if (app) app.setFrame(frame());
    else if (panels) panel(...shown);
  });
  const host = relayHost(view, stream, (p: PresenceFrame) => {
    if (p.online && !app) mount();
  });
  const mount = () => {
    panels?.unmount();
    panels = null;
    app = mountMyPi(root, host, { frame: frame() });
  };
  if (view.online) mount();
  else
    panel(
      <h1 key="h">{name} is offline</h1>,
      <p key="p">
        Last seen {ago(view.lastSeen)}. Its memory and run details are on it; this page opens when
        it is back.
      </p>,
      <p key="s">
        Synced notes are still in <a href="/app#/memory">Knowledge</a>, and finished runs in{' '}
        <a href="/app#/work?kind=runs">Research runs</a>.
      </p>,
    );
}
void start().catch((error: unknown) =>
  panel(
    <h1 key="h">Something went wrong</h1>,
    <p key="p">{String((error as Error).message ?? error)}</p>,
  ),
);
