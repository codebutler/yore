// Saved views and the scale bar's length. A saved view is a name and where
// the map was: the world coordinates at its centre and its scale, so going
// to one restores the view exactly. The views belong to the trip: the model
// is loaded from it and reports each user edit with a label. Pure apart from
// the signals.

import { signal, type ReadSignal, type Signal } from "../../sdk/std/signal.ts";

/** Where the map was: world coordinates at the centre and px per degree. */
export interface ViewPlace {
  cx: number;
  cy: number;
  scale: number;
}

export interface SavedView extends ViewPlace {
  id: string;
  name: string;
}

export interface ViewsModel {
  readonly views: ReadSignal<readonly SavedView[]>;
  /** Replaces the views with a trip's (no edit is reported). */
  load(views: readonly SavedView[]): void;
  /** The views as a trip stores them. */
  list(): SavedView[];
  /** Hears each user edit's label ("Save View", "Rename View", "Delete
   *  View"); returns the unsubscribe. */
  onEdit(fn: (label: string) => void): () => void;
  /** Saves `place` as `name` (blank: "View N"); the new view's id. */
  save(name: string, place: ViewPlace): string;
  /** A blank name is refused (false). */
  rename(id: string, name: string): boolean;
  remove(id: string): void;
  get(id: string): SavedView | undefined;
}

export interface ViewsOptions {
  /** Names a new view (default: a time-based id). */
  newId?(): string;
}

/** Saved views in memory; the trip document stores them. */
export function createViews(opts: ViewsOptions = {}): ViewsModel {
  let current: readonly SavedView[] = [];
  const list: Signal<readonly SavedView[]> = signal(current);
  const listeners = new Set<(label: string) => void>();
  let counter = 0;
  const freshId = (): string => {
    const taken = new Set(current.map((v) => v.id));
    for (let tries = 0; tries < 100; tries++) {
      const id = opts.newId
        ? opts.newId()
        : `v${Date.now().toString(36)}${(counter++).toString(36)}`;
      if (!taken.has(id)) return id;
    }
    throw new Error("atlas: no free view id");
  };
  const set = (next: readonly SavedView[]): void => {
    current = next;
    list.set(next);
  };
  const write = (next: readonly SavedView[], label: string): void => {
    set(next);
    for (const fn of listeners) fn(label);
  };
  return {
    views: list,
    load(views) {
      set(views.map((v) => ({ ...v })));
    },
    list: () => current.map((v) => ({ ...v })),
    onEdit(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    save(name, place) {
      const id = freshId();
      const label = name.trim() || `View ${String(current.length + 1)}`;
      write(
        [...current, { id, name: label, cx: place.cx, cy: place.cy, scale: place.scale }],
        "Save View",
      );
      return id;
    },
    rename(id, name) {
      const label = name.trim();
      const view = current.find((v) => v.id === id);
      if (!label || !view) return false;
      if (view.name === label) return true;
      write(
        current.map((v) => (v.id === id ? { ...v, name: label } : v)),
        "Rename View",
      );
      return true;
    },
    remove(id) {
      if (current.some((v) => v.id === id))
        write(
          current.filter((v) => v.id !== id),
          "Delete View",
        );
    },
    get: (id) => current.find((v) => v.id === id),
  };
}

/** Statute miles in one degree of latitude (the map's scale unit). */
const MILES_PER_DEGREE = 69.09;
/** The scale bar is never longer than this many pixels. */
export const SCALE_BAR_MAX_PX = 120;

/** The scale bar for a map drawn at `scale` px per degree of latitude: the
 *  largest of 1, 2 or 5 times a power of ten miles that fits in 120 px, its
 *  pixel length and its label. */
export function scaleBar(scale: number): { miles: number; px: number; label: string } | null {
  if (!(scale > 0)) return null;
  const pxPerMile = scale / MILES_PER_DEGREE;
  const maxMiles = SCALE_BAR_MAX_PX / pxPerMile;
  const exp = Math.floor(Math.log10(maxMiles));
  let miles = 0;
  for (const m of [5, 2, 1]) {
    // Rounded so 5 × 10⁻³ is not 0.0050000000000000001.
    const candidate = Number((m * 10 ** exp).toPrecision(12));
    if (candidate <= maxMiles) {
      miles = candidate;
      break;
    }
  }
  if (!miles) return null;
  return { miles, px: miles * pxPerMile, label: `${miles.toLocaleString("en-US")} mi` };
}
