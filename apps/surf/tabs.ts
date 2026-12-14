// One Surf window's tabs: the records in list order and the active tab id.
//
// Where a tab sits in the window's grid of groups is the DocumentLayout's
// (view.ts hands it `placeNext` for a tab opened beside another). This list
// only orders the records, and never picks the next active tab when one
// leaves: the layout answers with a neighbour in the closed tab's own group.
// A record moving to another window leaves through `remove` and arrives
// through `add`, the same object (its page lives in it).
//
// Pure: no widgets, no services, loads headless under `bun test`.

import { signal, untrack, type ReadSignal, type Signal } from "../../sdk/std/signal.ts";
import type { DocumentTabPosition } from "../../sdk/gui/document-layout.ts";

/** Persisted tab strip placement shared across a Surf session's windows. */
export interface SurfTabPosition {
  readonly value: ReadSignal<DocumentTabPosition>;
  set(position: DocumentTabPosition): void;
  toggle(): void;
}

export function createSurfTabPosition(
  read: () => unknown = () => null,
  write: (position: DocumentTabPosition) => void = () => {},
): SurfTabPosition {
  const initial: DocumentTabPosition = read() === "left" ? "left" : "top";
  const value = signal<DocumentTabPosition>(initial);
  const set = (position: DocumentTabPosition) => {
    if (untrack(() => value.get()) === position) return;
    value.set(position);
    write(position);
  };
  return {
    value,
    set,
    toggle() {
      set(untrack(() => value.get()) === "left" ? "top" : "left");
    },
  };
}

export interface SurfTabs<T extends { readonly id: string }> {
  readonly tabs: ReadSignal<readonly T[]>;
  /** The focused group's active tab, as the layout reports it. */
  readonly active: Signal<string | null>;
  /** Add a record: at the end, or right after `after`; active unless
   *  `background`. A record already here is left alone. */
  add(tab: T, options?: { readonly after?: string | null; readonly background?: boolean }): void;
  /** Take a record out (a close, or a move to another window). */
  remove(id: string): T | null;
  has(id: string): boolean;
  get(id: string): T | null;
}

export function createSurfTabs<T extends { readonly id: string }>(): SurfTabs<T> {
  const tabs = signal<readonly T[]>([]);
  const active = signal<string | null>(null);
  const now = () => untrack(() => tabs.get());
  return {
    tabs,
    active,
    add(tab, options = {}) {
      const list = now();
      if (list.some((t) => t.id === tab.id)) return;
      const at = options.after ? list.findIndex((t) => t.id === options.after) : -1;
      tabs.set(at >= 0 ? [...list.slice(0, at + 1), tab, ...list.slice(at + 1)] : [...list, tab]);
      if (!options.background) active.set(tab.id);
    },
    remove(id) {
      const list = now();
      const tab = list.find((t) => t.id === id) ?? null;
      if (tab) tabs.set(list.filter((t) => t !== tab));
      return tab;
    },
    has: (id) => now().some((t) => t.id === id),
    get: (id) => now().find((t) => t.id === id) ?? null,
  };
}
