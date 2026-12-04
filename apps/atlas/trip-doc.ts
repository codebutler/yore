// The binding between one trip document and one Atlas window's models.
//
// A user edit (a stop, a pin, an annotation, a measurement, a saved view, the route options,
// Trip Settings, the map) is one labelled `set` that replaces only the
// keys it owns (plus `view`); everything else goes out as it came in. A value
// that comes from elsewhere — the file as it opens, Undo, Revert, a peer — is
// applied to the models with no `set` at all: pan and zoom, re-resolving
// stops and plan results never write. Pure apart from signals, so it is
// bun-tested with fakes.

import type { JsonValue } from "../../sdk/std/json-value.ts";
import type { DocumentKindSpec } from "../../sdk/lib/documents.ts";
import { computed, signal, untrack, type ReadSignal, type Signal } from "../../sdk/std/signal.ts";
import { copyAnnotation } from "./annotations.ts";
import { NO_ROADS } from "./catalog.ts";
import { isRoadEdition } from "./editions.ts";
import { defaultChoice, editionInEffect, shownEdition, type MapChoice } from "./map-choice.ts";
import type { AtlasEngine } from "./map-canvas.ts";
import type { RouteOptions } from "./router.ts";
import { editionMapName, type StopSource, type StopsModel } from "./stops.ts";
import {
  decodePin,
  decodeTrip,
  decodeViews,
  TripFormatError,
  emptyTrip,
  MAX_PINS,
  encodeTrip,
  type Annotation,
  type Measure,
  type Trip,
  type TripPin,
} from "./trip-file.ts";
import { DEFAULT_TRIP, type TripSettings } from "./trip.ts";
import type { SavedView, ViewPlace, ViewsModel } from "./views.ts";

/** Atlas's trip documents. YoreLink… shares a trip live; invites open as
 *  atlas:join?…. Every edit is its own Undo step (one action, one step),
 *  however quickly the same kind of edit follows. */
export const TRIP_KIND: DocumentKindSpec = {
  type: "trip",
  label: "Trips",
  icon: "earth",
  content: "json",
  share: true,
  scheme: "atlas",
  coalesce: false,
};

/** What the binding needs of a window's document (a WindowDocument fits). */
export interface TripDoc {
  readonly value: JsonValue;
  /** The file's name, without its folder (a trip with no file: none). */
  readonly name?: string;
  set(value: JsonValue, label: string): void;
  /** `local`: this program's own `set`; false for Undo, Redo, Revert, a peer. */
  onChange(fn: (e: { readonly local: boolean }) => void): void;
  readonly editable: boolean;
  onShareChange(fn: () => void): void;
}

export interface TripModels {
  stops: StopsModel;
  views: ViewsModel;
  engine: Pick<
    AtlasEngine,
    | "setPins"
    | "onPinsEdit"
    | "setAnnotations"
    | "onAnnotationsEdit"
    | "setMeasures"
    | "onMeasuresEdit"
    | "currentView"
    | "restoreView"
    | "setEditable"
    | "showEdition"
  >;
  options: Signal<RouteOptions>;
  settings: Signal<TripSettings>;
  /** The road edition on the map (what is shown). */
  edition: Signal<string>;
  /** The map the trip is planned on: the trip's `map` and `year`. */
  mapChoice: Signal<MapChoice>;
}

export interface TripEnv {
  /** Whether an edition's disc is installed and current ("base" always is). */
  installed(edition: string): boolean;
  /** Whether a catalog edition is published, for what the trip SHOWS: the
   *  map and its note (disc-status.ts `published`: a status not known yet
   *  counts as published). */
  published: (edition: string) => boolean;
  /** The same for what the trip WRITES (`publishedForWrite`): fails closed
   *  until the catalog has been read, and when it cannot be, so an edition
   *  that may be unpublished is never written as a trip's `edition`. */
  publishedForWrite: (edition: string) => boolean;
  /** What a key the trip lacks reads as. */
  defaults(): { settings: TripSettings; map: MapChoice };
  /** An incoming value (Undo, Redo, Revert, a peer — not the open)
   *  replaced the stops: the window shows their route, or none. */
  stopsApplied?(): void;
  /** `[atlas-trip]` tracing (`yore.atlas.tripDebug`). */
  debug?: (...args: unknown[]) => void;
}

