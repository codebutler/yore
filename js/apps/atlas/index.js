// Atlas — a road atlas of the continental US rendered to a 2D canvas. The base
// map is a single vendored data file (us.json, built from public-domain Natural
// Earth data by scripts/build-mapdata.mjs): ~330KB of simplified vector geometry
// fetched once, no tiles, no network.
//
// The dataset is resolved by ./data-source.js, which transparently upgrades to
// the optional, higher-resolution "Atlas Data" disc (issue #288) when the user
// installs it — every US state + territory, far more lakes/roads/places, read
// off the mounted volume. The renderer is agnostic to which backing is active.
//
// Four features: pan/zoom with decluttered city labels, pushpins (saved to the
// VFS), a highway route planner (Dijkstra over the road network, with mileage),
// and city search. Modes are chosen from the toolbar; the canvas is the scope.

import { importCss } from "../../css-import.js";
const styleSheet = importCss(import.meta.url, "./style.css");

import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { loadTemplate } from "../../template-loader.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { tooltip } from "../../tooltip.js";
import { promptDialog } from "../../dialog.js";
import * as vfs from "../../vfs/index.js";
import { openMenu } from "../../menu.js";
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
} from "./data-source.js";

const PINS_PATH = "/Home/Documents/Atlas Pushpins.json";

// Equirectangular projection: scale longitude by cos(midlat) so the lower-48
// keeps roughly true proportions. World units are degrees; y points down.
const K = Math.cos((38 * Math.PI) / 180);
const worldX = (lon) => lon * K;
const worldY = (lat) => -lat;

const EARTH_MI = 3958.8;
function haversine(aLon, aLat, bLon, bLat) {
  const toRad = Math.PI / 180;
  const dLat = (bLat - aLat) * toRad;
  const dLon = (bLon - aLon) * toRad;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(aLat * toRad) * Math.cos(bLat * toRad) * Math.sin(dLon / 2) ** 2;
  return EARTH_MI * 2 * Math.asin(Math.min(1, Math.sqrt(s)));
}

