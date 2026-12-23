// view.ts — Atlas's window: the dock layout (Find, Directions, Pins, Layers,
// Itinerary and Overview panels around the map), the three-tool toolbar and
// its commands, and the status bar. The map itself — canvas drawing, pan/zoom
// pointer handling, tiled-data streaming, pushpins — is the engine in
// map-canvas.ts; routing and the Find index run in the routing worker
// (route-worker.ts, reached through route-client.ts). Each panel is built by
// its module under panels/ from one AtlasContext (context.ts).

import { DIRECTIONS_KIND } from "./letter-kind.ts";
import { must } from "./must.ts";
import {
  Box,
  Command,
  type Menu,
  DockLayout,
  StatusBar,
  Text,
  closePanel,
  computed,
  dockCenter,
  dockLayout,
  dockSplit,
  dockTabs,
  effect,
  signal,
  untrack,
  type Widget,
  type Window,
} from "../../sdk/gui/toolkit.ts";
import { ShareStatus } from "../../sdk/gui/status.ts";
import type { WindowDocument } from "../../sdk/gui/document.ts";
import { mountView, onCleanup, type ViewCx } from "../../sdk/gui/view.ts";
import { getAppValue, setAppValue } from "../../sdk/system/prefs.ts";
import { storage } from "../../sdk/system/prefs/app-state.ts";
import { createAtlasState, formatCoords, formatScale, lonLatOfWorld } from "./store.ts";
import { mountAtlasEngine } from "./map-canvas.ts";
import { createRouteClient, isSuperseded, type WorkerLike } from "./route-client.ts";
import type { PlanResult } from "./route-plan.ts";
import { shownRouteValue, windowScriptTarget, type AtlasScriptTarget } from "./script-service.ts";
import type { AtlasRoute } from "./wren.ts";
import { buildSearchIndex, candidates, type SearchIndex } from "./search-index.ts";
import { createStops, loadTrip, type Stop, type StopSource, type TripStore } from "./stops.ts";
import { tripId } from "./trip-file.ts";
import { bindTrip, type TripBinding, type TripDoc } from "./trip-doc.ts";
import { printTrip } from "./print.ts";
import { calendarDays, directionsMail, directionsMailBody, stopNames } from "./share-out.ts";
import { routeLink } from "./links.ts";
import type { Itinerary } from "./itinerary.ts";
import { remove as removeDraft, saveDraft } from "../../sdk/system/mail.ts";
import { Calendar, Mail } from "../../sdk/system/scripting/clients.ts";
import { alertDialog, confirmDialog } from "../../sdk/system/dialog.ts";
import type { RouteOptions } from "./router.ts";
import { describePlace } from "./nearest.ts";
import { discMeta, editionData, getMapChoice, politicalMap } from "./data-source.ts";
import { NO_ROADS, editionById, type EditionDetail } from "./catalog.ts";
import { editionInEffect, statusText, type MapChoice } from "./map-choice.ts";
import { historyDrawYear } from "./timeline.ts";
import {
  createPlayback,
  discPlayable,
  historyPlayYears,
  playBlockedReason,
  playYears,
  playableYears,
} from "./play.ts";
import { compareChoices, createComparison } from "./compare.ts";
import { batch, type ReadSignal, type Signal } from "../../sdk/std/signal.ts";
import { wireMapMenu } from "./map-menu.ts";
import type { AtlasContext } from "./context.ts";
import {
  asksDirections,
  createLayerVisibility,
  hasDirectionsData,
  layerValues,
  persistLayers,
  type LayerStore,
} from "./layers.ts";
import type { JsonValue } from "../../sdk/std/json-value.ts";
import { hasStreetFiles, tigerMeta } from "./editions.ts";
import { buildFindPanel } from "./panels/find.ts";
import { buildPlaceCard } from "./panels/place-card.ts";
import type { CalloutView } from "./map-canvas.ts";
import type { PlacesClient } from "./places-source.ts";
import type { BusinessesClient } from "./businesses-source.ts";
import { routeLine } from "./route-hit.ts";
import { createVoice } from "../../sdk/system/speech.ts";
import { createModuleWorker } from "../../sdk/lib/workers.ts";
import { createReader } from "./speak.ts";
import { itineraryRows } from "./instructions.ts";
import { buildDirectionsPanel, directionsMenu } from "./panels/directions.ts";
import { createDirections, routingChanged, rowState } from "./directions-model.ts";
import { now } from "../../sdk/std/time.ts";
import { buildPinsPanel, pinsMenu } from "./panels/pins.ts";
import { createViews } from "./views.ts";
import { buildLayersPanel } from "./panels/layers.ts";
import type { DiscStatuses } from "./disc-status.ts";
import { buildItineraryPanel } from "./panels/itinerary.ts";
import { buildOverviewPanel } from "./panels/overview.ts";

/** Find, Directions and Pins tabbed at the top of a 290px left column, Layers
 *  (with Overview) below them; Itinerary 250px under the map. Itinerary and
 *  Overview start closed: Show puts them back here. */
const ATLAS_DEFAULT_LAYOUT = ["itinerary", "overview"].reduce(
  closePanel,
  dockLayout(
    dockSplit(
      "x",
      [
        dockSplit(
          "y",
          [
            dockTabs(["find", "directions", "pins"], "directions"),
            dockTabs(["layers", "overview"], "layers"),
          ],
          // Weights (this split holds no center): Layers about 40% of the
          // column, so Find and Directions keep the room they need.
          [3, 2],
        ),
        dockSplit("y", [dockCenter(), dockTabs(["itinerary"])], [1, 250]),
      ],
      [290, 1],
    ),
  ),
);