export interface TripBinding {
  /** Whether the user may edit the trip now (a peer waits for the host). */
  editable: ReadSignal<boolean>;
  /** "Planned on the 1992 map — shown on the built-in map.", or null. */
  editionNote: ReadSignal<string | null>;
  /** A user edit the models do not report themselves (route options, Trip
   *  Settings, the map choice in `mapChoice`): writes its part of the trip
   *  as one step. */
  edited(label: string, part: "options" | "settings" | "map"): void;
  /** The map now shows another edition while the trip's choice is unchanged
   *  (its own disc was just installed): the note follows; nothing is written. */
  mapShown(): void;
  /** Settles once the map the trip opened on is shown (or its show gave
   *  way to a newer one): the window starts the trip's route only then, so
   *  no plan runs on the map shown before the trip's own (a road-less year
   *  would otherwise plan once on the built-in highways). */
  opened: Promise<void>;
  /** Replaces the stops with a link's (round trip off) as ONE "Route from
   *  Link" edit, then looks the places up; false when the trip is read only.
   *  The window plans the route (a plan never writes). */
  seedRoute(sources: readonly StopSource[]): boolean;
  /** Reports an edit still waiting on a lookup now (before a close or a
   *  save; never before an incoming value). */
  flush(): void;
  dispose(): void;
}

/** The note when an incoming trip value (a host's) cannot be applied. */
export function incomingRefusal(err: unknown): string {
  const why =
    err instanceof TripFormatError ? err.message : "This trip’s latest change could not be read.";
  return `${why} This window shows the trip as it was before.`;
}

/**
 * The note when the map shown is not the trip's edition, or null when it is.
 * `planned` is the trip's edition in effect ("base" when a year has none);
 * `shown` is what the map draws (NO_ROADS for no roads). `unreadable` names
 * the installed disc that should have been shown when the map is road-less
 * because that disc could not be read (not because none is installed).
 */
export function editionNoteText(
  planned: string,
  shown: string,
  unreadable: string | null = null,
): string | null {
  if (planned === shown) return null;
  if (shown === NO_ROADS) {
    // A year with no edition in effect has nothing to be planned on.
    if (planned === "base" || !isRoadEdition(planned)) return null;
    const head = `Planned on the ${editionMapName(planned)} map — `;
    if (unreadable === planned) return `${head}that disc could not be read.`;
    if (unreadable !== null && isRoadEdition(unreadable))
      return `${head}the ${editionMapName(unreadable)} disc could not be read.`;
    return `${head}that disc is not installed here.`;
  }
  return `Planned on the ${editionMapName(planned)} map — shown on the ${editionMapName(shown)} map.`;
}

type TripObject = Record<string, JsonValue>;

/** A key `encodeTrip` always writes (null is a value, not an absence). */
function encodedField(encoded: TripObject, key: string): JsonValue {
  const value = encoded[key];
  if (value === undefined) throw new Error(`Atlas: an encoded trip has no ${key}`);
  return value;
}

const asObject = (v: JsonValue): TripObject =>
  v && typeof v === "object" && !Array.isArray(v) ? { ...(v as TripObject) } : {};

/** The keys of `a` and `b` whose values differ. */
function changedKeys(a: TripObject, b: TripObject): string[] {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
}

/** Which keys an edit owns: the rest of the trip goes out as it came in. */
export type TripPart =
  | "stops"
  | "options"
  | "settings"
  | "map"
  | "views"
  | "pins"
  | "annotations"
  | "measures";

