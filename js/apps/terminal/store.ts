// store.ts — the Terminal window's reactive tab metadata (the model the tab
// strip renders) + the persisted new-tab defaults. Headless-importable: no DOM
// at module load, no session/renderer imports. The HEAVY per-tab objects
// (renderer instances, WASI sessions, screen DOM) are owned by the driver
// (terminal-window.ts); this store holds only the small reactive record the
// widget strip binds to — id / number / shell / renderer kind / live title.

import { signal, type Signal } from "../../../sdk/gui/reactive.ts";
import { applyReorder } from "../../../sdk/gui/drag-reorder.ts";
import { DEFAULTS_KEY, parseTabDefaults, type TabDefaults } from "./terminal-model.ts";

// No-DOM app code (tsconfig.nodom.json's webworker lib has no `localStorage`),
// so the global is read through a minimal structural cast — same pattern as
// executor/wine's settings.ts — rather than `any`.
const g = globalThis as {
  localStorage?: { getItem(k: string): string | null; setItem(k: string, v: string): void };
};

export interface TerminalTab {
  id: string;
  /** 1-based tab number, the fallback label until the shell sets a title. */
  n: number;
  shell: string;
  rendererKind: string;
  /** Live tab label — the shell's OSC title, or the number until one arrives. */
  title: Signal<string>;
}

export interface TerminalStore {
  tabs: Signal<TerminalTab[]>;
  activeId: Signal<string | null>;
  /** Allocate the next 1-based tab number (per window, never reused). */
  nextNumber(): number;
  /** Mint a tab id unique across ALL Terminal windows (tabs move between
   *  them, so a per-window `t<n>` would collide on adoption). */
  mintId(n: number): string;
  /** Raise the number counter past an adopted tab's number so this window
   *  never mints a duplicate fallback label for it. */
  reserveNumber(n: number): void;
  addTab(tab: TerminalTab): void;
  /** Insert an adopted tab before/after `targetId` (null → append). */
  insertTab(tab: TerminalTab, targetId: string | null, after: boolean): void;
  removeTab(id: string): void;
  /** Drag-reorder: move `srcId` before/after `targetId` (see applyReorder). */
  reorderTab(srcId: string, targetId: string, after: boolean): void;
  getTab(id: string): TerminalTab | undefined;
  count(): number;
  ids(): string[];
  tabDefaults(): TabDefaults;
  setTabDefault(key: keyof TabDefaults, value: string): void;
}

/**
 * `uid` is the window's id prefix — tab ids must be unique across every open
 * Terminal window, since a dragged tab keeps its id when it lands in another
 * window's store. It's passed in (minted from a counter in the app's `create()`
 * closure) rather than from a module-level counter, per the no-module-state
 * app rule.
 */
export function createTerminalStore(uid: string): TerminalStore {
  const tabs = signal<TerminalTab[]>([]);
  const activeId = signal<string | null>(null);
  let counter = 0;

  function tabDefaults(): TabDefaults {
    return parseTabDefaults(g.localStorage?.getItem(DEFAULTS_KEY) ?? null);
  }

  return {
    tabs,
    activeId,
    nextNumber: () => ++counter,
    mintId: (n) => `${uid}t${n}`,
    reserveNumber: (n) => {
      if (n > counter) counter = n;
    },
    addTab: (tab) => tabs.set([...tabs.get(), tab]),
    insertTab: (tab, targetId, after) => {
      const list = tabs.get().filter((t) => t.id !== tab.id);
      const at = targetId ? list.findIndex((t) => t.id === targetId) : -1;
      if (at < 0) list.push(tab);
      else list.splice(after ? at + 1 : at, 0, tab);
      tabs.set(list);
    },
    removeTab: (id) => tabs.set(tabs.get().filter((t) => t.id !== id)),
    reorderTab: (srcId, targetId, after) =>
      tabs.set(applyReorder(tabs.get(), (t) => t.id, srcId, targetId, after)),
    getTab: (id) => tabs.get().find((t) => t.id === id),
    count: () => tabs.get().length,
    ids: () => tabs.get().map((t) => t.id),
    tabDefaults,
    setTabDefault(key, value) {
      const d: TabDefaults = { ...tabDefaults(), [key]: value };
      try {
        g.localStorage?.setItem(DEFAULTS_KEY, JSON.stringify(d));
      } catch {
        /* private mode etc. — the pick still applies via the fallback */
      }
    },
  };
}
