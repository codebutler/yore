// store.ts — the Terminal window's reactive tab metadata (the model the tab
// strip renders) + the persisted new-tab defaults. Headless-importable: no DOM
// at module load, no session/renderer imports. The HEAVY per-tab objects
// (renderer instances, WASI sessions, screen DOM) are owned by the driver
// (terminal-window.ts); this store holds only the small reactive record the
// widget strip binds to — id / number / shell / live title.

import { signal, type Signal } from "../../sdk/std/signal.ts";
import { DEFAULTS_KEY, parseTabDefaults, type TabDefaults } from "./terminal-model.ts";
import { readLocalStorage, writeLocalStorage } from "../../sdk/system/prefs/storage.ts";

/** The reactive record the `DocumentLayout` strips render (it satisfies the
 *  toolkit's `DocumentLayoutTab` shape: id + live title + icon + tooltip). */
export interface TerminalTab {
  id: string;
  /** 1-based tab number, the fallback label until the shell sets a title. */
  n: number;
  shell: string;
  /** Live tab label — the shell's OSC title, or the number until one arrives. */
  title: Signal<string>;
  /** Provider glyph + the provider hover string, resolved
   *  once at creation so the strip renders straight off the record. */
  icon: string;
  tooltip: string;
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
  /** Add a tab arriving from another window. Where it lands is the document
   *  layout's (the drop point), so it simply joins the list. */
  adoptTab(tab: TerminalTab): void;
  removeTab(id: string): void;
  getTab(id: string): TerminalTab | undefined;
  count(): number;
  ids(): string[];
  /** Whether tabs run the user's own shell on this computer. */
  readonly system: boolean;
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
export function createTerminalStore(uid: string, system = false): TerminalStore {
  const tabs = signal<TerminalTab[]>([]);
  const activeId = signal<string | null>(null);
  let counter = 0;

  function tabDefaults(): TabDefaults {
    return system ? { shell: "system" } : parseTabDefaults(readLocalStorage(DEFAULTS_KEY));
  }

  return {
    tabs,
    activeId,
    system,
    nextNumber: () => ++counter,
    mintId: (n) => `${uid}t${String(n)}`,
    reserveNumber: (n) => {
      if (n > counter) counter = n;
    },
    addTab: (tab) => {
      tabs.set([...tabs.get(), tab]);
    },
    adoptTab: (tab) => {
      if (!tabs.get().some((t) => t.id === tab.id)) tabs.set([...tabs.get(), tab]);
    },
    removeTab: (id) => {
      tabs.set(tabs.get().filter((t) => t.id !== id));
    },
    getTab: (id) => tabs.get().find((t) => t.id === id),
    count: () => tabs.get().length,
    ids: () => tabs.get().map((t) => t.id),
    tabDefaults,
    setTabDefault(key, value) {
      const d: TabDefaults = { ...tabDefaults(), [key]: value };
      writeLocalStorage(DEFAULTS_KEY, JSON.stringify(d));
    },
  };
}
