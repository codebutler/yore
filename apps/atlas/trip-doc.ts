// The binding between one trip document and one Atlas window's models.
//
// A user edit (a stop, a pin, a measurement, a saved view, the route options,
// Trip Settings, the edition) is one labelled `set` of the whole trip. A value
// that comes from elsewhere — the file as it opens, Undo, Revert, a peer — is
// applied to the models with no `set` at all: pan and zoom, re-resolving
// stops and plan results never write. Pure apart from signals, so it is
// bun-tested with fakes.

import type { JsonValue } from "../../sdk/std/json-value.ts";
import { signal, untrack, type ReadSignal, type Signal } from "../../sdk/std/signal.ts";
import type { AtlasEngine } from "./map-canvas.ts";
import type { RouteOptions } from "./router.ts";
import { editionMapName, type StopsModel } from "./stops.ts";
import {
  decodeTrip,
  encodeTrip,
  type Annotation,
  type Measure,
  type Trip,
  type TripPin,
} from "./trip-file.ts";
import type { TripSettings } from "./trip.ts";
import type { SavedView, ViewsModel } from "./views.ts";

/** What the binding needs of a window's document (a WindowDocument fits). */
export interface TripDoc {
  readonly value: JsonValue;
  set(value: JsonValue, label: string): void;
  onChange(fn: () => void): void;
  readonly editable: boolean;
  onShareChange(fn: () => void): void;
}

export interface TripModels {
  stops: StopsModel;
  views: ViewsModel;
  // setAnnotations / onAnnotationsEdit join this list with annotations.
  engine: Pick<
    AtlasEngine,
    | "setPins"
    | "onPinsEdit"
    | "setMeasures"
    | "onMeasuresEdit"
    | "currentView"
    | "restoreView"
    | "setEditable"
    | "showEdition"
  >;
  options: Signal<RouteOptions>;
  settings: Signal<TripSettings>;
  edition: Signal<string>;
}

export interface TripEnv {
  /** Whether an edition's disc is installed and current ("base" always is). */
  installed(edition: string): boolean;
  /** The user's own edition (their last pick in Layers). */
  activeEdition(): string;
  /** What a key the trip lacks reads as. */
  defaults(): { settings: TripSettings; edition: string };
  /** `[atlas-trip]` tracing (`yore.atlas.tripDebug`). */
  debug?: (...args: unknown[]) => void;
}

export interface TripBinding {
  /** Whether the user may edit the trip now (a peer waits for the host). */
  editable: ReadSignal<boolean>;
  /** "Planned on the 1992 map — shown on the built-in map.", or null. */
  editionNote: ReadSignal<string | null>;
  /** A user edit the models do not report themselves (route options, Trip
   *  Settings, the edition): writes the whole trip as one step. */
  edited(label: string): void;
  /** Reports an edit still waiting on a lookup now (before a close). */
  flush(): void;
  dispose(): void;
}

/** The note when the trip's edition is not the one shown. */
export function editionNoteText(planned: string, shown: string): string {
  return `Planned on the ${editionMapName(planned)} map — shown on the ${editionMapName(shown)} map.`;
}

