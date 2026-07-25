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
  addTab(tab: TerminalTab): void;
  removeTab(id: string): void;
  /** Drag-reorder: move `srcId` before/after `targetId` (see applyReorder). */
  reorderTab(srcId: string, targetId: string, after: boolean): void;
  getTab(id: string): TerminalTab | undefined;
  count(): number;
  ids(): string[];
  tabDefaults(): TabDefaults;
  setTabDefault(key: keyof TabDefaults, value: string): void;
}

export function createTerminalStore(): TerminalStore {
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
    addTab: (tab) => tabs.set([...tabs.get(), tab]),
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
