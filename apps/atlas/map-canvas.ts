import { atIndex, must } from "./must.ts";
import type { PoliticalMap } from "./data-source.ts";
import { nextFrame } from "../../sdk/gui/environment.ts";
// map-canvas.ts — Atlas's map engine: the canvas, pan/zoom pointer handling
// (panning is the only pointer behaviour), the road/tile/overlay renderer,
// the trip's pushpins, annotations and measurements (loaded with
// setPins/setAnnotations/setMeasures,
// each user edit reported with a label), and the edition/overlay switching the Layers panel
// drives. The chrome (dock panels, toolbar commands, status bar) lives in
// view.ts and panels/, and drives/reads this engine only through the plain
// functions below plus the reactive `AtlasState` signals it writes into
// (store.ts). Routing runs in the routing worker (route-worker.ts, reached
// through route-client.ts, owned by view.ts); this module only paints the
// plan it is handed (`setPlan`).
//
// DOM-free (#627 Phase 3 §5): checked by tsconfig.nodom.json against the
// no-DOM gate. Canvas drawing and pointer/wheel work go through the retained
// Canvas capability, never a named DOM type. The dataset shapes from
// data-source.js (checkJs:false) are typed structurally at the seam below.

import { Box, Canvas, type PointerSample, type Window } from "../../sdk/gui/toolkit.ts";
import { pushHandler } from "../../sdk/system/keyboard.ts";
import { alertDialog } from "../../sdk/system/dialog.ts";
import {
  worldX as savedWorldX,
  worldY,
  US_PARALLEL,
  longitudeScale,
  US_LONGITUDE_SCALE,
} from "./projection.ts";
import { formatCoords, type AtlasState } from "./store.ts";
import {
  loadActive,
  loadEdition,
  loadInstalledEdition,
  RetiredDiscError,
  editionCurrent,
  currentEditions,
  ROAD_SOURCES,
  OVERLAY_SOURCES,
  overlayEnabled,
  installOverlay,
  disableOverlay,
  CancelError,
  loadBase,
  type ReuseOverlay,
} from "./data-source.ts";
import { canvasPainterWorker } from "../../sdk/gui/canvas-surface.ts";
import {
  FLAG,
  RASTER_CACHE_LIMIT,
  type MapFrame,
  type MapInk,
  type MapOverlay,
  type MapRasterTiles,
  type MapShift,
  type MapStep,
  type MapZoom,
} from "./map-frame.ts";
import {
  circlePoints,
  formatMiles,
  measurePathLabel,
  radiusLabel,
  readoutText,
  type LonLat,
} from "./measure.ts";
import { choiceStep, loadChoice, loadShownEdition } from "./map-editions.ts";
import { untrack } from "../../sdk/std/signal.ts";
import { isRegionalMap, NO_ROADS, REGIONS, type AtlasRegion } from "./catalog.ts";
import type { MapChoice, PublishedLookup } from "./map-choice.ts";
import {
  MAX_ANNOTATIONS,
  MAX_POINTS,
  MAX_STRING,
  tripId,
  type Annotation,
  type Measure,
  type TripPin,
} from "./trip-file.ts";
import {
  annotationLabel,
  copyAnnotation,
  hitAnnotation,
  simplifyStroke,
  type TextBox,
} from "./annotations.ts";
import { hitMarker, stopMarkers, type StopMarker } from "./map-marks.ts";
import { createNearest, describePlace, type NearestPlace } from "./nearest.ts";
import type { Hit } from "./search-index.ts";
import { createPerfRecorder, type DrawTrigger } from "./perf.ts";
import { createPanTrace } from "./pan-trace.ts";
import { StreetSource } from "./street-source.ts";
import { canPreviewZoom, createDrawQueue, planDraw, type BuiltView } from "./draw-queue.ts";
import { storage } from "../../sdk/system/prefs/app-state.ts";
import { now } from "../../sdk/std/time.ts";
import { WheelClassifier, pinchStep, zoomAround, type FingerPair } from "./map-gestures.ts";
import type { PlanResult } from "./route-plan.ts";
import { hitStep, routeLine, stepBoxes, type StepBox } from "./route-hit.ts";
import {
  DEFAULT_LAYERS,
  historyLayersOn,
  poiKindsOn,
  townRankLimit,
  type LayerValues,
} from "./layers.ts";
import { FERRY_DASH } from "./map-inks.ts";
import type { LineBatch } from "./tiger/lines.ts";
import { appendBatchFlat, endPieces, type FlatPieces, zoomFor } from "./street-draw.ts";
import { createSourceOwner, createSourceSetOwner } from "./source-owner.ts";
import { mergeOverlays, replaceOverlay } from "./overlay-merge.ts";
import { historyFrame, type HistoryFrame } from "./history-frame.ts";
import type { HistoryView } from "./history-source.ts";
import type { HistoryLayer } from "./history/format.ts";
import type { PlacesClient } from "./places-source.ts";
import { POI_KINDS, type PoiKind } from "./places/format.ts";
import type { ParkOutlines, Poi } from "./places/model.ts";
import type { BusinessesClient } from "./businesses-source.ts";
import type { BizMark } from "./businesses/model.ts";
import type { TopoTileFrame } from "./topo-worker.ts";
import { scaleBar, type ViewPlace } from "./views.ts";

/** How far past the edges (a fraction of the size, each way) a build reaches,
 *  so pans up to that far reuse it. */
const MARGIN = 0.5;
/** How long the view rests after a build of the screen alone before it is
 *  built again with the pan margin (ms). */
const PREBUILD_MS = 250;
/** How long interactive zoom rests on a scaled layer preview before rebuilding crisp tiles (ms). */
const ZOOM_SETTLE_MS = 180;
/** A Changes row's stretch as the map tints it (route-changes.ts ChangeRow). */
export interface ChangeStroke {
  path: [number, number][];
  tone: "new" | "gone" | "changed" | "different";
}
/** The Changes fade: this many redraws, this far apart (about 300 ms). */
const CHANGE_FADE_STEPS = 5;
const CHANGE_FADE_TICK_MS = 60;

/** The space a printed map leaves around the route, px. */
const PRINT_MARGIN = 24;
/** Room a printed map leaves to the right of the route for a town's label. */
const PRINT_LABEL_ROOM = 90;

function requiredAt<T>(values: readonly T[], index: number, label: string): T {
  const value = values[index];
  if (value === undefined) throw new RangeError(`${label} index ${String(index)} is out of range`);
  return value;
}

// ── structural slices of data-source.js's dataset shapes (checkJs:false) ──
interface RingFeature {
  rings: [number, number, ...number[]][][];
}
interface LineFeature {
  pts: [number, number, ...number[]][];
}
type RoadClass = "P" | "S" | "A" | "L" | "O" | "_";
interface RoadFeature extends LineFeature {
  cls?: unknown;
  /** Built-in map road kind ("Ferry Route" is drawn dashed, as a ferry). */
  type?: string;
  /** Built-in map level: "I" is an Interstate. */
  lvl?: string;
  /** Built-in map: 1 on an expressway. */
  xw?: number;
}
interface CityFeature {
  lon: number;
  lat: number;
  name: string;
  state?: string;
  pop: number;
  cap?: boolean | number;
}
interface WorldLayer {
  land: RingFeature[];
  countries: RingFeature[];
  lakes: RingFeature[];
  rivers: LineFeature[];
}
interface TiledCityFeature extends Omit<CityFeature, "name"> {
  name: unknown;
}
interface TiledSource {
  /** `margin`: how far past each edge (a fraction of the size) the builds reach. */
  refresh(
    w: number,
    h: number,
    unproject: (sx: number, sy: number) => [number, number],
    margin?: number,
    factor?: number,
  ): void;
  onLoad?: () => void;
  signature: string;
  roads: RoadFeature[];
  rail?: LineFeature[];
  cities: TiledCityFeature[];
  /** A street disc's roads (street-source.ts): µdeg lines by draw class. */
  batches?: readonly LineBatch[];
  roadLabels?: readonly {
    lon: number;
    lat: number;
    name: string;
    primary: boolean;
    angle?: number;
  }[];
  /** Ends what the source holds (a street disc's worker); the engine calls it when it stops showing the dataset. */
  dispose?(): void;
  /** Shows an answer the source held back (street-source.ts); the engine calls it before a
   *  rebuild it makes anyway. True when `signature` changed. */
  adoptHeld?(): boolean;
}
interface OverlaySrc {
  /** `margin`: how far past each edge (a fraction of the size) a pan's build reaches. */
  refresh(
    w: number,
    h: number,
    unproject: (sx: number, sy: number) => [number, number],
    margin?: number,
    factor?: number,
  ): void;
  onLoad?: () => void;
  signature: string;
  land: RingFeature[];
  water: RingFeature[];
  rivers: LineFeature[];
  /** The history disc's last answer (history-source.ts), read live at each draw. */
  history?: HistoryView;
  /** Which history layers it asks for (history-source.ts). */
  setLayers?(on: ReadonlySet<HistoryLayer | "places">): void;
  /** Shows an answer it held back; true when `signature` changed. */
  adoptHeld?(): boolean;
  /** The history disc's former places file, for Find (history-source.ts). */
  readonly placesFile?: Blob;
  /** Ends what it holds (the history worker). */
  dispose?(): void;
  /** False once disposed or stopped: never reused (history-source.ts). */
  readonly alive?: boolean;
  /** The Places disc's points of interest for the view (places-source.ts). */
  readonly pois?: readonly Poi[];
  /** The Places disc's park polygon outlines for the view (places-source.ts). */
  readonly parks?: ParkOutlines | null;
  /** Which POI switches are on and the map's year (places-source.ts). */
  setPois?(kinds: ReadonlySet<PoiKind>, year: number | null): void;
  /** The Places disc's queries, for the view (places-source.ts). */
  readonly places?: PlacesClient;
  /** The Businesses disc's marks for the view (businesses-source.ts). */
  readonly bizMarks?: readonly BizMark[];
  /** Whether the Businesses switch is on and the map's year (businesses-source.ts). */
  setBusinesses?(on: boolean, year: number | null): void;
  /** The Businesses disc's queries, for the view (businesses-source.ts). */
  readonly businesses?: BusinessesClient;
  /** The Historical Topo disc's active raster tiles (topo-source.ts). */
  readonly rasters?: readonly TopoTileFrame[];
  /** Sets the map's historical year for USGS topo sheet filtering (topo-source.ts). */
  setTopoYear?(year: number | null): void;
}
interface OverlayRec {
  id: string;
  provides: string[];
  /** The disc its source was opened on (overlay-merge.ts). */
  disc: string;
  src: OverlaySrc;
}
/** A built-in map town (us.json), ranked 0 (biggest) to 8. */
interface TownFeature {
  lon: number;
  lat: number;
  name: string;
  state?: string;
  pop?: number;
  rank?: number;
}
interface AtlasData {
  region?: string;
  bbox: [number, number, number, number];
  edition?: string;
  detailed?: boolean;
  world?: WorldLayer;
  states: RingFeature[];
  counties?: RingFeature[];
  lakes: RingFeature[];
  roads: RoadFeature[];
  cities: CityFeature[];
  /** Built-in map towns (us.json), ranked 0 (biggest) to 8. */
  towns?: TownFeature[];
  tiled?: TiledSource;
  boundaryTiles?: TiledSource & { boundaries: LineFeature[] };
  railTiles?: TiledSource;
  annotationTiles?: TiledSource & {
    annotations: readonly { lon: number; lat: number; name: string }[];
  };
  overlays?: OverlayRec[];
}
interface SourceRow {
  id: string;
  label: string;
  sub?: string;
  builtin?: boolean;
}

interface RoutePath {
  coords: [number, number][];
  miles?: number;
}

/** A right-click on the map: where (viewport pixels) and which map point. */
export interface MapPress {
  x: number;
  y: number;
  lon: number;
  lat: number;
}

/** A stop flag dragged to a new point. */
export interface FlagDrag {
  marker: StopMarker;
  lon: number;
  lat: number;
}

/** The route line dragged off `step`'s stretch to a new point; `markers` are
 *  the plan's flags, to place the new via stop among the stops. */
export interface RouteDrag {
  step: number;
  markers: readonly StopMarker[];
  lon: number;
  lat: number;
}

