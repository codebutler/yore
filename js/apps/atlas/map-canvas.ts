// map-canvas.ts — Atlas's one DOM-owning module: the <canvas>, pan/zoom
// pointer handling, the road/tile/overlay renderer, pushpin persistence, city
// search, and the edition/layers menu. This is the "map-rendering machinery"
// that stays in platform per #627 Phase 3 (uses CanvasSurface + onPointerStream
// + onWheel capability seams); the toolbar/search/statusbar CHROME lives in
// view.ts as real widgets, and drives/reads this engine only through the plain
// functions below plus the reactive `AtlasState` signals it writes into (store.ts).
// The highway-routing graph search itself is DOM-free pure logic and lives in
// store.ts (`buildRoadGraph`/`nearestGraphNode`/`findRoute`) — this module
// only calls it and paints the result.
//
// DOM-free (#627 Phase 3 §5): checked by tsconfig.nodom.json against the
// no-DOM gate. The `.hostEl()` handout stays an opaque `Host` — mounted
// through `Host.mount` — and the canvas/pointer/wheel work goes through
// `sdk/platform/canvas.ts`'s `CanvasSurface` + `sdk/platform/dom.ts`'s
// `onPointerStream`/`onWheel` seams, never a named DOM type. The dataset
// shapes from data-source.js (checkJs:false) are typed structurally at the
// seam below.

