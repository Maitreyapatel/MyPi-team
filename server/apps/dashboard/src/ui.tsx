// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Small pieces every screen uses.
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ago } from '../../../vendor/mypi-client/apps/web/src/util.js';
import { plural, projectSource, when } from './format.js';
import { to } from './routes.js';
import type { TeamProject } from './types.js';

/** The π mark: the client's own, in its brand colours. */
export { Logo } from '../../../vendor/mypi-client/apps/web/src/ui/Logo.js';
export const ErrorNote = ({ text }: { text: string }) =>
  text ? (
    <p className="notice error" role="alert">
      {text}
    </p>
  ) : null;
/** What shows while something loads, or when loading failed. */
export function Waiting({ error, retry }: { error: string; retry?: () => void }) {
  if (!error)
    return (
      <p className="muted waiting" role="status">
        Loading…
      </p>
    );
  return (
    <div className="stack">
      <ErrorNote text={error} />
      {retry && (
        <div>
          <button onClick={retry}>Try again</button>
        </div>
      )}
    </div>
  );
}
/** A page that could not be loaded: a heading, the server's words, and ways out. */
export function Unavailable({
  title,
  error,
  retry,
}: {
  title: string;
  error: string;
  retry: () => void;
}) {
  return (
    <div className="stack unavailable">
      <h1>{title}</h1>
      <ErrorNote text={error} />
      <div className="actions">
        <button onClick={retry}>Try again</button>
        <a className="button" href={to.home()}>
          Go to Today
        </a>
      </div>
    </div>
  );
}
/** "3h ago", with the full date on hover and for screen readers. */
export function Ago({ at }: { at: number | null | undefined }) {
  if (!at) return <span>never</span>;
  return (
    <time dateTime={new Date(at).toISOString()} title={when(at)}>
      {ago(at)}
    </time>
  );
}
/** A label above a control, with an optional hint under it. */
export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="muted small">{hint}</span>}
    </label>
  );
}
/** A button that asks once more before it acts. */
export function ConfirmButton({
  label,
  question,
  yes,
  busy,
  danger,
  small,
  onConfirm,
}: {
  label: string;
  question: string;
  yes: string;
  busy?: boolean;
  danger?: boolean;
  small?: boolean;
  onConfirm: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const giveBack = useRef(false);
  useEffect(() => {
    // When the question closes, the keyboard's focus returns to the button that opened it.
    if (!asking && giveBack.current) {
      giveBack.current = false;
      trigger.current?.focus();
    }
  }, [asking]);
  const close = () => {
    giveBack.current = true;
    setAsking(false);
  };
  const size = small ? ' small' : '';
  if (!asking)
    return (
      <button
        ref={trigger}
        className={(danger ? 'danger' : '') + size}
        onClick={() => setAsking(true)}
      >
        {label}
      </button>
    );
  return (
    <span className="confirm" role="group" aria-label={question}>
      <span className="small">{question}</span>
      <button
        className={`danger${size}`}
        aria-disabled={busy}
        autoFocus
        onClick={() => {
          close();
          onConfirm();
        }}
      >
        {yes}
      </button>
      <button className={size.trim()} onClick={close}>
        Cancel
      </button>
    </span>
  );
}
/** A change that cannot be undone: the person types a word (a name, an email) to allow it. */
export function TypeToConfirm({
  word,
  label,
  button,
  busy,
  onConfirm,
}: {
  word: string;
  label: string;
  button: string;
  busy: boolean;
  onConfirm: () => void;
}) {
  const [typed, setTyped] = useState('');
  const matches = typed.trim().toLowerCase() === word.trim().toLowerCase() && !!word.trim();
  return (
    <form
      className="type-confirm"
      onSubmit={(event) => {
        event.preventDefault();
        if (matches && !busy) onConfirm();
      }}
    >
      <Field label={label}>
        <input
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
        />
      </Field>
      <button className="danger" disabled={!matches} aria-disabled={busy}>
        {button}
      </button>
    </form>
  );
}
/** The server's words, with "reach out to us" as a link where they say it. */
export function WithReachOut({ text }: { text: string }) {
  const [before, after] = text.split('reach out to us');
  return after === undefined ? (
    <>{text}</>
  ) : (
    <>
      {before}
      <a href="/contact">reach out to us</a>
      {after}
    </>
  );
}
/** "3 of 10 used", with a bar. `says`: the numbers in words, when they are no plain count. */
export function Used({
  label,
  used,
  most,
  says,
}: {
  label: string;
  used: number;
  most: number;
  says?: string;
}) {
  return (
    <div className="used">
      <span className="used-label">
        {label}
        <strong>{says ?? `${used} of ${most} used`}</strong>
      </span>
      <span className="used-bar" aria-hidden="true">
        <span style={{ width: `${Math.min(1, used / most) * 100}%` }} />
      </span>
    </div>
  );
}
/** Text to copy (an invite link, a beta code) with a Copy button. */
export function CopyField({ label, value }: { label: string; value: string }) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<'idle' | 'copied' | 'manual'>('idle');
  const copy = async () => {
    input.current?.select();
    try {
      await navigator.clipboard.writeText(value);
      setState('copied');
    } catch {
      // No clipboard access (an http address, or permission refused): the text is selected.
      setState('manual');
    }
  };
  return (
    <div className="copy-field">
      <label htmlFor={id} className="field-label">
        {label}
      </label>
      <div className="copy-row">
        <input
          id={id}
          ref={input}
          readOnly
          value={value}
          className="mono"
          onFocus={(event) => event.target.select()}
        />
        <button className="primary" onClick={() => void copy()}>
          Copy
        </button>
      </div>
      <span className="small muted" role="status">
        {state === 'copied'
          ? 'Copied.'
          : state === 'manual'
            ? 'Selected. Press Ctrl+C to copy.'
            : ''}
      </span>
    </div>
  );
}
/** Where a project comes from: its git address, or in words for a folder or a repository without one. */
export function ProjectSource({ remote, as: Tag = 'span' }: { remote: string; as?: 'span' | 'p' }) {
  const words = projectSource(remote);
  return (
    <Tag className={words === remote ? 'mono small muted remote' : 'small muted remote'}>
      {words}
    </Tag>
  );
}
/** Projects as cards: name, where it comes from, how much is in it, and the last change. */
export function ProjectCards({ projects }: { projects: TeamProject[] }) {
  return (
    <ul className="cards project-cards">
      {projects.map((project) => (
        <li key={project.id}>
          <a className="card project-card" href={to.project(project.id)}>
            <strong className="project-name">{project.name}</strong>
            <ProjectSource remote={project.remote} />
            <span className="small project-facts">
              <span>{plural(project.notes, 'note')}</span>
              <span>{plural(project.runs, 'run')}</span>
              <span>
                {project.updated ? (
                  <>
                    changed <Ago at={project.updated} />
                  </>
                ) : (
                  'nothing synced yet'
                )}
              </span>
            </span>
          </a>
        </li>
      ))}
    </ul>
  );
}
/** A section with a heading, used on the Team, Account and Operator pages. */
export function Section({
  title,
  children,
  danger,
}: {
  title: string;
  children: ReactNode;
  danger?: boolean;
}) {
  const id = useId();
  return (
    <section className={danger ? 'block danger-zone' : 'block'} aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {children}
    </section>
  );
}
