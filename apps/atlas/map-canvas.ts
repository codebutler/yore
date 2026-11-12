import { nextFrame } from "../../sdk/gui/environment.ts";
// map-canvas.ts — Atlas's one DOM-owning module: the <canvas>, pan/zoom
// pointer handling, the road/tile/overlay renderer, pushpin persistence, city
// search, and the edition/layers menu. This is the "map-rendering machinery"
// that stays in platform per #627 Phase 3 (uses CanvasSurface + the canvas
// widget's onPointer/onWheel events); the toolbar/search/statusbar CHROME lives in
// view.ts as real widgets, and drives/reads this engine only through the plain
// functions below plus the reactive `AtlasState` signals it writes into (store.ts).
// The routing itself is DOM-free pure logic: network.ts builds the network
// from us-routing.json and router.ts snaps and searches it — this module only
// calls them and paints the result. (For now on the main thread; the routing
// worker takes it over.)
//
// DOM-free (#627 Phase 3 §5): checked by tsconfig.nodom.json against the
// no-DOM gate. Canvas drawing and pointer/wheel work go through the retained
// Canvas capability, never a named DOM type. The dataset shapes from
// data-source.js (checkJs:false) are typed structurally at the seam below.

import { promptDialog } from "../../sdk/system/dialog.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import * as vfs from "../../sdk/system/files.ts";
import { Menu, Box, Canvas } from "../../sdk/gui/toolkit.ts";
import {
  worldX,
  worldY,
  matchCities,
  bestCityMatch,
  type AtlasState,
  type AtlasMode,
  type CitySuggestion,
} from "./store.ts";
import {
  loadActive,
  loadEdition,
  ROAD_SOURCES,
  OVERLAY_SOURCES,
  getActiveEditionId,
  installedEditionIds,
  overlayEnabled,
  overlayInstalled,
  installOverlay,
  disableOverlay,
  CancelError,
} from "./data-source.ts";
import { canvasPainterWorker } from "../../sdk/gui/canvas-surface.ts";
import type { MapInk, MapStep } from "./map-frame.ts";
import { createPerfRecorder, type DrawTrigger } from "./perf.ts";
import { canReuse, createDrawQueue, type BuiltView } from "./draw-queue.ts";
import { storage } from "../../sdk/system/prefs/app-state.ts";
import {
  buildNetwork,
  NE_BRIDGE_METERS,
  NE_JOIN_METERS,
  NE_LINK_METERS,
  type Network,
} from "./network.ts";
import { pathCoords, route, routingRoads, snap, type RoutingFile } from "./router.ts";

const PINS_PATH = "/Home/Documents/Atlas Pushpins.json";
/** How far past the edges (a fraction of the size, each way) a build reaches,
 *  so pans up to that far reuse it. */
const MARGIN = 0.5;

/** "3 h 12 min" / "45 min" for an estimated drive time in seconds. */
function formatHours(seconds: number): string {
  const min = Math.round(seconds / 60);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
}

function requiredAt<T>(values: readonly T[], index: number, label: string): T {
  const value = values[index];
  if (value === undefined) throw new RangeError(`${label} index ${index} is out of range`);
  return value;
}