import { promptDialog } from "../../dialog.ts";
import * as vfs from "../../vfs/index.ts";
import { openMenu } from "../../../sdk/gui/menu.ts";
import { Canvas, Icon, type Box } from "../../../sdk/gui/toolkit.ts";
import {
  onElementPointerStream,
  onElementWheel,
  observeElementSize,
} from "../../../sdk/platform/dom.ts";
import {
  worldX,
  worldY,
  matchCities,
  bestCityMatch,
  buildRoadGraph,
  nearestGraphNode,
  findRoute,
  type AtlasState,
  type AtlasMode,
  type CitySuggestion,
  type RoadGraph,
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

const PINS_PATH = "/Home/Documents/Atlas Pushpins.json";

// ── structural slices of data-source.js's dataset shapes (checkJs:false) ──
interface RingFeature {
  rings: [number, number][][];
}
interface LineFeature {
  pts: [number, number][];
}
interface RoadFeature extends LineFeature {
  cls?: string;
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
  roads: RoadFeature[];
  cities: CityFeature[];
}
interface OverlaySrc {
  refresh(w: number, h: number, unproject: (sx: number, sy: number) => [number, number]): void;
  onLoad?: () => void;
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
  openEditionMenu(x: number, y: number): void;
  searchCities(query: string): void;
  searchEnter(query: string): void;
  goToCity(c: CitySuggestion): void;
  onQuit(): void;
}

/**
 * Mount the map engine into `hostEl` (the DOM element behind view.ts's
 * `Box().hostEl()` stage widget) and wire it to `state` (store.ts's
 * AtlasState signals). Returns the plain-function handle view.ts's toolbar
 * calls drive.
 */
export function mountAtlasEngine(host: Box, state: AtlasState): AtlasEngine {
  const canvasEl = new Canvas();
  const el = canvasEl.__deprecated_el;
  el.classList.add("atlas-canvas");
  el.style.setProperty("display", "block");
  el.style.setProperty("width", "100%");
  el.style.setProperty("height", "100%");
  el.style.setProperty("cursor", "var(--cursor-grab)");
  el.style.setProperty("touch-action", "none");
  // The map palette derives from the shared theme tokens so it flips with
  // light/dark mode automatically (classic style.css set these same custom
  // properties on .atlas-root; the toolkit is zero-CSS, so this driver sets
  // them inline on the canvas it owns instead). draw()'s css() reads them
  // back via computedStyle. Pin/route marker colors stay fixed semantic
  // accents (like game-piece highlights), set directly in draw().
  el.style.setProperty("--atlas-water", "rgb(var(--c-accent) / 0.2)");
  el.style.setProperty("--atlas-land", "var(--bg-window)");
  el.style.setProperty("--atlas-border", "rgb(var(--c-fg) / 0.35)");
  el.style.setProperty("--atlas-road", "rgb(var(--c-accent) / 0.85)");
  el.style.setProperty("--atlas-ink", "rgb(var(--c-fg))");
  host.child(canvasEl);

  const ctx = canvasEl.ctx();
  let data: AtlasData | null = null;
  let resizeDispose: (() => void) | null = null;

  const view = { scale: 1, cx: 0, cy: 0 }; // cx/cy = world coords at canvas center
  let pins: Pin[] = [];
  let routePts: RoutePoint[] = []; // up to 2 { lon, lat }
  let routePath: RoutePath | null = null;
  let graph: RoadGraph | null = null; // lazily built road network

  function mode(): AtlasMode {
    return state.mode.get();
  }

  // ---- projection <-> screen ------------------------------------------------
  function project(lon: number, lat: number): [number, number] {
    const W = el.clientWidth;
    const H = el.clientHeight;
    return [
      (worldX(lon) - view.cx) * view.scale + W / 2,
      (worldY(lat) - view.cy) * view.scale + H / 2,
    ];
  }
  function unproject(sx: number, sy: number): [number, number] {
    const K = Math.cos((38 * Math.PI) / 180);
    const W = el.clientWidth;
    const H = el.clientHeight;
    const wx = (sx - W / 2) / view.scale + view.cx;
    const wy = (sy - H / 2) / view.scale + view.cy;
    return [wx / K, -wy];
  }

  function fitView(): void {
    const [minLon, minLat, maxLon, maxLat] = data!.bbox;
    const w = worldX(maxLon) - worldX(minLon);
    const h = worldY(minLat) - worldY(maxLat);
    const W = el.clientWidth || 800;
    const H = el.clientHeight || 500;
    view.scale = Math.min(W / w, H / h) * 0.96;
    view.cx = (worldX(minLon) + worldX(maxLon)) / 2;
    view.cy = (worldY(minLat) + worldY(maxLat)) / 2;
  }

  // ---- rendering ------------------------------------------------------------
  function css(name: string): string {
    return canvasEl.computedStyle(name);
  }

  // rAF-coalesced redraw — tiled editions stream tiles in, each firing onLoad;
  // coalesce so a viewport's worth of arrivals repaints once per frame.
  let drawScheduled = false;
  function scheduleDraw(): void {
    if (drawScheduled) return;
    drawScheduled = true;
    requestAnimationFrame(() => {
      drawScheduled = false;
      draw();
    });
  }

  // Adopt a freshly-loaded dataset and wire tile streaming → redraw.
  function adoptData(ds: AtlasData): void {
    data = ds;
    if (ds.tiled) ds.tiled.onLoad = scheduleDraw;
    for (const o of ds.overlays || []) o.src.onLoad = scheduleDraw;
  }

  function draw(): void {
    if (!ctx || !data) return;
    const d = data;
    const W = el.clientWidth;
    const H = el.clientHeight;
    ctx.clearRect(0, 0, W, H);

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
        const o = overlays[i];
        const arr = (o.src as unknown as Record<string, { length: number }>)[layer];
        if (o.provides.includes(layer) && arr.length) return o.src;
      }
      return null;
    };

    const land = css("--atlas-land") || "#dfe6cf";
    const water = css("--atlas-water") || "#bcd4e6";
    const border = css("--atlas-border") || "#8a9a6b";
    const road = css("--atlas-road") || "#c98a4b";
    const ink = css("--atlas-ink") || "#3a3a32";

    // water backdrop
    ctx.fillStyle = water;
    ctx.fillRect(0, 0, W, H);

    // global backdrop: land fill + faint country borders under the US detail.
    // Land comes from the finest overlay providing it, else the simple
    // whole-planet world.json layer.
    ctx.fillStyle = land;
    ctx.strokeStyle = border;
    ctx.lineWidth = 0.5;
    const landSrc = provider("land");
    if (landSrc) for (const f of landSrc.land) drawRings(f.rings, true);
    else if (d.world) for (const f of d.world.land) drawRings(f.rings, true);
    if (d.world) {
      ctx.lineWidth = 0.5;
      for (const f of d.world.countries) drawRings(f.rings, false);
    }

    // states (land fill + borders)
    ctx.fillStyle = land;
    ctx.strokeStyle = border;
    ctx.lineWidth = 1;
    for (const st of d.states) drawRings(st.rings, true);

    // county lines (only on the detailed disc, and only once zoomed in enough
    // to be legible) — thin hairlines under the road network.
    if (d.counties && view.scale > 80) {
      ctx.strokeStyle = border;
      ctx.lineWidth = 0.4;
      for (const co of d.counties) drawRings(co.rings, false);
    }

    // lakes/waterbodies punch water back through the land — the coarse world +
    // finer US lakes for context, then EVERY overlay's water polygons on top
    // (polygon water composes: a worldwide terrain lake and a regional NHD
    // waterbody are both correct; drawing both just refines the fill).
    ctx.fillStyle = water;
    ctx.strokeStyle = border;
    ctx.lineWidth = 0.6;
    if (d.world) for (const lk of d.world.lakes) drawRings(lk.rings, true);
    for (const lk of d.lakes) drawRings(lk.rings, true);
    for (const o of overlays)
      if (o.provides.includes("water")) for (const w of o.src.water) drawRings(w.rings, true);

    // rivers — line water does NOT compose (two sources double-stroke the same
    // river), so the finest loaded provider wins, else the coarse world set.
    const riverSrc = provider("rivers");
    const riverList = riverSrc ? riverSrc.rivers : d.world ? d.world.rivers : null;
    if (riverList && riverList.length) {
      ctx.strokeStyle = water;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.lineWidth = Math.max(0.6, Math.min(2, view.scale / 200));
      ctx.beginPath();
      for (const r of riverList) {
        const pts = r.pts;
        for (let i = 0; i < pts.length; i++) {
          const [sx, sy] = project(pts[i][0], pts[i][1]);
          if (i === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
      }
      ctx.stroke();
    }

    // highways — tiled editions carry a CFCC class per road (P primary / S
    // secondary / A arterial / L local / O other); draw the hierarchy minor-first
    // so major roads sit on top. The base/JSON maps have no class → one weight.
    const roadsToDraw = d.tiled ? d.tiled.roads : d.roads;
    ctx.strokeStyle = road;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    const baseW = Math.max(0.5, Math.min(2.4, view.scale / 70));
    const strokeRoads = (list: RoadFeature[], mul: number) => {
      ctx.lineWidth = baseW * mul;
      ctx.beginPath();
      for (const r of list) {
        const pts = r.pts;
        let started = false;
        for (let i = 0; i < pts.length; i++) {
          const [sx, sy] = project(pts[i][0], pts[i][1]);
          if (sx < -50 || sx > W + 50 || sy < -50 || sy > H + 50) {
            started = false;
            continue;
          }
          if (!started) {
            ctx.moveTo(sx, sy);
            started = true;
          } else ctx.lineTo(sx, sy);
        }
      }
      ctx.stroke();
    };
    if (d.tiled) {
      const groups: Record<string, RoadFeature[]> = { P: [], S: [], A: [], L: [], O: [], _: [] };
      for (const r of roadsToDraw) (groups[r.cls!] || groups._).push(r);
      const WMUL: Record<string, number> = { O: 0.5, L: 0.65, A: 0.9, _: 1, S: 1.4, P: 2 };
      for (const c of ["O", "L", "A", "_", "S", "P"])
        if (groups[c].length) strokeRoads(groups[c], WMUL[c]);
    } else {
      strokeRoads(roadsToDraw, 1);
    }

    drawRoute();
    drawCities(ink);
    drawPins(ink);
    drawRouteEndpoints();
  }

  function drawRings(rings: [number, number][][], fill: boolean): void {
    ctx.beginPath();
    for (const ring of rings) {
      for (let i = 0; i < ring.length; i++) {
        const [sx, sy] = project(ring[i][0], ring[i][1]);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.closePath();
    }
    if (fill) ctx.fill("evenodd");
    ctx.stroke();
  }

  function drawCities(ink: string): void {
    const W = el.clientWidth;
    const H = el.clientHeight;
    // declutter: walk biggest-first, keep labels that don't overlap
    const occupied: [number, number, number, number][] = [];
    ctx.font = "13px VT323, monospace";
    ctx.textBaseline = "middle";
    // label budget grows with zoom, capped so the O(n²) declutter stays cheap
    // at the much higher zoom levels
    const budget = Math.min(90, Math.round(8 + view.scale / 18));
    let labeled = 0;
    for (const c of data!.tiled ? data!.tiled!.cities : data!.cities) {
      const [sx, sy] = project(c.lon, c.lat);
      if (sx < 0 || sx > W || sy < 0 || sy > H) continue;
      // dot
      ctx.fillStyle = ink;
      const r = c.cap ? 3 : 2;
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fill();
      if (c.cap) {
        ctx.strokeStyle = ink;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(sx, sy, 5, 0, Math.PI * 2);
        ctx.stroke();
      }
      if (labeled >= budget) continue;
      const tw = ctx.measureText(c.name).width;
      const lx = sx + 5;
      const ly = sy - 7;
      const rect: [number, number, number, number] = [lx, ly - 7, tw, 14];
      if (occupied.some((o) => overlap(o, rect))) continue;
      occupied.push(rect);
      labeled++;
      ctx.fillStyle = "rgba(255,255,255,0.72)";
      ctx.fillRect(lx - 1, ly - 7, tw + 2, 14);
      ctx.fillStyle = ink;
      ctx.fillText(c.name, lx, ly);
    }
  }

  function overlap(
    a: [number, number, number, number],
    b: [number, number, number, number],
  ): boolean {
    return a[0] < b[0] + b[2] && a[0] + a[2] > b[0] && a[1] < b[1] + b[3] && a[1] + a[3] > b[1];
  }

  function drawPins(ink: string): void {
    for (const p of pins) {
      const [sx, sy] = project(p.lon, p.lat);
      // a little flag-on-a-pole pushpin
      ctx.strokeStyle = ink;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx, sy - 16);
      ctx.stroke();
      ctx.fillStyle = "#d23b3b";
      ctx.beginPath();
      ctx.moveTo(sx, sy - 16);
      ctx.lineTo(sx + 11, sy - 13);
      ctx.lineTo(sx, sy - 10);
      ctx.closePath();
      ctx.fill();
      if (p.label) {
        ctx.font = "13px VT323, monospace";
        ctx.textBaseline = "middle";
        const tw = ctx.measureText(p.label).width;
        ctx.fillStyle = "rgba(255,255,255,0.8)";
        ctx.fillRect(sx + 3, sy - 2, tw + 2, 14);
        ctx.fillStyle = ink;
        ctx.fillText(p.label, sx + 4, sy + 5);
      }
    }
  }

  function drawRoute(): void {
    if (!routePath) return;
    const coords = routePath.coords;
    ctx.strokeStyle = "#2b6cd4";
    ctx.lineWidth = 3.2;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.beginPath();
    for (let i = 0; i < coords.length; i++) {
      const [sx, sy] = project(coords[i][0], coords[i][1]);
      if (i === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    }
    ctx.stroke();
  }

  function drawRouteEndpoints(): void {
    routePts.forEach((p, i) => {
      const [sx, sy] = project(p.lon, p.lat);
      ctx.fillStyle = i === 0 ? "#2e9e4f" : "#d23b3b";
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(sx, sy, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#fff";
      ctx.font = "bold 12px VT323, monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(i === 0 ? "A" : "B", sx, sy + 1);
      ctx.textAlign = "left";
    });
  }

  // ---- routing (graph build/search is pure logic in store.ts) --------------
  function computeRoute(): void {
    if (routePts.length < 2) return;
    if (!graph) graph = buildRoadGraph(data!.roads);
    state.message.set("Calculating route…");
    // defer so the message paints before the (synchronous) search
    setTimeout(() => {
      const g = graph!;
      const a = nearestGraphNode(g, routePts[0].lon, routePts[0].lat);
      const b = nearestGraphNode(g, routePts[1].lon, routePts[1].lat);
      const res = a && b ? findRoute(g, a, b) : null;
      if (res) {
        // stitch the clicked endpoints onto the snapped network path
        routePath = {
          coords: [
            [routePts[0].lon, routePts[0].lat],
            ...res.coords,
            [routePts[1].lon, routePts[1].lat],
          ],
        };
        state.message.set(`Route: ${Math.round(res.miles).toLocaleString()} mi via highways`);
      } else {
        routePath = null;
        state.message.set("No highway route found between those points.");
      }
      draw();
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
    el.style.setProperty("cursor", m === "pan" ? "var(--cursor-grab)" : "var(--cursor-crosshair)");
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
    draw();
  }

  function resize(): void {
    const box = canvasEl.fitBackingToClientBox();
    ctx.setTransform(box.dpr, 0, 0, box.dpr, 0, 0);
    if (data) draw();
  }

  function wirePointer(): void {
    let dragging = false;
    let moved = false;
    let lastX = 0;
    let lastY = 0;

    onElementPointerStream(el, {
      capture: true,
      onDown: (p) => {
        dragging = true;
        moved = false;
        lastX = p.clientX;
        lastY = p.clientY;
        if (mode() === "pan") el.style.setProperty("cursor", "var(--cursor-grabbing)");
      },
      onMove: (p) => {
        if (data) {
          const r = canvasEl.clientRect();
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
          draw();
        }
      },
      onUp: (p) => {
        dragging = false;
        if (mode() === "pan") el.style.setProperty("cursor", "var(--cursor-grab)");
        if (!moved) {
          const r = canvasEl.clientRect();
          handleClick(p.clientX - r.left, p.clientY - r.top);
        }
      },
    });

    onElementWheel(el, (s) => {
      s.consume();
      const r = canvasEl.clientRect();
      zoomAt(s.x - r.left, s.y - r.top, s.dy < 0 ? 1.15 : 1 / 1.15);
    });
  }

  async function handleClick(sx: number, sy: number): Promise<void> {
    if (!data) return;
    const [lon, lat] = unproject(sx, sy);
    if (mode() === "pin") {
      const label = await promptDialog("Pushpin label", {
        title: "Drop Pushpin",
        defaultValue: "",
        okLabel: "Drop",
      });
      if (label === null) return;
      pins.push({ lon, lat, label: label.trim() });
      savePins();
      draw();
    } else if (mode() === "route") {
      if (routePts.length >= 2) {
        routePts = [];
        routePath = null;
      }
      routePts.push({ lon, lat });
      draw();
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
  async function openEditionMenu(x: number, y: number): Promise<void> {
    const installed = await installedEditionIds();
    const activeId = data?.edition || getActiveEditionId();
    // A not-yet-installed source shows a right-aligned download glyph
    // (installing happens on first pick, via the Setup wizard).
    const needsInstall = (has: boolean) => (has ? undefined : new Icon("download"));
    const items = [
      { header: "Roads" },
      ...(ROAD_SOURCES as SourceRow[]).map((s) => ({
        label: s.builtin ? s.label : `${s.label} — ${s.sub}`,
        indicator: "radio" as const,
        current: activeId === s.id,
        trailingIcon: s.builtin ? undefined : needsInstall(installed.has(s.id)),
        action: () => selectEdition(s.id),
      })),
      // No explicit separator here — a non-first .yore-context-menu-header
      // draws its own top border (css/yore-menu.css), so adding one doubles it.
      { header: "Overlays" },
      ...(await Promise.all(
        (OVERLAY_SOURCES as SourceRow[]).map(async (s) => {
          const has = await overlayInstalled(s.id);
          return {
            label: `${s.label} — ${s.sub}`,
            indicator: "check" as const,
            current: overlayEnabled(s.id) && has,
            trailingIcon: needsInstall(has),
            action: () => toggleOverlay(s.id),
          };
        }),
      )),
    ];
    openMenu({ x, y, items });
  }

  // Toggle a streamed overlay on/off by catalog id.
  async function toggleOverlay(id: string): Promise<void> {
    const meta = (OVERLAY_SOURCES as SourceRow[]).find((s) => s.id === id)!;
    if (overlayEnabled(id)) {
      disableOverlay(id);
      if (data && data.overlays) data.overlays = data.overlays.filter((o) => o.id !== id);
      state.message.set(`${meta.label} off.`);
      draw();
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
        rec.src.onLoad = scheduleDraw;
      }
      draw();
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
      graph = null; // road network changed — rebuild lazily on next route
      routePath = null;
      fitView();
      draw();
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
    draw();
  }

  function clearAll(): void {
    pins = [];
    routePts = [];
    routePath = null;
    savePins();
    state.message.set("Cleared.");
    draw();
  }

  // ---- boot -------------------------------------------------------------
  wirePointer();
  resizeDispose = observeElementSize(el, () => resize());

  loadActive()
    .then(async (d: unknown) => {
      adoptData(d as AtlasData);
      await loadPins();
      resize();
      fitView();
      draw();
      updateEditionButton();
    })
    .catch(() => state.message.set("Failed to load map data."));

  function onQuit(): void {
    if (resizeDispose) resizeDispose();
    resizeDispose = null;
  }

  return {
    setMode,
    zoomAt: (dir: "in" | "out") =>
      zoomAt(el.clientWidth / 2, el.clientHeight / 2, dir === "in" ? 1.4 : 1 / 1.4),
    clearAll,
    openEditionMenu,
    searchCities,
    searchEnter,
    goToCity,
    onQuit,
  };
}