export function create() {
  let root = null;
  let canvas = null;
  let ctx = null;
  let data = null;
  let ro = null;

  const view = { scale: 1, cx: 0, cy: 0 }; // cx/cy = world coords at canvas center
  let mode = "pan";
  let pins = []; // { lon, lat, label }
  let routePts = []; // up to 2 { lon, lat }
  let routePath = null; // { coords:[[lon,lat]...], miles } | null
  let graph = null; // lazily built road network

  function atlasWin() {
    return getSingletonWindow("atlas");
  }
  function isVisible() {
    const w = atlasWin();
    return !!(w && !w.classList.contains("minimized"));
  }

  async function show() {
    const win = await mountWindow({
      app: "atlas",
      title: "Atlas",
      singleton: true,
      width: 820,
      height: 580,
      isolated: true,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/atlas/template.html", "tpl-atlas"),
      setup: wireUp,
    });
    showWindowGroup(win);
  }
  function hide() {
    const w = atlasWin();
    if (w) hideWindowGroup(w);
  }

  // ---- projection <-> screen ------------------------------------------------
  function project(lon, lat) {
    const W = canvas.clientWidth;
    const H = canvas.clientHeight;
    return [
      (worldX(lon) - view.cx) * view.scale + W / 2,
      (worldY(lat) - view.cy) * view.scale + H / 2,
    ];
  }
  function unproject(sx, sy) {
    const W = canvas.clientWidth;
    const H = canvas.clientHeight;
    const wx = (sx - W / 2) / view.scale + view.cx;
    const wy = (sy - H / 2) / view.scale + view.cy;
    return [wx / K, -wy];
  }

  function fitView() {
    const [minLon, minLat, maxLon, maxLat] = data.bbox;
    const w = worldX(maxLon) - worldX(minLon);
    const h = worldY(minLat) - worldY(maxLat);
    const W = canvas.clientWidth || 800;
    const H = canvas.clientHeight || 500;
    view.scale = Math.min(W / w, H / h) * 0.96;
    view.cx = (worldX(minLon) + worldX(maxLon)) / 2;
    view.cy = (worldY(minLat) + worldY(maxLat)) / 2;
  }

  // ---- rendering ------------------------------------------------------------
  function css(name) {
    return getComputedStyle(canvas).getPropertyValue(name).trim();
  }

  // rAF-coalesced redraw — tiled editions stream tiles in, each firing onLoad;
  // coalesce so a viewport's worth of arrivals repaints once per frame.
  let drawScheduled = false;
  function scheduleDraw() {
    if (drawScheduled) return;
    drawScheduled = true;
    requestAnimationFrame(() => {
      drawScheduled = false;
      draw();
    });
  }

  // Adopt a freshly-loaded dataset and wire tile streaming → redraw.
  function adoptData(ds) {
    data = ds;
    if (ds.tiled) ds.tiled.onLoad = scheduleDraw;
    for (const o of ds.overlays || []) o.src.onLoad = scheduleDraw;
  }

  function draw() {
    if (!ctx || !data) return;
    const W = canvas.clientWidth;
    const H = canvas.clientHeight;
    ctx.clearRect(0, 0, W, H);

    // Tiled editions (PMTiles): refresh the visible-tile set for this view —
    // collects loaded tiles into data.tiled.roads/.cities and lazy-loads the
    // rest (which trigger a redraw as they arrive).
    if (data.tiled) data.tiled.refresh(W, H, unproject);
    // Streamed overlays (terrain, hydro, future datasets): refresh each for
    // this view. `provider(layer)` picks the FINEST overlay (overlays are in
    // catalog coarse→fine order) that provides the layer AND has tiles loaded —
    // falling back to the coarse world.json backdrop otherwise, so streaming-in
    // never flashes empty ocean.
    const overlays = data.overlays || [];
    for (const o of overlays) o.src.refresh(W, H, unproject);
    const provider = (layer) => {
      for (let i = overlays.length - 1; i >= 0; i--) {
        const o = overlays[i];
        if (o.provides.includes(layer) && o.src[layer].length) return o.src;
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
    else if (data.world) for (const f of data.world.land) drawRings(f.rings, true);
    if (data.world) {
      ctx.lineWidth = 0.5;
      for (const f of data.world.countries) drawRings(f.rings, false);
    }

    // states (land fill + borders)
    ctx.fillStyle = land;
    ctx.strokeStyle = border;
    ctx.lineWidth = 1;
    for (const st of data.states) drawRings(st.rings, true);

    // county lines (only on the detailed disc, and only once zoomed in enough
    // to be legible) — thin hairlines under the road network.
    if (data.counties && view.scale > 80) {
      ctx.strokeStyle = border;
      ctx.lineWidth = 0.4;
      for (const co of data.counties) drawRings(co.rings, false);
    }

    // lakes/waterbodies punch water back through the land — the coarse world +
    // finer US lakes for context, then EVERY overlay's water polygons on top
    // (polygon water composes: a worldwide terrain lake and a regional NHD
    // waterbody are both correct; drawing both just refines the fill).
    ctx.fillStyle = water;
    ctx.strokeStyle = border;
    ctx.lineWidth = 0.6;
    if (data.world) for (const lk of data.world.lakes) drawRings(lk.rings, true);
    for (const lk of data.lakes) drawRings(lk.rings, true);
    for (const o of overlays)
      if (o.provides.includes("water")) for (const w of o.src.water) drawRings(w.rings, true);

    // rivers — line water does NOT compose (two sources double-stroke the same
    // river), so the finest loaded provider wins, else the coarse world set.
    const riverSrc = provider("rivers");
    const riverList = riverSrc ? riverSrc.rivers : data.world ? data.world.rivers : null;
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
    const roadsToDraw = data.tiled ? data.tiled.roads : data.roads;
    ctx.strokeStyle = road;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    const baseW = Math.max(0.5, Math.min(2.4, view.scale / 70));
    const strokeRoads = (list, mul) => {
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
    if (data.tiled) {
      const groups = { P: [], S: [], A: [], L: [], O: [], _: [] };
      for (const r of roadsToDraw) (groups[r.cls] || groups._).push(r);
      const WMUL = { O: 0.5, L: 0.65, A: 0.9, _: 1, S: 1.4, P: 2 };
      for (const c of ["O", "L", "A", "_", "S", "P"])
        if (groups[c].length) strokeRoads(groups[c], WMUL[c]);
    } else {
      strokeRoads(roadsToDraw, 1);
    }

    drawRoute(road, ink);
    drawCities(ink);
    drawPins(ink);
    drawRouteEndpoints();
  }

  function drawRings(rings, fill) {
    const W = canvas.clientWidth;
    const H = canvas.clientHeight;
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
    void W;
    void H;
  }

  function drawCities(ink) {
    const W = canvas.clientWidth;
    const H = canvas.clientHeight;
    // declutter: walk biggest-first, keep labels that don't overlap
    const occupied = [];
    ctx.font = "13px VT323, monospace";
    ctx.textBaseline = "middle";
    // label budget grows with zoom, capped so the O(n²) declutter stays cheap
    // at the much higher zoom levels
    const budget = Math.min(90, Math.round(8 + view.scale / 18));
    let labeled = 0;
    for (const c of data.tiled ? data.tiled.cities : data.cities) {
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
      const rect = [lx, ly - 7, tw, 14];
      if (occupied.some((o) => overlap(o, rect))) continue;
      occupied.push(rect);
      labeled++;
      ctx.fillStyle = "rgba(255,255,255,0.72)";
      ctx.fillRect(lx - 1, ly - 7, tw + 2, 14);
      ctx.fillStyle = ink;
      ctx.fillText(c.name, lx, ly);
    }
  }

  function overlap(a, b) {
    return a[0] < b[0] + b[2] && a[0] + a[2] > b[0] && a[1] < b[1] + b[3] && a[1] + a[3] > b[1];
  }

  function drawPins(ink) {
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

  function drawRoute(road, ink) {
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
    void road;
    void ink;
  }

  function drawRouteEndpoints() {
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

  // ---- routing graph --------------------------------------------------------
  function buildGraph() {
    // Merge road vertices that round to the same ~1km cell into shared nodes so
    // separate road features that meet at a junction connect in the graph.
    const key = (lon, lat) => `${lon.toFixed(2)},${lat.toFixed(2)}`;
    const nodes = new Map(); // key -> { lon, lat, edges:[{to,w}] }
    const nodeOf = (lon, lat) => {
      const k = key(lon, lat);
      let n = nodes.get(k);
      if (!n) {
        n = { lon, lat, edges: [] };
        nodes.set(k, n);
      }
      return k;
    };
    for (const r of data.roads) {
      const pts = r.pts;
      for (let i = 1; i < pts.length; i++) {
        const ak = nodeOf(pts[i - 1][0], pts[i - 1][1]);
        const bk = nodeOf(pts[i][0], pts[i][1]);
        if (ak === bk) continue;
        const a = nodes.get(ak);
        const b = nodes.get(bk);
        const w = haversine(a.lon, a.lat, b.lon, b.lat);
        a.edges.push({ to: bk, w });
        b.edges.push({ to: ak, w });
      }
    }
    graph = { nodes };
  }

  function nearestNode(lon, lat) {
    let best = null;
    let bestD = Infinity;
    for (const [k, n] of graph.nodes) {
      const d = (n.lon - lon) ** 2 + (n.lat - lat) ** 2;
      if (d < bestD) {
        bestD = d;
        best = k;
      }
    }
    return best;
  }

  function dijkstra(startKey, goalKey) {
    const dist = new Map();
    const prev = new Map();
    dist.set(startKey, 0);
    // simple lazy-deletion priority queue
    const pq = [[0, startKey]];
    const visited = new Set();
    while (pq.length) {
      let mi = 0;
      for (let i = 1; i < pq.length; i++) if (pq[i][0] < pq[mi][0]) mi = i;
      const [d, k] = pq.splice(mi, 1)[0];
      if (visited.has(k)) continue;
      visited.add(k);
      if (k === goalKey) break;
      const node = graph.nodes.get(k);
      for (const e of node.edges) {
        if (visited.has(e.to)) continue;
        const nd = d + e.w;
        if (nd < (dist.get(e.to) ?? Infinity)) {
          dist.set(e.to, nd);
          prev.set(e.to, k);
          pq.push([nd, e.to]);
        }
      }
    }
    if (!dist.has(goalKey)) return null;
    const coords = [];
    let cur = goalKey;
    while (cur) {
      const n = graph.nodes.get(cur);
      coords.push([n.lon, n.lat]);
      cur = prev.get(cur);
    }
    coords.reverse();
    return { coords, miles: dist.get(goalKey) };
  }

  function computeRoute() {
    if (routePts.length < 2) return;
    if (!graph) buildGraph();
    setMsg("Calculating route…");
    // defer so the message paints before the (synchronous) search
    setTimeout(() => {
      const a = nearestNode(routePts[0].lon, routePts[0].lat);
      const b = nearestNode(routePts[1].lon, routePts[1].lat);
      const res = a && b ? dijkstra(a, b) : null;
      if (res) {
        // stitch the clicked endpoints onto the snapped network path
        routePath = {
          coords: [
            [routePts[0].lon, routePts[0].lat],
            ...res.coords,
            [routePts[1].lon, routePts[1].lat],
          ],
        };
        setMsg(`Route: ${Math.round(res.miles).toLocaleString()} mi via highways`);
      } else {
        routePath = null;
        setMsg("No highway route found between those points.");
      }
      draw();
    }, 16);
  }

  // ---- pushpins persistence -------------------------------------------------
  async function loadPins() {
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
  async function savePins() {
    try {
      await vfs.write(PINS_PATH, { type: "note", body: JSON.stringify(pins), creator: "atlas" });
    } catch (err) {
      console.warn("maps: could not save pushpins", err);
    }
  }

  // ---- UI wiring ------------------------------------------------------------
  function setMode(m) {
    mode = m;
    root
      .querySelectorAll(".atlas-mode")
      .forEach((b) => b.classList.toggle("is-active", b.dataset.mode === m));
    canvas.style.cursor = m === "pan" ? "var(--cursor-grab)" : "var(--cursor-crosshair)";
    setMsg(
      m === "pin"
        ? "Click the map to drop a pushpin."
        : m === "route"
          ? "Click a start, then a destination."
          : "",
    );
  }
  function setMsg(t) {
    const el = root.querySelector(".atlas-msg");
    if (el) el.textContent = t || "";
  }
  function setCoords(lon, lat) {
    const el = root.querySelector(".atlas-coords");
    if (el)
      el.textContent = `${Math.abs(lat).toFixed(3)}°${lat >= 0 ? "N" : "S"}  ${Math.abs(lon).toFixed(3)}°${lon >= 0 ? "E" : "W"}`;
  }

  function zoomAt(sx, sy, factor) {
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

  function wireUp(win, contentRoot) {
    root = contentRoot;
    canvas = root.querySelector(".atlas-canvas");
    ctx = canvas.getContext("2d");

    root.querySelectorAll("[data-tip]").forEach((el) => tooltip(el, el.dataset.tip));
    root
      .querySelectorAll(".atlas-mode")
      .forEach((b) => b.addEventListener("click", () => setMode(b.dataset.mode)));
    root
      .querySelectorAll(".atlas-zoom")
      .forEach((b) =>
        b.addEventListener("click", () =>
          zoomAt(
            canvas.clientWidth / 2,
            canvas.clientHeight / 2,
            b.dataset.z === "in" ? 1.4 : 1 / 1.4,
          ),
        ),
      );
    root.querySelector(".atlas-clear").addEventListener("click", () => {
      pins = [];
      routePts = [];
      routePath = null;
      savePins();
      setMsg("Cleared.");
      draw();
    });
    wireSearch();
    wirePointer();
    wireEditions();

    ro = new ResizeObserver(() => resize());
    ro.observe(root.querySelector(".atlas-stage"));

    loadActive()
      .then(async (d) => {
        adoptData(d);
        await loadPins();
        resize();
        fitView();
        draw();
        updateEditionButton();
      })
      .catch(() => setMsg("Failed to load map data."));
    void win;
  }

  // ---- editions (the optional disc "shelf") ---------------------------------
  // One toolbar button opens a menu: the vendored Base map plus each edition
  // disc (Detailed/Natural Earth + the vintage TIGER years). Picking an edition
  // installs its disc on demand, mounts it, and switches the map.
  function updateEditionButton() {
    const btn = root && root.querySelector(".atlas-detail");
    if (!btn) return;
    const active = data && data.detailed;
    btn.classList.toggle("is-active", !!active);
    tooltip(btn, "Map layers");
  }

  // The layers menu is generated straight from the LAYER_SOURCES catalog: a
  // "Roads" radio group (mutually exclusive network sources — the shared
  // land/water base always stays underneath) and a checkable "Overlays" group.
  // A future dataset (another country's roads or hydrography) shows up here by
  // adding a catalog row — no menu code changes.
  function wireEditions() {
    const btn = root.querySelector(".atlas-detail");
    if (!btn) return;
    btn.addEventListener("click", async () => {
      const installed = await installedEditionIds();
      const activeId = data?.edition || getActiveEditionId();
      // A not-yet-installed source shows a right-aligned download glyph
      // (installing happens on first pick, via the Setup wizard).
      const needsInstall = (has) => (has ? undefined : "px-download");
      const items = [
        { header: "Roads" },
        ...ROAD_SOURCES.map((s) => ({
          label: s.builtin ? s.label : `${s.label} — ${s.sub}`,
          indicator: "radio",
          current: activeId === s.id,
          trailingIcon: s.builtin ? undefined : needsInstall(installed.has(s.id)),
          action: () => selectEdition(s.id),
        })),
        // No explicit separator here — a non-first .cb-context-menu-header
        // draws its own top border (css/cb-menu.css), so adding one doubles it.
        { header: "Overlays" },
        ...(await Promise.all(
          OVERLAY_SOURCES.map(async (s) => {
            const has = await overlayInstalled(s.id);
            return {
              label: `${s.label} — ${s.sub}`,
              indicator: "check",
              current: overlayEnabled(s.id) && has,
              trailingIcon: needsInstall(has),
              action: () => toggleOverlay(s.id),
            };
          }),
        )),
      ];
      const r = btn.getBoundingClientRect();
      openMenu({ x: r.left, y: r.bottom, items });
    });
  }

  // Toggle a streamed overlay on/off by catalog id.
  async function toggleOverlay(id) {
    const meta = OVERLAY_SOURCES.find((s) => s.id === id);
    if (overlayEnabled(id)) {
      disableOverlay(id);
      if (data && data.overlays) data.overlays = data.overlays.filter((o) => o.id !== id);
      setMsg(`${meta.label} off.`);
      draw();
      return;
    }
    try {
      setMsg(`Loading ${meta.label.toLowerCase()}…`);
      const rec = await installOverlay(id); // Setup wizard if not yet installed
      if (data) {
        // Splice at the catalog position so coarse→fine provider order holds.
        const order = (x) => OVERLAY_SOURCES.findIndex((s) => s.id === x.id);
        data.overlays = [...(data.overlays || []), rec].sort((a, b) => order(a) - order(b));
        rec.src.onLoad = scheduleDraw;
      }
      draw();
      setMsg(`${meta.label} on.`);
    } catch (err) {
      if (err instanceof CancelError) {
        setMsg("");
        return;
      }
      console.warn(`atlas: ${id} overlay load failed`, err);
      setMsg(`Could not load ${meta.label.toLowerCase()}.`);
    }
  }

  async function selectEdition(id) {
    if (id === (data?.edition || "base")) return;
    try {
      setMsg("Loading roads…");
      const ds = await loadEdition(id);
      adoptData(ds);
      graph = null; // road network changed — rebuild lazily on next route
      routePath = null;
      fitView();
      draw();
      updateEditionButton();
      const label = ROAD_SOURCES.find((s) => s.id === id)?.label || id;
      setMsg(`${label} loaded.`);
    } catch (err) {
      if (err instanceof CancelError) {
        setMsg("");
        return;
      }
      console.warn("atlas: edition load failed", err);
      setMsg("Could not load that edition.");
    }
  }

  function resize() {
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (data) draw();
  }

  function wirePointer() {
    let dragging = false;
    let moved = false;
    let lastX = 0;
    let lastY = 0;

    canvas.addEventListener("pointerdown", (e) => {
      dragging = true;
      moved = false;
      lastX = e.offsetX;
      lastY = e.offsetY;
      if (mode === "pan") canvas.style.cursor = "var(--cursor-grabbing)";
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener("pointermove", (e) => {
      if (data) {
        const [lon, lat] = unproject(e.offsetX, e.offsetY);
        setCoords(lon, lat);
      }
      if (!dragging) return;
      const dx = e.offsetX - lastX;
      const dy = e.offsetY - lastY;
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) moved = true;
      if (mode === "pan" && moved) {
        view.cx -= dx / view.scale;
        view.cy -= dy / view.scale;
        lastX = e.offsetX;
        lastY = e.offsetY;
        draw();
      }
    });
    canvas.addEventListener("pointerup", (e) => {
      dragging = false;
      if (mode === "pan") canvas.style.cursor = "var(--cursor-grab)";
      if (!moved) handleClick(e.offsetX, e.offsetY);
    });
    canvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        zoomAt(e.offsetX, e.offsetY, e.deltaY < 0 ? 1.15 : 1 / 1.15);
      },
      { passive: false },
    );
  }

  async function handleClick(sx, sy) {
    if (!data) return;
    const [lon, lat] = unproject(sx, sy);
    if (mode === "pin") {
      const label = await promptDialog("Pushpin label", {
        title: "Drop Pushpin",
        defaultValue: "",
        okLabel: "Drop",
      });
      if (label === null) return;
      pins.push({ lon, lat, label: label.trim() });
      savePins();
      draw();
    } else if (mode === "route") {
      if (routePts.length >= 2) {
        routePts = [];
        routePath = null;
      }
      routePts.push({ lon, lat });
      draw();
      if (routePts.length === 2) computeRoute();
      else setMsg("Now click a destination.");
    }
  }

  function wireSearch() {
    const input = root.querySelector(".atlas-search-input");
    const suggest = root.querySelector(".atlas-suggest");
    const render = (matches) => {
      if (!matches.length) {
        suggest.hidden = true;
        suggest.innerHTML = "";
        return;
      }
      suggest.innerHTML = "";
      for (const c of matches) {
        const row = document.createElement("div");
        row.className = "atlas-suggest-row";
        row.textContent = c.state ? `${c.name}, ${c.state}` : c.name;
        row.addEventListener("click", () => {
          goToCity(c);
          input.value = c.name;
          suggest.hidden = true;
        });
        suggest.appendChild(row);
      }
      suggest.hidden = false;
    };
    input.addEventListener("input", () => {
      if (!data) return;
      const q = input.value.trim().toLowerCase();
      if (q.length < 2) return render([]);
      const matches = data.cities
        .filter((c) => c.name.toLowerCase().includes(q))
        .sort((a, b) => b.pop - a.pop)
        .slice(0, 8);
      render(matches);
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && data) {
        const q = input.value.trim().toLowerCase();
        const hit = data.cities
          .filter((c) => c.name.toLowerCase().includes(q))
          .sort((a, b) => b.pop - a.pop)[0];
        if (hit) {
          goToCity(hit);
          suggest.hidden = true;
        }
      } else if (e.key === "Escape") {
        suggest.hidden = true;
      }
    });
    input.addEventListener("blur", () => setTimeout(() => (suggest.hidden = true), 150));
  }

  function goToCity(c) {
    view.scale = Math.max(view.scale, 220);
    view.cx = worldX(c.lon);
    view.cy = worldY(c.lat);
    setMsg(`${c.name}${c.state ? ", " + c.state : ""} — pop. ${c.pop.toLocaleString()}`);
    draw();
  }

  function onQuit() {
    if (ro) ro.disconnect();
    ro = null;
  }

  return { show, hide, isVisible, onQuit };
}
