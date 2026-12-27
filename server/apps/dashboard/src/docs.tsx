// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// The public guides at /docs: the client's user docs, copied into vendor/ at a pinned release.
// No sign-in, no requests: every page is in this bundle.
import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../vendor/mypi-client/apps/web/src/theme/tokens.css';
import '../../../vendor/mypi-client/apps/web/src/theme/base.css';
import '../../../vendor/mypi-client/apps/web/src/theme/components.css';
import './layout.css';
import { Markdown } from '../../../vendor/mypi-client/apps/web/src/markdown.js';
import { watchTheme } from '../../../vendor/mypi-client/apps/web/src/theme/theme.js';
import { pageFor, pagesFor, readOwn, type OwnServer } from './docs-pages.js';
import { Logo } from './ui.js';

/** On a team's own server: whose it is, on every guide. They are written for MyPi Cloud as well. */
function Whose({ own, page }: { own: OwnServer; page: string }) {
  if (page === 'welcome') return null;
  return (
    <p className="notice">
      {page === 'cloud' ? (
        <>
          This guide is about MyPi Cloud. <strong>{own.name}</strong> has its own server, and its{' '}
          <a href="/privacy">privacy page</a> says what is kept here.
        </>
      ) : (
        <>
          <strong>{own.name}</strong> has its own MyPi server. Sign in with{' '}
          <code>mypi team login {own.url}</code>. Without an address, <code>mypi login</code> goes
          to MyPi Cloud.
        </>
      )}
    </p>
  );
}
const own = readOwn(
  document.querySelector('meta[name="mypi-own-server"]')?.getAttribute('content'),
);

function Docs() {
  const current = pageFor(location.pathname, own);
  useEffect(() => {
    document.title = `${current?.title ?? 'Not found'} · MyPi docs`;
    if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
  }, [current]);
  return (
    <>
      <header className="top">
        <a className="brand" href="/docs" aria-label="MyPi docs">
          <Logo />
          <span>MyPi docs</span>
        </a>
        <nav className="top-nav" aria-label="Elsewhere">
          <a href="/app">Dashboard</a>
        </nav>
      </header>
      {/* The theme's Help layout: a numbered list of guides beside a sheet of paper. */}
      <div className="docs">
        <div className="help">
          <nav className="help-nav" aria-label="Guides">
            {pagesFor(own).map((p) => (
              <a
                key={p.id}
                href={`/docs/${p.id}`}
                aria-current={p.id === current?.id ? 'page' : undefined}
              >
                {p.title}
              </a>
            ))}
          </nav>
          <main className="paper">
            {current ? (
              <>
                {own && <Whose own={own} page={current.id} />}
                <Markdown text={current.text} page={current.id} site />
              </>
            ) : (
              <>
                <h2>No such guide</h2>
                <p>
                  <a href="/docs">Start with Welcome</a>, or pick a guide from the list.
                </p>
              </>
            )}
          </main>
        </div>
      </div>
    </>
  );
}

// A theme chosen in another tab of this site applies here too.
watchTheme();
const root = document.getElementById('root');
if (root) createRoot(root).render(<Docs />);