const PART_KEYS = {
  stops: ["stops", "roundTrip"],
  options: ["options"],
  settings: ["settings"],
  map: ["map", "year", "edition", "mapEdition", "region"],
  views: ["views"],
  pins: { prefix: "pin:" },
  annotations: { prefix: "note:" },
  measures: { prefix: "measure:" },
} satisfies Record<TripPart, readonly string[] | { prefix: string }>;

export function bindTrip(doc: TripDoc, models: TripModels, env: TripEnv): TripBinding {
  const { stops, views, engine } = models;
  const dbg = (...a: unknown[]): void => env.debug?.(...a);
  const editable = signal(doc.editable);
  const editionNote = signal<string | null>(null);
  /** Why the last incoming value was not applied (a host on a newer Atlas):
   *  shown over the edition note until a value applies again. */
  const refusal = signal<string | null>(null);
  /** A trip edits only while the document does and its last incoming value
   *  was readable: a peer that could not read its host's newer trip would
   *  otherwise write an older one over it. */
  const canEdit = (): boolean => doc.editable && untrack(() => refusal.get()) === null;
  const syncEditable = (): void => {
    const on = canEdit();
    editable.set(on);
    engine.setEditable(on);
  };

  let applying = false;
  let disposed = false;
  /** The value this binding last wrote: its own change, not one to apply. */
  let lastSet: JsonValue | undefined;
  /** The trip as last applied or written: an edit replaces only its own
   *  keys in it, and an incoming value applies only the keys it changes. */
  let base: TripObject = {};
  let pins: TripPin[] = [];
  let annotations: Annotation[] = [];
  let measures: Measure[] = [];
  /** The map the trip names (kept when another is shown). */
  let tripMap: MapChoice = env.defaults().map;
  /** The edition the trip is planned on: its map's edition in effect. */
  const plannedEdition = (): string => editionInEffect(tripMap, env.published) ?? "base";
  /** The note for the map now shown. Once a show has resolved (`shown`), a
   *  road-less map where an installed disc should be (shownEdition over what
   *  is installed) means that disc could not be read, which the note says
   *  rather than "not installed". Before it (a map edit, whose show is still
   *  on its way) nothing is inferred. */
  const noteFor = (onMap: string, shown = true): string | null => {
    const expected = shownEdition(tripMap, (id) => env.installed(id), env.published);
    const unreadable = shown && onMap === NO_ROADS && expected !== NO_ROADS ? expected : null;
    return editionNoteText(plannedEdition(), onMap, unreadable);
  };
  let ticket = 0;
  let first = true;
  let markOpened: () => void = () => {};
  const opened = new Promise<void>((resolve) => {
    markOpened = resolve;
  });
  /** An incoming value replaced the stops and the window has not heard it
   *  yet (stopsApplied waits for the re-resolve). */
  let owedStops = false;
  const payStops = (): void => {
    if (!owedStops) return;
    owedStops = false;
    env.stopsApplied?.();
  };

  const write = (label: string, part: TripPart): void => {
    if (applying || disposed) return;
    if (!canEdit()) {
      dbg("skipped write (read only)", label);
      return;
    }
    const encoded = encodeTrip(
      {
        map: tripMap,
        stops: stops.snapshot(),
        roundTrip: untrack(() => stops.roundTrip.get()),
        options: { ...untrack(() => models.options.get()) },
        settings: { ...untrack(() => models.settings.get()) },
        view: engine.currentView(),
        views: views.list(),
        pins,
        annotations,
        measures,
      },
      env.publishedForWrite,
    );
    let next: TripObject = { ...base };
    // A new trip says what it is, and which map it is planned on, once.
    if (!("format" in next)) {
      next.format = encodedField(encoded, "format");
      next.version = encodedField(encoded, "version");
      if (!("edition" in next) && !("map" in next))
        for (const k of PART_KEYS.map) if (k in encoded) next[k] = encodedField(encoded, k);
    }
    const keys = PART_KEYS[part];
    if ("prefix" in keys) {
      const { prefix } = keys;
      next = Object.fromEntries(Object.entries(next).filter(([k]) => !k.startsWith(prefix)));
      for (const k of Object.keys(encoded))
        if (k.startsWith(prefix)) next[k] = encodedField(encoded, k);
    } else
      for (const k of keys) {
        if (k === "region" && !(k in encoded)) delete next.region;
        else next[k] = encodedField(encoded, k);
      }
    // Where the map was goes out with each real edit (ruling 4).
    // A region pick fits the new map asynchronously. Reopening this edit
    // should fit that region, even when the old camera was still on screen.
    next.view =
      part === "map" && base.region !== next.region ? null : encodedField(encoded, "view");
    dbg("set", label, changedKeys(base, next));
    base = next;
    lastSet = next;
    doc.set(next, label);
  };

  const apply = (value: JsonValue): void => {
    let trip: Trip;
    try {
      trip = decodeTrip(value, env.defaults());
    } catch (err) {
      // Open refused this before any window; a later bad value (a host on a
      // newer Atlas) is not applied, and the note line says why the trip
      // stopped following it. Work the last good value started (an edition
      // switch, its stops) still finishes.
      console.warn("atlas: a trip value could not be applied", err);
      refusal.set(incomingRefusal(err));
      syncEditable();
      if (first) markOpened();
      return;
    }
    const wasRefused = untrack(() => refusal.get()) !== null;
    refusal.set(null);
    if (wasRefused) syncEditable();
    const incoming = asObject(value);
    const changed = first ? null : new Set(changedKeys(base, incoming));
    const has = (k: string): boolean => changed === null || changed.has(k);
    const hasPrefix = (p: string): boolean =>
      changed === null || [...changed].some((k) => k.startsWith(p));
    dbg(first ? "open" : "apply", changed ? [...changed] : Object.keys(incoming));
    const restore = first ? trip.view : null;
    const opening = first;
    first = false;
    base = incoming;
    let stopsLoaded = false;
    applying = true;
    try {
      if (has("stops") || has("roundTrip")) {
        if (!opening && stops.pendingEdits())
          dbg("skipped write", "a stop edit waiting on its lookup: the incoming stops replace it");
        stops.load(trip.stops, trip.roundTrip);
        stopsLoaded = true;
      }
      if (has("views")) views.load(trip.views);
      if (hasPrefix("pin:")) {
        pins = trip.pins.map((p) => ({ ...p }));
        engine.setPins(pins);
      }
      if (hasPrefix("note:")) {
        annotations = trip.annotations.map(copyAnnotation);
        engine.setAnnotations(annotations);
      }
      if (hasPrefix("measure:")) {
        measures = trip.measures.map((m) => ({ ...m }));
        engine.setMeasures(measures);
      }
      if (has("options")) models.options.set({ ...trip.options });
      if (has("settings")) models.settings.set({ ...trip.settings });
    } finally {
      applying = false;
    }
    // stopsApplied follows the re-resolve, so rows still being looked up
    // read as pending (the window plans once they settle). It is owed until
    // then, even past a newer edition change that supersedes this one.
    if (stopsLoaded && !opening) owedStops = true;
    const mapChanged =
      has("map") || has("year") || has("edition") || has("mapEdition") || has("region");
    if (opening || mapChanged) showTripMap(trip, restore);
    else {
      if (stopsLoaded) reresolveStale(untrack(() => models.edition.get()));
      payStops();
    }
  };

  /** Looks up again every typed place found on another edition, or never
   *  (a row saved while its lookup was still out). Writes nothing. */
  const reresolveStale = (onMap: string): void => {
    const stale = stops
      .snapshot()
      .some(
        (s) => s.source.kind === "place" && s.source.query.trim() !== "" && s.resolvedOn !== onMap,
      );
    if (!stale) return;
    dbg("re-resolve", "→", onMap);
    stops.reresolve(onMap);
  };

  /** Shows the trip's map (ruling 1, amended): its edition in effect when
   *  that disc is here, else the latest older one installed, else no roads —
   *  never the user's edition or the built-in highways under a year, and
   *  never installing. Then re-resolves the stops planned on another. */
  const showTripMap = (trip: Trip, restore: Trip["view"]): void => {
    tripMap = trip.map;
    if (JSON.stringify(untrack(() => models.mapChoice.get())) !== JSON.stringify(trip.map))
      models.mapChoice.set({ ...trip.map });
    const planned = plannedEdition();
    const shown = shownEdition(trip.map, (id) => env.installed(id), env.published);
    const mine = ++ticket;
    /** The map that was put up: `shown`, or — a year whose disc cannot be
     *  read — the road-less map, never the map shown before (the boot's,
     *  possibly the built-in highways). Null when nothing was. */
    const putUp = async (): Promise<string | null> => {
      if (await engine.showEdition(shown, trip.map.region).catch(() => false)) return shown;
      if (trip.map.map !== "year" || shown === NO_ROADS || disposed || mine !== ticket) return null;
      dbg("unreadable", shown, "→", NO_ROADS);
      return (await engine.showEdition(NO_ROADS, trip.map.region).catch(() => false))
        ? NO_ROADS
        : null;
    };
    void putUp()
      .then((up) => {
        // A newer show (or a map edit) took over: the trip is open either way.
        if (disposed || mine !== ticket) {
          markOpened();
          return;
        }
        if (up !== null && untrack(() => models.edition.get()) !== up) models.edition.set(up);
        const onMap = untrack(() => models.edition.get());
        editionNote.set(noteFor(onMap));
        if (onMap !== planned) dbg("edition", planned, "→", onMap);
        if (restore) engine.restoreView(restore);
        reresolveStale(onMap);
        payStops();
        markOpened();
      })
      .catch((error: unknown) => {
        console.warn("atlas: showing the trip's edition failed", error);
        markOpened();
      });
  };

  const unsubs: (() => void)[] = [
    stops.onEdit((label) => {
      write(label, "stops");
    }),
    views.onEdit((label) => {
      write(label, "views");
    }),
    engine.onPinsEdit((next, label) => {
      pins = next.map((p) => ({ ...p }));
      write(label, "pins");
    }),
    engine.onAnnotationsEdit((next, label) => {
      annotations = next.map(copyAnnotation);
      write(label, "annotations");
    }),
    engine.onMeasuresEdit((next, label) => {
      measures = next.map((m) => ({ ...m }));
      write(label, "measures");
    }),
  ];

  // Undo, Redo, Revert or a peer: applied as it comes. A stop edit still
  // waiting on its lookup survives a value that leaves the stops alone.
  // Only the echo of this binding's own set is skipped: Redo of the newest
  // step restores that very object, from elsewhere (`local` false).
  doc.onChange((e) => {
    if (disposed || (e.local && doc.value === lastSet)) return;
    apply(doc.value);
  });
  doc.onShareChange(() => {
    if (disposed) return;
    const was = untrack(() => editable.get());
    syncEditable();
    // Turned read only (the host left) with a stop edit still waiting on its
    // lookup: it can no longer be written, so the stops go back to the trip.
    if (was && !canEdit() && stops.pendingEdits()) {
      dbg("skipped write (read only)", "a stop edit waiting on its lookup: the stops go back");
      const trip = decodeTrip(base, env.defaults());
      applying = true;
      try {
        stops.load(trip.stops, trip.roundTrip);
      } finally {
        applying = false;
      }
      reresolveStale(untrack(() => models.edition.get()));
      owedStops = true;
      payStops();
    }
  });

  engine.setEditable(canEdit());
  apply(doc.value);

  return {
    editable,
    opened,
    editionNote: computed(() => refusal.get() ?? editionNote.get()),
    edited(label, part) {
      if (applying || disposed) return;
      // Read only (a peer before its host): nothing is written, and the
      // trip's own map and note stay what the document says.
      if (!canEdit()) {
        dbg("skipped write (read only)", label);
        return;
      }
      if (part === "map") {
        // The user chose another map (Layers): it is the trip's.
        ticket++;
        tripMap = { ...untrack(() => models.mapChoice.get()) };
        editionNote.set(
          noteFor(
            untrack(() => models.edition.get()),
            false,
          ),
        );
        // A superseded incoming value's stops are still owed to the window.
        payStops();
      }
      write(label, part);
    },
    mapShown() {
      if (disposed || untrack(() => refusal.get()) !== null) return;
      ticket++;
      editionNote.set(noteFor(untrack(() => models.edition.get())));
    },
    seedRoute(sources) {
      if (disposed || !canEdit()) return false;
      stops.flushPending();
      applying = true;
      try {
        stops.load(
          sources.map((source, i) => ({
            id: `stop-${String(i + 1)}`,
            source,
            resolved:
              source.kind === "point"
                ? { lon: source.lon, lat: source.lat, label: source.label }
                : null,
            resolvedOn: null,
          })),
          false,
        );
      } finally {
        applying = false;
      }
      write("Route from Link", "stops");
      reresolveStale(untrack(() => models.edition.get()));
      return true;
    },
    flush() {
      if (!disposed) stops.flushPending();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const u of unsubs) u();
    },
  };
}

