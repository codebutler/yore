// Saved views and the scale bar's length. A saved view is a name and where
// the map was: the world coordinates at its centre and its scale, so going
// to one restores the view exactly. They are saved under prefs
// "atlas"/"views" through an injected store, so this module loads headless.
// Pure apart from the signals.

import { signal, type ReadSignal, type Signal } from "../../sdk/std/signal.ts";
import type { JsonValue } from "../../sdk/std/json-value.ts";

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

/** Where saved views are kept (prefs "atlas"/"views" in the app). */
export interface ViewStore {
  get(): JsonValue | null;
  set(value: JsonValue): void;
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** The saved views; a damaged entry is dropped, not repaired. */
export function loadViews(store: ViewStore): SavedView[] {
  const raw = store.get();
  if (!Array.isArray(raw)) return [];
  const out: SavedView[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const r = item as { readonly [key: string]: JsonValue };
    const { id, name, cx, cy, scale } = r;
    if (typeof id !== "string" || typeof name !== "string" || seen.has(id)) continue;
    if (!finite(cx) || !finite(cy) || !finite(scale) || scale <= 0) continue;
    seen.add(id);
    out.push({ id, name, cx, cy, scale });
  }
  return out;
}

export interface ViewsModel {
  readonly views: ReadSignal<readonly SavedView[]>;
  /** Saves `place` as `name` (blank: "View N"); the new view's id. */
  save(name: string, place: ViewPlace): string;
  /** A blank name is refused (false). */
  rename(id: string, name: string): boolean;
  remove(id: string): void;
  get(id: string): SavedView | undefined;
}

/** Saved views over a store; every change is written back. */
export function createViews(store: ViewStore): ViewsModel {
  let current: readonly SavedView[] = loadViews(store);
  const list: Signal<readonly SavedView[]> = signal(current);
  let counter = 0;
  const freshId = (): string => {
    const taken = new Set(current.map((v) => v.id));
    let id: string;
    do id = `v${Date.now().toString(36)}${(counter++).toString(36)}`;
    while (taken.has(id));
    return id;
  };
  const write = (next: readonly SavedView[]): void => {
    current = next;
    list.set(next);
    store.set(next.map((v) => ({ ...v })));
  };
  return {
    views: list,
    save(name, place) {
      const id = freshId();
      const label = name.trim() || `View ${String(current.length + 1)}`;
      write([...current, { id, name: label, cx: place.cx, cy: place.cy, scale: place.scale }]);
      return id;
    },
    rename(id, name) {
      const label = name.trim();
      if (!label || !current.some((v) => v.id === id)) return false;
      write(current.map((v) => (v.id === id ? { ...v, name: label } : v)));
      return true;
    },
    remove(id) {
      if (current.some((v) => v.id === id)) write(current.filter((v) => v.id !== id));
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
