// What every Atlas panel builder is handed: the window, the map engine, the
// stop list, the routing client and the shared signals the panels and the
// map read and write. view.ts makes one per window; panels/*.ts take it.

import type { DockLayout, Signal, Window } from "../../sdk/gui/toolkit.ts";
import type { ReadSignal } from "../../sdk/std/signal.ts";
import type { Directions } from "./directions-model.ts";
import type { DiscStatuses } from "./disc-status.ts";
import type { LayerVisibility } from "./layers.ts";
import type { MapChoice } from "./map-choice.ts";
import type { AtlasEngine } from "./map-canvas.ts";
import type { RouteClient } from "./route-client.ts";
import type { PlacesClient } from "./places-source.ts";
import type { BusinessesClient } from "./businesses-source.ts";
import type { Reader } from "./speak.ts";
import type { PlanResult } from "./route-plan.ts";
import type { SearchIndex } from "./search-index.ts";
import type { LayerSupport } from "./store.ts";
import type { StopsModel, TripStore } from "./stops.ts";
import type { TripPin } from "./trip-file.ts";
import type { TripBinding } from "./trip-doc.ts";
import type { ViewsModel } from "./views.ts";
import type { Playback } from "./play.ts";
import type { Comparison } from "./compare.ts";

export interface AtlasContext {
  window: Window;
  engine: AtlasEngine;
  stops: StopsModel;
  routeClient: RouteClient;
  /** Where Trip Settings are saved (`loadTrip`/`saveTrip`): prefs "atlas"/"trip". */
  tripStore: TripStore;
  /** Get Directions, the route options and Trip Settings, and the plan
   *  runner (directions-model.ts): the panel and its ⋯ menu are views of it. */
  directions: Directions;
  /** The current plan, or null before one (and after Clear Route). */
  plan: Signal<PlanResult | null>;
  /** The itinerary step the user picked, linked between map, ribbon and table. */
  selectedStep: Signal<number | null>;
  /** Find's index, sent once by the routing worker; null until it lands. */
  index: Signal<SearchIndex | null>;
  /** Asks for the index again when its first request failed (once). */
  ensureIndex(): void;
  /** The history disc's former places while its overlay shows, else null.
   *  The routing worker holds them and searches them per query
   *  (RouteClient.former); a change means Find's answer must be asked again. */
  historyPlaces: Signal<Blob | null>;
  /** The Places disc's client while its overlay is attached, else null:
   *  Find's Places group, the place card and the ribbon's profile ask it. */
  places: ReadSignal<PlacesClient | null>;
  /** The Businesses disc's client while its overlay is attached, else null:
   *  Find's Businesses group and the place card ask it. */
  businesses: ReadSignal<BusinessesClient | null>;
  /** The year the shown map is of (null: built-in or Detailed, a modern
   *  map): which points of interest it shows (places/model.ts shownIn). */
  historyYear: ReadSignal<number | null>;
  /** The road edition on the map: a `ROAD_SOURCES` id, or "none" for the
   *  road-less map (a year with no installed edition at or before it). */
  edition: Signal<string>;
  /** The map the trip is planned on (built-in, Detailed or a year). Layers'
   *  Edition section sets it when its timeline settles (one "Year" or "Map"
   *  edit); its cursor follows it back after Undo, a peer or a trip opening. */
  mapChoice: Signal<MapChoice>;
  /** The timeline thumb's year while it moves (Layers' cursor sets it on
   *  input and clears it to null on settle and reset), or null: the history
   *  layers follow it live, falling back to `mapChoice`'s year. */
  liveYear: Signal<number | null>;
  /** Whether the Detailed disc on the map carries routing roads (meta.routing);
   *  null before it is read, and on every other edition. */
  editionRouting: ReadSignal<boolean | null>;
  /** Reads the shown disc's routing marker again (after an install or update). */
  recheckEditionRouting(): void;
  /** The Atlas instance's disc statuses: installed, published, sizes. */
  discs: DiscStatuses;
  /** Which map layers show (layers.ts), saved under prefs "atlas"/"layers". */
  layers: LayerVisibility;
  /** The pushpins on the map (the engine owns them). */
  pins: ReadSignal<readonly TripPin[]>;
  /** Which road switches mean something on the edition on the map. */
  layerSupport: ReadSignal<LayerSupport>;
  /** The saved views (views.ts), the trip's. */
  views: ViewsModel;
  /** Read Directions Aloud (speak.ts): the Directions ⋯ menu toggles it. */
  reader: Reader;
  dock: DockLayout;
  /** Bumped by the Find command (⌘F) after it brings the Find panel to the
   *  front: the panel puts the caret in its field when it changes. */
  findRequested: Signal<number>;
  /** The Find field's text: the panel binds it, and an `atlas:find` link sets it. */
  findQuery: Signal<string>;
  /** The window's trip document: `edited(label, part)` writes a user edit the
   *  models do not report themselves (route options, Trip Settings, the
   *  map choice); `editionNote` says when the map is not the trip's own. */
  trip: TripBinding;
  /** Play on the timeline (play.ts): steps the map through the installed
   *  years without writing to the trip; `year` is the one it shows. */
  play: Playback;
  /** Why Play cannot start now ("Get directions first"…), or null. */
  playBlocked: ReadSignal<string | null>;
  /** Compare with, and the Changes that follow Play (compare.ts): the other
   *  year's route and what changed along the trip. A view, never written. */
  comparison: Comparison;
  /** The editions Compare with offers now (installed, routable, same detail,
   *  not the one shown); empty off a year's map. */
  compareOptions: ReadSignal<readonly string[]>;
}