/** Legacy per-user pushpins (Atlas Pushpins.json in Documents, an array
 *  of `{ lon, lat, label }`) and saved views (prefs "atlas"/"views"), as a
 *  trip's items. Damaged entries are dropped. */
export function legacyItems(
  pinsJson: unknown,
  viewsValue: unknown,
  newId: () => string,
): { pins: TripPin[]; views: SavedView[] } {
  // The trip file's own decoders and caps: a legacy file is as untrusted as a trip.
  const pins: TripPin[] = [];
  if (Array.isArray(pinsJson))
    for (const p of pinsJson) {
      if (pins.length >= MAX_PINS) break;
      if (!p || typeof p !== "object" || Array.isArray(p)) continue;
      const pin = decodePin("", { ...p, n: pins.length + 1 });
      if (pin) pins.push({ ...pin, id: newId() });
    }
  // Each entry gets a stand-in id to be decoded with; the kept ones get new ids.
  const views = decodeViews(
    Array.isArray(viewsValue)
      ? viewsValue.map((v: unknown, i) =>
          v && typeof v === "object" && !Array.isArray(v) ? { ...v, id: String(i) } : v,
        )
      : [],
  ).map((v) => ({ ...v, id: newId() }));
  return { pins, views };
}

/** `value` with legacy pins and saved views added (and `view`): the
 *  "Import Pushpins" edit. Nothing else in the trip changes. */
export function withLegacyItems(
  value: JsonValue,
  legacy: { pins: TripPin[]; views: SavedView[] },
  view: ViewPlace,
): JsonValue {
  const next = asObject(value);
  // Only the pins, views and view are taken from it (never a map key), so
  // no edition counts as published here: nothing it encodes for the map
  // could be written.
  const encoded = encodeTrip(
    {
      ...emptyTrip(DEFAULT_TRIP, defaultChoice()),
      pins: legacy.pins,
      views: legacy.views,
      view,
    },
    () => false,
  );
  if (!("format" in next)) {
    next.format = encodedField(encoded, "format");
    next.version = encodedField(encoded, "version");
  }
  for (const k of Object.keys(encoded))
    if (k.startsWith("pin:")) next[k] = encodedField(encoded, k);
  next.views = encodedField(encoded, "views");
  next.view = encodedField(encoded, "view");
  return next;
}