const PANELS: {
  id: string;
  title: string;
  icon: string;
  build(ctx: AtlasContext): Widget;
  /** The panel's ⋯ menu. */
  menu?(ctx: AtlasContext): Menu;
}[] = [
  { id: "find", title: "Find", icon: "search", build: buildFindPanel },
  {
    id: "directions",
    title: "Directions",
    icon: "directions",
    build: buildDirectionsPanel,
    menu: directionsMenu,
  },
  { id: "pins", title: "Pins", icon: "map-pin", build: buildPinsPanel, menu: pinsMenu },
  { id: "layers", title: "Layers", icon: "database", build: buildLayersPanel },
  { id: "itinerary", title: "Itinerary", icon: "list-box", build: buildItineraryPanel },
  { id: "overview", title: "Overview", icon: "map", build: buildOverviewPanel },
];

/** The nearest road and town are asked at most this often (ms). */
const NEAREST_INTERVAL_MS = 100;
/** The longest Play waits for one year's route before it moves on (ms). */
const PLAY_STEP_LIMIT_MS = 20000;

export interface AtlasViewDeps {
  politicalVolume?: ReadSignal<string | null>;
  /** Starts the routing worker (a test gives a fake). */
  spawnRouteWorker?: () => WorkerLike;
  /** The trip the window shows (a document kind's); none: an empty trip
   *  kept in memory. */
  document?: WindowDocument;
  /** The Atlas instance's disc statuses (disc-status.ts): what is installed
   *  and what is published. index.ts reads the catalog once before a window
   *  is built. */
  discs: DiscStatuses;
}

export interface AtlasViewHandle {
  root: Window;
  context: AtlasContext;
  /** Reports an edit still waiting on a lookup (before the window closes). */
  flush(): void;
  /** An `atlas:route` link: its stops as one "Route from Link" edit, then
   *  Get Directions once the places are found. */
  seedRoute(sources: readonly StopSource[]): boolean;
  /** What a script's `import "atlas" for Atlas` acts on in this window. */
  scriptTarget: AtlasScriptTarget;
  /** The route this window shows, as `Atlas.shownRoute` publishes it. */
  shownRoute: ReadSignal<AtlasRoute | null>;
  onQuit(): void;
}

/** A trip with no file (a headless view): edits stay in memory. */
function memoryTrip(): TripDoc {
  let value: JsonValue = {};
  return {
    get value() {
      return value;
    },
    set(v) {
      value = v;
    },
    onChange() {},
    editable: true,
    onShareChange() {},
  };
}

function spawnRouteWorker(): WorkerLike {
  const w = createModuleWorker(new URL("./route-worker.ts", import.meta.url));
  return {
    postMessage: (m) => {
      w.postMessage(m);
    },
    terminate: () => {
      void w.terminate();
    },
    set onmessage(fn: ((e: { data: unknown }) => void) | null) {
      w.onmessage =
        fn &&
        ((e) => {
          fn({ data: e.data });
        });
    },
    set onerror(fn: ((e: unknown) => void) | null) {
      w.onerror =
        fn &&
        ((e) => {
          fn(e);
        });
    },
  };
}

