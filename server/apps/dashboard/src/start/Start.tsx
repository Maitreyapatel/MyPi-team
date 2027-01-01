// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// One way to start work from MyPi Cloud (0.39, STEP2B A6): on your default computer, or another that is on from the menu.
// The first start asks which computer, and offers to remember it. Your default is kept on the server, for every browser.
import { useState, type ReactNode } from 'react';
import { toast } from '../../../../vendor/mypi-client/apps/web/src/ui/Toast.js';
import { api, messageOf } from '../api.js';
import { useApp } from '../hooks.js';
import { useOpenable } from '../people/computers.js';
import { planStart, startLabel, type Place } from './model.js';

/** Your computers that can start through this route now, your default first. */
export function useStartPlaces(route: string): { places: Place[]; defaultLink: string | null } {
  const { me } = useApp();
  const open = useOpenable(route);
  const plan = planStart(open, me.defaultComputer ?? null);
  return {
    places: plan.first ? [plan.first, ...plan.others] : plan.others,
    defaultLink: me.defaultComputer ?? null,
  };
}
/** Make a computer your default; says so, and reads you again. */
export function useMakeDefault() {
  const { reloadMe } = useApp();
  return async (place: Place, quiet = false) => {
    try {
      await api.put('me/default-computer', { link: place.link });
      await reloadMe();
      if (!quiet) toast(`${place.name} is your default computer now.`);
    } catch (error) {
      toast(messageOf(error));
    }
  };
}

/**
 * A button that starts `what` on your default computer, with a menu for your others. `onStart` does the work there.
 * `fallback` shows when no computer can start it now.
 */
export function StartMenu({
  route,
  what,
  onStart,
  disabled = false,
  primary = true,
  fallback = null,
  only,
  end = false,
}: {
  route: string;
  what: string;
  onStart: (place: Place) => Promise<void>;
  disabled?: boolean;
  primary?: boolean;
  fallback?: ReactNode;
  /** The computers that can, when fewer than all that offer the route: those with the goal's project. */
  only?: Place[];
  /** At the end of a line: the menu of other computers opens towards the start, so it stays on the page. */
  end?: boolean;
}) {
  const { me } = useApp();
  const offered = useOpenable(route);
  const open = only ?? offered;
  const makeDefault = useMakeDefault();
  const [busy, setBusy] = useState('');
  const [asking, setAsking] = useState(false);
  const [remember, setRemember] = useState(true);
  const plan = planStart(open, me.defaultComputer ?? null);
  if (!open.length) return <>{fallback}</>;
  const start = async (place: Place, keep = false) => {
    setBusy(place.link);
    try {
      if (keep) await makeDefault(place, true);
      await onStart(place);
      setAsking(false);
    } catch (error) {
      toast(messageOf(error));
    } finally {
      setBusy('');
    }
  };
  const off = disabled || !!busy;
  if (asking)
    return (
      <fieldset className="start-ask">
        <legend>Start on which computer?</legend>
        <div className="agent-acts">
          {plan.others.map((place) => (
            <button key={place.link} disabled={off} onClick={() => void start(place, remember)}>
              {busy === place.link ? 'Starting…' : place.name}
            </button>
          ))}
          <button type="button" className="link" onClick={() => setAsking(false)}>
            Cancel
          </button>
        </div>
        <label className="small">
          <input
            type="checkbox"
            checked={remember}
            onChange={(e) => setRemember(e.target.checked)}
          />{' '}
          Make it my default. You can change it under Computers.
        </label>
      </fieldset>
    );
  const first = plan.first;
  const rest = first ? plan.others : [];
  return (
    <div className={end ? 'start-menu start-end' : 'start-menu'}>
      <button
        className={primary ? 'primary' : undefined}
        disabled={off}
        onClick={() => (first ? void start(first) : setAsking(true))}
      >
        {first && busy === first.link ? 'Starting…' : startLabel(what, first)}
      </button>
      {(rest.length > 0 || (first && first.link !== me.defaultComputer)) && (
        <details className="start-more">
          <summary aria-label="Other computers">▾</summary>
          <div className="start-list" role="group" aria-label="Other computers">
            {rest.map((place) => (
              <button key={place.link} disabled={off} onClick={() => void start(place)}>
                {startLabel('Start', place)}
              </button>
            ))}
            {[first!, ...rest]
              .filter((place) => place && place.link !== me.defaultComputer)
              .map((place) => (
                <button
                  key={`default:${place.link}`}
                  className="link"
                  onClick={() => void makeDefault(place)}
                >
                  Make {place.name} my default
                </button>
              ))}
          </div>
        </details>
      )}
      {first?.link === me.defaultComputer && <span className="small muted">Your default</span>}
      {plan.defaultAway && (
        <span className="small muted">Your default computer cannot start it now.</span>
      )}
    </div>
  );
}
