// nav.ts — where Chirp's window is: which tab is selected, which view shows,
// and the trail of drill-ins (a thread, a profile, a #tag) the breadcrumb band
// walks back along. Headless: view.ts binds widgets to it.

import { computed, signal, untrack, type ReadSignal } from "../../sdk/std/signal.ts";

/** The views the tab strip selects. */
export type TabKey = "home" | "network" | "mentions" | "messages" | "find";

/** Every view the body can show. */
export type ViewKey =
  | TabKey
  | "bookmarks"
  | "lists"
  | "listfeed"
  | "profile"
  | "thread"
  | "hashtag";

export const TAB_LABELS: Record<TabKey, string> = {
  home: "Home",
  network: "Network",
  mentions: "Mentions",
  messages: "Messages",
  find: "Find",
};

/** One place in the trail: a view and what the breadcrumb calls it. */
export interface NavEntry {
  readonly view: ViewKey;
  readonly title: string;
}

/** What the breadcrumb band shows: where back goes, and where you are. */
export interface Crumb {
  readonly backLabel: string;
  readonly title: string;
}

export interface ChirpNav {
  /** The selected tab; null while a view from the titlebar menu shows. */
  readonly tab: ReadSignal<TabKey | null>;
  /** The view the body shows. */
  readonly view: ReadSignal<ViewKey>;
  /** The breadcrumb, or null at a tab's own view. */
  readonly crumb: ReadSignal<Crumb | null>;
  /** Picks a tab. Picking the selected tab again returns to its own view. */
  selectTab(tab: TabKey): void;
  /** Opens a view from the titlebar menu (Bookmarks, Lists, My Profile):
   *  no tab is selected, and back returns to the tab you were on. */
  openMenuView(view: ViewKey, title: string): void;
  /** Drills into a view from the current one; back returns here. */
  drill(view: ViewKey, title: string): void;
  /** Renames the current place (a profile's name once it loads). */
  retitle(title: string): void;
  /** Goes back one place. */
  back(): void;
}

export function createChirpNav(start: TabKey = "home"): ChirpNav {
  const tab = signal<TabKey | null>(start);
  // The last tab selected: where a menu view's back goes.
  let lastTab: TabKey = start;
  const trail = signal<readonly NavEntry[]>([{ view: start, title: TAB_LABELS[start] }]);

  const here = () => untrack(() => trail.get());
  const view = computed(() => {
    const t = trail.get();
    return t[t.length - 1]!.view;
  });
  const crumb = computed((): Crumb | null => {
    const t = trail.get();
    if (t.length < 2) return null;
    return { backLabel: t[t.length - 2]!.title, title: t[t.length - 1]!.title };
  });

  return {
    tab,
    view,
    crumb,
    selectTab(next) {
      lastTab = next;
      tab.set(next);
      trail.set([{ view: next, title: TAB_LABELS[next] }]);
    },
    openMenuView(next, title) {
      tab.set(null);
      trail.set([
        { view: lastTab, title: TAB_LABELS[lastTab] },
        { view: next, title },
      ]);
    },
    drill(next, title) {
      trail.set([...here(), { view: next, title }]);
    },
    retitle(title) {
      const t = here();
      const last = t[t.length - 1]!;
      if (last.title === title) return;
      trail.set([...t.slice(0, -1), { view: last.view, title }]);
    },
    back() {
      const t = here();
      if (t.length < 2) return;
      const rest = t.slice(0, -1);
      // Back to a tab's own view selects that tab again.
      if (rest.length === 1 && rest[0]!.view in TAB_LABELS) {
        lastTab = rest[0]!.view as TabKey;
        tab.set(lastTab);
      }
      trail.set(rest);
    },
  };
}