// ── structural slices of data-source.js's dataset shapes (checkJs:false) ──
interface RingFeature {
  rings: [number, number][][];
}
interface LineFeature {
  pts: [number, number][];
}
type RoadClass = "P" | "S" | "A" | "L" | "O" | "_";
interface RoadFeature extends LineFeature {
  cls?: RoadClass;
  /** Built-in map road kind ("Ferry Route" is routed, never drawn as a road). */
  type?: string;
}
interface CityFeature {
  lon: number;
  lat: number;
  name: string;
  state?: string;
  pop: number;
  cap?: boolean;
}
interface WorldLayer {
  land: RingFeature[];
  countries: RingFeature[];
  lakes: RingFeature[];
  rivers: LineFeature[];
}
interface TiledSource {
  refresh(w: number, h: number, unproject: (sx: number, sy: number) => [number, number]): void;
  onLoad?: () => void;
  signature: string;
  roads: RoadFeature[];
  cities: CityFeature[];
}
interface OverlaySrc {
  refresh(w: number, h: number, unproject: (sx: number, sy: number) => [number, number]): void;
  onLoad?: () => void;
  signature: string;
  land: RingFeature[];
  water: RingFeature[];
  rivers: LineFeature[];
}
interface OverlayRec {
  id: string;
  provides: string[];
  src: OverlaySrc;
}
interface AtlasData {
  bbox: [number, number, number, number];
  edition?: string;
  detailed?: boolean;
  world?: WorldLayer;
  states: RingFeature[];
  counties?: RingFeature[];
  lakes: RingFeature[];
  roads: RoadFeature[];
  cities: CityFeature[];
  tiled?: TiledSource;
  overlays?: OverlayRec[];
}
interface SourceRow {
  id: string;
  label: string;
  sub?: string;
  builtin?: boolean;
}

interface Pin {
  lon: number;
  lat: number;
  label: string;
}
interface RoutePoint {
  lon: number;
  lat: number;
}
interface RoutePath {
  coords: [number, number][];
  miles?: number;
}

export interface AtlasEngine {
  setMode(m: AtlasMode): void;
  zoomAt(dir: "in" | "out"): void;
  clearAll(): void;
  /** The Map Layers menu: Roads radios and Overlays checks, rebuilt each time it opens. */
  layersMenu(): Menu;
  searchCities(query: string): void;
  searchEnter(query: string): void;
  goToCity(c: CitySuggestion): void;
  onQuit(): void;
}

/**
 * Mount the map engine into view.ts's retained stage Box and wire it to
 * `state` (store.ts's AtlasState signals). Returns the plain-function handle
 * view.ts's toolbar calls drive.
 */