function atlasView(cx: ViewCx, deps: AtlasViewDeps): AtlasViewHandle {
  const window = cx.window;
  const state = createAtlasState();

  const stage = new Box().grow().minH(0).minW(0).relative().clip();
  const discs = deps.discs;
  /** The former places the routing worker searches for Find, or null. */
  const historyPlaces = signal<Blob | null>(null);
  /** The Places disc's client while its overlay is attached, else null. */
  const places = signal<PlacesClient | null>(null);
  /** The Businesses disc's client while its overlay is attached, else null. */
  const businesses = signal<BusinessesClient | null>(null);
  /** The open callout, where the place card shows it. */
  const callout = signal<CalloutView | null>(null);
  const engine = mountAtlasEngine(stage, state, window, {
    newId: tripId,
    published: discs.published,
    // Find searches the history disc's former places while its overlay
    // shows: the routing worker holds them and answers each query (Find
    // asks again when they change).
    onHistoryPlaces: (file) => {
      routeClient.setHistoryPlaces(file);
      historyPlaces.set(file);
    },
    onPlaces: (client) => {
      places.set(client);
    },
    onBusinesses: (client) => {
      businesses.set(client);
    },
    onCallout: (c) => {
      callout.set(c);
    },
  });

  // The routing worker plans routes and builds Find's index; the index comes
  // back once as plain data and every query is answered here, synchronously
  // (the history disc's former places stay in the worker, asked per query).
  // Detailed and the TIGER editions route on their discs' own data (read here,
  // parsed in the worker).
  const routeClient = createRouteClient(
    deps.spawnRouteWorker ?? spawnRouteWorker,
    storage.getBool("yore.atlas.routeDebug"),
    editionData,
    storage.getBool("yore.atlas.addressDebug"),
  );
  // Sweep older leftovers and discs removed outside Add/Remove Programs.
  let forgotten = "";
  effect(() => {
    const all = discs.statuses.get();
    if (!all) return;
    const gone = [...all]
      .filter(([id, st]) => hasStreetFiles(id) && st.state === "missing")
      .map(([id]) => id)
      .sort();
    const key = gone.join(",");
    if (key === forgotten) return;
    forgotten = key;
    untrack(() => {
      routeClient.forgetStreetIndexes(gone);
    });
  });
  // Whether the Detailed or TIGER disc on the map has routing roads (null:
  // not read, or another edition). Read again after Layers installs or updates a disc.
  const editionRouting = signal<boolean | null>(null);
  let routingTicket = 0;
  const recheckEditionRouting = (): void => {
    const ticket = ++routingTicket;
    const edition = untrack(() => state.edition.get());
    if (!asksDirections(edition)) {
      editionRouting.set(null);
      return;
    }
    discMeta(edition)
      .then((meta) => {
        if (ticket !== routingTicket) return;
        let has = hasDirectionsData(meta as JsonValue);
        try {
          tigerMeta(meta as JsonValue);
        } catch (err) {
          // A TIGER disc this Atlas cannot route on (another tile size, a
          // malformed member): say so, and route on the built-in highways.
          console.warn(`atlas: ${edition}'s routing data cannot be used`, err);
          has = false;
        }
        // A disc updated in the session: the worker reads its roads again.
        // From null (first read after a switch) the switch already forgot them.
        if (
          routingChanged(
            untrack(() => editionRouting.get()),
            has,
          )
        ) {
          routeClient.forgetEdition(edition);
          // Plans made on the roads read before are no longer the disc's.
          directions.clearPlanCache();
        }
        editionRouting.set(has);
      })
      .catch((err: unknown) => {
        console.warn(`atlas: ${edition}'s meta could not be read`, err);
      });
  };
  let quitting = false;
  const workerIndex = signal<SearchIndex | null>(null);
  let indexFailed = false;
  let indexRetried = false;
  let indexTicket = 0;
  // Find and the stop fields search the shown edition's places: Detailed's
  // own (Anchorage, Honolulu, San Juan) once its roads are in the worker.
  // The last index stays until the new edition's lands.
  let editionShown = false;
  /** The edition `workerIndex` is for. */
  let indexEdition: string | null = null;
  const requestIndex = (): void => {
    const ticket = ++indexTicket;
    const edition = untrack(() => state.edition.get());
    routeClient
      .index(edition)
      .then((idx) => {
        if (quitting || ticket !== indexTicket) return;
        indexEdition = edition;
        workerIndex.set(idx);
        // The stop rows waiting for this edition's index are looked up on it
        // (address rows were looked up at the switch).
        stops.indexLanded(edition);
      })
      .catch((err: unknown) => {
        if (quitting || ticket !== indexTicket) return;
        indexFailed = true;
        console.warn("atlas: the Find index could not be built", err);
        // Rows waiting for it ask once more; after that they settle.
        if (indexRetried) {
          stops.indexUnavailable();
          indexGaveUp();
        } else if (stops.waitingForIndex() || indexWaiters.length) ensureIndex();
      });
  };
  const timelineDebug = storage.getBool("yore.atlas.timelineDebug");
  /** Every disc edition the map has shown: the worker may hold any of them
   *  (a script's plan re-sends a released one), so each switch releases all
   *  but the one shown — the client posts only for those it holds. */
  const shownDiscs = new Set<string>();
  effect(() => {
    const edition = state.edition.get();
    untrack(() => {
      // The worker holds one disc edition at a time (ruling 7).
      for (const other of shownDiscs)
        if (other !== edition && routeClient.releaseEdition(other) && timelineDebug)
          console.debug("[atlas-timeline] release", other, "→", edition);
      const disc = edition !== "base" && edition !== NO_ROADS;
      if (disc) shownDiscs.add(edition);
      // Read the disc's roads afresh on every switch to it: the plan the
      // switch runs must not use roads read off a disc since replaced.
      if (disc) routeClient.forgetEdition(edition);
      recheckEditionRouting();
      // A new edition's index gets its own retry.
      indexFailed = false;
      indexRetried = false;
      requestIndex();
      // On a switch, addresses are looked up again at once; places wait for
      // the index. (The first run, at build, has no stops yet.)
      if (editionShown) stops.reresolve(edition);
      editionShown = true;
    });
  });
  // Find and the stop rows ask again, once, when the shown edition's index
  // request died (with the worker, or reading the disc).
  const ensureIndex = (): void => {
    const have =
      untrack(() => workerIndex.get()) && indexEdition === untrack(() => state.edition.get());
    if (!indexFailed || indexRetried || have) return;
    indexRetried = true;
    indexFailed = false;
    requestIndex();
  };
  // The worker has no pushpins; the page's are added to its index.
  const capitals = signal<SearchIndex["towns"]>([]);
  const index = signal<SearchIndex | null>(null);
  /** Scripts waiting for the shown edition's index (a cold Atlas has none yet). */
  let indexWaiters: { resolve(idx: SearchIndex): void; reject(err: Error): void }[] = [];
  const shownIndex = (): SearchIndex | null => {
    const idx = untrack(() => index.get());
    return idx && indexEdition === untrack(() => state.edition.get()) ? idx : null;
  };
  effect(() => {
    const idx = workerIndex.get();
    const pins = state.pins.get();
    const historic = capitals.get();
    const byName = new Map(historic.map((t) => [t.name, t]));
    // The world gazetteer sometimes gives the same city a modern country name.
    const replaced = (town: SearchIndex["towns"][number]) => {
      const capital = byName.get(town.name);
      return (
        capital &&
        (capital.id === town.id ||
          (town.country &&
            Math.abs(capital.lon - town.lon) < 0.25 &&
            Math.abs(capital.lat - town.lat) < 0.25))
      );
    };
    index.set(
      idx && {
        ...idx,
        towns: historic.length
          ? [...historic, ...idx.towns.filter((town) => !replaced(town))]
          : idx.towns,
        pins: pins.slice(),
      },
    );
    const ready = untrack(shownIndex);
    if (ready && indexWaiters.length) {
      const waiting = indexWaiters;
      indexWaiters = [];
      for (const w of waiting) w.resolve(ready);
    }
  });
  /** The shown edition's index once it is here (pins included). A waiter
   *  whose caller ended (`signal`) leaves the list and rejects. */
  const whenIndex = (signal?: AbortSignal): Promise<SearchIndex> => {
    const ready = shownIndex();
    if (ready) return Promise.resolve(ready);
    if (signal?.aborted) return Promise.reject(new Error("the program ended"));
    ensureIndex();
    return new Promise((resolve, reject) => {
      const waiter = {
        resolve: (idx: SearchIndex) => {
          signal?.removeEventListener("abort", ended);
          resolve(idx);
        },
        reject: (err: Error) => {
          signal?.removeEventListener("abort", ended);
          reject(err);
        },
      };
      function ended(): void {
        indexWaiters = indexWaiters.filter((w) => w !== waiter);
        reject(new Error("the program ended"));
      }
      signal?.addEventListener("abort", ended, { once: true });
      indexWaiters.push(waiter);
    });
  };
  /** The index could not be built (its retry failed too): scripts waiting hear why. */
  const indexGaveUp = (): void => {
    const waiting = indexWaiters;
    indexWaiters = [];
    for (const w of waiting) w.reject(new Error("the map's places could not be loaded"));
  };

  const tripStore: TripStore = {
    get: () => getAppValue("atlas", "trip"),
    set: (v) => {
      setAppValue("atlas", "trip", v);
    },
  };
  /** Matches a stop row's lookup sees (the index's own search is capped at 1000). */
  const STOP_LOOKUP_LIMIT = 1000;
  const stops = createStops({
    newId: tripId,
    edition: () => untrack(() => state.edition.get()),
    lookup: (q) => {
      const idx = untrack(() => index.get());
      // The shown edition's index is on its way: the row waits for it.
      if (indexEdition !== untrack(() => state.edition.get())) return null;
      // Every match: a row finds the place it had among all of them.
      return idx ? candidates(idx, q, STOP_LOOKUP_LIMIT) : [];
    },
    lookupAddress: (q, lane) =>
      routeClient
        .address(
          untrack(() => state.edition.get()),
          q,
          lane,
        )
        .then((a) => (isSuperseded(a) ? null : a)),
    // A row found the index missing: ask again, or settle when that failed too.
    onIndexNeeded: () => {
      if (!indexFailed) return;
      if (indexRetried)
        queueMicrotask(() => {
          stops.indexUnavailable();
        });
      else ensureIndex();
    },
  });
  const plan = signal<PlanResult | null>(null);
  let tripRef: TripBinding | null = null;
  const directions = createDirections({
    stops,
    routeClient,
    plan,
    tripStore,
    edition: state.edition,
    now,
    debug: storage.getBool("yore.atlas.routeDebug"),
    // The trip binding is made below; until then the trip is editable.
    editable: () => (tripRef ? untrack(() => must(tripRef, "tripRef").editable.get()) : true),
  });
  onCleanup(() => {
    directions.dispose();
  });
  // The itinerary row the user picked, linked between map, ribbon and table.
  const selectedStep = signal<number | null>(null);
  // The engine's draw reads its own signals (the scale); untracked, so only
  // a new plan repaints the route. A new plan drops the selection.
  effect(() => {
    const p = plan.get();
    untrack(() => {
      engine.setPlan(p);
      selectedStep.set(null);
    });
  });
  effect(() => {
    const coords = directions.previewRoute.get();
    untrack(() => {
      engine.setRoutePreview(coords);
    });
  });
  effect(() => {
    const step = selectedStep.get();
    untrack(() => {
      engine.setSelectedStep(step);
    });
  });
  // Hovering a stretch of the route on the map selects its row.
  engine.onHoverStep((step) => {
    selectedStep.set(step);
  });

  // Read Directions Aloud: one Voice per window (the user's preferred voice and
  // rate), made on the first reading and let go on quit. Each step's row is
  // selected as it starts; a new plan or Clear Route stops it.
  const readerDebug = storage.getBool("yore.atlas.routeDebug");
  let voice: ReturnType<typeof createVoice> | null = null;
  const reader = createReader({
    steps: () => plan.get()?.itinerary.steps ?? [],
    facts: (i) => {
      const it = plan.get()?.itinerary;
      return it ? itineraryRows(it)[i]?.facts : undefined;
    },
    voice: () => (voice ??= createVoice()),
    select: (i) => {
      selectedStep.set(i);
    },
    onStart: () => {
      voice?.unlock();
      dock.show("itinerary");
    },
    debug: readerDebug
      ? (line) => {
          console.debug("[atlas-route] read", line);
        }
      : undefined,
  });
  onCleanup(() => {
    reader.dispose();
  });
  effect(() => {
    plan.get();
    untrack(() => {
      reader.stop();
    });
  });

  // The Layers panel's switches, saved under prefs "atlas"/"layers"; the
  // engine redraws when one changes (reads tracked, the call untracked).
  const layerStore: LayerStore = {
    get: () => getAppValue("atlas", "layers"),
    set: (v) => {
      setAppValue("atlas", "layers", v);
    },
  };
  const layers = createLayerVisibility(layerStore);
  persistLayers(layers, layerStore);
  effect(() => {
    const v = layerValues(layers);
    untrack(() => {
      engine.setLayers(v);
    });
  });

  const dock = new DockLayout({ persistKey: "atlas.dock", defaultLayout: ATLAS_DEFAULT_LAYOUT })
    .floating()
    .center(stage)
    .grow()
    .minW(0)
    .minH(0);
  // The trip document: opening, Undo, Revert and a peer's change load the
  // models; each user edit writes the trip as one step (trip-doc.ts).
  const views = createViews({ newId: tripId });
  const options: Signal<RouteOptions> = {
    get: () => ({
      objective: directions.objective.get(),
      avoidTolls: directions.avoidTolls.get(),
      avoidFerries: directions.avoidFerries.get(),
    }),
    set: (o) => {
      batch(() => {
        directions.objective.set(o.objective);
        directions.avoidTolls.set(o.avoidTolls);
        directions.avoidFerries.set(o.avoidFerries);
      });
    },
  };
  /** The map the trip is planned on (the trip's `map`/`year`); a new trip
   *  starts on the user's own choice. */
  const mapChoice: Signal<MapChoice> = signal(getMapChoice());
  const tripDebug = storage.getBool("yore.atlas.tripDebug");
  const trip: TripBinding = (tripRef = bindTrip(
    deps.document ?? memoryTrip(),
    {
      stops,
      views,
      engine,
      options,
      settings: directions.trip,
      edition: state.edition,
      mapChoice,
    },
    {
      // What is on the map now is installed too (a disc Layers installed).
      installed: (id) =>
        id === "base" || discs.current(id) || id === untrack(() => state.edition.get()),
      // What is shown counts an unknown status as published; writes fail
      // closed until the catalog says so.
      published: discs.published,
      publishedForWrite: discs.publishedForWrite,
      defaults: () => ({ settings: loadTrip(tripStore), map: getMapChoice() }),
      stopsApplied: () => {
        showStopsRoute();
      },
      debug: tripDebug
        ? (...a) => {
            console.debug("[atlas-trip]", ...a);
          }
        : undefined,
    },
  ));
  onCleanup(() => {
    trip.dispose();
  });
  // A trip that opens with a route (two places or more) shows it again, and
  // so does Undo, Redo, Revert or a peer's value that brings the stops back
  // (trip-doc's stopsApplied, below): the directions start once the places
  // are ready (a plan never writes). Any stops edit first hands the button
  // back.
  let disarmResume = (): void => {};
  function showStopsRoute(): void {
    disarmResume();
    const rows = untrack(() => stops.stops.get());
    if (rows.filter((r) => r.resolved).length < 2) {
      directions.stopRoute();
      // Places still being looked up (a peer's or Undo's stops, re-resolved
      // on this map): the route is planned once they settle with two.
      if (!rows.some((r) => rowState(r) === "pending")) return;
    }
    let unsubscribe = (): void => {};
    const resume = effect(() => {
      if (directions.request.get().kind !== "ready") return;
      untrack(() => {
        if (!directions.started.get()) directions.getDirections();
      });
      queueMicrotask(() => {
        stopResume();
      });
    });
    const stopResume = (): void => {
      resume();
      unsubscribe();
    };
    unsubscribe = stops.onEdit(() => {
      stopResume();
    });
    disarmResume = stopResume;
  }
  // Only once the trip's own map is shown: the map before it (the boot's)
  // is not the trip's, and a road-less year must never plan on the built-in
  // highways. Rows the trip's map looks up again are waited for.
  const openedWithRoute = untrack(() => stops.stops.get()).filter((r) => r.resolved).length >= 2;
  if (openedWithRoute)
    void trip.opened.then(() => {
      if (!quitting) showStopsRoute();
    });
  onCleanup(() => {
    disarmResume();
  });

  // ── Play (plan ruling 6) ────────────────────────────────────────
  // The timeline's Play steps the map through the installed years and
  // re-routes each. A view, not an edit: the trip's choice, the pref and the
  // trip document are never touched, nothing is installed, and the map goes
  // back to the trip's year when it stops. The edition effect above releases
  // every disc edition but the one shown, so the worker holds one at a time.
  const playable = discPlayable(discs);
  /** What Play compares: the shown edition's detail (streets or major). */
  const playDetail = (): EditionDetail =>
    editionById(state.edition.get())?.detail ??
    editionById(editionInEffect(mapChoice.get(), discs.published) ?? "")?.detail ??
    "streets";
  /** Resolves once the route for what the map shows now has landed or
   *  failed, or there is nothing to plan (no roads, a row missing on this
   *  edition), or `signal` aborts — at the latest after PLAY_STEP_LIMIT_MS. */
  const routeLanded = (signal: AbortSignal): Promise<void> =>
    new Promise((resolve) => {
      let finished = false;
      let stop = (): void => {};
      const done = (): void => {
        if (finished) return;
        finished = true;
        clearTimeout(limit);
        signal.removeEventListener("abort", done);
        queueMicrotask(() => {
          stop();
        });
        resolve();
      };
      const limit = setTimeout(() => {
        if (timelineDebug) console.debug("[atlas-timeline] play step timed out");
        done();
      }, PLAY_STEP_LIMIT_MS);
      signal.addEventListener("abort", done, { once: true });
      stop = effect(() => {
        const r = directions.request.get();
        const key = directions.requestKey.get();
        const answered = directions.answered.get();
        const rows = stops.stops.get();
        if (!directions.started.get()) done();
        else if (r.kind === "ready") {
          if (answered === key) done();
        } else if (!rows.some((row) => rowState(row) === "pending")) done();
      });
    });
  const historyInstalled = computed(() => {
    discs.statuses.get();
    const st = discs.status("atlas-history");
    return st?.state === "current" || st?.state === "stale";
  });
  const preRoadHistory = computed(() => {
    const c = mapChoice.get();
    return c.map === "year" && !c.region && c.year < 1980;
  });
  const playback = createPlayback({
    steps: () =>
      untrack(() =>
        preRoadHistory.get()
          ? historyPlayYears(historyInstalled.get(), mapChoice.get().year, mapChoice.get().region)
          : playYears(playable, playDetail(), mapChoice.get().year, mapChoice.get().region),
      ),
    go: async (year, signal) => {
      if (untrack(() => preRoadHistory.get())) {
        // Pre-1980 years have no road edition: `playback.year` drives `historyYear` directly.
        return;
      }
      await engine.showChoice({ ...mapChoice.get(), map: "year", year }, { install: false });
      if (signal.aborted || quitting) return;
      // The Directions note says which year is driven (playNote); the trip's
      // own note comes back with the restore. Nothing is written.
      await routeLanded(signal);
    },
    restore: () => {
      if (quitting) return;
      if (untrack(() => preRoadHistory.get())) return;
      const c = untrack(() => mapChoice.get());
      void engine.showChoice(c, { install: false }).finally(() => {
        if (!quitting) trip.mapShown();
      });
    },
    log: timelineDebug
      ? (...a) => {
          console.debug("[atlas-timeline]", ...a);
        }
      : undefined,
  });
  /** Why Play cannot start now, or null when it can (playBlockedReason). */
  const playBlocked = computed((): string | null =>
    playBlockedReason({
      editable: trip.editable.get(),
      byYear: mapChoice.get().map === "year",
      started: directions.started.get(),
      request: directions.request.get().kind,
      playable: playableYears(playable, playDetail(), mapChoice.get().region).length,
      preRoad: preRoadHistory.get(),
      historyPlay: preRoadHistory.get() && historyInstalled.get(),
    }),
  );
  // Play stops at once when the user acts: a map change (the Map pick, a
  // settle, Undo, a peer, a trip opening — each puts up its own map), an
  // edit of the stops (the user's, or an incoming value's), the route
  // options or Trip Settings, Clear Route, or the trip turning read-only.
  // The cursor's own input stops it in the Layers panel.
  const stopsKey = computed(() =>
    JSON.stringify([
      stops.stops.get().map((r) => [r.id, r.source]),
      stops.roundTrip.get(),
      directions.objective.get(),
      directions.avoidTolls.get(),
      directions.avoidFerries.get(),
      directions.trip.get(),
    ]),
  );
  let playWatchArmed = false;
  // By value: a fresh object with the same map and year is no change (and
  // shows no map of its own, so Play must not skip its restore for it).
  const choiceKey = computed(() => {
    const c = mapChoice.get();
    return JSON.stringify(c);
  });
  effect(() => {
    choiceKey.get();
    if (playWatchArmed)
      untrack(() => {
        playback.stop("choice");
      });
  });
  effect(() => {
    stopsKey.get();
    if (playWatchArmed)
      untrack(() => {
        playback.stop("edit");
      });
  });
  effect(() => {
    if (!trip.editable.get())
      untrack(() => {
        playback.stop("readOnly");
      });
  });
  effect(() => {
    if (!directions.started.get() && !untrack(() => preRoadHistory.get()))
      untrack(() => {
        playback.stop("edit");
      });
  });
  playWatchArmed = true;
  const offPlayEdit = stops.onEdit(() => {
    playback.stop("edit");
  });
  onCleanup(() => {
    offPlayEdit();
    playback.stop("quit");
  });
  // ── Compare with, and Play's Changes (design 2026-11-22-atlas-time) ──
  // A view like Play: the other year's route and the Changes rows, never
  // written to the trip.
  const compareDebug = storage.getBool("yore.atlas.compareDebug");
  const comparison = createComparison({
    plan,
    request: directions.request,
    playing: playback.playing,
    client: routeClient,
    log: compareDebug
      ? (...a) => {
          console.debug("[atlas-compare]", ...a);
        }
      : undefined,
  });
  onCleanup(() => {
    comparison.dispose();
  });
  const compareOptions = computed(() => {
    discs.statuses.get(); // follows installs
    const shown = state.edition.get();
    return editionById(shown)?.routable ? compareChoices(playable, playDetail(), shown) : [];
  });
  effect(() => {
    const other = comparison.other.get();
    untrack(() => {
      engine.setOtherPlan(other);
    });
  });
  effect(() => {
    const rows = comparison.changes.get()?.rows ?? null;
    untrack(() => {
      engine.setChanges(rows);
    });
  });
  effect(() => {
    const i = comparison.selected.get();
    const row = i === null ? undefined : comparison.changes.get()?.rows[i];
    untrack(() => {
      engine.setChangeHighlight(row?.path ?? null);
    });
  });
  // The year the history layers draw: Play's, else the trip's; none off a
  // year's map (Built-in and Detailed are modern maps).
  const historyYear = computed(() => historyDrawYear(mapChoice.get(), playback.year.get()));
  effect(() => {
    const year = historyYear.get();
    untrack(() => {
      engine.setHistoryYear(year);
    });
  });
  const politicalYear = signal<number | null>(null);
  let request = 0;
  onCleanup(() => {
    request++;
  });
  const selectedPoliticalYear = computed(() => {
    const choice = mapChoice.get();
    return choice.map === "year" ? (playback.year.get() ?? choice.year) : null;
  });
  effect(() => {
    const volume = deps.politicalVolume?.get();
    const year = selectedPoliticalYear.get();
    const ticket = ++request;
    untrack(() => {
      capitals.set([]);
      politicalYear.set(null);
      engine.setPoliticalMap(null);
      if (!volume || year === null) return;
      void politicalMap(volume, year)
        .then((map) => {
          if (request !== ticket || !map) return;
          engine.setPoliticalMap(map);
          capitals.set(
            buildSearchIndex({
              cities: map.capitals.map((c) => ({ ...c, country: c.state })),
              roads: [],
              pins: [],
            }).towns,
          );
          politicalYear.set(map.year);
        })
        .catch((err: unknown) => {
          console.warn("Atlas CShapes disc read failed", err);
        });
    });
  });
  // The place card rides the map, at the callout's point.
  const placeCard = buildPlaceCard({
    callout,
    places,
    businesses,
    year: historyYear,
    close: () => {
      engine.closeCallout();
    },
  });
  stage.child(placeCard.card);
  stage.onResize(({ id, width, height }) => {
    if (id === stage.id) placeCard.setStageSize(width, height);
  });
  // The Places worker measures Find's Along route filter and the ribbon's
  // profile against the plan's line (null forgets it).
  effect(() => {
    const client = places.get();
    const steps = plan.get()?.itinerary.steps ?? [];
    if (!client) return;
    const line = steps.length ? routeLine(steps) : null;
    untrack(() => {
      client.setRoute(line && line.length > 1 ? line : null).catch((err: unknown) => {
        console.warn("atlas: the Places worker could not take the route", err);
      });
    });
  });
  const context: AtlasContext = {
    window,
    engine,
    stops,
    routeClient,
    tripStore,
    directions,
    plan,
    selectedStep,
    index,
    ensureIndex,
    historyPlaces,
    places,
    businesses,
    historyYear,
    edition: state.edition,
    mapChoice,
    editionRouting,
    recheckEditionRouting,
    discs,
    layers,
    pins: state.pins,
    layerSupport: state.layerSupport,
    regionalView: state.regionalView,
    views,
    dock,
    findRequested: signal(0),
    findQuery: signal(""),
    reader,
    trip,
    play: playback,
    playBlocked,
    comparison,
    compareOptions,
  };
  for (const p of PANELS)
    dock.panel({
      id: p.id,
      title: p.title,
      icon: p.icon,
      minWidth: 150,
      ...(p.menu ? { menu: p.menu(context) } : {}),
    });
  wireMapMenu(context);
  // Panels are built the first time they show.
  dock.onPanelNeeded((id) => {
    const p = PANELS.find((x) => x.id === id);
    if (p) dock.panelContent(id, p.build(context));
  });
  // The Itinerary opens with the first plan that has steps; after that it
  // stays as the user leaves it. It opens in a task of its own: building the
  // panel (table, ribbon canvas) in the task that applies the plan made one
  // main-thread task of 57–90 ms on the first route (profiled in TIGER Task 16:
  // the plan's own application is about 15 ms, the panel's first build about 30).
  let itineraryShown = false;
  effect(() => {
    const steps = plan.get()?.itinerary.steps.length ?? 0;
    if (itineraryShown || !steps) return;
    itineraryShown = true;
    // A quit before the task runs leaves the disposed dock alone.
    setTimeout(() => {
      if (!quitting) dock.show("itinerary");
    }, 0);
  });

  // ── Commands ─────────────────────────────────────────────────────
  // Three tools on the toolbar; Find is ⌘F and the palette. Print Trip… is
  // first in the title list.
  const tripTitle = (): string => {
    const name = deps.document?.name;
    return name ? name.replace(/\.trip$/i, "") : window.getTitle() || "Trip";
  };
  const canPrint = computed(
    () => state.regionalView.get() || (plan.get()?.itinerary.steps.length ?? 0) > 0,
  );
  /** The link that plans this trip again: the stops as typed (places stay
   *  queries), else as map points; a round trip ends back at the start.
   *  Null with fewer than two resolved stops (or over the link's caps). */
  const tripLinkFor = (it: Itinerary, rows: readonly Stop[]): string | null => {
    const resolved = rows.filter((r) => r.resolved);
    const back = <T>(xs: T[]): T[] =>
      it.roundTrip && xs.length ? [...xs, must(xs[0], "xs[0]")] : xs;
    const points = resolved.map(
      (r): StopSource => ({
        kind: "point",
        lon: must(r.resolved, "r.resolved").lon,
        lat: must(r.resolved, "r.resolved").lat,
        label: must(r.resolved, "r.resolved").label,
      }),
    );
    return routeLink(back(resolved.map((r) => r.source))) ?? routeLink(back(points));
  };
  /** The planned trip and its link, when both exist: what the Trip commands share. */
  const shareable = computed(() => {
    const it = plan.get()?.itinerary;
    if (!it?.steps.length) return null;
    const link = tripLinkFor(it, stops.stops.get());
    return link ? { it, link } : null;
  });
  const canShare = computed(() => shareable.get() !== null);
  /** Add to Calendar…: one Travel event per driving day, once confirmed. */
  async function addToCalendar(): Promise<void> {
    const trip = untrack(() => shareable.get());
    if (!trip) return;
    const { it, link } = trip;
    const days = calendarDays(it, stopNames(it), must(it.steps[0], "it.steps[0]").clock, link);
    const n = days.length;
    const ok = await confirmDialog(
      `Add ${String(n)} driving ${n === 1 ? "day" : "days"} to Calendar?`,
      {
        parent: window,
        okLabel: "Add",
      },
    );
    if (!ok) return;
    let added = 0;
    try {
      for (const day of days) {
        await Calendar.addEvent({ ...day, category: "travel" });
        added++;
      }
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      await alertDialog(
        added
          ? `Added ${String(added)} of ${String(n)} driving days to Calendar; the rest could not be added: ${why}`
          : `The trip could not be added to Calendar: ${why}`,
        { parent: window },
      );
    }
  }
  /** Mail Directions…: a new letter holding the directions and a route link. */
  async function mailDirections(): Promise<void> {
    const trip = untrack(() => shareable.get());
    if (!trip) return;
    const m = directionsMail(trip.it, stopNames(trip.it), trip.link);
    // The kind is Atlas's own, so Atlas saves the draft; Mail takes a kind
    // only from a draft the mail service vouches for, never as an argument.
    const draftId = await saveDraft({
      subject: m.title,
      body: directionsMailBody(m),
      kind: DIRECTIONS_KIND,
    });
    try {
      await Mail.compose({ draftId });
    } catch (e) {
      await removeDraft(draftId).catch(() => {});
      throw e;
    }
  }
  for (const command of [
    new Command("atlas.print", "Print Trip…")
      .icon("printer")
      .group("Trip")
      .shortcut("mod+p")
      .bindEnabled(canPrint)
      .onRun(() => {
        void printTrip(context, tripTitle());
      }),
    new Command("atlas.add-to-calendar", "Add to Calendar…")
      .icon("calendar")
      .group("Trip")
      .bindEnabled(canShare)
      .onRun(() => void addToCalendar()),
    new Command("atlas.mail-directions", "Mail Directions…")
      .icon("mail")
      .group("Trip")
      .bindEnabled(canShare)
      .onRun(() => void mailDirections()),
    // Plain + and - (= is + without Shift), as in Viewer; the browser's own
    // ⌘+/⌘- page zoom is left alone.
    new Command("atlas.zoom-in", "Zoom In")
      .icon("plus")
      .group("Map")
      .shortcut("+", "=")
      .onRun(() => {
        engine.zoomAt("in");
      }),
    new Command("atlas.zoom-out", "Zoom Out")
      .icon("minus")
      .group("Map")
      .shortcut("-")
      .onRun(() => {
        engine.zoomAt("out");
      }),
    new Command("atlas.fit-route", "Fit Route")
      .icon("target")
      .group("Map")
      .tooltip("Fit the route in the map")
      .bindEnabled(computed(() => (plan.get()?.itinerary.steps.length ?? 0) > 0))
      .onRun(() => {
        engine.fitRoute();
      }),
    // Play Years: the map steps through the installed years, re-routing
    // each; a view, not an edit (play.ts). It was the Layers timeline's
    // play button; it is a window command now, in the title list.
    new Command("atlas.play-years", "Play Years")
      .icon("play")
      .group("Map")
      .bindLabel(computed(() => (playback.playing.get() ? "Stop Playing" : "Play Years")))
      .bindIcon(computed(() => (playback.playing.get() ? "pause" : "play")))
      .bindEnabled(computed(() => playback.playing.get() || playBlocked.get() === null))
      .onRun(() => {
        if (untrack(() => playback.playing.get())) playback.stop("button");
        else playback.start();
      }),
    new Command("atlas.find", "Find…")
      .icon("search")
      .group("Edit")
      .shortcut("mod+f")
      .onRun(() => {
        dock.show("find");
        dock.activatePanel("find");
        context.findRequested.set(untrack(() => context.findRequested.get()) + 1);
      }),
  ])
    window.addCommand(command);
  // YoreLink… is the trip kind's own command (document.share): a window
  // with no file (a peer's) has none, and the palette skips the id.
  window.titleCommands([
    "atlas.print",
    "atlas.add-to-calendar",
    "atlas.mail-directions",
    "separator",
    "atlas.play-years",
    "separator",
    "document.share",
  ]);
  window.toolbar(["atlas.zoom-in", "atlas.zoom-out", "atlas.fit-route"], { id: "main" });

  // ── Status bar ───────────────────────────────────────────────────
  // Cursor lat/lon · nearest road and town · scale · edition · Panels▾, with
  // a place for a transient message ("Loading roads…").
  const coordsText = computed(() => {
    const p = state.pointer.get();
    return p ? formatCoords(p.lon, p.lat) : "";
  });
  const nearestText = signal("");
  let nearestTimer: ReturnType<typeof setTimeout> | null = null;
  let nearestAt = 0;
  const nearestDebug = storage.getBool("yore.atlas.perfDebug");
  const askNearest = (): void => {
    nearestTimer = null;
    nearestAt = performance.now();
    const p = untrack(() => state.pointer.get());
    if (!p) return;
    const t0 = performance.now();
    nearestText.set(describePlace(engine.nearestRoadAndTown(p.lon, p.lat)));
    if (nearestDebug)
      console.debug("[atlas-perf] nearest", (performance.now() - t0).toFixed(3), "ms");
  };
  effect(() => {
    if (!state.pointer.get() || nearestTimer) return;
    const wait = NEAREST_INTERVAL_MS - (performance.now() - nearestAt);
    nearestTimer = setTimeout(askNearest, Math.max(0, wait));
  });
  onCleanup(() => {
    if (nearestTimer) clearTimeout(nearestTimer);
  });
  // What the map shows for the trip's choice (map-choice.ts statusText).
  const editionText = computed(() => {
    discs.statuses.get(); // follows the catalog
    // While Play drives the map, the status describes Play's year, not the trip's.
    const playing = playback.year.get();
    const choice =
      playing === null
        ? mapChoice.get()
        : { ...mapChoice.get(), map: "year" as const, year: playing };
    const source = politicalYear.get();
    const edition = statusText(choice, state.edition.get(), discs.published);
    return source === null
      ? edition
      : `${edition} · Borders and capitals: CShapes 2.0 (1 Jan ${String(source)})`;
  });

  const status = new StatusBar()
    .gap(12)
    .child(new Text().tabularNums().nowrap().bindText(coordsText))
    .child(new Text().ellipsis().grow().minW(0).bindText(nearestText))
    .child(
      new Text()
        .ellipsis()
        .opacity(0.9)
        .bindText(state.message)
        .bindVisible(computed(() => state.message.get() !== "")),
    )
    .child(new Text().nowrap().bindText(computed(() => formatScale(state.scale.get()))))
    .child(new Text().nowrap().bindText(editionText));
  // The trip's YoreLink chip (shown while it is shared; a click opens the
  // share sheet), before Panels▾.
  if (deps.document) status.child(new ShareStatus().document(deps.document));
  status.child(dock.panelsButton());

  window.fill().minH(0).children([dock, status]);

  const scriptTarget = windowScriptTarget({
    edition: () => untrack(() => state.edition.get()),
    editable: () => untrack(() => trip.editable.get()),
    index: whenIndex,
    findOverlays: () =>
      untrack(() => {
        const { cx, cy } = engine.currentView();
        return {
          center: lonLatOfWorld(cx, cy),
          year: historyYear.get(),
          places: places.get(),
          businesses: businesses.get(),
        };
      }),
    routeClient,
    trip: () => untrack(() => directions.trip.get()),
    now,
    pins: () => untrack(() => state.pins.get()),
    addPin: (lon, lat, label) => {
      engine.addPin(lon, lat, label);
    },
    removePin: (id) => {
      engine.removePin(id);
    },
  });
  const shownRoute = computed(() => shownRouteValue(plan.get()));

  return {
    root: window,
    context,
    scriptTarget,
    shownRoute,
    flush: () => {
      trip.flush();
    },
    seedRoute: (sources) => {
      if (!trip.seedRoute(sources)) return false;
      showStopsRoute();
      return true;
    },
    onQuit: () => {
      quitting = true;
      playback.stop("quit");
      indexGaveUp();
      trip.dispose();
      reader.dispose();
      voice?.dispose();
      voice = null;
      routeClient.dispose();
      engine.onQuit();
    },
  };
}

export function buildAtlasView(window: Window, deps: AtlasViewDeps): AtlasViewHandle {
  const view = mountView(window, (cx) => atlasView(cx, deps));
  let quit = false;
  return {
    root: view.handle.root,
    context: view.handle.context,
    flush: () => {
      view.handle.flush();
    },
    seedRoute: (sources) => view.handle.seedRoute(sources),
    scriptTarget: view.handle.scriptTarget,
    shownRoute: view.handle.shownRoute,
    // Once: the window's teardown and the app's quit may both ask.
    onQuit: () => {
      if (quit) return;
      quit = true;
      view.handle.onQuit();
      view.dispose();
    },
  };
}
