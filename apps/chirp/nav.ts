// nav.ts — where Chirp's window is: which tab is selected, which view shows,
// and the trail of drill-ins (a thread, a profile, a #tag) the breadcrumb band
// walks back along. Headless: view.ts binds widgets to it.

import { computed, signal, untrack, type ReadSignal } from "../../sdk/std/signal.ts";

/** The views the tab strip selects. */
export type TabKey = "home" | "network" | "mentions" | "messages" | "find" | "me";

/** Every view the body can show. */
export type ViewKey = TabKey | "listfeed" | "profile" | "thread" | "hashtag";

export const TAB_LABELS: Record<TabKey, string> = {
  home: "Home",
  network: "Network",
  mentions: "Mentions",
  messages: "Messages",
  find: "Find",
  me: "Me",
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
  /** The selected tab. */
  readonly tab: ReadSignal<TabKey>;
  /** The view the body shows. */
  readonly view: ReadSignal<ViewKey>;
  /** The breadcrumb, or null at a tab's own view. */
  readonly crumb: ReadSignal<Crumb | null>;
  /** Picks a tab. Picking the selected tab again returns to its own view. */
  selectTab(tab: TabKey): undefined;
  /** Drills into a view from the current one; back returns here. */
  drill(view: ViewKey, title: string): undefined;
  /** Renames the current place (a profile's name once it loads). */
  retitle(title: string): undefined;
  /** Goes back one place. */
  back(): undefined;
}

export function createChirpNav(start: TabKey = "home"): ChirpNav {
  const tab = signal<TabKey>(start);
  const trail = signal<readonly NavEntry[]>([{ view: start, title: TAB_LABELS[start] }]);

  const here = () => untrack(() => trail.get());
  const view = computed(() => {
    const t = trail.get();
    return t[t.length - 1].view;
  });
  const crumb = computed((): Crumb | null => {
    const t = trail.get();
    if (t.length < 2) return null;
    return { backLabel: t[t.length - 2].title, title: t[t.length - 1].title };
  });

  return {
    tab,
    view,
    crumb,
    selectTab(next) {
      tab.set(next);
      trail.set([{ view: next, title: TAB_LABELS[next] }]);
    },
    drill(next, title) {
      trail.set([...here(), { view: next, title }]);
    },
    retitle(title) {
      const t = here();
      const last = t[t.length - 1];
      if (last.title === title) return;
      trail.set([...t.slice(0, -1), { view: last.view, title }]);
    },
    back() {
      const t = here();
      if (t.length < 2) return;
      trail.set(t.slice(0, -1));
    },
  };
}