export function mountAtlasEngine(host: Box, state: AtlasState, win: Window): AtlasEngine {
  // The pushpin-label prompt is about this map — a sheet on Atlas's window.
  const canvasEl = new Canvas().wFull().hFull().cursor("grab").ownsTouch();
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
  if (perfDebug) {
    (globalThis as typeof globalThis & { yoreAtlasPerf?: unknown }).yoreAtlasPerf = {
      dump: () => ({ ...perf.summary(), last: perf.records().slice(-50) }),
    };
  }
  // The worker reports how long each paint took.
  painter.onMessage((m) => {
    const ms =
      m && typeof m === "object" && !Array.isArray(m)
        ? (m as { readonly [key: string]: unknown })["paintMs"]
        : null;
    if (typeof ms !== "number") return;
    const seq = (m as { readonly [key: string]: unknown })["seq"];
    if (typeof seq === "number") painted(seq);
    perf.paint(ms);
    if (perfDebug) {
      const ops = (m as { readonly [key: string]: unknown })["ops"];
      console.debug("[atlas-perf] paint", ms.toFixed(1), "ms", JSON.stringify(ops ?? {}));
    }
  });

  let steps: MapStep[] = [];
  let data: AtlasData | null = null;
  let fitPending = false;

  const view = { scale: 1, cx: 0, cy: 0 }; // cx/cy = world coords at canvas center
  let pins: Pin[] = [];
  let routePts: RoutePoint[] = []; // up to 2 { lon, lat }
  let routePath: RoutePath | null = null;
  // The routable network, built from us-routing.json on the first route.
  let network: Promise<Network> | null = null;
  let routeGen = 0;

  function mode(): AtlasMode {
    return state.mode.get();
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
    const K = Math.cos((38 * Math.PI) / 180);
    const { width: W, height: H } = size;
    const wx = (sx - W / 2) / view.scale + view.cx;
    const wy = (sy - H / 2) / view.scale + view.cy;
    return [wx / K, -wy];
  }

  function fitView(): void {
    const [minLon, minLat, maxLon, maxLat] = data!.bbox;
    const w = worldX(maxLon) - worldX(minLon);
    const h = worldY(minLat) - worldY(maxLat);
    const W = size.width || 800;
    const H = size.height || 500;
    view.scale = Math.min(W / w, H / h) * 0.96;
    view.cx = (worldX(minLon) + worldX(maxLon)) / 2;
    view.cy = (worldY(minLat) + worldY(maxLat)) / 2;
  }

  // ---- rendering ------------------------------------------------------------
  // rAF-coalesced redraw — tiled editions stream tiles in, each firing onLoad;
  // coalesce so a viewport's worth of arrivals repaints once per frame.
  let drawScheduled = false;
  function scheduleDraw(trigger: DrawTrigger): void {
    if (drawScheduled) return;
    drawScheduled = true;
    nextFrame(canvasEl, () => {
      drawScheduled = false;
      draw(trigger);
    });
  }

  // Adopt a freshly-loaded dataset and wire tile streaming → redraw.
  function adoptData(ds: AtlasData): void {
    data = ds;
    if (ds.tiled) ds.tiled.onLoad = () => scheduleDraw("tile");
    for (const o of ds.overlays || []) o.src.onLoad = () => scheduleDraw("overlay");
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
  function draw(trigger: DrawTrigger): void {
    const next = queue.ask(trigger, performance.now());
    if (next) drawNow(next.trigger, next.askedAt);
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
  // Everything a build drew besides the view: the edition, the loaded
  // tiles of each source, the pins and the route. A change to any of them
  // means the built paths are stale, whatever the trigger says.
  function contentSignature(d: AtlasData): string {
    return JSON.stringify([
      d.edition ?? "base",
      d.tiled?.signature ?? "",
      (d.overlays ?? []).map((o) => `${o.id}:${o.src.signature}`),
      pins,
      routePts,
      routePath?.coords.length ?? 0,
    ]);
  }
  function post(
    message: { seq: number; steps: MapStep[] } | { seq: number; offset: [number, number] },
    asked: number,
  ): void {
    painter.post(message);
    if (perfDebug) askedAt.set(message.seq, asked);
    canvasEl.refresh();
    if (stuck) clearTimeout(stuck);
    stuck = setTimeout(() => painted(queue.last()), 1000);
  }

  function drawNow(trigger: DrawTrigger, asked: number): void {
    if (!data) return;
    const d = data;
    const { width: W, height: H } = size;
    const span = perf.begin(trigger);

    // Tiled editions (PMTiles): refresh the visible-tile set for this view —
    // collects loaded tiles into data.tiled.roads/.cities and lazy-loads the
    // rest (which trigger a redraw as they arrive).
    if (d.tiled) d.tiled.refresh(W, H, unproject);
    // Streamed overlays (terrain, hydro, future datasets): refresh each for
    // this view. `provider(layer)` picks the FINEST overlay (overlays are in
    // catalog coarse→fine order) that provides the layer AND has tiles loaded —
    // falling back to the coarse world.json backdrop otherwise, so streaming-in
    // never flashes empty ocean.
    const overlays = d.overlays || [];
    for (const o of overlays) o.src.refresh(W, H, unproject);
    const provider = (layer: string) => {
      for (let i = overlays.length - 1; i >= 0; i--) {
        const o = requiredAt(overlays, i, "Atlas overlay");
        const arr =
          layer === "land"
            ? o.src.land
            : layer === "water"
              ? o.src.water
              : layer === "rivers"
                ? o.src.rivers
                : null;
        if (o.provides.includes(layer) && arr?.length) return o.src;
      }
      return null;
    };

    span.mark("tiles");

    const signature = contentSignature(d);
    const offset = canReuse(trigger, built, view, W, H, signature);
    if (offset) {
      post({ seq: queue.posted(), offset }, asked);
      span.mark("post");
      span.end({ vertices: 0, bytes: 16 });
      return;
    }
    margin = trigger === "pan" ? MARGIN : 0;
    built = { scale: view.scale, cx: view.cx, cy: view.cy, W, H, signature, margin };
    steps = [];

    // water backdrop
    steps.push({ op: "fill", ink: "water" });

    // global backdrop: land fill + faint country borders under the US detail.
    // Land comes from the finest overlay providing it, else the simple
    // whole-planet world.json layer.
    const landSrc = provider("land");
    if (landSrc) for (const f of landSrc.land) drawRings(f.rings, "land", 0.5);
    else if (d.world) for (const f of d.world.land) drawRings(f.rings, "land", 0.5);
    if (d.world) {
      for (const f of d.world.countries) drawRings(f.rings, null, 0.5);
    }

    // states (land fill + borders)
    for (const st of d.states) drawRings(st.rings, "land", 1);

    // county lines (only on the detailed disc, and only once zoomed in enough
    // to be legible) — thin hairlines under the road network.
    if (d.counties && view.scale > 80) {
      for (const co of d.counties) drawRings(co.rings, null, 0.4);
    }

    // lakes/waterbodies punch water back through the land — the coarse world +
    // finer US lakes for context, then EVERY overlay's water polygons on top
    // (polygon water composes: a worldwide terrain lake and a regional NHD
    // waterbody are both correct; drawing both just refines the fill).
    if (d.world) for (const lk of d.world.lakes) drawRings(lk.rings, "water", 0.6);
    for (const lk of d.lakes) drawRings(lk.rings, "water", 0.6);
    for (const o of overlays)
      if (o.provides.includes("water"))
        for (const w of o.src.water) drawRings(w.rings, "water", 0.6);

    // rivers — line water does NOT compose (two sources double-stroke the same
    // river), so the finest loaded provider wins, else the coarse world set.
    const riverSrc = provider("rivers");
    const riverList = riverSrc ? riverSrc.rivers : d.world ? d.world.rivers : null;
    if (riverList && riverList.length) {
      steps.push({
        op: "line",
        lines: riverList.map((r) => linePoints(r.pts)),
        ink: "water",
        width: Math.max(0.6, Math.min(2, view.scale / 200)),
      });
    }

    span.mark("project");

    // highways — tiled editions carry a CFCC class per road (P primary / S
    // secondary / A arterial / L local / O other); draw the hierarchy minor-first
    // so major roads sit on top. The base/JSON maps have no class → one weight.
    const roadsToDraw = d.tiled ? d.tiled.roads : d.roads.filter((r) => r.type !== "Ferry Route");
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
      for (const r of roadsToDraw) {
        const roadClass = r.cls ?? "_";
        groups[roadClass].push(r);
      }
      const WMUL: Record<RoadClass, number> = { O: 0.5, L: 0.65, A: 0.9, _: 1, S: 1.4, P: 2 };
      for (const c of ["O", "L", "A", "_", "S", "P"] as const) {
        const group = groups[c];
        const width = WMUL[c];
        if (group.length) strokeRoads(group, width);
      }
    } else {
      strokeRoads(roadsToDraw, 1);
    }

    if (routePath)
      steps.push({ op: "line", lines: [linePoints(routePath.coords)], ink: "route", width: 3.2 });
    drawCities();
    steps.push({
      op: "pins",
      pins: pins.map((p) => {
        const [x, y] = project(p.lon, p.lat);
        return [x, y, p.label];
      }),
    });
    steps.push({ op: "endpoints", points: routePts.map((p) => project(p.lon, p.lat)) });
    span.mark("steps");
    post({ seq: queue.posted(), steps }, asked);
    span.mark("post");
    const extra = frameSize(steps);
    span.end(extra);
    if (perfDebug) {
      const r = perf.records().at(-1)!;
      console.debug(
        `[atlas-perf] ${r.trigger} main ${r.mainMs.toFixed(1)}ms (tiles ${r.tiles.toFixed(1)} project ${r.project.toFixed(1)} steps ${r.steps.toFixed(1)} post ${r.post.toFixed(1)}) ${r.vertices} vtx ${r.bytes} B`,
      );
    }
  }

  function drawRings(rings: [number, number][][], fill: MapInk | null, width: number): void {
    steps.push({ op: "rings", rings: rings.map((ring) => linePoints(ring)), fill, width });
  }

  function linePoints(points: [number, number][]): number[] {
    const flat: number[] = [];
    for (const p of points) flat.push(...project(p[0], p[1]));
    return flat;
  }

  // A road as the pieces that are on (or near) the screen.
  // The margin covers the pans a build serves (`margin` of the size each way).
  function roadPieces(points: [number, number][], W: number, H: number): number[][] {
    const mx = W * margin + 50;
    const my = H * margin + 50;
    const pieces: number[][] = [];
    let piece: number[] | null = null;
    for (const point of points) {
      const [x, y] = project(point[0], point[1]);
      if (x < -mx || x > W + mx || y < -my || y > H + my) {
        piece = null;
        continue;
      }
      if (!piece) pieces.push((piece = []));
      piece.push(x, y);
    }
    return pieces;
  }

  function drawCities(): void {
    const { width: W, height: H } = size;
    // Labels are placed by the worker (it can measure text): biggest-first,
    // keeping labels that don't overlap. The budget grows with zoom, capped
    // so the O(n²) declutter stays cheap at the much higher zoom levels.
    const cities: [number, number, boolean, string][] = [];
    for (const c of data!.tiled ? data!.tiled!.cities : data!.cities) {
      const [sx, sy] = project(c.lon, c.lat);
      if (sx < -W * margin || sx > W * (1 + margin) || sy < -H * margin || sy > H * (1 + margin))
        continue;
      cities.push([sx, sy, !!c.cap, c.name]);
    }
    steps.push({ op: "cities", cities, budget: Math.min(90, Math.round(8 + view.scale / 18)) });
  }

  // ---- routing (network build and search are pure logic: network.ts, router.ts)
  function loadNetwork(): Promise<Network> {
    return (network ||= (async () => {
      const res = await fetch(new URL("./us-routing.json", import.meta.url));
      if (!res.ok) throw new Error(`us-routing.json: HTTP ${res.status}`);
      const file = (await res.json()) as RoutingFile;
      const t0 = performance.now();
      const net = buildNetwork(routingRoads(file), {
        joinMeters: NE_JOIN_METERS,
        bridgeMeters: NE_BRIDGE_METERS,
        linkMeters: NE_LINK_METERS,
      });
      if (perfDebug)
        console.debug("[atlas-perf] network build", (performance.now() - t0).toFixed(1), "ms");
      return net;
    })().catch((err) => {
      network = null;
      throw err;
    }));
  }

  function computeRoute(): void {
    if (routePts.length < 2) return;
    const startPoint = requiredAt(routePts, 0, "Atlas route start");
    const endPoint = requiredAt(routePts, 1, "Atlas route end");
    const gen = ++routeGen;
    state.message.set("Calculating route…");
    // defer so the message paints before the (synchronous) build and search
    setTimeout(async () => {
      let net: Network;
      try {
        net = await loadNetwork();
      } catch (err) {
        console.warn("atlas: could not load the routing network", err);
        if (gen === routeGen) state.message.set("The road network could not be loaded.");
        return;
      }
      if (gen !== routeGen) return;
      const t0 = performance.now();
      const a = snap(net, startPoint.lon, startPoint.lat);
      const b = snap(net, endPoint.lon, endPoint.lat);
      const res =
        a && b
          ? route(net, a, b, { objective: "quickest", avoidTolls: false, avoidFerries: false })
          : null;
      if (perfDebug)
        console.debug("[atlas-perf] snap + route", (performance.now() - t0).toFixed(1), "ms");
      if (res && a && b) {
        routePath = { coords: pathCoords(net, a, b, res) };
        state.message.set(
          `Route: ${Math.round(res.meters / 1609.344).toLocaleString()} mi, about ${formatHours(res.seconds)} (est.)`,
        );
      } else {
        routePath = null;
        state.message.set("No highway route found between those points.");
      }
      draw("route");
    }, 16);
  }

  // ---- pushpins persistence -------------------------------------------------
  async function loadPins(): Promise<void> {
    try {
      const blob = await vfs.readBlob(PINS_PATH);
      const txt = await blob.text();
      const arr = JSON.parse(txt);
      if (Array.isArray(arr))
        pins = arr.filter((p) => typeof p.lon === "number" && typeof p.lat === "number");
    } catch {
      /* no pins file yet */
    }
  }
  async function savePins(): Promise<void> {
    try {
      await vfs.write(PINS_PATH, { type: "note", body: JSON.stringify(pins), creator: "atlas" });
    } catch (err) {
      console.warn("atlas: could not save pushpins", err);
    }
  }

  // ---- mode / message / coords (chrome reads these via state) --------------
  function setMode(m: AtlasMode): void {
    state.mode.set(m);
    canvasEl.cursor(m === "pan" ? "grab" : "crosshair");
    state.message.set(
      m === "pin"
        ? "Click the map to drop a pushpin."
        : m === "route"
          ? "Click a start, then a destination."
          : "",
    );
  }
  function setCoords(lon: number, lat: number): void {
    state.coords.set(
      `${Math.abs(lat).toFixed(3)}°${lat >= 0 ? "N" : "S"}  ${Math.abs(lon).toFixed(3)}°${lon >= 0 ? "E" : "W"}`,
    );
  }

  function zoomAt(sx: number, sy: number, factor: number): void {
    const [lon, lat] = unproject(sx, sy);
    view.scale *= factor;
    // Cap generous enough for street-level detail on the tiled/detailed discs —
    // the tiled source clamps its tile zoom to maxZoom and just draws the
    // finest tiles larger past that, so overzooming stays cheap.
    view.scale = Math.max(2, Math.min(60000, view.scale));
    // keep the point under the cursor fixed
    const [nsx, nsy] = project(lon, lat);
    view.cx += (nsx - sx) / view.scale;
    view.cy += (nsy - sy) / view.scale;
    draw("zoom");
  }

  function resize(): void {
    if (!data) return;
    if (fitPending) {
      fitPending = false;
      fitView();
    }
    draw("resize");
  }

  function wirePointer(): void {
    let dragging = false;
    let moved = false;
    let lastX = 0;
    let lastY = 0;

    canvasEl.onPointer((p) => {
      if (p.phase === "down") {
        canvasEl.capturePointer(p.pointerId);
        dragging = true;
        moved = false;
        lastX = p.clientX;
        lastY = p.clientY;
        if (mode() === "pan") canvasEl.cursor("grabbing");
      } else if (p.phase === "move") {
        if (data) {
          const r = canvasEl.measure();
          const [lon, lat] = unproject(p.clientX - r.left, p.clientY - r.top);
          setCoords(lon, lat);
        }
        if (!dragging) return;
        // dx/dy are deltas between two clientX/clientY samples, so the
        // viewport-offset cancels — lastX/lastY stay in raw client space to
        // match, no conversion needed here.
        const dx = p.clientX - lastX;
        const dy = p.clientY - lastY;
        if (Math.abs(dx) > 2 || Math.abs(dy) > 2) moved = true;
        if (mode() === "pan" && moved) {
          view.cx -= dx / view.scale;
          view.cy -= dy / view.scale;
          lastX = p.clientX;
          lastY = p.clientY;
          draw("pan");
        }
      } else if (p.phase === "up") {
        dragging = false;
        if (mode() === "pan") canvasEl.cursor("grab");
        if (!moved) {
          const r = canvasEl.measure();
          void handleClick(p.clientX - r.left, p.clientY - r.top);
        }
      }
    });

    canvasEl.onWheel((s) => {
      const r = canvasEl.measure();
      zoomAt(s.clientX - r.left, s.clientY - r.top, s.deltaY < 0 ? 1.15 : 1 / 1.15);
      return { type: "consume" };
    });
  }

  async function handleClick(sx: number, sy: number): Promise<void> {
    if (!data) return;
    const [lon, lat] = unproject(sx, sy);
    if (mode() === "pin") {
      const label = await promptDialog("Pushpin label", {
        parent: win,
        title: "Drop Pushpin",
        defaultValue: "",
        okLabel: "Drop",
      });
      if (label === null) return;
      pins.push({ lon, lat, label: label.trim() });
      savePins();
      draw("other");
    } else if (mode() === "route") {
      if (routePts.length >= 2) {
        routePts = [];
        routePath = null;
        routeGen++;
      }
      routePts.push({ lon, lat });
      draw("route");
      if (routePts.length === 2) computeRoute();
      else state.message.set("Now click a destination.");
    }
  }

  // ---- editions (the optional disc "shelf") ---------------------------------
  // The layers menu is generated straight from the LAYER_SOURCES catalog: a
  // "Roads" radio group (mutually exclusive network sources — the shared
  // land/water base always stays underneath) and a checkable "Overlays" group.
  // A future dataset (another country's roads or hydrography) shows up here by
  // adding a catalog row — no menu code changes.
  //
  // Which sources are installed is an async disc question, but a menu fills
  // synchronously as it opens: rows are built from the last answer and
  // rebuilt when a fresh one lands (the answer is also fetched at mount, so
  // the first open is already right).
  let installedEditions = new Set<string>();
  const installedOverlays = new Set<string>();
  async function refreshInstalled(): Promise<void> {
    installedEditions = (await installedEditionIds()) as Set<string>;
    for (const s of OVERLAY_SOURCES as SourceRow[]) {
      if (await overlayInstalled(s.id)) installedOverlays.add(s.id);
      else installedOverlays.delete(s.id);
    }
  }
  function layerRows(): Menu[] {
    const activeId = data?.edition || getActiveEditionId();
    // A not-yet-installed source shows a right-aligned download glyph
    // (installing happens on first pick, via the Setup wizard).
    const needsInstall = (has: boolean) => (has ? null : "download");
    return [
      new Menu("Roads").header(),
      ...(ROAD_SOURCES as SourceRow[]).map((s) =>
        new Menu(s.builtin ? s.label : `${s.label} — ${s.sub}`)
          .indicator("radio")
          .checked(activeId === s.id)
          .trailingIcon(s.builtin ? null : needsInstall(installedEditions.has(s.id)))
          .onClick(() => void selectEdition(s.id)),
      ),
      // No explicit separator here — a non-first header draws its own top
      // border, so adding one doubles it.
      new Menu("Overlays").header(),
      ...(OVERLAY_SOURCES as SourceRow[]).map((s) => {
        const has = installedOverlays.has(s.id);
        return new Menu(`${s.label} — ${s.sub}`)
          .indicator("check")
          .checked(overlayEnabled(s.id) && has)
          .trailingIcon(needsInstall(has))
          .onClick(() => void toggleOverlay(s.id));
      }),
    ];
  }
  const layersMenu = new Menu("Map Layers").onOpen(() => {
    layersMenu.replaceItems(layerRows());
    void refreshInstalled()
      .then(() => layersMenu.replaceItems(layerRows()))
      .catch(() => {});
  });
  void refreshInstalled().catch(() => {});

  // Toggle a streamed overlay on/off by catalog id.
  async function toggleOverlay(id: string): Promise<void> {
    const meta = (OVERLAY_SOURCES as SourceRow[]).find((s) => s.id === id)!;
    if (overlayEnabled(id)) {
      disableOverlay(id);
      if (data && data.overlays) data.overlays = data.overlays.filter((o) => o.id !== id);
      state.message.set(`${meta.label} off.`);
      draw("overlay");
      return;
    }
    try {
      state.message.set(`Loading ${meta.label.toLowerCase()}…`);
      const rec = (await installOverlay(id)) as OverlayRec; // Setup wizard if not yet installed
      if (data) {
        // Splice at the catalog position so coarse→fine provider order holds.
        const order = (x: OverlayRec) =>
          (OVERLAY_SOURCES as SourceRow[]).findIndex((s) => s.id === x.id);
        data.overlays = [...(data.overlays || []), rec].sort((a, b) => order(a) - order(b));
        rec.src.onLoad = () => scheduleDraw("overlay");
      }
      draw("overlay");
      state.message.set(`${meta.label} on.`);
    } catch (err) {
      if (err instanceof CancelError) {
        state.message.set("");
        return;
      }
      console.warn(`atlas: ${id} overlay load failed`, err);
      state.message.set(`Could not load ${meta.label.toLowerCase()}.`);
    }
  }

  async function selectEdition(id: string): Promise<void> {
    if (id === (data?.edition || "base")) return;
    try {
      state.message.set("Loading roads…");
      const ds = (await loadEdition(id)) as AtlasData;
      adoptData(ds);
      routePath = null;
      fitView();
      draw("other");
      updateEditionButton();
      const label = (ROAD_SOURCES as SourceRow[]).find((s) => s.id === id)?.label || id;
      state.message.set(`${label} loaded.`);
    } catch (err) {
      if (err instanceof CancelError) {
        state.message.set("");
        return;
      }
      console.warn("atlas: edition load failed", err);
      state.message.set("Could not load that edition.");
    }
  }

  function updateEditionButton(): void {
    state.editionActive.set(!!(data && data.detailed));
  }

  // ---- city search (toolbar SearchField, driven from view.ts) --------------
  function searchCities(query: string): void {
    state.suggestions.set(data ? matchCities(data.cities, query) : []);
  }
  function searchEnter(query: string): void {
    if (!data) return;
    const hit = bestCityMatch(data.cities, query);
    if (hit) goToCity(hit);
    state.suggestions.set([]);
  }
  function goToCity(c: CitySuggestion): void {
    view.scale = Math.max(view.scale, 220);
    view.cx = worldX(c.lon);
    view.cy = worldY(c.lat);
    state.message.set(`${c.name}${c.state ? ", " + c.state : ""} — pop. ${c.pop.toLocaleString()}`);
    state.suggestions.set([]);
    draw("other");
  }

  function clearAll(): void {
    pins = [];
    routePts = [];
    routePath = null;
    routeGen++;
    savePins();
    state.message.set("Cleared.");
    draw("other");
  }

  // ---- boot -------------------------------------------------------------
  wirePointer();
  canvasEl.onResize(({ id, width, height }) => {
    if (id !== canvasEl.id) return;
    size.width = width;
    size.height = height;
    resize();
  });

  loadActive()
    .then(async (d: unknown) => {
      adoptData(d as AtlasData);
      await loadPins();
      fitPending = true;
      resize();
      updateEditionButton();
    })
    .catch(() => state.message.set("Failed to load map data."));

  function onQuit(): void {
    if (stuck) clearTimeout(stuck);
    canvasEl.dispose();
  }

  return {
    setMode,
    zoomAt: (dir: "in" | "out") => {
      zoomAt(size.width / 2, size.height / 2, dir === "in" ? 1.4 : 1 / 1.4);
    },
    clearAll,
    layersMenu: () => layersMenu,
    searchCities,
    searchEnter,
    goToCity,
    onQuit,
  };
}

/** Vertices (x, y pairs) and approximate bytes (8 per number) of a posted
 *  frame. Walks the step lists, not the vertices. */
function frameSize(steps: readonly MapStep[]): { vertices: number; bytes: number } {
  let nums = 0;
  for (const st of steps) {
    if (st.op === "rings") for (const r of st.rings) nums += r.length;
    else if (st.op === "line") for (const l of st.lines) nums += l.length;
    else if (st.op === "cities") nums += st.cities.length * 3;
    else if (st.op === "pins") nums += st.pins.length * 3;
    else if (st.op === "endpoints") nums += st.points.length * 2;
  }
  return { vertices: nums / 2, bytes: nums * 8 };
}