export interface AtlasEngine {
  zoomAt(dir: "in" | "out"): void;
  /** Moves the view by (dx, dy) screen pixels. */
  panBy(dx: number, dy: number): void;
  /** A place's callout near its point: a Find hit (name, population or road,
   *  coordinates) or a bare point (its nearest road and town). Escape, a
   *  click elsewhere or a pan of half the map closes it. */
  showCallout(target: Hit | { lon: number; lat: number }): void;
  /** Closes the callout; true when one was open. */
  closeCallout(): boolean;
  /** The nearest road and town to a point ({} until the built-in map loads).
   *  A town farther than `townMiles` (default nearest.ts TOWN_MILES) is not
   *  named; Infinity names the nearest however far. */
  nearestRoadAndTown(lon: number, lat: number, townMiles?: number): NearestPlace;
  /** Drops a pushpin ("Drop Pushpin"). */
  addPin(lon: number, lat: number, label: string): void;
  /** Replaces the pushpins with a trip's (no edit is reported). */
  setPins(pins: readonly TripPin[]): void;
  /** Hears each pushpin edit: the pushpins after it and its label ("Drop
   *  Pushpin", "Rename Pushpin", "Remove Pushpin", "Clear Pushpins").
   *  Returns the unsubscribe. */
  onPinsEdit(fn: (pins: TripPin[], label: string) => void): () => void;
  /** Starts a measured path at a point; each click on the map then adds one
   *  (Escape or measureFinish ends it, leaving the path shown). An open path
   *  is not reported; finishing it is ("Measure 412 mi"). */
  measureStart(lon: number, lat: number): void;
  /** Draws a circle of `miles` around a point ("Radius 50.0 mi"). */
  measureRadius(lon: number, lat: number, miles: number): void;
  /** Ends measuring, leaving the path; true when it was measuring. */
  measureFinish(): boolean;
  /** Removes every measured path and circle ("Clear Measurements"). */
  measureClear(): void;
  /** Replaces the finished measurements with a trip's (no edit is
   *  reported; a path being measured stays open). */
  setMeasures(measures: readonly Measure[]): void;
  /** Hears each measurement edit: the measurements after it and its label.
   *  Returns the unsubscribe. */
  onMeasuresEdit(fn: (measures: Measure[], label: string) => void): () => void;
  /** Starts an annotation at a point. A line takes this point and then one
   *  per click on the map, until Escape or `annotateFinish` ("Draw Line"); a
   *  highlighter draws freehand from the next press to its release
   *  ("Highlight"). Nothing while the trip is read-only. */
  annotateStart(kind: "line" | "highlight", lon: number, lat: number): void;
  /** Ends the annotation being drawn (a line of two points or more is kept;
   *  an armed highlighter is put away); true when one was. */
  annotateFinish(): boolean;
  /** Adds a text at a point ("Add Text"); empty text adds nothing. */
  annotateText(lon: number, lat: number, text: string): void;
  /** Replaces the annotations with a trip's (no edit is reported; a line
   *  being drawn stays open). */
  setAnnotations(list: readonly Annotation[]): void;
  /** Hears each annotation edit: the annotations after it and its label
   *  ("Draw Line", "Highlight", "Add Text", "Delete Annotation", "Clear
   *  Annotations"). Returns the unsubscribe. */
  onAnnotationsEdit(fn: (list: Annotation[], label: string) => void): () => void;
  /** Removes an annotation by id ("Delete Annotation"). */
  removeAnnotation(id: string): void;
  /** Removes every annotation ("Clear Annotations"). */
  clearAnnotations(): void;
  /** The annotation at a point (topmost first), or null. */
  annotationAt(lon: number, lat: number): string | null;
  /** Whether a line is being drawn, and whether any annotation shows. */
  annotationState(): { drawing: boolean; any: boolean };
  /** While false, stop flags and the route line cannot be dragged (a press
   *  on them pans the map), and annotations cannot be drawn (one being drawn
   *  is dropped). */
  setEditable(on: boolean): void;
  /** Whether a path is being measured, and whether any measurement shows. */
  measureState(): { measuring: boolean; any: boolean };
  /** Runs on a right-click on the map. */
  onContextMenu(fn: (at: MapPress) => void): void;
  /** Runs when a stop flag is dropped at a new point. */
  onFlagDrag(fn: (drag: FlagDrag) => void): void;
  /** Runs when the route line is dragged off and dropped at a point. */
  onRouteDrag(fn: (drag: RouteDrag) => void): void;
  /** Centres the map on a point, zooming in to at least `minScale` px/degree. */
  centerOn(lon: number, lat: number, minScale?: number): void;
  /** Goes to a place: a point is centred at a zoom where about 100 km fits,
   *  a box (a highway) is fitted with a margin. */
  goTo(target: { lon: number; lat: number; extent?: [number, number, number, number] }): void;
  /** Paints this plan's route (null clears it). */
  setPlan(plan: PlanResult | null): void;
  /** Paints a coarse preview polyline while full route geometry stitches (null clears it). */
  setRoutePreview(coords: [number, number][] | null): void;
  /** Overdraws this itinerary step's stretch of the route (null: none). */
  setSelectedStep(step: number | null): void;
  /** Paints another year's route faint and dashed under the route (Compare,
   *  Play's year before; null clears it). */
  setOtherPlan(plan: PlanResult | null): void;
  /** Overdraws a Changes row's stretch, lon/lat degrees (null: none). */
  setChangeHighlight(path: [number, number][] | null): void;
  /** Tints the Changes' stretches along the routes, fading the old ones out
   *  and the new ones in (null: none). */
  setChanges(rows: readonly ChangeStroke[] | null): void;
  /** Runs when the pointer, not dragging, rests within 6 px of a driving
   *  step's line that is not the selected one. */
  onHoverStep(fn: (step: number) => void): void;
  /** Fits the view to the plan's route; nothing without one. */
  fitRoute(): void;
  /** A draw of the map for paper, `width` × `height` px, for the map
   *  worker: the route fitted with a 24 px margin, more above for the stop
   *  flags and to the right for town labels (the whole map when there is no
   *  route), the shown layers, and no callout, measure preview or
   *  selection. The window's own map is left as it is. */
  printFrame(width: number, height: number): MapFrame;
  /** Where the map is now: restore it exactly with `restoreView`. */
  currentView(): ViewPlace;
  /** Goes to a view `currentView` gave. */
  restoreView(view: ViewPlace): void;
  /** Draws the map again from nothing: the worker lets every layer go and
   *  draws the frame it has at the view as it is now, whole (the seam
   *  check's reference picture). With `sameAnchor` the new layer is placed
   *  where the shown one was, not at the view (the check's control). */
  redrawFresh(sameAnchor?: boolean): void;
  /** What the map's base shows (map-frame.ts MapLayerSpec.key), for checks. */
  baseKey(): string;
  /** Paints the worker drew without the map's base layer (for checks: a
   *  frame with a layer spec should never be painted without it). */
  baselessPaints(): number;
  /** True when every frame posted has been painted and (unless `layers` is
   *  false) the worker is not still drawing a layer: what is shown is what
   *  the view will show. */
  drawSettled(layers?: boolean): boolean;
  /** Renames a pushpin by id ("Rename Pushpin"). */
  renamePin(id: string, label: string): void;
  /** Removes a pushpin by id ("Remove Pushpin"). */
  removePin(id: string): void;
  /** Removes every pushpin (the route stays). */
  clearPins(): void;
  /** Draws the whole map small on a canvas (the Overview panel) with a
   *  rectangle for the view; a press or drag there moves the map. The
   *  returned function stops it. */
  mountOverview(canvas: Canvas): () => void;
  /** Shows the map a choice means (map-choice.ts `shownEdition`): for a
   *  year the latest installed, current edition at or before it, else the
   *  road-less map ("none"). With `install` the edition in effect is
   *  installed or updated first when it is not here (the Setup wizard);
   *  without it nothing is installed. The view stays where it is. Sets the
   *  `edition` signal to what is shown and returns the choice to remember.
   *  Setup may supply a different year from the same region. A cancelled,
   *  failed or superseded show returns null. */
  showChoice(c: MapChoice, opts: { install: boolean; reload?: boolean }): Promise<MapChoice | null>;
  /** Shows an edition only when its disc is installed and current (or it is
   *  "base" or the road-less "none"), never installing and never
   *  remembering it; false otherwise. */
  showEdition(id: string, region?: AtlasRegion): Promise<boolean>;
  /** Turns a streamed overlay on or off (installs its disc on first pick). */
  toggleOverlay(id: string): Promise<void>;
  /** Shows and hides layer groups (the Layers panel's switches). */
  setLayers(values: LayerValues): void;
  /** The year the history layers draw for (the timeline's, live), or null
   *  when the map is not By year: then no history line draws. */
  setPoliticalMap(map: PoliticalMap | null): void;
  setHistoryYear(year: number | null): void;
  onQuit(): void;
}

/**
 * Mount the map engine into view.ts's retained stage Box and wire it to
 * `state` (store.ts's AtlasState signals). Returns the plain-function handle
 * the chrome drives.
 */
export interface EngineOptions {
  /** Names a new pushpin or measurement (default `tripId`). */
  newId?: () => string;
  /** Which catalog editions are published (disc-status.ts `published`):
   *  an unpublished one never takes effect or shows. */
  published: PublishedLookup;
  /** The history disc's former places file when its overlay is attached, null
   *  when it is not: Find searches them (route-client.ts `setHistoryPlaces`). */
  onHistoryPlaces?: (places: Blob | null) => void;
  /** The Places disc's client when its overlay is attached, null when it is
   *  not: Find, the place card and the ribbon's profile ask it. */
  onPlaces?: (places: PlacesClient | null) => void;
  /** The Businesses disc's client when its overlay is attached, null when it
   *  is not: Find and the place card ask it. */
  onBusinesses?: (businesses: BusinessesClient | null) => void;
  /** The callout as the view's place card shows it, at each draw (null once
   *  closed). Given, the map draws only the ring on the point. */
  onCallout?: (callout: CalloutView | null) => void;
}

/** The open callout where the view shows it: the point on screen and what it describes. */
export interface CalloutView {
  x: number;
  y: number;
  lon: number;
  lat: number;
  title: string;
  detail: string;
  target: Hit | { lon: number; lat: number };
}

/** POI labels show once the view is at most this many degrees wide. */
const POI_LABEL_SPAN = 0.45;
/** Business names show once the view is at most this many degrees wide. */
const BIZ_LABEL_SPAN = 0.025;

