// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// Keeping the keyboard's place. When the focused control goes away (a note is deleted, a form
// closes, "Pin" turns into "Unpin"), browsers drop the focus to the top of the page. This puts it
// on what now stands where the control was.
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]';

interface Step {
  el: Element;
  parent: Element | null;
  /** The element's position among its parent's children. */
  index: number;
}
const usable = (el: Element): HTMLElement | null =>
  el.matches(FOCUSABLE) ? (el as HTMLElement) : el.querySelector<HTMLElement>(FOCUSABLE);

/**
 * Note where the focus is now. Call the returned function after the screen changed: if the focus
 * was lost meanwhile, it goes to the nearest thing that took the old control's place.
 */
export function rememberFocus(): () => void {
  const steps: Step[] = [];
  for (let el = document.activeElement; el && el !== document.body; el = el.parentElement) {
    const parent = el.parentElement;
    steps.push({ el, parent, index: parent ? [...parent.children].indexOf(el) : 0 });
  }
  const restore = () => {
    const active = document.activeElement;
    // Still somewhere sensible (the person moved on, or nothing went away): leave it.
    if (active && active !== document.body && active.isConnected) return;
    for (const { el, parent, index } of steps) {
      let target: HTMLElement | null = null;
      if (el.isConnected) target = usable(el);
      else if (parent?.isConnected) {
        const here = parent.children[Math.min(index, parent.children.length - 1)];
        target = here ? usable(here) : null;
      }
      if (target) {
        target.focus();
        return;
      }
    }
  };
  // After React has put the change on the screen.
  return () => void requestAnimationFrame(() => setTimeout(restore, 0));
}
