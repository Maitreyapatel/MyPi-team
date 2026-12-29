// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// What only a person's computer has (a draft, their page, their rules), and how to get there: the
// computers this browser can open now. The server is not asked what is on them, and neither are they.
import { Fragment, useEffect, useState } from 'react';
import { computerPage } from '../routes.js';
import { paired } from '../sessions/fleet.js';
import { shellComputers } from '../shell.js';
import { useTodayState } from '../today/load.js';

/** Your computers that are online, paired with this browser, and have the page (they offer `route`). */
export function useOpenable(route: string): { link: string; name: string }[] {
  const { views } = useTodayState();
  const [ours, setOurs] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    let over = false;
    void Promise.all(views.map(paired)).then((yes) => {
      if (!over) setOurs(new Set(views.filter((_, i) => yes[i]).map((view) => view.id)));
    });
    return () => void (over = true);
  }, [views]);
  const names = shellComputers(views);
  return views.flatMap((view, i) =>
    view.online && view.mode !== 'off' && ours.has(view.id) && view.ops.includes(route)
      ? [{ link: view.id, name: names[i]!.label }]
      : [],
  );
}
/**
 * "your computer", or the names of those that can be opened now, each a link to its page: "laptop or
 * desk". `route` is what that page reads there, `hash` its address.
 */
export function YourComputer({ route, hash }: { route: string; hash: string }) {
  const open = useOpenable(route);
  if (!open.length) return 'your computer';
  return open.map(({ link, name }, i) => (
    <Fragment key={link}>
      {i > 0 && ' or '}
      <a href={computerPage(link, hash)}>{name}</a>
    </Fragment>
  ));
}