export function mountAtlasEngine(
  host: Box,
  state: AtlasState,
  window: Window | undefined,
  options: EngineOptions,
): AtlasEngine {
  const newId = options.newId ?? tripId;
  const published = options.published;
  const canvasEl = new Canvas().wFull().hFull().cursor("grab").ownsTouch().ariaLabel("Map");
  // The map takes the keyboard on a press: arrows pan, + and - zoom.
  canvasEl.takeFocusOnPress();
  host.child(canvasEl);
  // The map draws in its painter worker (map-worker.ts): each draw posts the
  // view as a list of steps in screen pixels. The canvas's laid-out size is
  // kept here for the projection.
  const painter = canvasPainterWorker(canvasEl, new URL("./map-worker.ts", import.meta.url));
  const size = { width: 0, height: 0 };

  // Draw timing (perf.ts). Recording is a handful of clock reads and one small
  // record per draw, so it is always on; `localStorage["yore.atlas.perfDebug"]="1"`
  // adds the `[atlas-perf]` log lines and the `yoreAtlasPerf.dump()` global.
  const perf = createPerfRecorder(() => performance.now());
  const perfDebug = storage.getBool("yore.atlas.perfDebug");
  const perfGlobal = globalThis as typeof globalThis & { yoreAtlasPerf?: unknown };
  const perfDump = perfDebug
    ? { dump: () => ({ ...perf.summary(), last: perf.records().slice(-50) }) }
    : null;
  if (perfDump) perfGlobal.yoreAtlasPerf = perfDump;
  // The pan trace (pan-trace.ts): `localStorage["yore.atlas.panDebug"]="1"`
  // records what each pan's frames cost (main-thread stages, the painter
  // worker's recording, streamed answers), logs one `[atlas-pan]` line per
  // pan and publishes `yoreAtlasPan.dump()`.
  const panDebug = storage.getBool("yore.atlas.panDebug");
  const panTrace = panDebug ? createPanTrace(() => performance.now()) : null;
  const pdbg = (...a: unknown[]): void => {
    if (panDebug) console.debug("[atlas-pan]", ...a);
  };
  if (panTrace)
    (globalThis as typeof globalThis & { yoreAtlasPan?: unknown }).yoreAtlasPan = {
      dump: () => ({ pans: panTrace.pans(), last: panTrace.last() }),
      pans: () => panTrace.pans(),
      clear: () => {
        panTrace.clear();
      },
    };
  let panLogged = 0;
  const logPans = (): void => {
    if (!panTrace) return;
    const all = panTrace.pans();
    // Every finished pan once (the newest may still be running).
    for (const p of all.slice(panLogged, -1)) pdbg(JSON.stringify(p));
    panLogged = Math.max(panLogged, all.length - 1);
  };
  // The worker's last paint left a layer half drawn (it asks for more).
  let layerBusy = false;
  // Paints reported without the base layer (engine.baselessPaints).
  let baseless = 0;
  // Main-thread stage times of the draw in progress (panDebug only).
  let stages: Record<string, number> = {};
  let stageAt = 0;
  const stage = (name: string): void => {
    if (!panDebug) return;
    const t = performance.now();
    stages[name] = (stages[name] ?? 0) + t - stageAt;
    stageAt = t;
  };
  // The worker reports how long each paint took.
  painter.onMessage((m) => {
    const widths =
      m && typeof m === "object" && !Array.isArray(m)
        ? (m as { readonly [key: string]: unknown })["textWidths"]
        : null;
    if (widths && typeof widths === "object")
      for (const [text, w] of Object.entries(widths))
        if (typeof w === "number") textWidths.set(text, w);
    const ms =
      m && typeof m === "object" && !Array.isArray(m)
        ? (m as { readonly [key: string]: unknown })["paintMs"]
        : null;
    if (typeof ms !== "number") return;
    const seq = (m as { readonly [key: string]: unknown })["seq"];
    if (typeof seq === "number") painted(seq);
    // The worker is still drawing its next layer (map-worker.ts): another
    // paint lets it carry on (display-paced, so at most one a frame).
    layerBusy = (m as { readonly [key: string]: unknown })["more"] === true;
    if ((m as { readonly [key: string]: unknown })["layer"] === "none") baseless++;
    if (layerBusy && !isDisposed()) canvasEl.refresh();
    perf.paint(ms);
    if (panTrace) {
      const o = m as { readonly [key: string]: unknown };
      const num = (k: string) => (typeof o[k] === "number" ? o[k] : 0);
      const ops = o["ops"];
      panTrace.paint({
        paintMs: ms,
        ops:
          ops && typeof ops === "object" && !Array.isArray(ops)
            ? (Object.fromEntries(
                Object.entries(ops).filter((e): e is [string, number] => typeof e[1] === "number"),
              ) as Record<string, number>)
            : {},
        paths: num("paths"),
        points: num("points"),
        built: num("built"),
        shift: o["shift"] === true,
        ...(o["layer"] === "blit" || o["layer"] === "record" || o["layer"] === "none"
          ? { layer: o["layer"] }
          : {}),
        ...(o["swapped"] === true ? { swapped: true } : {}),
        ...(o["more"] === true ? { more: true } : {}),
        ...(o["standIn"] === true ? { standIn: true } : {}),
      });
    }
    if (perfDebug) {
      const ops = (m as { readonly [key: string]: unknown })["ops"];
      console.debug("[atlas-perf] paint", ms.toFixed(1), "ms", JSON.stringify(ops ?? {}));
    }
  });

  let steps: MapStep[] = [];
  // How many leading steps of `steps` are the base (composeSteps).
  let baseSteps = 0;
  let data: AtlasData | null = null;
  let fitPending = false;
  let disposed = false;
  const isDisposed = (): boolean => disposed;
  // Ends each dataset's streamed source when the map stops showing it.
  const sources = createSourceOwner<TiledSource>();
  // Ends each overlay's source (the history worker) when no shown dataset holds it.
  const overlaySources = createSourceSetOwner<OverlaySrc>();
  let cancelDraw: (() => void) | null = null;
  canvasEl.own(() => {
    disposed = true;
    sources.end();
    overlaySources.end();
    cancelDraw?.();
    cancelDraw = null;
    if (stuck) clearTimeout(stuck);
    stuck = null;
    if (prebuild) clearTimeout(prebuild);
    prebuild = null;
    if (zoomSettle) clearTimeout(zoomSettle);
    zoomSettle = null;
  });

  const view = { scale: 1, cx: 0, cy: 0 }; // cx/cy = world coords at canvas center
  let pins: TripPin[] = [];
  const pinListeners = new Set<(pins: TripPin[], label: string) => void>();
  // Flag and route drags edit the trip: off while it is read-only.
  let editable = true;
  // Set by wirePointer: ends a flag or route drag in progress.
  let cancelEditDrag: () => void = () => {};
  // The plan's stop flags (none at overnight restarts).
  let markers: StopMarker[] = [];
  let routePath: RoutePath | null = null;
  let routePreview: [number, number][] | null = null;
  /** Compare's other year (or Play's year before), drawn dashed under the route. */
  let otherPath: [number, number][] | null = null;
  /** A Changes row's stretch, overdrawn. */
  let changePath: [number, number][] | null = null;
  /** The Changes' stretches drawn, their opacity, and the ones waiting to
   *  fade in once the old have faded out. */
  let changeStrokes: readonly ChangeStroke[] = [];
  let changeAlpha = 0;
  let changeNext: readonly ChangeStroke[] | null = null;
  let changeTimer: ReturnType<typeof setInterval> | null = null;
  // The plan's steps, their boxes for the hover hit-test, and the selection.
  let planSteps: PlanResult["itinerary"]["steps"] = [];
  let planBoxes: StepBox[] = [];
  let selectedStep: number | null = null;
  let hoverStep: ((step: number) => void) | null = null;
  // Which layer groups draw (the Layers panel's switches).
  let layers: LayerValues = { ...DEFAULT_LAYERS };
  // The year the history layers draw for (null: not a year's map).
  let political: PoliticalMap | null = null;
  let historyYear: number | null = null;
  const historyDebug = storage.getBool("yore.atlas.historyDebug");
  let towns: TownFeature[] = [];
  // The open callout, and where on screen it was when it opened (a pan of
  // more than half the map from there closes it).
  let callout: {
    lon: number;
    lat: number;
    title: string;
    detail: string;
    target: Hit | { lon: number; lat: number };
  } | null = null;
  let calloutAt: [number, number] = [0, 0];
  let calloutKeys: (() => void) | null = null;
  // The nearest road and town (nearest.ts), over the built-in map's roads
  // and towns whatever the edition: the status bar, the menu's header and
  // the callout share it.
  let nearest: ((lon: number, lat: number, townMiles?: number) => NearestPlace) | null = null;
  let quitting = false;
  // Read after an await: the window may have quit meanwhile.
  const hasQuit = (): boolean => quitting;
  void loadBase()
    .then((b) => {
      if (quitting) return;
      nearest = createNearest({ roads: b.roads, towns: b.towns ?? [] });
    })
    .catch(() => {});
  // Measuring (measure.ts): the trip's finished paths and radius circles,
  // and the path being measured (open while `measuring`, not yet the trip's).
  let measures: Measure[] = [];
  let openPath: LonLat[] | null = null;
  const measureListeners = new Set<(measures: Measure[], label: string) => void>();
  let measuring = false;
  let measureKeys: (() => void) | null = null;
  // The pointer, for the dashed preview line from the last point.
  let measureHover: [number, number] | null = null;
  // Annotations (annotations.ts): the trip's lines, highlights and text, and
  // the tool in hand. A line takes a point per click (`points` so far); an
  // armed highlighter draws from the next press (`points` while pressed).
  let annotations: Annotation[] = [];
  // Bumped on every change: the frame signature then rebuilds the paths.
  let annotationsVersion = 0;
  const annotationListeners = new Set<(list: Annotation[], label: string) => void>();
  let tool:
    | { kind: "line"; points: [number, number][] }
    | { kind: "highlight"; points: [number, number][] | null }
    | null = null;
  // Each annotation text's width as the worker last measured it (hit test).
  const textWidths = new Map<string, number>();
  let contextMenu: ((at: MapPress) => void) | null = null;
  let flagDrag: ((drag: FlagDrag) => void) | null = null;
  let routeDrag: ((drag: RouteDrag) => void) | null = null;

  let parallel = US_PARALLEL;
  let factor = US_LONGITUDE_SCALE;
  const worldX = (lon: number) => lon * factor;
  function setParallel(next: number): void {
    if (next === parallel) return;
    const lon = view.cx / factor;
    parallel = next;
    factor = longitudeScale(next);
    view.cx = worldX(lon);
  }
  function homeParallel(ds: AtlasData): number {
    return ds.region ? (ds.bbox[1] + ds.bbox[3]) / 2 : US_PARALLEL;
  }
  function isRegionalView(ds: AtlasData): boolean {
    if (ds.region || parallel !== US_PARALLEL) return true;
    if (ds.edition !== "base") return false;
    const [west, south, east, north] = ds.bbox;
    const lon = view.cx / factor;
    return lon < west || lon > east || -view.cy < south || -view.cy > north;
  }
  // ---- projection <-> screen ------------------------------------------------
  function project(lon: number, lat: number): [number, number] {
    const { width: W, height: H } = size;
    return [
      (worldX(lon) - view.cx) * view.scale + W / 2,
      (worldY(lat) - view.cy) * view.scale + H / 2,
    ];
  }
  function unproject(sx: number, sy: number): [number, number] {
    const { width: W, height: H } = size;
    const wx = (sx - W / 2) / view.scale + view.cx;
    const wy = (sy - H / 2) / view.scale + view.cy;
    return [wx / factor, -wy];
  }

  function fitView(dataset: AtlasData): void {
    setParallel(homeParallel(dataset));
    const [minLon, minLat, maxLon, maxLat] = dataset.bbox;
    const w = worldX(maxLon) - worldX(minLon);
    const h = worldY(minLat) - worldY(maxLat);
    const W = size.width || 800;
    const H = size.height || 500;
    view.scale = Math.min(60000, Math.min(W / Math.max(w, 1e-3), H / Math.max(h, 1e-3)) * 0.96);
    view.cx = (worldX(minLon) + worldX(maxLon)) / 2;
    view.cy = (worldY(minLat) + worldY(maxLat)) / 2;
  }

  /** Fits the view to a lon/lat box with a margin. */
  function fitBox(minLon: number, minLat: number, maxLon: number, maxLat: number): void {
    const w = Math.max(1e-3, worldX(maxLon) - worldX(minLon));
    const h = Math.max(1e-3, worldY(minLat) - worldY(maxLat));
    const W = size.width || 800;
    const H = size.height || 500;
    view.scale = Math.max(2, Math.min(60000, Math.min(W / w, H / h) * 0.85));
    view.cx = (worldX(minLon) + worldX(maxLon)) / 2;
    view.cy = (worldY(minLat) + worldY(maxLat)) / 2;
  }

  // ---- rendering ------------------------------------------------------------
  // rAF-coalesced redraw — tiled editions stream tiles in, each firing onLoad;
  // coalesce so a viewport's worth of arrivals repaints once per frame.
  let drawScheduled = false;
  function scheduleDraw(trigger: DrawTrigger): void {
    if (isDisposed() || drawScheduled) return;
    drawScheduled = true;
    cancelDraw = nextFrame(canvasEl, () => {
      cancelDraw = null;
      drawScheduled = false;
      draw(trigger);
    });
  }

  /** The history layers each history source asks for: none off a year's map. */
  function selectedHistoryLayers(id: string, region?: string): Set<HistoryLayer | "places"> {
    if (historyYear === null) return new Set();
    if (id !== "atlas-japan-history") return region ? new Set() : historyLayersOn(layers);
    const on = new Set<HistoryLayer>();
    if (region !== "world") return on;
    if (layers.japanRail) {
      on.add("rail");
      on.add("shinkansen");
    }
    if (layers.japanStations) on.add("station");
    if (layers.japanExpressways) on.add("interstate");
    if (layers.japanMunicipalities) on.add("county");
    return on;
  }
  function syncHistoryLayers(): void {
    for (const o of data?.overlays ?? [])
      o.src.setLayers?.(selectedHistoryLayers(o.id, data?.region));
    syncPois();
  }
  /** The POI switches and the map's year, for the Places source. */
  function syncPois(): void {
    const kinds = poiKindsOn(layers);
    for (const o of data?.overlays ?? []) {
      o.src.setPois?.(kinds, historyYear);
      o.src.setBusinesses?.(layers.businesses, historyYear);
      o.src.setTopoYear?.(historyYear);
    }
  }
  /** Tells Find which former places exist: the attached history overlay's, or none. */
  let historyPlacesSent: Blob | null = null;
  function syncHistoryPlaces(): void {
    const next = isDisposed()
      ? null
      : ((data?.overlays ?? []).find(
          (o) => o.id === "atlas-history" && o.src.placesFile !== undefined,
        )?.src.placesFile ?? null);
    syncPlaces();
    if (next === historyPlacesSent) return;
    historyPlacesSent = next;
    options.onHistoryPlaces?.(next);
  }
  /** Tells the view which Places client there is: the attached overlay's, or none. */
  let placesSent: PlacesClient | null = null;
  function syncPlaces(): void {
    const next = isDisposed()
      ? null
      : ((data?.overlays ?? []).find((o) => o.src.places !== undefined)?.src.places ?? null);
    if (next !== placesSent) {
      placesSent = next;
      options.onPlaces?.(next);
    }
    const biz = isDisposed()
      ? null
      : ((data?.overlays ?? []).find((o) => o.src.businesses !== undefined)?.src.businesses ??
        null);
    if (biz === businessesSent) return;
    businessesSent = biz;
    options.onBusinesses?.(biz);
  }
  let businessesSent: BusinessesClient | null = null;
  const hasHistory = (d: AtlasData | null): boolean =>
    (d?.overlays ?? []).some((o) => o.src.history !== undefined);

  /** An overlay the shown dataset has, for a new dataset to keep (data-source.ts `attachOverlays`). */
  const reuseOverlay = (id: string): ReturnType<ReuseOverlay> =>
    data?.overlays?.find((o) => o.id === id) as ReturnType<ReuseOverlay>;

  // Adopt a freshly-loaded dataset and wire tile streaming → redraw.
  function adoptData(ds: AtlasData): void {
    // Which overlays show (overlay-merge.ts): one turned off while the load
    // ran is dropped, a reused source that died meanwhile gives way to the
    // shown one; the owner ends what no longer shows.
    const merged = mergeOverlays(data?.overlays ?? [], ds.overlays ?? [], overlayEnabled);
    ds.overlays = merged.shown;
    data = ds;
    // The engine owns its dataset's source: one no longer shown is ended
    // (a street disc's worker), unless the new dataset shows the same one.
    sources.show(ds.tiled);
    overlaySources.show(merged.shown.map((o) => o.src));
    overlaySources.discard(merged.discard);
    syncHistoryLayers();
    syncHistoryPlaces();
    // The towns "All" adds, once per dataset: those not already a city,
    // biggest rank first.
    const seen = new Set(ds.cities.map((c) => `${c.name}|${c.state ?? ""}`));
    towns = (ds.towns ?? [])
      .filter((t) => !seen.has(`${t.name}|${t.state ?? ""}`))
      .sort((a, b) => (a.rank ?? 8) - (b.rank ?? 8));
    // TIGER tiles mark primary roads (Interstates) and carry no ferries; a
    // JSON edition marks Interstates only if its roads say so.
    state.layerSupport.set(
      ds.tiled
        ? { interstates: true, ferries: false, rail: ds.tiled.rail !== undefined || !!ds.railTiles }
        : {
            interstates: ds.roads.some((r) => r.lvl === "I" || !!r.xw),
            ferries: ds.roads.some((r) => r.type === "Ferry Route"),
          },
    );
    for (const source of [ds.boundaryTiles, ds.railTiles, ds.annotationTiles])
      if (source)
        source.onLoad = () => {
          if (data === ds) scheduleDraw("tile");
        };
    if (ds.tiled)
      ds.tiled.onLoad = () => {
        scheduleDraw("tile");
      };
    if (ds.tiled instanceof StreetSource && panTrace)
      ds.tiled.onAnswer = (a) => {
        panTrace.answer({ source: "street", ...a });
      };
    for (const o of merged.shown)
      o.src.onLoad = () => {
        scheduleDraw("overlay");
      };
  }

  // At most two frames in flight: one painting and the next one waiting in
  // the worker. The worker answers each paint with the frame it drew
  // (`seq`); a draw asked for while two are outstanding waits for an answer
  // and then builds the latest view once, instead of posting a frame per
  // pointer move that the worker would deserialize and never show (the
  // Detailed edition's frames are ~2.7 MB). A lost answer (a paint that never
  // ran) is forgiven after a second, so the map can never stop drawing.
  const queue = createDrawQueue(2);
  let stuck: ReturnType<typeof setTimeout> | null = null;
  // When each posted frame was first asked for (perfDebug only): a view asked
  // for while frames were outstanding counts from the ask, so `[atlas-perf]
  // latency` is ask → painted, waiting included.
  const askedAt = new Map<number, number>();
  // When draw() was entered, while it runs (the pan trace's "input" stage:
  // callout, overviews and tool preview before the build).
  let drawEntered = 0;
  let zoomSettle: ReturnType<typeof setTimeout> | null = null;
  let pendingZoomPreview = false;
  let nextZoomMargin = 0;
  function syncChrome(trigger: DrawTrigger): void {
    // A zoom (or any view change but a pan) re-bases the callout's
    // pan-dismiss anchor: the pan is measured from where it is now.
    if (callout && trigger !== "pan") calloutAt = project(callout.lon, callout.lat);
    if (options.onCallout) {
      if (callout) {
        const [x, y] = project(callout.lon, callout.lat);
        options.onCallout({ x, y, ...callout });
      } else options.onCallout(null);
    }
    // The preview line starts at a point that moves with the view.
    if (measuring || tool) toolPreview();
    syncOverviews();
    if (data && state.scale.get() !== view.scale) state.scale.set(view.scale);
  }
  function scheduleZoomPreview(): void {
    if (zoomSettle) clearTimeout(zoomSettle);
    zoomSettle = setTimeout(() => {
      zoomSettle = null;
      if (!isDisposed()) draw("zoom");
    }, ZOOM_SETTLE_MS);
    syncChrome("zoom");
    pendingZoomPreview = true;
    const next = queue.ask("zoom", performance.now());
    if (next) drawNow(next.trigger, next.askedAt);
  }
  function draw(trigger: DrawTrigger): void {
    drawEntered = panDebug ? performance.now() : 0;
    if (zoomSettle) {
      clearTimeout(zoomSettle);
      zoomSettle = null;
    }
    pendingZoomPreview = false;
    syncChrome(trigger);
    const next = queue.ask(trigger, performance.now());
    if (next) drawNow(next.trigger, next.askedAt);
    drawEntered = 0;
  }
  function painted(seq: number): void {
    const next = queue.painted(seq);
    if (perfDebug) {
      const now = performance.now();
      const drawn = queue.last() - queue.outstanding();
      for (const [s, at] of askedAt) {
        if (s > drawn) continue;
        askedAt.delete(s);
        console.debug("[atlas-perf] latency", (now - at).toFixed(1), "ms");
      }
    }
    if (!queue.outstanding() && stuck) {
      clearTimeout(stuck);
      stuck = null;
    }
    if (next) drawNow(next.trigger, next.askedAt);
  }

  // The view the worker's paths were built for. A pan that keeps the scale,
  // the size and the loaded tiles, and stays within the margin the last
  // build covered, posts only an offset: the worker moves the paths it
  // already built instead of receiving and rebuilding every vertex.
  let built: BuiltView | null = null;
  // How far past the edges the current build reaches (a fraction of the
  // size): a build for a pan covers MARGIN so the next pans reuse it; any
  // other build (zoom, resize, data) only the screen, since a zoom rebuilds
  // anyway and the first pan after it builds the margin.
  let margin = 0;
  // The streamed source's signature the current build drew (perf reasons only).
  let builtTiled = "";
  const sentRasters = new Map<string, true>();
  // The idle rebuild with the pan margin after a build of the screen alone.
  let prebuild: ReturnType<typeof setTimeout> | null = null;
  // Everything a build drew besides the view: the edition, the loaded
  // tiles of each source, the pins and the route. A change to any of them
  // means the built paths are stale, whatever the trigger says.
  function contentSignature(d: AtlasData): string {
    return JSON.stringify([
      d.edition ?? "base",
      parallel,
      d.tiled?.signature ?? "",
      d.boundaryTiles?.signature ?? "",
      d.railTiles?.signature ?? "",
      d.annotationTiles?.signature ?? "",
      (d.overlays ?? []).map((o) => `${o.id}:${o.src.signature}`),
      // A year's history draws differently: rebuilt, never panned.
      hasHistory(d) ? historyYear : null,
      political?.year,
      pins,
      annotationsVersion,
      markers,
      callout,
      routePath?.coords.length ?? 0,
      routePreview
        ? `${String(routePreview.length)}:${String(routePreview[0]?.[0] ?? "")}:${String(routePreview.at(-1)?.[0] ?? "")}`
        : "",
      layers,
    ]);
  }
  // What the base steps show (map-frame.ts MapLayerSpec.key): the content
  // signature less what is drawn over the base (pins, route, marks…).
  function baseSignature(d: AtlasData, W: number, H: number): string {
    return JSON.stringify([
      d.edition ?? "base",
      d.tiled?.signature ?? "",
      (d.overlays ?? []).map((o) => `${o.id}:${o.src.signature}`),
      hasHistory(d) ? historyYear : null,
      layers,
      W,
      H,
    ]);
  }
  function post(message: MapFrame | MapShift | MapZoom, asked: number): void {
    painter.post(message);
    if (perfDebug) askedAt.set(message.seq, asked);
    canvasEl.refresh();
    if (stuck) clearTimeout(stuck);
    stuck = setTimeout(() => {
      painted(queue.last());
    }, 1000);
  }

  function drawNow(trigger: DrawTrigger, asked: number): void {
    if (isDisposed() || !data) return;
    const d = data;
    const { width: W, height: H } = size;
    const span = perf.begin(trigger);
    const zoomPreviewWanted = pendingZoomPreview && trigger === "zoom";
    pendingZoomPreview = false;
    if (zoomPreviewWanted && canPreviewZoom(built, view, W, H, contentSignature(d))) {
      const bar = layers.scaleBar
        ? scaleBar(
            isRegionalView(d) ? (view.scale * factor) / longitudeScale(-view.cy) : view.scale,
          )
        : null;
      post(
        {
          seq: queue.posted(),
          scale: view.scale,
          origin: [view.cx * view.scale, view.cy * view.scale],
          ...(bar ? { scaleBar: bar } : {}),
        },
        asked,
      );
      span.mark("post");
      span.end({ vertices: 0, bytes: 32 });
      return;
    }
    if (panDebug) {
      stageAt = performance.now();
      stages = drawEntered ? { input: stageAt - drawEntered } : {};
    }
    state.regionalView.set(isRegionalView(d));
    if (state.scale.get() !== view.scale) state.scale.set(view.scale);

    // Streamed editions (the street store): refresh the visible-tile set for
    // this view — collects loaded tiles into data.tiled.roads/.cities and
    // lazy-loads the rest (which trigger a redraw as they arrive).
    if (layers.stateLines && view.scale > 350) d.boundaryTiles?.refresh(W, H, unproject, MARGIN);
    if (layers.editionRail) d.railTiles?.refresh(W, H, unproject, MARGIN);
    if (view.scale >= 6000 && layers.highways) d.annotationTiles?.refresh(W, H, unproject, MARGIN);
    if (d.tiled) d.tiled.refresh(W, H, unproject, MARGIN, factor);
    // Streamed overlays (terrain, hydro, future datasets): refresh each for
    // this view. `provider(layer)` picks the FINEST overlay (overlays are in
    // catalog coarse→fine order) that provides the layer AND has tiles loaded —
    // falling back to the coarse world.json backdrop otherwise, so streaming-in
    // never flashes empty ocean (composeSteps).
    // Each reaches the pan margin, as a street source does, so a pan moves
    // what was built instead of rebuilding as tiles cross the screen's edge.
    for (const o of d.overlays || []) o.src.refresh(W, H, unproject, MARGIN, factor);

    span.mark("tiles");
    stage("tiles");

    // A rebuild first shows what a street source held back (draw-queue.ts
    // `planDraw`), so the streamed signature is read before it may change.
    const tiledBefore = d.tiled?.signature ?? "";
    const tiled = d.tiled;
    // Every source that held an answer back shows it in a rebuild (no short-circuit).
    const holders = [
      ...[d.boundaryTiles, d.railTiles, d.annotationTiles].flatMap((s) =>
        s?.adoptHeld ? [() => s.adoptHeld?.() ?? false] : [],
      ),
      ...(tiled?.adoptHeld ? [() => tiled.adoptHeld?.() ?? false] : []),
      ...(d.overlays ?? []).flatMap((o) => {
        const src = o.src;
        return src.adoptHeld ? [() => src.adoptHeld?.() ?? false] : [];
      }),
    ];
    const plan = planDraw(
      trigger,
      built,
      view,
      W,
      H,
      () => contentSignature(d),
      holders.length > 0
        ? () => holders.reduce((changed, adopt) => adopt() || changed, false)
        : undefined,
    );
    if (plan.kind === "reuse") {
      post({ seq: queue.posted(), offset: plan.offset }, asked);
      span.mark("post");
      span.end({ vertices: 0, bytes: 16 });
      tracePan(trigger, "reuse", undefined, 0, 0);
      return;
    }
    // Why this draw rebuilds (`[atlas-perf]` and the perf record): "content"
    // says whether the streamed source's answer was the change.
    let reason: string = plan.reason;
    if (reason === "content" && builtTiled !== tiledBefore) reason = "content:tiled";
    const signature = plan.signature;
    const zMargin = nextZoomMargin;
    nextZoomMargin = 0;
    margin = trigger === "pan" ? MARGIN : trigger === "zoom" ? zMargin : 0;
    built = { scale: view.scale, cx: view.cx, cy: view.cy, W, H, signature, margin };
    // A build of the screen alone (a zoom, a resize, new data) is built again
    // with the pan margin once the view rests, so the worker can draw the
    // layer the next pan slides (map-worker.ts) before that pan starts.
    if (prebuild) clearTimeout(prebuild);
    prebuild =
      margin === 0
        ? setTimeout(() => {
            prebuild = null;
            if (!isDisposed() && built?.margin === 0) draw("pan");
          }, PREBUILD_MS)
        : null;
    builtTiled = d.tiled?.signature ?? "";
    composeSteps(d, (name) => {
      span.mark(name);
    });
    if (callout) {
      const [x, y] = project(callout.lon, callout.lat);
      // The view's place card shows the words: the map draws the ring.
      const words = !options.onCallout;
      steps.push({
        op: "callout",
        x,
        y,
        title: words ? callout.title : "",
        detail: words ? callout.detail : "",
      });
    }
    span.mark("steps");
    post(
      {
        seq: queue.posted(),
        steps,
        layer: {
          steps: baseSteps,
          key: baseSignature(d, W, H),
          scale: view.scale,
          origin: [view.cx * view.scale, view.cy * view.scale],
          extent: [-W * margin, -H * margin, W * (1 + margin), H * (1 + margin)],
        },
      },
      asked,
    );
    span.mark("post");
    const extra = frameSize(steps);
    span.end({ ...extra, reason });
    tracePan(
      trigger,
      "rebuild",
      reason,
      steps.reduce(
        (n, st) =>
          n +
          (st.op === "line" ? st.lines.length + Math.max(0, (st.flat?.starts.length ?? 1) - 1) : 0),
        0,
      ),
      extra.vertices,
    );
    if (perfDebug) {
      const r = must(perf.records().at(-1), "perf.records().at(-1)");
      console.debug(
        `[atlas-perf] ${r.trigger} (${reason}) main ${r.mainMs.toFixed(1)}ms (tiles ${r.tiles.toFixed(1)} project ${r.project.toFixed(1)} steps ${r.steps.toFixed(1)} post ${r.post.toFixed(1)}) ${String(r.vertices)} vtx ${String(r.bytes)} B`,
      );
    }
  }

  /** Records the draw just made in the pan trace (panDebug only). */
  function tracePan(
    trigger: DrawTrigger,
    kind: "reuse" | "rebuild",
    reason: string | undefined,
    features: number,
    vertices: number,
  ): void {
    if (!panTrace) return;
    stage("post");
    const { width: W } = size;
    const zoom = zoomFor(W, unproject(W, 0)[0] - unproject(0, 0)[0]);
    const mainMs = Object.values(stages).reduce((a, b) => a + b, 0);
    panTrace.draw(trigger, zoom, {
      kind,
      ...(reason ? { reason } : {}),
      stages,
      mainMs,
      features,
      vertices,
    });
    logPans();
  }

  /** Builds a draw of the map at the current view and size into `steps`:
   *  the backdrop through the annotations (no callout). drawNow posts it;
   *  printFrame builds one for paper. */
  function composeSteps(d: AtlasData, mark: (name: "project") => void): void {
    const { width: W, height: H } = size;
    const overlays = d.overlays || [];
    const provider = (layer: "land" | "rivers") => {
      for (let i = overlays.length - 1; i >= 0; i--) {
        const o = requiredAt(overlays, i, "Atlas overlay");
        const arr = layer === "land" ? o.src.land : o.src.rivers;
        if (o.provides.includes(layer) && arr.length) return o.src;
      }
      return null;
    };
    steps = [];
    baseSteps = 0;
    const history = composeHistory(d);
    stage("history");

    // water backdrop
    steps.push({ op: "fill", ink: "water" });

    // global backdrop: land fill + faint country borders under the US detail.
    // Land comes from the finest overlay providing it, else the simple
    // whole-planet world.json layer.
    // A terrain overlay (one that provides land) is drawn at the Layers
    // panel's opacity: the plain land shows through it while it is
    // translucent. Other overlays (hydrography) are drawn as they are.
    const terrain = layers.terrainOpacity;
    const alphaOf = (src: OverlaySrc | null) =>
      src && overlays.some((o) => o.src === src && o.provides.includes("land")) ? terrain : 1;
    const landSrc = provider("land");
    const alpha = alphaOf(landSrc);
    // Some US road discs omit the world backdrop from their own dataset.
    const world = d.world ?? (political ? baseMap?.world : undefined);
    if (world && (!landSrc || alpha < 1))
      for (const f of world.land) drawRings(f.rings, "land", 0.5);
    if (landSrc && alpha > 0) pushBatchedRings(landSrc.land, "land", 0.5, alpha);
    if (!political && world && (!d.region || layers.stateLines)) {
      for (const f of world.countries) drawRings(f.rings, null, 0.5);
    }

    // states (land fill + borders)
    for (const st of d.states) drawRings(st.rings, "land", layers.stateLines ? 1 : 0);

    if (political && (!d.region || layers.stateLines))
      for (const country of political.countries) drawRings(country.rings, null, 0.8);

    // county lines (only on the detailed disc, and only once zoomed in enough
    // to be legible) — thin hairlines under the road network. Historic
    // county lines replace them while they draw.
    if (d.counties && layers.stateLines && view.scale > 80 && !history.hideBaseCounties) {
      for (const co of d.counties) drawRings(co.rings, null, 0.4);
    }

    if (layers.stateLines && view.scale > 350 && d.boundaryTiles)
      steps.push({
        op: "line",
        ink: "ink",
        width: 0.4,
        lines: d.boundaryTiles.boundaries.map((line) => linePoints(line.pts)),
      });
    if (!printing && layers.topoOpacity > 0) {
      const rasters = overlays.find((o) => o.src.rasters && o.src.rasters.length > 0)?.src.rasters;
      if (rasters) {
        const toSend: { key: string; base64: string }[] = [];
        const projected: { key: string; x: number; y: number; w: number; h: number }[] = [];
        for (const t of rasters) {
          if (sentRasters.has(t.key)) {
            sentRasters.delete(t.key);
            sentRasters.set(t.key, true);
          } else {
            toSend.push({ key: t.key, base64: t.base64 });
            sentRasters.set(t.key, true);
            while (sentRasters.size > RASTER_CACHE_LIMIT) {
              const oldest = sentRasters.keys().next().value;
              if (oldest === undefined) break;
              sentRasters.delete(oldest);
            }
          }
          const [x0, y0] = project(t.west, t.north);
          const [x1, y1] = project(t.east, t.south);
          const w = x1 - x0;
          const h = y1 - y0;
          if (w > 0 && h > 0) projected.push({ key: t.key, x: x0, y: y0, w, h });
        }
        if (toSend.length > 0) {
          painter.post({ rasterTiles: toSend } satisfies MapRasterTiles);
        }
        if (projected.length > 0) {
          steps.push({ op: "raster", tiles: projected, alpha: layers.topoOpacity });
        }
      }
    }
    if (!printing && layers.parks) {
      const parks = overlays.find((o) => o.src.parks && o.src.parks.starts.length > 1)?.src.parks;
      if (parks) {
        const xy: number[] = [];
        for (let i = 0; i < parks.xy.length; i += 2) {
          const [px, py] = project(atIndex(parks.xy, i), atIndex(parks.xy, i + 1));
          xy.push(px, py);
        }
        steps.push({
          op: "rings",
          rings: [],
          flat: { xy, starts: parks.starts, polyStarts: parks.polyStarts },
          fillRule: "evenOdd",
          fill: "park",
          stroke: "parkBorder",
          width: 1,
        });
      }
    }
    stage("backdrop");
    // lakes/waterbodies punch water back through the land — the coarse world +
    // finer US lakes for context, then EVERY overlay's water polygons on top
    // (polygon water composes: a worldwide terrain lake and a regional NHD
    // waterbody are both correct; drawing both just refines the fill).
    if (layers.water) {
      if (world) for (const lk of world.lakes) drawRings(lk.rings, "water", 0.6);
      for (const lk of d.lakes) drawRings(lk.rings, "water", 0.6);
      for (const o of overlays) {
        const a = alphaOf(o.src);
        if (o.provides.includes("water") && a > 0) pushBatchedRings(o.src.water, "water", 0.6, a);
      }

      // rivers — line water does NOT compose (two sources double-stroke the
      // same river), so the finest loaded provider wins, else the coarse
      // world set.
      const finest = provider("rivers");
      const riverSrc = finest && alphaOf(finest) > 0 ? finest : null;
      const riverAlpha = alphaOf(riverSrc);
      const riverList = riverSrc ? riverSrc.rivers : world ? world.rivers : null;
      if (riverList && riverList.length) {
        const xy: number[] = [];
        const starts: number[] = [0];
        for (const r of riverList) {
          for (const pt of r.pts) {
            const [px, py] = project(pt[0], pt[1]);
            xy.push(px, py);
          }
          starts.push(xy.length / 2);
        }
        steps.push({
          op: "line",
          lines: [],
          flat: { xy, starts },
          ink: "water",
          width: Math.max(0.6, Math.min(2, view.scale / 200)),
          ...(riverAlpha < 1 ? { alpha: riverAlpha } : {}),
        });
      }
    }

    stage("water");
    // The history disc's railroads, canals, steamboat rivers and county
    // lines: after water, before roads.
    steps.push(...history.under);
    const rails = d.railTiles?.rail ?? d.tiled?.rail;
    if (layers.editionRail && rails?.length)
      steps.push({
        op: "line",
        lines: rails.flatMap((r) => roadPieces(r.pts, W, H)),
        ink: "rail",
        width: 1,
        dash: [4, 2],
      });

    mark("project");

    // highways — tiled editions carry a CFCC class per road (P primary / S
    // secondary / A arterial / L local / O other); draw the hierarchy minor-first
    // so major roads sit on top. Primary roads are the Interstates switch,
    // the rest Highways. The base/JSON maps split on the level ("I") and
    // the expressway flag: those are Interstates, drawn heavier on top;
    // ferry routes are drawn dashed, under their own switch.
    const baseW = Math.max(0.5, Math.min(2.4, view.scale / 70));
    const strokeRoads = (list: RoadFeature[], mul: number) => {
      steps.push({
        op: "line",
        lines: list.flatMap((r) => roadPieces(r.pts, W, H)),
        ink: "road",
        width: baseW * mul,
      });
    };
    if (d.tiled) {
      const groups: Record<RoadClass, RoadFeature[]> = { P: [], S: [], A: [], L: [], O: [], _: [] };
      for (const r of d.tiled.roads) {
        const roadClass: RoadClass =
          r.cls === "P" || r.cls === "S" || r.cls === "A" || r.cls === "L" || r.cls === "O"
            ? r.cls
            : "_";
        groups[roadClass].push(r);
      }
      const WMUL: Record<RoadClass, number> = { O: 0.5, L: 0.65, A: 0.9, _: 1, S: 1.4, P: 2 };
      // A street disc's roads come as batches (street-source.ts), stroked
      // with the same widths, order and switches.
      const batches = d.tiled.batches;
      for (const c of ["O", "L", "A", "_", "S", "P"] as const) {
        const group = groups[c];
        const shown = c === "P" ? layers.interstates : layers.highways;
        if (group.length && shown) strokeRoads(group, WMUL[c]);
        if (!batches || !shown) continue;
        const flat: FlatPieces = { xy: [], starts: [] };
        for (const b of batches) if (b.cls === c) batchFlat(b, W, H, flat);
        if (flat.starts.length)
          steps.push({
            op: "line",
            lines: [],
            flat: endPieces(flat),
            ink: "road",
            width: baseW * WMUL[c],
          });
      }
    } else {
      const interstates: RoadFeature[] = [];
      const highways: RoadFeature[] = [];
      const ferries: RoadFeature[] = [];
      for (const r of d.roads) {
        if (r.type === "Ferry Route") ferries.push(r);
        else if (r.lvl === "I" || r.xw) interstates.push(r);
        else highways.push(r);
      }
      if (layers.ferries && ferries.length)
        steps.push({
          op: "line",
          lines: ferries.flatMap((r) => roadPieces(r.pts, W, H)),
          ink: "ferry",
          width: Math.max(1, baseW * 0.8),
          dash: FERRY_DASH,
        });
      if (layers.highways && highways.length) strokeRoads(highways, 1);
      if (layers.interstates && interstates.length) strokeRoads(interstates, 1.5);
    }

    stage("roads");
    // Interstates by year: above the roads.
    steps.push(...history.over);
    // Everything so far is the map's base, kept in the worker's layer.
    baseSteps = steps.length;

    // Compare's other year: faint and dashed, under the route (design
    // 2026-11-22-atlas-time), so where the two part shows at a glance.
    if (otherPath && otherPath.length > 1 && layers.route) {
      const line = [linePoints(otherPath)];
      steps.push({ op: "line", lines: line, ink: "plate", width: 5 });
      steps.push({ op: "line", lines: line, ink: "compare", width: 2.6, dash: [7, 5] });
    }
    if (routePreview && routePreview.length > 1 && layers.route) {
      const line = [linePoints(routePreview)];
      steps.push({ op: "line", lines: line, ink: "casing", width: 5, alpha: 0.65 });
      steps.push({
        op: "line",
        lines: line,
        ink: "route",
        width: 2.8,
        dash: [8, 6],
        alpha: 0.8,
      });
    } else if (routePath && layers.route) {
      const line = [linePoints(routePath.coords)];
      steps.push({ op: "line", lines: line, ink: "casing", width: 5.6 });
      steps.push({ op: "line", lines: line, ink: "route", width: 3.2 });
    }
    // The selected step: a white core down the route's line (white at full
    // width would vanish into the light theme's land).
    const sel =
      routePath && layers.route && selectedStep !== null ? planSteps[selectedStep] : undefined;
    if (sel && sel.path.length > 1)
      steps.push({ op: "line", lines: [linePoints(sel.path)], ink: "highlight", width: 1.6 });
    // The Changes' stretches, tinted over the route (faded in and out).
    if (changeAlpha > 0 && layers.route)
      for (const c of changeStrokes) {
        if (c.tone === "different" || c.path.length < 2) continue;
        const lines = [linePoints(c.path)];
        // Keep even a short change wider than the route at fit-route zoom.
        steps.push({ op: "line", lines, ink: "casing", width: 10, alpha: changeAlpha });
        steps.push({
          op: "line",
          lines,
          ink: c.tone === "new" ? "changeNew" : c.tone === "gone" ? "changeGone" : "changeEdit",
          width: 7,
          alpha: changeAlpha,
        });
      }
    if (changePath && changePath.length > 1 && layers.route) {
      steps.push({ op: "line", lines: [linePoints(changePath)], ink: "casing", width: 7 });
      steps.push({ op: "line", lines: [linePoints(changePath)], ink: "highlight", width: 3 });
    }
    // Points of interest (the Places disc), labelled after the towns and
    // former places once the view is narrow; not at all with City labels Off.
    // Their marks go under the labels, so a name's plate is never crossed.
    stage("route");
    const pois = composePois(d);
    if (pois.step) steps.push(pois.step);
    stage("pois");
    // Businesses (the Businesses disc) under the labels too, named only
    // when the view is a few blocks wide.
    const biz = composeBusinesses(d);
    if (biz.step) steps.push(biz.step);
    stage("businesses");
    // Street-name lettering aligned along segments at z15+, and horizontal road labels at z14 / from annotation tiles.
    const streetLabels: [number, number, number, string][] = [];
    const roadLabels: { x: number; y: number; name: string }[] = [];
    for (const l of d.tiled?.roadLabels ?? []) {
      if (!(l.primary ? layers.interstates : layers.highways)) continue;
      const [x, y] = project(l.lon, l.lat);
      if (typeof l.angle === "number") streetLabels.push([x, y, l.angle, l.name]);
      else roadLabels.push({ x, y, name: l.name });
    }
    if (layers.highways && view.scale >= 6000 && d.annotationTiles) {
      const occupied = new Set<string>();
      for (const text of d.annotationTiles.annotations) {
        const [x, y] = project(text.lon, text.lat);
        const cell = String(Math.floor(x / 70)) + "," + String(Math.floor(y / 20));
        if (!occupied.has(cell)) {
          occupied.add(cell);
          roadLabels.push({ x, y, name: text.name });
        }
      }
    }
    if (streetLabels.length) steps.push({ op: "streetLabels", labels: streetLabels });
    if (layers.cityLabels !== "off" || roadLabels.length)
      drawCities(d, [
        ...(layers.cityLabels === "off" ? [] : [...history.labels, ...pois.labels, ...biz.labels]),
        ...roadLabels,
      ]);
    stage("labels");
    // Former places' dots follow the cities.
    steps.push(...history.dots);
    if (layers.pins)
      steps.push({
        op: "pins",
        pins: pins.map((p) => {
          const [x, y] = project(p.lon, p.lat);
          return [x, y, p.label];
        }),
      });
    if (layers.route && markers.length)
      steps.push({
        op: "flags",
        // The start last, on top: a round trip's return A stands on it.
        flags: [...markers.slice(1), atIndex(markers, 0)].map((m) => {
          const [x, y] = project(m.lon, m.lat);
          return [x, y, m.letter, m.tone];
        }),
      });
    if (layers.scaleBar) {
      const atRegionalScale = isRegionalView(d);
      const bar = scaleBar(
        atRegionalScale ? (view.scale * factor) / longitudeScale(-view.cy) : view.scale,
      );
      if (bar) steps.push({ op: "scale", px: bar.px, label: bar.label });
    }
    steps.push(...measureSteps());
    const notes = annotationStep();
    if (notes) steps.push(notes);
    stage("marks");
  }

  /** A draw of the whole route for paper (see AtlasEngine.printFrame). */
  function printFrame(width: number, height: number): MapFrame {
    if (!data) return { seq: 1, steps: [] };
    printing = true;
    const saved = {
      size: { ...size },
      view: { ...view },
      parallel,
      steps,
      margin,
      selectedStep,
      callout,
      openPath,
      otherPath,
      changePath,
      changeAlpha,
    };
    try {
      size.width = width;
      size.height = height;
      margin = 0;
      selectedStep = null;
      // Compare's other year and a picked Changes row are views, not the trip's.
      otherPath = null;
      changePath = null;
      changeAlpha = 0;
      callout = null;
      // A path still being measured is a preview, not the trip's.
      openPath = null;
      const coords = routePath?.coords;
      if (coords?.length) {
        let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
        for (const [lon, lat] of coords) {
          const x = worldX(lon);
          const y = worldY(lat);
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
        const w = Math.max(1e-3, maxX - minX);
        const h = Math.max(1e-3, maxY - minY);
        // Room past the route for what is drawn beside its ends: a flag
        // stands up and to the right of its stop, and a town's label runs
        // to the right of its dot.
        const left = PRINT_MARGIN;
        const right = PRINT_MARGIN + PRINT_LABEL_ROOM;
        const top = PRINT_MARGIN + FLAG.pole + FLAG.height / 2;
        const bottom = PRINT_MARGIN;
        view.scale = Math.max(
          2,
          Math.min(60000, Math.min((width - left - right) / w, (height - top - bottom) / h)),
        );
        view.cx = (minX + maxX) / 2 + (right - left) / (2 * view.scale);
        view.cy = (minY + maxY) / 2 + (bottom - top) / (2 * view.scale);
      } else if (isRegionalView(data)) {
        view.scale *= Math.min(
          width / Math.max(1, saved.size.width),
          height / Math.max(1, saved.size.height),
        );
      } else fitView(data);
      // The tiles of a streamed edition are the ones loaded for the window's
      // map: a print never asks for tiles of its own.
      composeSteps(data, () => {});
      return { seq: 1, steps };
    } finally {
      size.width = saved.size.width;
      size.height = saved.size.height;
      setParallel(saved.parallel);
      Object.assign(view, saved.view);
      steps = saved.steps;
      margin = saved.margin;
      selectedStep = saved.selectedStep;
      callout = saved.callout;
      openPath = saved.openPath;
      printing = false;
      otherPath = saved.otherPath;
      changePath = saved.changePath;
      changeAlpha = saved.changeAlpha;
    }
  }
  /** True while printFrame composes: points of interest are left off paper. */
  let printing = false;

  function drawRings(
    rings: [number, number, ...number[]][][],
    fill: MapInk | null,
    width: number,
    alpha = 1,
  ): void {
    steps.push({
      op: "rings",
      rings: rings.map((ring) => linePoints(ring)),
      fill,
      width,
      ...(alpha < 1 ? { alpha } : {}),
    });
  }

  function pushBatchedRings(
    features: readonly RingFeature[],
    fill: MapInk | null,
    width: number,
    alpha = 1,
  ): void {
    if (!features.length) return;
    const xy: number[] = [];
    const starts: number[] = [0];
    const polyStarts: number[] = [0];
    for (const f of features) {
      for (const ring of f.rings) {
        if (ring.length < 2) continue;
        for (const pt of ring) {
          const [px, py] = project(pt[0], pt[1]);
          xy.push(px, py);
        }
        starts.push(xy.length / 2);
      }
      polyStarts.push(starts.length - 1);
    }
    if (starts.length <= 1) return;
    steps.push({
      op: "rings",
      rings: [],
      flat: { xy, starts, polyStarts },
      fillRule: "winding",
      fill,
      width,
      ...(alpha < 1 ? { alpha } : {}),
    });
  }

  function linePoints(points: [number, number, ...number[]][]): number[] {
    const flat: number[] = [];
    for (const p of points) flat.push(...project(p[0], p[1]));
    return flat;
  }

  // A road as the pieces that are on (or near) the screen.
  // The margin covers the pans a build serves (`margin` of the size each way).
  function roadPieces(points: [number, number, ...number[]][], W: number, H: number): number[][] {
    const mx = W * margin + 50;
    const my = H * margin + 50;
    const pieces: number[][] = [];
    let piece: number[] | null = null;
    let prev: [number, number] | null = null;
    for (const point of points) {
      const [x, y] = project(point[0], point[1]);
      // A segment is kept, both its ends, while its box meets the grown
      // screen: one that only passes through is still drawn there (the
      // worker cuts what it is given to the frame, clip-line.ts).
      if (prev) {
        const [px, py] = prev;
        const meets =
          Math.max(px, x) >= -mx &&
          Math.min(px, x) <= W + mx &&
          Math.max(py, y) >= -my &&
          Math.min(py, y) <= H + my;
        if (meets) {
          if (!piece) pieces.push((piece = [px, py]));
          piece.push(x, y);
        } else piece = null;
      }
      prev = [x, y];
    }
    return pieces;
  }

  /** A street batch's lines (µdeg) as the pieces on (or near) the screen,
   *  appended to `out` (street-draw.ts appendBatchFlat), cut as roadPieces
   *  cuts a road; project() written as one affine map of µdeg. */
  function batchFlat(b: LineBatch, W: number, H: number, out: FlatPieces): void {
    const s = view.scale;
    appendBatchFlat(
      b,
      worldX(1) * (s / 1e6),
      W / 2 - view.cx * s,
      -s / 1e6,
      H / 2 - view.cy * s,
      W,
      H,
      W * margin + 50,
      H * margin + 50,
      out,
    );
  }

  /** The Places disc's points of interest for this draw: their marks, and
   *  their names for the label placer once the view is narrow. */
  function composePois(d: AtlasData): {
    step: MapStep | null;
    labels: { x: number; y: number; name: string }[];
  } {
    // A printed map carries none: the loaded ones are the window's view's.
    const src = printing
      ? undefined
      : (d.overlays ?? []).find((o) => o.src.pois !== undefined)?.src;
    const list = src?.pois ?? [];
    if (!list.length) return { step: null, labels: [] };
    const { width: W, height: H } = size;
    const named = unproject(W, 0)[0] - unproject(0, 0)[0] <= POI_LABEL_SPAN;
    const kinds = poiKindsOn(layers);
    const marks: [number, number, number][] = [];
    const labels: { x: number; y: number; name: string }[] = [];
    for (const [lon, lat, k, name] of list) {
      const kind = POI_KINDS[k];
      if (!kind || !kinds.has(kind)) continue;
      const [x, y] = project(lon, lat);
      if (x < -20 || x > W + 20 || y < -20 || y > H + 20) continue;
      marks.push([x, y, k]);
      // Beside the mark, as a city's label sits beside its dot.
      if (named) labels.push({ x: x + 4, y, name });
    }
    return { step: marks.length ? { op: "pois", pois: marks } : null, labels };
  }

  /** The Businesses disc's marks for this draw, and their names once the view is narrow. */
  function composeBusinesses(d: AtlasData): {
    step: MapStep | null;
    labels: { x: number; y: number; name: string }[];
  } {
    // A printed map carries none, as with points of interest.
    const src = printing
      ? undefined
      : (d.overlays ?? []).find((o) => o.src.bizMarks !== undefined)?.src;
    const list = layers.businesses ? (src?.bizMarks ?? []) : [];
    if (!list.length) return { step: null, labels: [] };
    const { width: W, height: H } = size;
    const named = unproject(W, 0)[0] - unproject(0, 0)[0] <= BIZ_LABEL_SPAN;
    const marks: [number, number, number][] = [];
    const labels: { x: number; y: number; name: string }[] = [];
    for (const [lon, lat, cat, name] of list) {
      const [x, y] = project(lon, lat);
      if (x < -10 || x > W + 10 || y < -10 || y > H + 10) continue;
      marks.push([x, y, cat]);
      if (named) labels.push({ x: x + 3, y, name });
    }
    return { step: marks.length ? { op: "biz", marks } : null, labels };
  }

  /** The history disc's half of this draw (history-frame.ts). */
  function composeHistory(d: AtlasData): HistoryFrame {
    const id = d.region === "world" ? "atlas-japan-history" : "atlas-history";
    const src = (d.overlays ?? []).find((o) => o.id === id)?.src;
    const { width: W } = size;
    const z = zoomFor(W, unproject(W, 0)[0] - unproject(0, 0)[0]);
    const t0 = historyDebug ? performance.now() : 0;
    const f = historyFrame({
      view: src?.history ?? null,
      year: historyYear,
      on: selectedHistoryLayers(id, d.region),
      project,
      z,
    });
    if (historyDebug && src)
      console.debug(
        "[atlas-history] filter",
        `year ${String(historyYear)} z ${String(z)}`,
        `lines in ${String(f.counts.linesIn)} drawn ${String(f.counts.linesDrawn)}`,
        `${(performance.now() - t0).toFixed(1)}ms`,
      );
    return f;
  }

  function drawCities(
    dataset: AtlasData,
    former: readonly { x: number; y: number; name: string }[] = [],
  ): void {
    const { width: W, height: H } = size;
    // Labels are placed by the worker (it can measure text): biggest-first,
    // keeping labels that don't overlap. The budget grows with zoom, capped
    // so the O(n²) declutter stays cheap at the much higher zoom levels.
    // "All" adds the built-in towns after the cities, biggest rank first,
    // more of them as the map zooms in (the worker dots every one it is sent).
    const cities: [number, number, boolean, string][] = [];
    const add = (c: { lon: number; lat: number; cap?: boolean | number; name: unknown }) => {
      const [sx, sy] = project(c.lon, c.lat);
      if (sx < -W * margin || sx > W * (1 + margin) || sy < -H * margin || sy > H * (1 + margin))
        return;
      cities.push([sx, sy, !!c.cap, String(c.name)]);
    };
    if (political && layers.cityLabels !== "off") for (const c of political.capitals) add(c);
    const addBase = (c: TiledCityFeature) => {
      if (political && "country" in c && c.cap) return;
      add(c);
    };
    const major = dataset.tiled ? dataset.tiled.cities : dataset.cities;
    if (layers.cityLabels !== "off") for (const c of major) addBase(c);
    if (layers.cityLabels !== "off" && dataset.tiled && dataset.region)
      for (const c of dataset.cities) addBase(c);
    if (layers.cityLabels === "all") {
      const limit = townRankLimit(view.scale);
      for (const t of towns) {
        if ((t.rank ?? 8) > limit) break;
        add(t);
      }
    }
    // Former places after them: the placer labels in order, so towns win
    // collisions. Labels only: their dots are the history frame's.
    const labels: [number, number, string][] = [];
    for (const p of former) {
      const { x, y } = p;
      if (x < -W * margin || x > W * (1 + margin) || y < -H * margin || y > H * (1 + margin))
        continue;
      labels.push([x, y, p.name]);
    }
    steps.push({
      op: "cities",
      cities,
      ...(labels.length ? { labels } : {}),
      budget: Math.min(90, Math.round(8 + view.scale / 18)),
      plate: "plate",
      plateBorder: "plateBorder",
    });
  }

  // ---- the plan (routed in the worker by the chrome; painted here) --------
  function setRoutePreview(coords: [number, number][] | null): void {
    const next = coords && coords.length > 1 ? coords : null;
    if (next === routePreview) return;
    routePreview = next;
    draw("route");
  }
  function setPlan(plan: PlanResult | null): void {
    const steps = plan?.itinerary.steps ?? [];
    planSteps = steps;
    planBoxes = stepBoxes(steps);
    selectedStep = null;
    routePreview = null;
    if (!steps.length) {
      routePath = null;
      markers = [];
    } else {
      routePath = { coords: routeLine(steps) };
      markers = stopMarkers(must(plan, "plan").itinerary);
    }
    draw("route");
  }
  function setOtherPlan(plan: PlanResult | null): void {
    const steps = plan?.itinerary.steps ?? [];
    otherPath = steps.length ? routeLine(steps) : null;
    draw("route");
  }
  function setChangeHighlight(path: [number, number][] | null): void {
    changePath = path && path.length > 1 ? path : null;
    draw("route");
  }
  /** Steps the Changes' fade: out to zero, swap in the waiting ones, in to one. */
  function fadeChanges(): void {
    if (changeTimer) return;
    changeTimer = setInterval(() => {
      const target = changeNext === null && changeStrokes.length ? 1 : 0;
      changeAlpha = Math.max(0, Math.min(1, changeAlpha + (target ? 1 : -1) / CHANGE_FADE_STEPS));
      if (changeAlpha === 0 && changeNext !== null) {
        changeStrokes = changeNext;
        changeNext = null;
      }
      draw("route");
      const settled =
        changeNext === null && (changeStrokes.length ? changeAlpha === 1 : changeAlpha === 0);
      if (settled && changeTimer) {
        clearInterval(changeTimer);
        changeTimer = null;
      }
    }, CHANGE_FADE_TICK_MS);
  }
  function setChanges(rows: readonly ChangeStroke[] | null): void {
    const next = rows ?? [];
    if (changeAlpha === 0) {
      changeStrokes = next;
      changeNext = null;
    } else changeNext = next;
    fadeChanges();
  }
  function setSelectedStep(step: number | null): void {
    if (step === selectedStep) return;
    selectedStep = step;
    draw("route");
  }
  function fitRoute(): void {
    const coords = routePath?.coords;
    if (!coords?.length) return;
    let [minLon, minLat] = atIndex(coords, 0);
    let [maxLon, maxLat] = atIndex(coords, 0);
    for (const [lon, lat] of coords) {
      if (lon < minLon) minLon = lon;
      if (lat < minLat) minLat = lat;
      if (lon > maxLon) maxLon = lon;
      if (lat > maxLat) maxLat = lat;
    }
    fitBox(minLon, minLat, maxLon, maxLat);
    draw("zoom");
  }

  function zoomAt(sx: number, sy: number, factor: number): void {
    // The point under the cursor stays put. Cap generous enough for
    // street-level detail on the tiled/detailed discs — the tiled source
    // clamps its tile zoom to maxZoom and just draws the finest tiles larger
    // past that, so overzooming stays cheap.
    Object.assign(view, zoomAround(view, size, sx, sy, factor, 2, 60000));
    if (
      data &&
      !isDisposed() &&
      canPreviewZoom(built, view, size.width, size.height, contentSignature(data))
    ) {
      scheduleZoomPreview();
      return;
    }
    nextZoomMargin = factor < 1 ? MARGIN : 0;
    draw("zoom");
  }

  function resize(): void {
    if (!data) return;
    if (fitPending) {
      fitPending = false;
      fitView(data);
    }
    draw("resize");
  }

  // ---- measuring ------------------------------------------------------------
  const flat = (pts: readonly LonLat[]): number[] => pts.flatMap(([lon, lat]) => project(lon, lat));
  function measureSteps(): MapStep[] {
    const out: MapStep[] = [];
    const tags: [number, number, string][] = [];
    const dots: [number, number][] = [];
    const paths: (readonly LonLat[])[] = measures.flatMap((m) =>
      m.kind === "path" ? [m.points] : [],
    );
    if (openPath) paths.push(openPath);
    for (const path of paths) {
      if (path.length > 1) {
        const line = [flat(path)];
        out.push({ op: "line", lines: line, ink: "casing", width: 4 });
        out.push({ op: "line", lines: line, ink: "measure", width: 2.4 });
      }
      for (const [lon, lat] of path) dots.push(project(lon, lat));
      const text = readoutText(path);
      if (text) {
        const [x, y] = project(
          must(path.at(-1), "path.at(-1)")[0],
          must(path.at(-1), "path.at(-1)")[1],
        );
        tags.push([x + 10, y - 14, text]);
      }
    }
    for (const m of measures) {
      if (m.kind !== "radius") continue;
      const { centre, miles } = m;
      const ring = circlePoints(centre, miles);
      const pts = flat(ring);
      pts.push(atIndex(pts, 0), atIndex(pts, 1));
      out.push({ op: "line", lines: [pts], ink: "casing", width: 4 });
      out.push({ op: "line", lines: [pts], ink: "measure", width: 2.4 });
      // The label sits at the circle's top (its first point is due north).
      const label = miles < 100 ? `${String(+miles.toFixed(1))} mi` : formatMiles(miles);
      tags.push([atIndex(pts, 0) - label.length * 3, atIndex(pts, 1) - 12, label]);
    }
    if (dots.length) out.push({ op: "dots", dots, ink: "measure", radius: 3.5 });
    if (tags.length) out.push({ op: "tags", tags });
    return out;
  }
  // The tool's preview, over the frame: the dashed line from a measured
  // path's or a drawn line's last point to the pointer, the line drawn so
  // far, and a highlighter stroke while it is pressed.
  function toolPreview(): void {
    const overlay: MapStep[] = [];
    const at = measureHover;
    const dashTo = (last: LonLat | undefined, ink: MapInk): void => {
      if (last && at)
        overlay.push({
          op: "line",
          lines: [[...project(last[0], last[1]), at[0], at[1]]],
          ink,
          width: 2,
          dash: [6, 4],
        });
    };
    if (measuring) dashTo(openPath?.at(-1), "measure");
    if (tool?.kind === "line") {
      if (tool.points.length > 1)
        overlay.push({ op: "annotations", lines: [flat(tool.points)], highlights: [], texts: [] });
      dashTo(tool.points.at(-1), "note");
    } else if (tool?.kind === "highlight" && tool.points && tool.points.length > 1) {
      overlay.push({ op: "annotations", lines: [], highlights: [flat(tool.points)], texts: [] });
    }
    painter.post({ overlay } satisfies MapOverlay);
    canvasEl.refresh();
  }
  const measureAny = () => measures.length > 0 || (openPath?.length ?? 0) > 0;
  const nextN = (items: readonly { n: number }[]): number =>
    items.reduce((max, item) => Math.max(max, item.n), 0) + 1;
  function measuresEdited(label: string): void {
    const copy = measures.map(copyMeasure);
    for (const fn of measureListeners) fn(copy, label);
  }
  // Escape: the callout first, then ending the annotation being drawn, then
  // ending measuring, then clearing measurements. A read-only trip's
  // measurements are not the user's to clear, and finished annotations are
  // never cleared by it, so otherwise the key is left to whatever else
  // hears it.
  function syncMeasureKeys(): void {
    const windowActive = !window || window.isActive();
    if (windowActive && (measuring || tool || (editable && measureAny()))) {
      measureKeys ??= pushHandler(
        "atlas-measure",
        (e) => {
          if (e.key !== "Escape" || (window && !window.isActive())) return false;
          if (closeCallout()) return true;
          if (tool) return annotateFinish();
          if (measuring) return measureFinish();
          if (!editable) return false;
          measureClear();
          return true;
        },
        { keys: ["Escape"] },
      );
    } else {
      measureKeys?.();
      measureKeys = null;
    }
  }
  function measureStart(lon: number, lat: number): void {
    // A read-only trip's measurements are not the user's to add (setEditable).
    if (!editable) return;
    // An open path ends first (a lone point is dropped), so there is never a
    // stray point or an empty path left behind; so does a line being drawn
    // (both take a point per click).
    if (measuring) measureFinish();
    if (tool) annotateFinish();
    openPath = [[lon, lat]];
    measuring = true;
    syncMeasureKeys();
    draw("other");
  }
  function measureAdd(lon: number, lat: number): void {
    openPath?.push([lon, lat]);
    draw("other");
    toolPreview();
  }
  function measureFinish(): boolean {
    if (!measuring) return false;
    measuring = false;
    const path = openPath;
    openPath = null;
    // A path of one point is nothing to keep.
    if (path && path.length > 1) {
      const points = path.map(([lon, lat]): [number, number] => [lon, lat]);
      measures = [...measures, { id: newId(), kind: "path", points, n: nextN(measures) }];
      measuresEdited(measurePathLabel(points));
    }
    syncMeasureKeys();
    toolPreview();
    draw("other");
    return true;
  }
  function measureClear(): void {
    if (!editable) return;
    const had = measures.length > 0;
    measures = [];
    openPath = null;
    measuring = false;
    syncMeasureKeys();
    toolPreview();
    draw("other");
    if (had) measuresEdited("Clear Measurements");
  }
  function measureRadius(lon: number, lat: number, miles: number): void {
    if (!editable) return;
    measures = [
      ...measures,
      { id: newId(), kind: "radius", centre: [lon, lat], miles, n: nextN(measures) },
    ];
    syncMeasureKeys();
    draw("other");
    measuresEdited(radiusLabel(miles));
  }
  function setMeasures(next: readonly Measure[]): void {
    measures = next.map(copyMeasure);
    syncMeasureKeys();
    draw("other");
  }

  // ---- annotations ----------------------------------------------------------
  function annotationStep(): MapStep | null {
    if (!annotations.length) return null;
    const lines: number[][] = [];
    const highlights: number[][] = [];
    const texts: { x: number; y: number; text: string }[] = [];
    for (const a of annotations) {
      if (a.kind === "text") {
        const [x, y] = project(a.at[0], a.at[1]);
        texts.push({ x, y, text: a.text });
      } else (a.kind === "line" ? lines : highlights).push(flat(a.points));
    }
    return { op: "annotations", lines, highlights, texts };
  }
  function annotationsChanged(label: string | null): void {
    annotationsVersion++;
    draw("other");
    if (label === null) return;
    const copy = annotations.map(copyAnnotation);
    for (const fn of annotationListeners) fn(copy, label);
  }
  function addAnnotation(a: Annotation): void {
    if (annotations.length >= MAX_ANNOTATIONS) {
      // The drawing is not kept: say so rather than drop it unseen.
      void alertDialog(
        `This trip already has the most annotations it can hold (${String(MAX_ANNOTATIONS)}).`,
        { title: "Annotate", parent: window },
      );
      return;
    }
    annotations = [...annotations, a];
    annotationsChanged(annotationLabel(a));
  }
  function annotateStart(kind: "line" | "highlight", lon: number, lat: number): void {
    if (!editable) return;
    // Both a measured path and a line take a point per click: one at a time.
    if (measuring) measureFinish();
    if (tool) annotateFinish();
    tool = kind === "line" ? { kind, points: [[lon, lat]] } : { kind, points: null };
    // No dash to wherever the pointer was in an earlier session.
    measureHover = null;
    if (kind === "highlight") canvasEl.cursor("crosshair");
    syncMeasureKeys();
    toolPreview();
  }
  // Puts the tool away. `keep`: a line of two points or more is the trip's.
  function endTool(keep: boolean): boolean {
    const t = tool;
    if (!t) return false;
    tool = null;
    canvasEl.cursor("grab");
    if (keep && t.kind === "line" && t.points.length > 1)
      addAnnotation({
        id: newId(),
        kind: "line",
        points: t.points.map(([lon, lat]): [number, number] => [lon, lat]),
        n: nextN(annotations),
      });
    syncMeasureKeys();
    toolPreview();
    return true;
  }
  const annotateFinish = (): boolean => endTool(true);
  /** Drops the tool and anything drawn with it, reporting nothing. */
  const annotateCancel = (): boolean => endTool(false);
  function annotateAdd(lon: number, lat: number): void {
    if (tool?.kind !== "line" || tool.points.length >= MAX_POINTS) return;
    tool.points.push([lon, lat]);
    toolPreview();
  }
  // A highlighter stroke released: simplified at 2 px, then the trip's. A
  // press that never moved 2 px (one point) is no stroke: nothing is reported.
  function highlightFinish(): void {
    if (tool?.kind !== "highlight") return;
    const points = tool.points ? simplifyStroke(tool.points, 2, view.scale, factor) : [];
    tool = null;
    canvasEl.cursor("grab");
    syncMeasureKeys();
    toolPreview();
    if (points.length > 1)
      addAnnotation({ id: newId(), kind: "highlight", points, n: nextN(annotations) });
  }
  function annotateText(lon: number, lat: number, text: string): void {
    if (!editable) return;
    const t = text.trim().slice(0, MAX_STRING);
    if (!t) return;
    addAnnotation({ id: newId(), kind: "text", at: [lon, lat], text: t, n: nextN(annotations) });
  }
  function setAnnotations(list: readonly Annotation[]): void {
    annotations = list.map(copyAnnotation);
    annotationsChanged(null);
  }
  function removeAnnotation(id: string): void {
    if (!editable || !annotations.some((a) => a.id === id)) return;
    annotations = annotations.filter((a) => a.id !== id);
    annotationsChanged("Delete Annotation");
  }
  function clearAnnotations(): void {
    if (!editable || !annotations.length) return;
    annotations = [];
    annotationsChanged("Clear Annotations");
  }
  function annotationAt(lon: number, lat: number): string | null {
    const boxes = new Map<string, TextBox>();
    for (const [text, w] of textWidths) boxes.set(text, { w, h: 14 });
    return hitAnnotation(annotations, lon, lat, view.scale, boxes, factor);
  }

  // ---- the callout ----------------------------------------------------------
  function calloutFor(target: Hit | { lon: number; lat: number }): {
    title: string;
    detail: string;
  } {
    const { lon, lat } = target;
    const place = nearestPlace(lon, lat);
    const coords = formatCoords(lon, lat);
    if (!("id" in target) || target.id.startsWith("coord:")) {
      return {
        title: describePlace(place) || "Map point",
        detail: [roadKind(place.road), coords].filter(Boolean).join(" · "),
      };
    }
    if (target.id.startsWith("city:")) {
      // A city's detail is "CO · 587k".
      const [abbr, pop] = target.detail.split(" · ");
      return {
        title: abbr ? `${target.label}, ${abbr}` : target.label,
        detail: [pop ? `pop. ${pop}` : "", place.road ?? "", coords].filter(Boolean).join(" · "),
      };
    }
    return {
      title: target.label,
      detail: [target.detail, coords].filter(Boolean).join(" · "),
    };
  }
  function syncCalloutKeys(): void {
    const windowActive = !window || window.isActive();
    if (callout && windowActive) {
      calloutKeys ??= pushHandler(
        "atlas-callout",
        (e) => {
          if (e.key !== "Escape" || (window && !window.isActive())) return false;
          return closeCallout();
        },
        { keys: ["Escape"] },
      );
    } else {
      calloutKeys?.();
      calloutKeys = null;
    }
  }
  function showCallout(target: Hit | { lon: number; lat: number }): void {
    callout = { lon: target.lon, lat: target.lat, ...calloutFor(target), target };
    calloutAt = project(target.lon, target.lat);
    // Escape closes it first, before anything else in the window hears the
    // key, while this window is in front.
    syncCalloutKeys();
    draw("other");
  }
  function closeCallout(): boolean {
    calloutKeys?.();
    calloutKeys = null;
    if (!callout) return false;
    callout = null;
    draw("other");
    return true;
  }
  function nearestPlace(lon: number, lat: number, townMiles?: number): NearestPlace {
    return nearest ? nearest(lon, lat, townMiles) : {};
  }

  function pinsChanged(label: string | null): void {
    state.pins.set(pins.slice());
    draw("other");
    if (label === null) return;
    const copy = pins.map((p) => ({ ...p }));
    for (const fn of pinListeners) fn(copy, label);
  }
  function addPin(lon: number, lat: number, label: string): void {
    // Pins are the trip's: a read-only trip refuses them (setEditable).
    if (!editable) return;
    pins = [...pins, { id: newId(), lon, lat, label, n: nextN(pins) }];
    pinsChanged("Drop Pushpin");
  }
  function setPins(next: readonly TripPin[]): void {
    pins = next.map((p) => ({ ...p }));
    pinsChanged(null);
  }
  function renamePin(id: string, label: string): void {
    const pin = pins.find((p) => p.id === id);
    if (!editable || !pin || pin.label === label) return;
    pins = pins.map((p) => (p.id === id ? { ...p, label } : p));
    pinsChanged("Rename Pushpin");
  }
  function removePin(id: string): void {
    if (!editable || !pins.some((p) => p.id === id)) return;
    pins = pins.filter((p) => p.id !== id);
    closeCallout();
    pinsChanged("Remove Pushpin");
  }
  function clearPins(): void {
    if (!editable || !pins.length) return;
    pins = [];
    closeCallout();
    pinsChanged("Clear Pushpins");
  }

  function wirePointer(): void {
    // What a press is doing: panning the map, carrying a stop flag, or
    // pulling the route line (a press on it that has not moved yet is
    // "route-press"; it pans nothing either way).
    type Gesture =
      | { kind: "none" }
      | { kind: "pan"; moved: boolean }
      | { kind: "flag"; marker: number }
      /** A highlighter stroke being drawn (the armed tool's points grow). */
      | { kind: "highlight"; x: number; y: number }
      | { kind: "route-press" | "route"; step: number; startX: number; startY: number }
      /** Two fingers on a touch screen: zoom around their midpoint and pan
       *  with it. */
      | { kind: "pinch" };
    let gesture: Gesture = { kind: "none" };
    // localStorage["yore.atlas.gestureDebug"]="1" logs each wheel sample and
    // touch pinch step (`[atlas-gesture]`).
    const gestureDebug = storage.getBool("yore.atlas.gestureDebug");
    // The fingers down on a touch screen, by pointer id (client pixels).
    const touches = new Map<number, [number, number]>();
    const fingerPair = (): FingerPair | null => {
      const [a, b] = [...touches.values()];
      return a && b ? [a, b] : null;
    };
    // A trip turning read-only mid-drag drops the drag: nothing is reported.
    cancelEditDrag = () => {
      if (gesture.kind === "highlight") {
        gesture = { kind: "none" };
        return;
      }
      if (gesture.kind !== "flag" && gesture.kind !== "route" && gesture.kind !== "route-press")
        return;
      gesture = { kind: "none" };
      canvasEl.cursor("grab");
      preview([]);
      toolPreview();
    };
    let lastX = 0;
    let lastY = 0;
    // Hovering the route: the latest pointer position, hit-tested once a frame.
    let hoverAt: [number, number] | null = null;
    const hitTest = () => {
      const at = hoverAt;
      hoverAt = null;
      if (!at || gesture.kind !== "none" || !planBoxes.length || !routePath || !layers.route)
        return;
      const hit = hitStep(planBoxes, project, at[0], at[1], 6);
      if (hit !== null && hit !== selectedStep) hoverStep?.(hit);
    };
    let canvasOrigin: { readonly left: number; readonly top: number } | null = null;
    let lastWheelMeasureAt = 0;
    const clearCanvasOrigin = (): void => {
      canvasOrigin = null;
    };
    const readCanvasOrigin = (): { readonly left: number; readonly top: number } => {
      if (!canvasOrigin) {
        const r = canvasEl.measure();
        canvasOrigin = { left: r.left, top: r.top };
      }
      return canvasOrigin;
    };
    const local = (clientX: number, clientY: number): [number, number] => {
      const origin = readCanvasOrigin();
      return [clientX - origin.left, clientY - origin.top];
    };
    canvasEl.onResize(({ id }) => {
      if (id === canvasEl.id) clearCanvasOrigin();
    });
    if (window) {
      window.onActiveChange(() => {
        clearCanvasOrigin();
        syncMeasureKeys();
        syncCalloutKeys();
      });
    }
    const preview = (overlay: MapStep[]): void => {
      painter.post({ overlay } satisfies MapOverlay);
      canvasEl.refresh();
    };
    const dashed = (pts: [number, number][]): MapStep => ({
      op: "line",
      lines: [pts.flat()],
      ink: "route",
      width: 2,
      dash: [6, 4],
    });
    // The stops on either side of a flag or of a step's stretch.
    const around = (before: number, after: number): [number, number][] => {
      const out: [number, number][] = [];
      const prev = markers[before];
      const next = markers[after];
      if (prev) out.push(project(prev.lon, prev.lat));
      return next ? [...out, project(next.lon, next.lat)] : out;
    };

    // A touch screen's second finger turns the press into a pinch: whatever
    // the first finger was doing (a pan, a flag or route drag, a highlighter
    // stroke) is dropped uncommitted. Lifting one of two fingers goes back to
    // a one-finger pan. True when the sample was the pinch's.
    const touchPointer = (p: PointerSample): boolean => {
      if (p.phase === "down") {
        if (touches.size >= 2) return true; // a third finger does nothing
        touches.set(p.pointerId, [p.clientX, p.clientY]);
        if (touches.size < 2) return false;
        canvasEl.capturePointer(p.pointerId);
        const g = gesture;
        gesture = { kind: "pinch" };
        canvasEl.cursor("grab");
        if (g.kind === "highlight") annotateCancel();
        if (g.kind === "flag" || g.kind === "route") {
          preview([]);
          toolPreview();
        }
        return true;
      }
      const at = touches.get(p.pointerId);
      if (!at) return false;
      if (p.phase === "move") {
        if (gesture.kind !== "pinch") {
          touches.set(p.pointerId, [p.clientX, p.clientY]);
          return false;
        }
        const prev = fingerPair();
        touches.set(p.pointerId, [p.clientX, p.clientY]);
        const next = fingerPair();
        if (!prev || !next) return true;
        const step = pinchStep(prev, next);
        const [x, y] = local(step.cx, step.cy);
        const before = gestureDebug ? unproject(x, y) : null;
        if (step.factor !== 1) zoomAt(x, y, step.factor);
        if (step.dx || step.dy) panBy(step.dx, step.dy);
        // The map point that was under the fingers' midpoint is under the
        // new midpoint.
        if (before)
          console.debug(
            "[atlas-gesture]",
            JSON.stringify({
              touch: "pinch",
              step,
              scale: view.scale,
              before,
              after: unproject(x + step.dx, y + step.dy),
            }),
          );
        return true;
      }
      if (p.phase !== "up" && p.phase !== "cancel") return false;
      touches.delete(p.pointerId);
      if (gesture.kind !== "pinch") return false;
      const rest = [...touches.values()][0];
      if (rest) {
        // The finger still down pans from where it is; no click follows.
        gesture = { kind: "pan", moved: true };
        lastX = rest[0];
        lastY = rest[1];
      } else gesture = { kind: "none" };
      return true;
    };

    canvasEl.onPointer((p) => {
      if (p.phase === "down" || p.phase === "enter" || p.phase === "leave") clearCanvasOrigin();
      if (p.pointerType === "touch" && touchPointer(p)) return;
      if (p.phase === "down") {
        // Only the primary button presses the map; a right-click is the menu.
        if (p.button !== 0) return;
        // A press that never ended (no up, no cancel) must not leave its
        // preview behind.
        if (gesture.kind === "flag" || gesture.kind === "route") preview([]);
        canvasEl.capturePointer(p.pointerId);
        lastX = p.clientX;
        lastY = p.clientY;
        const [x, y] = local(p.clientX, p.clientY);
        // An armed highlighter draws from here, whatever is under the press.
        if (editable && tool?.kind === "highlight") {
          // A press elsewhere closes the callout, as with every other tool.
          closeCallout();
          tool.points = [unproject(x, y)];
          gesture = { kind: "highlight", x, y };
          return;
        }
        // A read-only trip's flags and route pan the map like the rest of it.
        const flag = editable && data && layers.route ? hitMarker(markers, project, x, y) : null;
        const step =
          editable && flag === null && data && layers.route && routePath && planBoxes.length
            ? hitStep(planBoxes, project, x, y, 6)
            : null;
        if (flag !== null) {
          gesture = { kind: "flag", marker: flag };
          canvasEl.cursor("grabbing");
        } else if (step !== null) {
          gesture = { kind: "route-press", step, startX: x, startY: y };
        } else {
          gesture = { kind: "pan", moved: false };
          canvasEl.cursor("grabbing");
        }
      } else if (p.phase === "move") {
        if (data) {
          const [x, y] = local(p.clientX, p.clientY);
          const [lon, lat] = unproject(x, y);
          state.pointer.set({ lon, lat });
          if (gesture.kind === "highlight") {
            // A point every 2 px or more of movement, up to the cap.
            if (
              tool?.kind === "highlight" &&
              tool.points &&
              tool.points.length < MAX_POINTS &&
              Math.hypot(x - gesture.x, y - gesture.y) >= 2
            ) {
              tool.points.push([lon, lat]);
              gesture = { kind: "highlight", x, y };
              toolPreview();
            }
            return;
          }
          if (
            (measuring || tool?.kind === "line") &&
            gesture.kind !== "flag" &&
            gesture.kind !== "route"
          ) {
            measureHover = [x, y];
            toolPreview();
          }
          if (gesture.kind === "none" && planBoxes.length && routePath) {
            if (!hoverAt) nextFrame(canvasEl, hitTest);
            hoverAt = [x, y];
          }
          if (gesture.kind === "flag") {
            const i = gesture.marker;
            const m = atIndex(markers, i);
            const before = i - 1;
            const after = i + 1;
            preview([
              dashed([...around(before, -1), [x, y], ...around(-1, after)]),
              { op: "flags", flags: [[x, y, m.letter, m.tone]] },
            ]);
            return;
          }
          if (gesture.kind === "route-press" || gesture.kind === "route") {
            if (
              gesture.kind === "route-press" &&
              Math.hypot(x - gesture.startX, y - gesture.startY) <= 3
            )
              return;
            gesture = { ...gesture, kind: "route" };
            const step = gesture.step;
            const after = markers.findIndex((m) => m.step > step);
            const before = after < 0 ? markers.length - 1 : after - 1;
            preview([dashed([...around(before, -1), [x, y], ...around(-1, after)])]);
            return;
          }
        }
        if (gesture.kind !== "pan") return;
        // dx/dy are deltas between two clientX/clientY samples, so the
        // viewport-offset cancels — lastX/lastY stay in raw client space to
        // match, no conversion needed here.
        const dx = p.clientX - lastX;
        const dy = p.clientY - lastY;
        if (Math.abs(dx) > 2 || Math.abs(dy) > 2) gesture.moved = true;
        if (gesture.moved) {
          lastX = p.clientX;
          lastY = p.clientY;
          panBy(dx, dy);
        }
      } else if (p.phase === "cancel") {
        // The press was taken away (capture lost, the window left): drop the
        // gesture and its preview, commit nothing; hover-select resumes.
        const g = gesture;
        gesture = { kind: "none" };
        canvasEl.cursor("grab");
        if (g.kind === "highlight") annotateCancel();
        if (g.kind === "flag" || g.kind === "route") {
          preview([]);
          toolPreview();
        }
      } else if (p.phase === "up") {
        const g = gesture;
        gesture = { kind: "none" };
        canvasEl.cursor("grab");
        const [x, y] = local(p.clientX, p.clientY);
        const [lon, lat] = unproject(x, y);
        if (g.kind === "flag" || g.kind === "route") {
          preview([]);
          toolPreview();
        }
        if (g.kind === "highlight") {
          // The release point counts only if it moved 2 px from the last.
          if (tool?.kind === "highlight" && tool.points && Math.hypot(x - g.x, y - g.y) >= 2)
            tool.points.push([lon, lat]);
          highlightFinish();
        } else if (g.kind === "flag") {
          const marker = markers[g.marker];
          if (marker) flagDrag?.({ marker, lon, lat });
        } else if (g.kind === "route") {
          routeDrag?.({ step: g.step, markers, lon, lat });
        } else if ((g.kind === "pan" && !g.moved) || g.kind === "route-press") {
          // A click elsewhere closes the callout; while measuring it also
          // adds a point.
          closeCallout();
          if (measuring) measureAdd(lon, lat);
          else if (tool?.kind === "line") annotateAdd(lon, lat);
        }
      }
    });

    canvasEl.onRightClick((s) => {
      // Not while a flag, the route or the map is being dragged.
      if (!data || gesture.kind !== "none") return;
      const [x, y] = local(s.x, s.y);
      const [lon, lat] = unproject(x, y);
      contextMenu?.({ x: s.x, y: s.y, lon, lat });
    });

    // Arrows pan an eighth of the view; + and - zoom (the keys the window's
    // zoom commands have: a focused map answers them itself).
    canvasEl.onKeyStroke((k) => {
      if (k.kind !== "down" || k.ctrl || k.meta || k.alt || k.inText) return;
      const { width: W, height: H } = size;
      switch (k.key) {
        case "ArrowLeft":
          panBy(W / 8, 0);
          break;
        case "ArrowRight":
          panBy(-W / 8, 0);
          break;
        case "ArrowUp":
          panBy(0, H / 8);
          break;
        case "ArrowDown":
          panBy(0, -H / 8);
          break;
        case "+":
        case "=":
          zoomAt(W / 2, H / 2, 1.4);
          break;
        case "-":
          zoomAt(W / 2, H / 2, 1 / 1.4);
          break;
        default:
          return;
      }
      return { type: "consume" };
    });

    // Apple Maps on a Mac: two fingers on the trackpad pan (momentum too),
    // a pinch zooms around the cursor, a mouse wheel zooms around the
    // cursor. map-gestures.ts tells them apart. Consuming every sample keeps
    // the browser from zooming the page on a pinch over the map.
    const wheel = new WheelClassifier();
    canvasEl.onWheel((s) => {
      const stamp = now();
      if (stamp - lastWheelMeasureAt > 250) clearCanvasOrigin();
      lastWheelMeasureAt = stamp;
      const origin = readCanvasOrigin();
      const action = wheel.classify(
        {
          deltaX: s.deltaX,
          deltaY: s.deltaY,
          unit: s.unit,
          ctrl: s.modifiers.ctrl,
          shift: s.modifiers.shift,
          pinch: s.pinch === true,
        },
        stamp,
      );
      const [x, y] = [s.clientX - origin.left, s.clientY - origin.top];
      const before = gestureDebug ? unproject(x, y) : null;
      if (action.kind === "pan") panBy(action.dx, action.dy);
      else if (action.factor !== 1) zoomAt(x, y, action.factor);
      // Each sample, its class, and the map point under the cursor before and
      // after (a zoom keeps it; a pan moves it by the deltas).
      if (before)
        console.debug(
          "[atlas-gesture]",
          JSON.stringify({
            unit: s.unit,
            dx: s.deltaX,
            dy: s.deltaY,
            ctrl: s.modifiers.ctrl,
            pinch: s.pinch === true,
            device: wheel.device,
            action,
            scale: view.scale,
            before,
            after: unproject(x, y),
          }),
        );
      return { type: "consume" };
    });
  }

  function panBy(dx: number, dy: number): void {
    view.cx -= dx / view.scale;
    view.cy -= dy / view.scale;
    if (callout) {
      const [x, y] = project(callout.lon, callout.lat);
      const half = Math.min(size.width, size.height) / 2;
      if (Math.hypot(x - calloutAt[0], y - calloutAt[1]) > half) {
        closeCallout();
        return;
      }
    }
    if (
      zoomSettle !== null &&
      data &&
      !isDisposed() &&
      canPreviewZoom(built, view, size.width, size.height, contentSignature(data))
    ) {
      scheduleZoomPreview();
      return;
    }
    draw("pan");
  }

  // ---- editions (the optional disc "shelf") ---------------------------------
  // The Layers panel lists `ROAD_SOURCES` (mutually exclusive network
  // sources — the shared land/water base always stays underneath) and
  // `OVERLAY_SOURCES`, and switches them through `showChoice` /
  // `toggleOverlay`.

  // Toggle a streamed overlay on/off by catalog id.
  async function toggleOverlay(id: string): Promise<void> {
    if (isDisposed()) return;
    const meta = (OVERLAY_SOURCES as SourceRow[]).find((s) => s.id === id);
    if (!meta) throw new Error(`Unknown Atlas overlay: ${id}`);
    if (overlayEnabled(id)) {
      disableOverlay(id);
      if (data && data.overlays) {
        data.overlays = data.overlays.filter((o) => o.id !== id);
        overlaySources.show(data.overlays.map((o) => o.src));
        syncHistoryPlaces();
      }
      state.message.set(`${meta.label} off.`);
      draw("overlay");
      return;
    }
    try {
      state.message.set(`Loading ${meta.label.toLowerCase()}…`);
      const rec = (await installOverlay(id)) as OverlayRec; // Setup wizard if not yet installed
      if (isDisposed() || !data) {
        overlaySources.discard([rec.src]);
        return;
      }
      // Splice at the catalog position so coarse→fine provider order holds.
      data.overlays = replaceOverlay(data.overlays ?? [], rec, (x) =>
        (OVERLAY_SOURCES as SourceRow[]).findIndex((s) => s.id === x),
      );
      overlaySources.show(data.overlays.map((o) => o.src));
      rec.src.onLoad = () => {
        scheduleDraw("overlay");
      };
      syncHistoryLayers();
      syncHistoryPlaces();
      draw("overlay");
      state.message.set(`${meta.label} on.`);
    } catch (err) {
      if (isDisposed()) return;
      if (err instanceof CancelError) {
        state.message.set("");
        return;
      }
      console.warn(`atlas: ${id} overlay load failed`, err);
      state.message.set(`Could not load ${meta.label.toLowerCase()}.`);
    }
  }

  /** Bumped by every show: only the latest one puts its map up. */
  let showTicket = 0;
  const timelineDebug = storage.getBool("yore.atlas.timelineDebug");
  const tdbg = (...a: unknown[]): void => {
    if (timelineDebug) console.debug("[atlas-timeline]", ...a);
  };

  /** Ends a loaded dataset's source that is never shown (its load was superseded). */
  function discard(ds: AtlasData): void {
    sources.discard(ds.tiled);
    overlaySources.discard((ds.overlays ?? []).map((o) => o.src));
  }

  /** Puts a dataset on the map where the view already is (no fit). */
  function adoptShown(ds: AtlasData): void {
    const changeRegion =
      data?.region !== ds.region ||
      (!!ds.region && data?.edition === NO_ROADS && ds.edition !== NO_ROADS);
    adoptData(ds);
    if (changeRegion) {
      closeCallout();
      fitView(ds);
    }
    routePath = null;
    routePreview = null;
    draw("other");
    state.edition.set(ds.edition || "base");
  }

  const LOADING = "Loading roads…";
  /** The latest show clears a "Loading roads…" a superseded one left (a
   *  superseded show never touches the message: the latest one owns it). */
  function clearLoading(): void {
    if (untrack(() => state.message.get()) === LOADING) state.message.set("");
  }

  async function showChoice(
    c: MapChoice,
    opts: { install: boolean; reload?: boolean },
  ): Promise<MapChoice | null> {
    const mine = ++showTicket;
    await booted;
    // No map at all (the boot load failed): nothing is shown.
    if (quitting || !data) return null;
    const onMap = data.edition || "base";
    const superseded = (): boolean => mine !== showTicket || hasQuit();
    try {
      const current = await currentEditions();
      if (superseded()) return null;
      const step = choiceStep(c, (id) => current.has(id), published, opts.install);
      if (step.kind === "install") {
        // The edition in effect is not here (or is stale): the user asked
        // for it, so Setup installs or updates it.
        tdbg("install", step.edition);
        state.message.set(LOADING);
      } else {
        tdbg("show", JSON.stringify(c), "shown", step.edition);
        if (!opts.reload && step.edition === onMap && data.region === c.region) {
          clearLoading();
          return c;
        }
        if (step.edition !== NO_ROADS) state.message.set(LOADING);
      }
      const loaded = await loadChoice(c, step, onMap, {
        install: async (id) => (await loadEdition(id, reuseOverlay)) as AtlasData,
        load: async (id) => (await loadInstalledEdition(id, reuseOverlay, c.region)) as AtlasData,
      });
      if (isDisposed() || superseded()) {
        if (loaded.kind === "shown") discard(loaded.data);
        if (loaded.kind === "failed" && loaded.fallback) discard(loaded.fallback);
        return null;
      }
      if (loaded.kind === "cancelled") {
        state.message.set("");
        return null;
      }
      if (loaded.kind === "failed") {
        console.warn("atlas: edition load failed", loaded.error);
        if (loaded.fallback) adoptShown(loaded.fallback);
        state.message.set(
          loaded.error instanceof RetiredDiscError
            ? "That edition's disc is out of date. Update it in Layers."
            : "Could not load that edition.",
        );
        return null;
      }
      const ds = loaded.data;
      adoptShown(ds);
      const id = ds.edition || "base";
      const label = (ROAD_SOURCES as SourceRow[]).find((s) => s.id === id)?.label;
      state.message.set(label ? `${label} loaded.` : "");
      return loaded.choice ?? c;
    } catch (err) {
      if (isDisposed() || superseded()) return null;
      console.warn("atlas: edition load failed", err);
      state.message.set("Could not load that edition.");
      return null;
    }
  }

  async function showEdition(id: string, region?: AtlasRegion): Promise<boolean> {
    const mine = ++showTicket;
    await booted;
    // No map at all (the boot load failed): nothing is shown.
    if (quitting || !data) return false;
    const latest = (): boolean => mine === showTicket && !hasQuit();
    if (id === (data.edition || "base") && (id !== NO_ROADS || data.region === region)) {
      clearLoading();
      return true;
    }
    try {
      const ds = (await loadShownEdition(id, {
        installed: editionCurrent,
        load: (id: string) => loadInstalledEdition(id, reuseOverlay, region),
      })) as AtlasData | null;
      if (!latest()) {
        if (ds) discard(ds);
        return false;
      }
      clearLoading();
      if (!ds) return false;
      // No fit: the trip's own view is restored by whoever opened it.
      adoptShown(ds);
      return true;
    } catch (err) {
      console.warn("atlas: edition show failed", err);
      if (latest()) clearLoading();
      return false;
    }
  }

  function centerOn(lon: number, lat: number, minScale = 220): void {
    view.scale = Math.max(view.scale, minScale);
    view.cx = worldX(lon);
    view.cy = worldY(lat);
    draw("other");
  }

  function goTo(target: {
    lon: number;
    lat: number;
    extent?: [number, number, number, number];
  }): void {
    if (data?.edition === "base") {
      const [w, s, e, n] = data.bbox;
      setParallel(
        target.lon >= w && target.lon <= e && target.lat >= s && target.lat <= n
          ? US_PARALLEL
          : target.lat,
      );
    }
    if (target.extent) {
      const [w, s, e, n] = target.extent;
      fitBox(w, s, e, n);
    } else {
      // ~100 km across the smaller side: 0.9 degrees of latitude.
      const side = Math.min(size.width || 800, size.height || 500);
      view.scale = Math.max(2, Math.min(60000, side / 0.9));
      view.cx = worldX(target.lon);
      view.cy = worldY(target.lat);
    }
    draw("zoom");
  }

  function currentView(): ViewPlace {
    return {
      cx: parallel === US_PARALLEL ? view.cx : savedWorldX(view.cx / factor),
      cy: view.cy,
      scale: view.scale,
      ...(parallel !== US_PARALLEL ? { parallel } : {}),
    };
  }
  function restoreView(v: ViewPlace): void {
    view.scale = Math.max(2, Math.min(60000, v.scale));
    setParallel(v.parallel ?? (data ? homeParallel(data) : US_PARALLEL));
    view.cx = parallel === US_PARALLEL ? v.cx : worldX(v.cx / US_LONGITUDE_SCALE);
    view.cy = v.cy;
    draw("zoom");
  }
  function redrawFresh(sameAnchor = false): void {
    // The same frame, drawn again from it: a rebuild could adopt another
    // streamed answer, and then the pictures would differ in what they show.
    painter.post({ dropLayers: true, keepAnchor: sameAnchor });
    layerBusy = true;
    canvasEl.refresh();
  }
  function baseKey(): string {
    return data ? baseSignature(data, size.width, size.height) : "";
  }
  function drawSettled(layers = true): boolean {
    return queue.outstanding() === 0 && zoomSettle === null && !(layers && layerBusy);
  }

  // ---- the overview ---------------------------------------------------------
  // Each Overview canvas has a painter worker of its own (the same map
  // worker): the page posts the whole built-in map once per size, then only
  // the view's rectangle as the map moves. A press or drag there centres the
  // map under it.
  interface OverviewMount {
    canvas: Canvas;
    thread: ReturnType<typeof canvasPainterWorker>;
    width: number;
    height: number;
    scale: number;
    cx: number;
    cy: number;
    framed: boolean;
    seq: number;
    /** The size the static map was last posted at (it is only re-posted when this changes). */
    posted: string;
  }
  const overviews = new Set<OverviewMount>();
  let baseMap: AtlasData | null = null;
  void loadBase()
    .then((b) => {
      if (quitting) return;
      baseMap = b as AtlasData;
      if (political && data && !data.world) draw("other");
      for (const o of overviews) overviewFrame(o);
    })
    .catch(() => {});
  const overviewProject = (o: OverviewMount, lon: number, lat: number): [number, number] => [
    (savedWorldX(lon) - o.cx) * o.scale + o.width / 2,
    (worldY(lat) - o.cy) * o.scale + o.height / 2,
  ];
  function overviewFrame(o: OverviewMount): void {
    if (!baseMap || !o.width || !o.height) return;
    const regional = isRegionalMap(data?.region) ? data.region : null;
    const worldwide = data !== null && isRegionalView(data);
    const [minLon, minLat, maxLon, maxLat] = regional
      ? REGIONS[regional].bounds
      : worldwide
        ? ([-180, -90, 180, 90] as const)
        : baseMap.bbox;
    const w = savedWorldX(maxLon) - savedWorldX(minLon);
    const h = worldY(minLat) - worldY(maxLat);
    o.scale = Math.min(o.width / w, o.height / h) * 0.94;
    o.cx = (savedWorldX(minLon) + savedWorldX(maxLon)) / 2;
    o.cy = (worldY(minLat) + worldY(maxLat)) / 2;
    const key = `${String(o.width)}x${String(o.height)}:${regional ?? (worldwide ? "world" : "us")}`;
    if (o.posted === key) {
      overviewRect(o);
      return;
    }
    const flat = (ring: [number, number, ...number[]][]) =>
      ring.flatMap(([lon, lat]) => overviewProject(o, lon, lat));
    const overviewSteps: MapStep[] = [{ op: "fill", ink: "water" }];
    overviewSteps.push({
      op: "rings",
      rings: (
        (worldwide && (political ? baseMap.world?.land : baseMap.world?.countries)) ||
        baseMap.states
      ).flatMap((st) => st.rings.map(flat)),
      fill: "land",
      width: 0.5,
    });
    if (worldwide && political)
      overviewSteps.push({
        op: "rings",
        rings: political.countries.flatMap((country) => country.rings.map(flat)),
        fill: null,
        width: 0.5,
      });
    overviewSteps.push({
      op: "rings",
      rings: ((worldwide && baseMap.world?.lakes) || baseMap.lakes).flatMap((lk) =>
        lk.rings.map(flat),
      ),
      fill: "water",
      width: 0.5,
    });
    o.thread.post({ seq: ++o.seq, steps: overviewSteps });
    o.posted = key;
    o.framed = true;
    overviewRect(o);
  }
  // The view as a rectangle on the overview.
  function overviewRect(o: OverviewMount): void {
    if (!o.framed || !size.width || !size.height) return;
    const [w, n] = unproject(0, 0);
    const [e, s] = unproject(size.width, size.height);
    const corners = [
      overviewProject(o, w, n),
      overviewProject(o, e, n),
      overviewProject(o, e, s),
      overviewProject(o, w, s),
    ];
    const ring = [...corners.flat(), ...atIndex(corners, 0)];
    o.thread.post({
      overlay: [
        { op: "line", lines: [ring], ink: "casing", width: 4 },
        { op: "line", lines: [ring], ink: "measure", width: 2 },
      ],
    } satisfies MapOverlay);
    o.canvas.refresh();
  }
  function syncOverviews(): void {
    for (const o of overviews) overviewFrame(o);
  }
  function mountOverview(canvas: Canvas): () => void {
    const o: OverviewMount = {
      canvas,
      thread: canvasPainterWorker(canvas, new URL("./map-worker.ts", import.meta.url)),
      width: 0,
      height: 0,
      scale: 1,
      cx: 0,
      cy: 0,
      framed: false,
      seq: 0,
      posted: "",
    };
    overviews.add(o);
    canvas.cursor("crosshair");
    let overviewOrigin: { readonly left: number; readonly top: number } | null = null;
    const centreAt = (clientX: number, clientY: number): void => {
      if (!o.framed) return;
      if (!overviewOrigin) {
        const r = canvas.measure();
        overviewOrigin = { left: r.left, top: r.top };
      }
      const x = clientX - overviewOrigin.left;
      const y = clientY - overviewOrigin.top;
      view.cx = worldX(((x - o.width / 2) / o.scale + o.cx) / US_LONGITUDE_SCALE);
      view.cy = (y - o.height / 2) / o.scale + o.cy;
      draw("pan");
    };
    let pressed = false;
    canvas.onPointer((p) => {
      if (p.phase === "down") {
        if (p.button !== 0) return;
        overviewOrigin = null;
        pressed = true;
        canvas.capturePointer(p.pointerId);
        centreAt(p.clientX, p.clientY);
      } else if (p.phase === "move") {
        if (pressed) centreAt(p.clientX, p.clientY);
      } else if (p.phase === "up" || p.phase === "cancel") {
        pressed = false;
        overviewOrigin = null;
      }
    });
    canvas.onResize(({ id, width, height }) => {
      if (id !== canvas.id) return;
      overviewOrigin = null;
      o.width = width;
      o.height = height;
      overviewFrame(o);
    });
    return () => {
      overviews.delete(o);
    };
  }

  // ---- boot -------------------------------------------------------------
  wirePointer();
  canvasEl.onResize(({ id, width, height }) => {
    if (id !== canvasEl.id) return;
    size.width = width;
    size.height = height;
    resize();
  });

  // `showEdition` waits for the first map, so the boot's never wins over it.
  const booted: Promise<void> = loadActive(published)
    .then((d) => {
      if (isDisposed()) {
        discard(d as AtlasData);
        return;
      }
      adoptData(d);
      fitPending = true;
      resize();
      state.edition.set((d as AtlasData).edition || "base");
    })
    .catch(() => {
      if (!isDisposed()) state.message.set("Failed to load map data.");
    });

  function onQuit(): void {
    quitting = true;
    if (stuck) clearTimeout(stuck);
    if (zoomSettle) {
      clearTimeout(zoomSettle);
      zoomSettle = null;
    }
    if (prebuild) {
      clearTimeout(prebuild);
      prebuild = null;
    }
    if (changeTimer) clearInterval(changeTimer);
    changeTimer = null;
    calloutKeys?.();
    calloutKeys = null;
    measureKeys?.();
    measureKeys = null;
    // The dump global goes with the window (a later Atlas sets its own).
    if (perfDump && perfGlobal.yoreAtlasPerf === perfDump) delete perfGlobal.yoreAtlasPerf;
    canvasEl.dispose();
  }

  return {
    zoomAt: (dir: "in" | "out") => {
      zoomAt(size.width / 2, size.height / 2, dir === "in" ? 1.4 : 1 / 1.4);
    },
    panBy,
    showCallout,
    closeCallout,
    measureStart,
    measureRadius,
    measureFinish,
    measureClear,
    measureState: () => ({ measuring, any: measureAny() }),
    setMeasures,
    onMeasuresEdit: (fn) => {
      measureListeners.add(fn);
      return () => measureListeners.delete(fn);
    },
    annotateStart,
    annotateFinish,
    annotateText,
    setAnnotations,
    onAnnotationsEdit: (fn) => {
      annotationListeners.add(fn);
      return () => annotationListeners.delete(fn);
    },
    removeAnnotation,
    clearAnnotations,
    annotationAt,
    annotationState: () => ({ drawing: tool?.kind === "line", any: annotations.length > 0 }),
    setEditable: (on) => {
      if (editable === on) return;
      editable = on;
      if (!on) {
        cancelEditDrag();
        annotateCancel();
        // An open measuring path is dropped, not finished: nothing is written.
        if (measuring) {
          measuring = false;
          openPath = null;
          toolPreview();
          draw("other");
        }
      }
      syncMeasureKeys();
    },
    nearestRoadAndTown: nearestPlace,
    addPin,
    setPins,
    onPinsEdit: (fn) => {
      pinListeners.add(fn);
      return () => pinListeners.delete(fn);
    },
    onContextMenu: (fn) => {
      contextMenu = fn;
    },
    onFlagDrag: (fn) => {
      flagDrag = fn;
    },
    onRouteDrag: (fn) => {
      routeDrag = fn;
    },
    centerOn,
    goTo,
    setPlan,
    setRoutePreview,
    setSelectedStep,
    setOtherPlan,
    setChangeHighlight,
    setChanges,
    onHoverStep: (fn) => {
      hoverStep = fn;
    },
    fitRoute,
    printFrame,
    currentView,
    restoreView,
    redrawFresh,
    drawSettled,
    baseKey,
    baselessPaints: () => baseless,
    renamePin,
    removePin,
    clearPins,
    mountOverview,
    showChoice,
    showEdition,
    toggleOverlay,
    setLayers: (values: LayerValues) => {
      layers = values;
      syncHistoryLayers();
      draw("other");
    },
    setPoliticalMap: (map) => {
      if (political === map) return;
      political = map;
      for (const o of overviews) o.posted = "";
      draw("other");
    },
    setHistoryYear: (year: number | null) => {
      if (year === historyYear) return;
      const was = historyYear;
      historyYear = year;
      // On and off a year's map the sources ask again (nothing off it).
      if ((was === null) !== (year === null)) syncHistoryLayers();
      // Points of interest follow the year itself (a historic site's listing).
      else syncPois();
      if (hasHistory(data)) draw("other");
    },
    onQuit,
  };
}

/** "Interstate", "U.S. Highway" or "Road", from a road's label ("I-80",
 *  "US-30", "CO-470"); "" for none. */
function roadKind(road: string | undefined): string {
  if (!road) return "";
  if (road.startsWith("I-")) return `${road} · Interstate`;
  if (road.startsWith("US-")) return `${road} · U.S. Highway`;
  return road;
}

/** Vertices (x, y pairs) and approximate bytes (8 per number) of a posted
 *  frame. Walks the step lists, not the vertices. */
function frameSize(steps: readonly MapStep[]): { vertices: number; bytes: number } {
  let nums = 0;
  for (const st of steps) {
    if (st.op === "rings") {
      for (const r of st.rings) nums += r.length;
      nums += st.flat?.xy.length ?? 0;
    } else if (st.op === "line") {
      for (const l of st.lines) nums += l.length;
      nums += st.flat?.xy.length ?? 0;
    } else if (st.op === "cities") nums += st.cities.length * 3;
    else if (st.op === "pins") nums += st.pins.length * 3;
    else if (st.op === "flags") nums += st.flags.length * 2;
    else if (st.op === "annotations")
      for (const l of [...st.lines, ...st.highlights]) nums += l.length;
  }
  return { vertices: nums / 2, bytes: nums * 8 };
}

function copyMeasure(m: Measure): Measure {
  return m.kind === "path"
    ? { ...m, points: m.points.map(([lon, lat]): [number, number] => [lon, lat]) }
    : { ...m, centre: [m.centre[0], m.centre[1]] };
}