export function bindTrip(doc: TripDoc, models: TripModels, env: TripEnv): TripBinding {
  const { stops, views, engine } = models;
  const dbg = (...a: unknown[]): void => env.debug?.(...a);
  const editable = signal(doc.editable);
  const editionNote = signal<string | null>(null);

  let applying = false;
  let disposed = false;
  /** The value this binding last wrote: its own change, not one to apply. */
  let lastSet: JsonValue | undefined;
  /** The last value written or applied, for the debug's changed keys. */
  let lastValue: JsonValue = doc.value;
  let pins: TripPin[] = [];
  let measures: Measure[] = [];
  let annotations: Annotation[] = [];
  /** The edition the trip names (kept when another is shown). */
  let tripEdition = env.defaults().edition;
  /** Applies whose edition is still being shown. */
  let showing = 0;
  /** The edition the last apply put on the map (null until it is shown). */
  let placed: string | null = null;
  let ticket = 0;
  let first = true;

  const changedKeys = (a: JsonValue, b: JsonValue): string[] => {
    const ao = (a && typeof a === "object" && !Array.isArray(a) ? a : {}) as Record<
      string,
      JsonValue
    >;
    const bo = (b && typeof b === "object" && !Array.isArray(b) ? b : {}) as Record<
      string,
      JsonValue
    >;
    const keys = new Set([...Object.keys(ao), ...Object.keys(bo)]);
    return [...keys].filter((k) => JSON.stringify(ao[k]) !== JSON.stringify(bo[k]));
  };

  const current = (): Trip => ({
    edition: tripEdition,
    stops: stops.snapshot(),
    roundTrip: untrack(() => stops.roundTrip.get()),
    options: { ...untrack(() => models.options.get()) },
    settings: { ...untrack(() => models.settings.get()) },
    view: engine.currentView(),
    views: views.list(),
    pins: pins.map((p) => ({ ...p })),
    annotations: annotations.map((a) => ({ ...a })),
    measures: measures.map((m) => ({ ...m })),
  });

  const write = (label: string): void => {
    if (applying || disposed) return;
    if (!doc.editable) {
      dbg("skipped write (read only)", label);
      return;
    }
    const value = encodeTrip(current());
    dbg("set", label, changedKeys(lastValue, value));
    lastSet = value;
    lastValue = value;
    doc.set(value, label);
  };

  const apply = (value: JsonValue): void => {
    let trip: Trip;
    try {
      trip = decodeTrip(value, env.defaults());
    } catch (err) {
      // Open refused this before any window; a later bad value is ignored.
      console.warn("atlas: a trip value could not be applied", err);
      return;
    }
    dbg(first ? "open" : "apply", changedKeys(lastValue, value));
    lastValue = value;
    const restore = first ? trip.view : null;
    first = false;
    applying = true;
    try {
      stops.load(trip.stops, trip.roundTrip);
      views.load(trip.views);
      pins = trip.pins.map((p) => ({ ...p }));
      engine.setPins(pins);
      measures = trip.measures.map((m) => ({ ...m }));
      engine.setMeasures(measures);
      annotations = trip.annotations;
      models.options.set({ ...trip.options });
      models.settings.set({ ...trip.settings });
    } finally {
      applying = false;
    }
    showTripEdition(trip, restore);
  };

  /** Shows the trip's edition when its disc is here, else the fallback (never
   *  installing), then re-resolves the stops planned on another edition. */
  const showTripEdition = (trip: Trip, restore: Trip["view"]): void => {
    tripEdition = trip.edition;
    const active = env.activeEdition();
    const shown = env.installed(trip.edition)
      ? trip.edition
      : env.installed(active)
        ? active
        : "base";
    const mine = ++ticket;
    showing++;
    engine
      .showEdition(shown)
      .catch(() => false)
      .then((ok) => {
        showing--;
        if (disposed || mine !== ticket) return;
        if (ok && untrack(() => models.edition.get()) !== shown) models.edition.set(shown);
        const onMap = untrack(() => models.edition.get());
        placed = onMap;
        editionNote.set(onMap === tripEdition ? null : editionNoteText(tripEdition, onMap));
        if (onMap !== trip.edition) dbg("edition", trip.edition, "→", onMap);
        if (restore) engine.restoreView(restore);
        // A typed place looked up on another edition, or never (a row
        // saved while its lookup was still out): look it up on this one.
        const stale = stops
          .snapshot()
          .some(
            (s) =>
              s.source.kind === "place" && s.source.query.trim() !== "" && s.resolvedOn !== onMap,
          );
        if (stale) {
          dbg("re-resolve", "→", onMap);
          stops.reresolve(onMap);
        }
      });
  };

  const unsubs: (() => void)[] = [
    stops.onEdit((label) => write(label)),
    views.onEdit((label) => write(label)),
    engine.onPinsEdit((next, label) => {
      pins = next.map((p) => ({ ...p }));
      write(label);
    }),
    engine.onMeasuresEdit((next, label) => {
      measures = next.map((m) => ({ ...m }));
      write(label);
    }),
  ];

  doc.onChange(() => {
    if (disposed || doc.value === lastSet) return;
    // An edit waiting on a lookup is reported first, so it is neither lost
    // by the load nor landed on top of what comes in.
    stops.flushPending();
    if (doc.value === lastSet) return;
    apply(doc.value);
  });
  doc.onShareChange(() => {
    if (disposed) return;
    editable.set(doc.editable);
    engine.setEditable(doc.editable);
  });

  engine.setEditable(doc.editable);
  apply(doc.value);

  return {
    editable,
    editionNote,
    edited(label) {
      if (applying || disposed) return;
      // The user put another edition on the map (Layers): it is the trip's now.
      const onMap = untrack(() => models.edition.get());
      if (showing === 0 && placed !== null && onMap !== placed) {
        tripEdition = placed = onMap;
        editionNote.set(null);
      }
      write(label);
    },
    flush() {
      if (!disposed) stops.flushPending();
    },
    dispose() {
      disposed = true;
      for (const u of unsubs) u();
    },
  };
}

/** Legacy per-user pushpins (`/Home/Documents/Atlas Pushpins.json`, an array
 *  of `{ lon, lat, label }`) and saved views (prefs "atlas"/"views"), as a
 *  trip's items. Damaged entries are dropped. */
export function legacyItems(
  pinsJson: unknown,
  viewsValue: unknown,
  newId: () => string,
): { pins: TripPin[]; views: SavedView[] } {
  const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
  const pins: TripPin[] = [];
  if (Array.isArray(pinsJson))
    for (const p of pinsJson) {
      if (!p || typeof p !== "object") continue;
      const { lon, lat, label } = p as Record<string, unknown>;
      if (!finite(lon) || !finite(lat)) continue;
      pins.push({
        id: newId(),
        lon,
        lat,
        label: typeof label === "string" ? label : "",
        n: pins.length + 1,
      });
    }
  const views: SavedView[] = [];
  if (Array.isArray(viewsValue))
    for (const v of viewsValue) {
      if (!v || typeof v !== "object") continue;
      const { name, cx, cy, scale } = v as Record<string, unknown>;
      if (typeof name !== "string" || !finite(cx) || !finite(cy) || !finite(scale) || scale <= 0)
        continue;
      views.push({ id: newId(), name, cx, cy, scale });
    }
  return { pins, views };
}
