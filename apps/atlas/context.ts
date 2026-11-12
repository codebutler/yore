// What every Atlas panel builder is handed: the window, the map engine, the
// stop list, the routing client and the shared signals the panels and the
// map read and write. view.ts makes one per window; panels/*.ts take it.

import type { DockLayout, Signal, Window } from "../../sdk/gui/toolkit.ts";
import { signal } from "../../sdk/std/signal.ts";
import type { Directions } from "./directions-model.ts";
import type { AtlasEngine } from "./map-canvas.ts";
import type { RouteClient } from "./route-client.ts";
import type { PlanResult } from "./route-plan.ts";
import type { SearchIndex } from "./search-index.ts";
import type { StopsModel, TripStore } from "./stops.ts";

/** Which map layers show. Defaults only for now: the Layers panel (Task 17)
 *  persists them under `atlas.layers` and the engine skips hidden groups. */
export interface LayerVisibility {
  interstates: Signal<boolean>;
  highways: Signal<boolean>;
  stateLines: Signal<boolean>;
  water: Signal<boolean>;
  cityLabels: Signal<"major" | "all" | "off">;
  pins: Signal<boolean>;
  route: Signal<boolean>;
  scaleBar: Signal<boolean>;
  terrainOpacity: Signal<number>;
}

export function createLayerVisibility(): LayerVisibility {
  return {
    interstates: signal(true),
    highways: signal(true),
    stateLines: signal(true),
    water: signal(true),
    cityLabels: signal<"major" | "all" | "off">("major"),
    pins: signal(true),
    route: signal(true),
    scaleBar: signal(true),
    terrainOpacity: signal(0.6),
  };
}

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
  /** The road edition on the map (a `ROAD_SOURCES` id). */
  edition: Signal<string>;
  layers: LayerVisibility;
  dock: DockLayout;
  /** Bumped by the Find command (⌘F) after it brings the Find panel to the
   *  front: the panel puts the caret in its field when it changes. */
  findRequested: Signal<number>;
}
