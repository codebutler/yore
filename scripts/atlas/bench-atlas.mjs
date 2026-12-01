// Atlas pan/zoom benchmark (Foundations task 2: measure before fixing).
//
//   bun scripts/atlas/bench-atlas.mjs --url http://localhost:8801 [--session atlas-bench]
//        [--out bench.json] [--only pan-sweep-base,zoom-sweep-base] [--detailed-fixture]
//        [--fixture /test-fixtures/atlas-1992-ct-street.iso]
//
// Drives a real browser through agent-browser (it supplies the session and the
// CDP endpoint; the steps themselves are raw CDP input, because
// `agent-browser mouse wheel` never reaches the page and synthetic drags often
// do not fire). Every scenario starts from a fresh navigation with
// `yore.atlas.perfDebug=1` and `yore.canvas.clockDebug=1`, then runs a FIXED
// input sequence (fixed drag paths, fixed wheel counts), so two revisions are
// comparable.
//
// What is measured, per scenario window:
//   - the draw recorder (apps/atlas/perf.ts, polled from `yoreAtlasPerf.dump()`
//     every 30 ms and de-duplicated by start time): draws, p50/p95/max of the
//     main-thread draw time, longestMain, and the worker's paint time p95
//     (parsed from the `[atlas-perf] paint` console lines; it times Painter
//     command RECORDING in the worker, not the GPU flush);
//   - page long tasks (PerformanceObserver "longtask", > 50 ms) — works on any
//     revision, so it is the one number comparable with a revision that has no
//     recorder;
//   - the page's rAF clock (`yoreFrameClock`): frames in the window, gap p95/max
//     and stalls >= 250 ms. There is no "frames shown" counter, so "shown÷drawn"
//     is reported as rAF frames and stalls alongside the drawn count.
//
// A scenario that recorded ZERO draws fails the run (exit 1): a harness that
// saw nothing must not report a pass (.claude/rules/freeze-diagnosis.md). On a
// revision with no recorder (`yoreAtlasPerf` missing) draw columns are blank
// and the run is labelled `recorder: false`; only long tasks and rAF count.
//
// `tiger-route` plans Middletown → Old Saybrook on the 1992 TIGER fixture with
// the Itinerary open, prints the plan's page round trip and the worker's own
// search time (routeMs/workerMs columns), then pans at the route's zoom.
//
// Headless numbers are software-GL numbers: the environment (renderer, cores,
// dpr, GL vendor) is printed with every table.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** @param {string} name
 * @param {string} fallback */
function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  const v = i >= 0 ? process.argv[i + 1] : undefined;
  // --browser-args takes Chromium flags, which start with "--" themselves.
  return v && (name === "browser-args" || !v.startsWith("--")) ? v : fallback;
}
const BASE = arg("url", "").replace(/\/$/, "");
if (!BASE) {
  console.error("usage: bench-atlas.mjs --url <base> [--session <id>] [--out <json>]");
  process.exit(2);
}
const SESSION = arg("session", "atlas-bench");
const OUT = arg("out", "");
const ONLY = arg("only", "").split(",").filter(Boolean);
const DETAILED_FIXTURE = process.argv.includes("--detailed-fixture");
// Reproduction axes: Chromium launch args (e.g. "--force-device-scale-factor=2"
// or "--enable-features=CanvasDrawElement" for the html-in-canvas compositor),
// the page viewport, the Atlas window size, dark mode, and repeats.
const BROWSER_ARGS = arg("browser-args", "");
const VIEWPORT = arg("viewport", "");
const ATLAS_SIZE = arg("atlas-size", "");
const DARK = process.argv.includes("--dark");
// --renderer skia opens the desktop on the browser Skia renderer.
const RENDERER = arg("renderer", "");
const QUERY = `?user=Bench&saver=0&welcome=0${RENDERER ? `&renderer=${RENDERER}` : ""}`;
// --dpr N emulates the device scale through CDP (agent-browser's own viewport
// override wins over Chromium's --force-device-scale-factor); with --viewport.
// --set key=value[,key=value] adds localStorage entries before boot (A/B toggles).
const EXTRA_STORAGE = arg("set", "")
  .split(",")
  .filter(Boolean)
  .map((kv) => kv.split("="));
// --shot <prefix> saves the Atlas window after warm-up as <prefix>-<scenario>.png
// (the same state on every revision, for before/after comparisons).
const SHOT = arg("shot", "");
const DPR = Number(arg("dpr", "0")) || 0;
// --raw keeps every draw record and canvas frame in the JSON (for time series).
const RAW = process.argv.includes("--raw");
// --end-rebuild makes the end shot a full build of the settled view (a
// "zoom" draw to the same place) instead of whatever the last pan reused,
// so two revisions' end shots compare the same kind of frame.
const END_REBUILD = process.argv.includes("--end-rebuild");
const REPEAT = Math.max(1, Number(arg("repeat", "1")) || 1);

// agent-browser must run from the repo (an unpinned global one starts a second daemon).
/** @param {...string} args */
function ab(...args) {
  const r = spawnSync("bunx", ["agent-browser", "--session", SESSION, ...args], {
    cwd: REPO,
    encoding: "utf8",
  });
  if (r.status !== 0) throw new Error(`agent-browser ${args.join(" ")}: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}

/** @param {number} ms
 * @returns {Promise<void>} */
const sleep = (ms) =>
  new Promise((r) => {
    setTimeout(r, ms);
  });

// ---------------------------------------------------------------- CDP client
/** A CDP message: a reply (`id`) or an event (`method`).
 * @typedef {{id?: number, method?: string, params?: {args?: {value?: string | number | boolean}[]}, error?: {message: string}, result?: unknown}} CdpMessage */
/** @typedef {{exceptionDetails?: {text: string, exception?: {description?: string}}, result: {value?: unknown}}} EvalReply */
class Cdp {
  /** @param {string} url */
  constructor(url) {
    this.ws = new WebSocket(url);
    this.id = 0;
    /** @type {Map<number, {res: (value: unknown) => void, rej: (error: Error) => void}>} */
    this.pending = new Map();
    /** @type {((m: CdpMessage) => void)[]} */
    this.listeners = [];
    /** @type {Promise<void>} */
    this.ready = new Promise((res, rej) => {
      this.ws.onopen = () => {
        res();
      };
      this.ws.onerror = () => {
        rej(new Error("cdp websocket error"));
      };
    });
    this.ws.onmessage = (ev) => {
      const m = /** @type {CdpMessage} */ (JSON.parse(String(ev.data)));
      const waiting = m.id === undefined ? undefined : this.pending.get(m.id);
      if (m.id !== undefined && waiting) {
        this.pending.delete(m.id);
        if (m.error) waiting.rej(new Error(m.error.message));
        else waiting.res(m.result);
      } else if (m.method) for (const l of this.listeners) l(m);
    };
  }
  /** @param {string} method
   * @param {Record<string, unknown>} [params]
   * @returns {Promise<unknown>} */
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((res, rej) => this.pending.set(id, { res, rej }));
  }
  /** @param {(m: CdpMessage) => void} fn */
  on(fn) {
    this.listeners.push(fn);
  }
  /** @param {string} expression
   * @returns {Promise<unknown>} */
  async eval(expression) {
    const r = /** @type {EvalReply} */ (
      await this.send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
      })
    );
    if (r.exceptionDetails) {
      throw new Error(
        `eval failed: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`,
      );
    }
    return r.result.value;
  }
  close() {
    this.ws.close();
  }
}

async function connect() {
  const browserWs = ab("get", "cdp-url");
  const http = browserWs.replace(/^ws/, "http").replace(/\/devtools\/.*$/, "");
  const pages = /** @type {{type: string, url: string, webSocketDebuggerUrl: string}[]} */ (
    await (await fetch(`${http}/json`)).json()
  );
  const page = pages.find((p) => p.type === "page" && p.url.startsWith(BASE));
  if (!page) throw new Error(`no page at ${BASE} in session ${SESSION}`);
  const cdp = new Cdp(page.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  return cdp;
}

// ------------------------------------------------- in-page instrumentation
// Runs before every document. Storage first (Atlas reads its flags when its
// view is built), then: a long-task log, and a poller that copies every draw
// record the recorder holds (the last 50, polled faster than 50 draws land)
// into a Map keyed by start time.
/** @typedef {(cdp: Cdp) => Promise<void>} Step */
/** A scenario's run; it may add its own numbers to the result.
 * @typedef {(cdp: Cdp) => Promise<void | Record<string, unknown>>} Run */
/** @typedef {{name: string, run: Run, storage?: Record<string, string>, edition?: string, overlays?: string[], needs?: string[], optional?: string, warm?: Step, check?: Step, wholeOpen?: boolean, endShot?: boolean, noDraws?: boolean, skip?: string}} Scenario */
/** @param {Scenario} scenario */
function bootScript(scenario) {
  return `(() => {
    try {
      const set = (k, v) => localStorage.setItem(k, v);
      set("yore.atlas.perfDebug", "1");
      set("yore.atlas.panDebug", "1");
      set("yore.canvas.clockDebug", "1");
      set("yore.canvas.frameStats", "1");
      set("yore.boot.mobileWarningDismissed", "1");
      set("yore.atlas.edition", ${JSON.stringify(scenario.edition ?? "base")});
      localStorage.removeItem("yore.atlas.map"); // the edition above is read only when no map choice is stored
      for (const id of ["atlas-terrain", "atlas-hydro", "atlas-places", "atlas-businesses", "atlas-history"])
        set("yore.atlas.overlay." + id, ${JSON.stringify(scenario.overlays ?? [])}.includes(id) ? "1" : "0");
      set("yore.colorScheme", "automatic");
      for (const [k, v] of ${JSON.stringify(Object.entries(scenario.storage ?? {}))}) set(k, v);
      for (const [k, v] of ${JSON.stringify(EXTRA_STORAGE)}) set(k, v);
    } catch {}
    const w = window;
    const fetch0 = w.fetch.bind(w);
    // The channel resolver tries R2 first; offline it falls back to the installed disc.
    w.fetch = (u, x) => String(u).includes("workers.dev") ? Promise.reject(new Error("offline")) : fetch0(u, x);
    w.__bench = { long: [], recs: new Map(), t0: performance.now() };
    try {
      new PerformanceObserver((l) => {
        for (const e of l.getEntries()) w.__bench.long.push({ at: e.startTime, ms: e.duration });
      }).observe({ type: "longtask", buffered: true });
    } catch {}
    setInterval(() => {
      const p = w.yoreAtlasPerf;
      if (!p) return;
      const d = p.dump();
      const recs = d.records || d.last || [];
      for (const r of recs) w.__bench.recs.set(r.at, r);
    }, 30);
  })()`;
}

const SHAPE = `(() => {
  const d = window.yoreAtlasPerf ? window.yoreAtlasPerf.dump() : null;
  const s = d ? (d.summary || d) : null;
  return d ? { draws: s.draws, paintP95: s.paintP95 } : null;
})()`;

// ----------------------------------------------------------------- fixtures
const FIXTURE_SET = arg("fixture", "") !== "";
/** @type {Set<string>} */
const replaced = new Set();
/** @type {Partial<Record<string, string>>} */
const FIXTURES = {
  // --fixture <path> swaps the 1992 TIGER disc; a path the dev server serves.
  "atlas-1992": arg("fixture", "/test-fixtures/atlas-1992-ct-street.iso"),
  "atlas-terrain": "/test-fixtures/atlas-terrain-sample.iso",
  "atlas-hydro": "/test-fixtures/atlas-hydro-sample.iso",
  "atlas-data": "/test-fixtures/atlas-data.iso",
  // Connecticut overlays: the ladder's default centre (Hartford) is inside them.
  "atlas-places": "/test-fixtures/atlas-places-ct.iso",
  "atlas-businesses": "/test-fixtures/atlas-businesses-ct.iso",
  "atlas-history": "/test-fixtures/atlas-history-ct.iso",
};

/** Install a fixture disc under the package's real identity (offline, no R2).
 * @param {Cdp} cdp
 * @param {string} pkgId */
async function ensureFixture(cdp, pkgId) {
  // A --fixture disc replaces whatever this profile installed before, once a run.
  const replace = pkgId === "atlas-1992" && FIXTURE_SET && !replaced.has(pkgId);
  replaced.add(pkgId);
  return cdp.eval(`(async () => {
    const vfs = await import("/sdk/system/files.ts");
    const iso = "/Home/Library/packages/Discs/${pkgId}.iso";
    if (await vfs.stat(iso)) {
      if (!${JSON.stringify(replace)}) return "present";
      await vfs.remove(iso);
    }
    const { installCore } = await import("/sdk/system/packages/internal/install.ts");
    const { verifyBytes, sha256Hex } = await import("/sdk/system/packages/internal/verify.ts");
    const { mountIso, ejectIso } = await import("/sdk/system/files/internal/iso-mount.ts");
    const { getPackage } = await import("/sdk/system/packages/internal/registry.ts");
    const reg = getPackage(${JSON.stringify(pkgId)});
    const url = location.origin + ${JSON.stringify(FIXTURES[pkgId])};
    const buf = new Uint8Array(await (await fetch(url)).arrayBuffer());
    const entry = { pkgId: ${JSON.stringify(pkgId)}, title: reg.title, isoName: reg.isoName, url,
      bytes: buf.length, sha256: await sha256Hex(buf), version: reg.version, volumeName: reg.volumeName };
    const mkdirp = async (d) => { let c = ""; for (const x of d.split("/").filter(Boolean)) { c += "/" + x; if (!(await vfs.stat(c))) await vfs.mkdir(c); } };
    const ui = {
      async chooseComponents(o) { return o.components.map((c) => c.pkgId); },
      begin: () => ({ signal: new AbortController().signal }),
      progress() {}, async fail() { return "cancel"; }, async confirmUpdate() { return "update"; }, async finish() {},
    };
    ejectIso(await installCore(entry, { stat: vfs.stat, mkdirp, write: vfs.write, mountIso, verify: verifyBytes, ui }));
    return "installed";
  })()`);
}

// --------------------------------------------------------------- input steps
/** @typedef {{x: number, y: number, w: number, h: number}} Rect */
/** @param {Cdp} cdp */
async function atlasRect(cdp) {
  // DOM renderer: the window element; Skia (no DOM): the window's frame.
  const r = /** @type {Rect | null} */ (
    await cdp.eval(`(async () => {
    const w = document.querySelector('.yore-window[app="atlas"]');
    if (w) {
      const b = w.getBoundingClientRect();
      return { x: b.x, y: b.y, w: b.width, h: b.height };
    }
    const win = (await import("/sdk/system/apps.ts")).appWindows("atlas")[0];
    if (!win) return null;
    const f = win.rect();
    return { x: f.left, y: f.top, w: f.width, h: f.height };
  })()`)
  );
  if (!r) throw new Error("atlas window not found");
  return r;
}

/** @param {Cdp} cdp
 * @param {string} type
 * @param {number} x
 * @param {number} y
 * @param {{buttons?: number}} [extra] */
async function mouse(cdp, type, x, y, extra = {}) {
  await cdp.send("Input.dispatchMouseEvent", {
    type,
    x,
    y,
    button: type === "mouseMoved" && !extra.buttons ? "none" : "left",
    buttons: extra.buttons ?? 0,
    clickCount: 1,
    ...extra,
  });
}

/** A square drag loop: 3 laps x 4 legs x 40 moves of 10 px, 16 ms apart.
 * @param {Cdp} cdp */
async function panSweep(cdp) {
  const r = await atlasRect(cdp);
  const cx = Math.round(r.x + r.w / 2);
  const cy = Math.round(r.y + r.h / 2);
  let x = cx;
  let y = cy;
  await mouse(cdp, "mouseMoved", x, y);
  await mouse(cdp, "mousePressed", x, y, { buttons: 1 });
  /** @type {[number, number][]} */
  const legs = [
    [10, 0],
    [0, 10],
    [-10, 0],
    [0, -10],
  ];
  for (let lap = 0; lap < 3; lap++)
    for (const [dx, dy] of legs)
      for (let i = 0; i < 40; i++) {
        x += dx;
        y += dy;
        await mouse(cdp, "mouseMoved", x, y, { buttons: 1 });
        await sleep(16);
      }
  await mouse(cdp, "mouseReleased", x, y);
}

/** Plans San Francisco → Denver → Chicago through the Directions panel's
 *  controller (the same calls its rows and Get Directions make), waits for
 *  the route, fits it, then runs the pan sweep with the route on the map.
 *  The plan's round trip (worker time included) is printed on its own.
 * @param {Cdp} cdp */
async function routeOpen(cdp) {
  const res = /** @type {{ms: number, miles: number}} */ (
    await cdp.eval(`(async () => {
    const apps = await import("/sdk/system/apps.ts");
    const c = (await apps.loadAppModule("atlas")).active().context;
    const { candidates } = await import("/apps/atlas/search-index.ts");
    const wait = async (fn, what) => {
      const t = Date.now();
      while (!fn()) {
        if (Date.now() - t > 60000) throw new Error("route-open: no " + what);
        await new Promise((r) => setTimeout(r, 50));
      }
    };
    await wait(() => c.index.get(), "search index");
    const idx = c.index.get();
    const rows = c.stops.stops.get();
    const third = rows.length < 3 ? c.stops.add(rows.length) : rows[2].id;
    const ids = [rows[0].id, rows[1].id, third];
    ["San Francisco", "Denver", "Chicago"].forEach((q, i) => c.stops.choose(ids[i], candidates(idx, q)[0]));
    const t0 = performance.now();
    c.directions.getDirections();
    await wait(() => c.plan.get(), "plan");
    const ms = performance.now() - t0;
    c.engine.fitRoute();
    return { ms, miles: c.plan.get().itinerary.meters / 1609.344 };
  })()`)
  );
  console.log(
    `route-open: plan ${res.ms.toFixed(0)} ms, ${res.miles.toFixed(0)} mi (SF → Denver → Chicago)`,
  );
  await sleep(1500);
  await panSweep(cdp);
}

/** Plans the Task 12 CT route, Middletown → Old Saybrook (Quickest), on the
 *  1992 TIGER edition through the Directions controller, waits for the route
 *  and the Itinerary panel it opens, fits the route (city zoom), then runs
 *  the pan sweep with route and itinerary on screen. Returns the page round
 *  trip and the worker's own search time, parsed from its `[atlas-route]`
 *  line (`yore.atlas.routeDebug`, set by the scenario).
 * @param {Cdp} cdp */
async function tigerRoute(cdp) {
  routeLines.length = 0;
  const res = /** @type {{ms: number, miles: number, steps: number}} */ (
    await cdp.eval(`(async () => {
    const apps = await import("/sdk/system/apps.ts");
    const c = (await apps.loadAppModule("atlas")).active().context;
    const { candidates } = await import("/apps/atlas/search-index.ts");
    const wait = async (fn, what) => {
      const t = Date.now();
      while (!fn()) {
        if (Date.now() - t > 60000) throw new Error("tiger-route: no " + what);
        await new Promise((r) => setTimeout(r, 50));
      }
    };
    await wait(() => c.index.get(), "search index");
    const idx = c.index.get();
    const rows = c.stops.stops.get();
    const pick = (q) => {
      const hit = candidates(idx, q).find((h) => h.label === q + ", CT");
      if (!hit) throw new Error("tiger-route: " + q + " is not in the 1992 index");
      return hit;
    };
    c.stops.choose(rows[0].id, pick("Middletown"));
    c.stops.choose(rows[1].id, pick("Old Saybrook"));
    const t0 = performance.now();
    c.directions.getDirections();
    await wait(() => c.plan.get(), "plan");
    const ms = performance.now() - t0;
    c.engine.fitRoute();
    const it = c.plan.get().itinerary;
    return { ms, miles: it.meters / 1609.344, steps: it.steps.length };
  })()`)
  );
  await sleep(1500);
  const line = routeLines.find((l) => /TIGER \d{4}:/.test(l)) ?? "";
  const search = /search (\d+) ms/.exec(line);
  const workerMs = search ? Number(search[1]) : null;
  console.log(
    `tiger-route: plan ${res.ms.toFixed(0)} ms page round trip, worker search ${String(workerMs ?? "?")} ms, ` +
      `${res.miles.toFixed(1)} mi, ${String(res.steps)} steps (Middletown → Old Saybrook, 1992)` +
      (line ? `\n  ${line}` : "\n  (no [atlas-route] TIGER line seen)"),
  );
  if (!(res.steps > 0)) throw new Error("tiger-route: the itinerary has no steps");
  const panAt = Number(await cdp.eval("performance.now()"));
  await panSweep(cdp);
  return { routeMs: round(res.ms), workerMs, ...(await sincePan(cdp, panAt)) };
}

/** The pan sweep's own numbers (the window also holds the plan's arrival):
 *  long tasks, the longest, and the slowest main-thread draw since `panAt`.
 * @param {Cdp} cdp
 * @param {number} panAt */
async function sincePan(cdp, panAt) {
  await sleep(800);
  return /** @type {{panLongTasks: number, panLongest: number, panMaxDraw: number | null}} */ (
    await cdp.eval(`(() => {
    const b = window.__bench, t = ${String(panAt)};
    const long = b.long.filter((l) => l.at >= t).map((l) => l.ms);
    const draws = [...b.recs.values()].filter((r) => r.at >= t).map((r) => r.mainMs);
    return {
      panLongTasks: long.length,
      panLongest: long.length ? Math.round(Math.max(...long)) : 0,
      panMaxDraw: draws.length ? Math.round(Math.max(...draws) * 100) / 100 : null,
    };
  })()`)
  );
}

/** tiger-route's control: the same view (the route's box) on the 1992
 *  edition with no route and no itinerary, then the same pan sweep.
 * @param {Cdp} cdp */
async function tigerCity(cdp) {
  await cdp.eval(`(async () => {
    const apps = await import("/sdk/system/apps.ts");
    const c = (await apps.loadAppModule("atlas")).active().context;
    c.engine.goTo({ lon: -72.52, lat: 41.43, extent: [-72.66, 41.27, -72.37, 41.58] });
  })()`);
  await sleep(1500);
  await panSweep(cdp);
}

/** One drag of (+300, +140) in 20 moves: ends away from where it started,
 *  so an --shot of its end shows a panned view (pairs with a full redraw).
 * @param {Cdp} cdp */
async function panOffset(cdp) {
  const r = await atlasRect(cdp);
  let x = Math.round(r.x + r.w / 2);
  let y = Math.round(r.y + r.h / 2);
  await mouse(cdp, "mouseMoved", x, y);
  await mouse(cdp, "mousePressed", x, y, { buttons: 1 });
  for (let i = 0; i < 20; i++) {
    x += 15;
    y += 7;
    await mouse(cdp, "mouseMoved", x, y, { buttons: 1 });
    await sleep(16);
  }
  await mouse(cdp, "mouseReleased", x, y);
}

/** @param {Cdp} cdp
 * @param {number} deltaY
 * @param {number} count */
async function wheel(cdp, deltaY, count, gap = 120) {
  const r = await atlasRect(cdp);
  const x = Math.round(r.x + r.w / 2);
  const y = Math.round(r.y + r.h / 2);
  for (let i = 0; i < count; i++) {
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY });
    await sleep(gap);
  }
}

/** The street disc's densest store view: Hartford at road zoom 10
 *  (street-draw.ts zoomFor: 256 · 2^10 px span 360° of longitude).
 * @param {Cdp} cdp */
async function warmTigerZ10(cdp) {
  await cdp.eval(`(async () => {
    const apps = await import("/sdk/system/apps.ts");
    const c = (await apps.loadAppModule("atlas")).active().context;
    const { worldX, worldY } = await import("/apps/atlas/store.ts");
    const scale = (256 * 2 ** 10) / (360 * Math.cos((38 * Math.PI) / 180));
    c.engine.restoreView({ cx: worldX(-72.685), cy: worldY(41.765), scale });
  })()`);
  await sleep(1500);
}

/** The road-zoom ladder's centre (--at lon,lat; default Hartford, inside
 *  the CT fixtures) and its zooms (--zooms 3,4,…; default 3 to 16). */
const AT = arg("at", "-72.685,41.765").split(",").map(Number);
const LADDER = arg("zooms", "3,4,5,6,7,8,9,10,11,12,13,14,15,16").split(",").map(Number);
/** Goes to road zoom `z` (street-draw.ts zoomFor) at AT. With `answer`,
 *  waits (up to 60 s) for the street source's answer to be drawn (a "tile"
 *  draw after the move): a national disc's overview can take seconds to
 *  read, and a pan before it lands measures a map with no roads.
 * @param {number} z
 * @param {boolean} answer
 * @returns {Step} */
const goZoom = (z, answer) => async (cdp) => {
  await cdp.eval(`(async () => {
    const apps = await import("/sdk/system/apps.ts");
    const c = (await apps.loadAppModule("atlas")).active().context;
    const { worldX, worldY } = await import("/apps/atlas/store.ts");
    const scaleOf = (z) => (256 * 2 ** z) / (360 * Math.cos((38 * Math.PI) / 180));
    const at = (z) => ({ cx: worldX(${String(AT[0])}), cy: worldY(${String(AT[1])}), scale: scaleOf(z) });
    // One zoom out first: an answer shown at another zoom never covers this
    // one, so this zoom's answer is always drawn (the view that opened may
    // already be at this zoom, its answer covering the new screen).
    if (${String(answer)}) {
      c.engine.restoreView(at(${String(z - 1)}));
      await new Promise((r) => setTimeout(r, 300));
    }
    const since = performance.now();
    c.engine.restoreView(at(${String(z)}));
    if (!${String(answer)}) return;
    for (;;) {
      const recs = window.yoreAtlasPerf.dump().last;
      if (recs.some((r) => r.at >= since && (r.trigger === "tile" || r.trigger === "overlay"))) return;
      if (performance.now() - since > 60000) throw new Error("no street answer drawn at z${String(z)}");
      await new Promise((r) => setTimeout(r, 100));
    }
  })()`);
  await sleep(1500);
};
/** A lap's four legs: right, down, left, up (10 px a move).
 * @type {[number, number][]} */
const LEGS = [
  [10, 0],
  [0, 10],
  [-10, 0],
  [0, -10],
];
/** One lap of the pan sweep (4 legs x 40 moves of 10 px, 16 ms apart).
 * @param {Cdp} cdp */
async function panLap(cdp) {
  const r = await atlasRect(cdp);
  let x = Math.round(r.x + r.w / 2);
  let y = Math.round(r.y + r.h / 2);
  await mouse(cdp, "mouseMoved", x, y);
  await mouse(cdp, "mousePressed", x, y, { buttons: 1 });
  for (const [dx, dy] of LEGS)
    for (let i = 0; i < 40; i++) {
      x += dx;
      y += dy;
      await mouse(cdp, "mouseMoved", x, y, { buttons: 1 });
      await sleep(16);
    }
  await mouse(cdp, "mouseReleased", x, y);
}
/** Trackpad pans: wheel events with pixel deltas and no ctrl (map-gestures.ts).
 * @param {Cdp} cdp */
async function wheelPanLap(cdp) {
  const r = await atlasRect(cdp);
  const x = Math.round(r.x + r.w / 2);
  const y = Math.round(r.y + r.h / 2);
  for (const [dx, dy] of LEGS)
    for (let i = 0; i < 40; i++) {
      await cdp.send("Input.dispatchMouseEvent", {
        type: "mouseWheel",
        x,
        y,
        deltaX: dx,
        deltaY: dy,
      });
      await sleep(16);
    }
}
/** A pan driven from the page's own frames: 4 legs x 60 frames of 8 px
 *  through the engine's panBy (the same call a drag makes), so the demand
 *  is one move per display frame and the floor is the display, not CDP
 *  (a CDP move plus a 16 ms sleep lands every ~34 ms).
 * @param {Cdp} cdp */
async function rafLap(cdp) {
  await cdp.eval(`(async () => {
    const apps = await import("/sdk/system/apps.ts");
    const e = (await apps.loadAppModule("atlas")).active().context.engine;
    const legs = [[8, 0], [0, 8], [-8, 0], [0, -8]];
    let i = 0;
    await new Promise((done) => {
      (function step() {
        if (i >= 240) return done(true);
        const [dx, dy] = legs[Math.floor(i / 60)];
        e.panBy(dx, dy);
        i++;
        requestAnimationFrame(step);
      })();
    });
  })()`);
}
/** A static view, measured for as long as a lap: the floor. */
async function staticLap() {
  await sleep(160 * 17);
}

/** @param {Cdp} cdp */
async function zoomSweep(cdp) {
  await wheel(cdp, -120, 12);
  await wheel(cdp, 120, 12);
}

// Flips the host's colour scheme six times. The map repaints from theme tokens
// in the painter worker WITHOUT a main-thread draw(), so zero recorded draws is
// expected here; instead the scenario proves the flip took effect by comparing
// screenshots of the dark and light states (a harness that saw no change must
// not pass). The screenshots are taken outside the measured window.
/** @param {Cdp} cdp */
const shotHash = async (cdp) => {
  const r = /** @type {{data: string}} */ (
    await cdp.send("Page.captureScreenshot", { format: "png" })
  );
  const { createHash } = await import("node:crypto");
  return createHash("sha256").update(r.data).digest("hex");
};
/** @param {Cdp} cdp
 * @param {string} value */
const scheme = (cdp, value) =>
  cdp.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value }],
  });
/** @param {Cdp} cdp */
async function themeSwitch(cdp) {
  for (let i = 0; i < 6; i++) {
    await scheme(cdp, i % 2 ? "light" : "dark");
    await sleep(700);
  }
}
/** @param {Cdp} cdp */
async function themeCheck(cdp) {
  await scheme(cdp, "dark");
  await sleep(1200);
  const dark = await shotHash(cdp);
  await scheme(cdp, "light");
  await sleep(1200);
  const light = await shotHash(cdp);
  await cdp.send("Emulation.setEmulatedMedia", { features: [] });
  if (dark === light) throw new Error("theme flip changed no pixels");
}

// ------------------------------------------------------------------ measure
/** @param {readonly number[]} a
 * @param {number} q */
const pct = (a, q) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.max(0, Math.ceil(q * s.length) - 1)];
};
/** @param {number | null | undefined} v */
const round = (v) => (v == null ? null : Math.round(v * 100) / 100);

/** Worker paint times (ms), with their per-step recording times and ask → painted latencies.
 * @typedef {number[] & {ops: Record<string, number>[], latency: number[]}} Paints */
/** @typedef {{at: number, mainMs: number, trigger: string, vertices: number, bytes: number}} DrawRecord */
/** @typedef {{canvas: string, frames: number, flushedPerSecond: number, skipped: number, latencyP50: number, latencyP95: number, messageP95: number, runP95: number, flushP95: number, displayPaced: boolean}} CanvasSummary */
/** @typedef {{recs: DrawRecord[], long: number[], longAt: {at: number, ms: number}[], frames: number[], stalls: unknown[], canvas: CanvasSummary | null, frameRecs: unknown[] | null, doneGaps: number[], pan: Record<string, unknown> | null, now: number}} Window */
/** Collect one window's numbers from the page (since `t0` on the page clock).
 * @param {Cdp} cdp
 * @param {number} t0
 * @param {Paints} paints
 * @param {boolean} recorder */
async function collect(cdp, t0, paints, recorder) {
  const raw = /** @type {Window} */ (
    await cdp.eval(`(() => {
    const b = window.__bench, t0 = ${String(t0)};
    const recs = [...b.recs.values()].filter((r) => r.at >= t0);
    const longAt = b.long.filter((l) => l.at >= t0);
    const long = longAt.map((l) => l.ms);
    const fc = window.yoreFrameClock;
    const frames = fc ? fc.frames.filter((f) => f >= t0) : [];
    const stalls = fc ? fc.stalls.filter((s) => s.at >= t0) : [];
    // The busiest painting canvas in the window is the map.
    const cf = window.yoreCanvasFrames;
    const canvases = cf ? cf.summary(t0) : [];
    const canvas = canvases.sort((a, b) => b.frames - a.frames)[0] ?? null;
    const frameRecs = ${String(RAW)} && cf && canvas ? cf.records(t0).filter((f) => f.canvas === canvas.canvas) : null;
    // The gaps between frames the map's worker finished: the frame time a user sees.
    const done = cf && canvas ? cf.records(t0).filter((f) => f.canvas === canvas.canvas && f.flushed).map((f) => f.doneAt) : [];
    const doneGaps = done.slice(1).map((d, i) => d - done[i]);
    // The pan trace (apps/atlas/pan-trace.ts): the pan in this window with the most frames.
    const pans = window.yoreAtlasPan ? window.yoreAtlasPan.pans().filter((p) => p.startedAt >= t0) : [];
    const pan = pans.sort((a, b) => b.frames - a.frames)[0] ?? null;
    return { recs, long, longAt, frames, stalls, canvas, frameRecs, doneGaps, pan, now: performance.now() };
  })()`)
  );
  const gaps = raw.frames.slice(1).map((f, i) => f - (raw.frames[i] ?? f));
  const main = raw.recs.map((r) => r.mainMs);
  /** @type {Record<string, number>} */
  const byTrigger = {};
  for (const r of raw.recs) byTrigger[r.trigger] = (byTrigger[r.trigger] ?? 0) + 1;
  return {
    recorder,
    draws: recorder ? raw.recs.length : null,
    p50: recorder ? round(pct(main, 0.5)) : null,
    p95: recorder ? round(pct(main, 0.95)) : null,
    max: recorder ? round(main.length ? Math.max(...main) : null) : null,
    longestMain: recorder ? round(main.length ? Math.max(...main) : null) : null,
    paintP95: recorder ? round(pct(paints, 0.95)) : null,
    askP50: round(pct(paints.latency, 0.5)),
    askP95: round(pct(paints.latency, 0.95)),
    vertices: recorder
      ? pct(
          raw.recs.map((r) => r.vertices),
          0.5,
        )
      : null,
    frameKB: recorder
      ? round(
          (pct(
            raw.recs.map((r) => r.bytes),
            0.5,
          ) ?? 0) / 1024,
        )
      : null,
    // Mean worker recording ms per paint, by step kind.
    paintOps: (() => {
      /** @type {Record<string, number | null>} */
      const sum = {};
      for (const o of paints.ops)
        for (const [k, v] of Object.entries(o)) sum[k] = (sum[k] ?? 0) + v;
      for (const [k, v] of Object.entries(sum))
        sum[k] = round((v ?? 0) / Math.max(1, paints.ops.length));
      return sum;
    })(),
    paints: recorder ? paints.length : null,
    byTrigger: recorder ? byTrigger : null,
    longTasks: raw.long.length,
    longestTask: round(raw.long.length ? Math.max(...raw.long) : 0),
    // Canvas frame stats (sdk/platform/drawing/frame-stats.ts): frames the
    // map's painter worker finished, how many reached the surface per second
    // ("flushed", not "presented": GPU execution is not timed), refreshes
    // folded away, end-to-end latency (first wanted → idle), and the worker's
    // own split: message handling, Paint (recording), flush.
    fFrames: raw.canvas?.frames ?? null,
    fps: raw.canvas?.flushedPerSecond ?? null,
    folded: raw.canvas?.skipped ?? null,
    latP50: raw.canvas?.latencyP50 ?? null,
    latP95: raw.canvas?.latencyP95 ?? null,
    msgP95: raw.canvas?.messageP95 ?? null,
    runP95: raw.canvas?.runP95 ?? null,
    flushP95: raw.canvas?.flushP95 ?? null,
    displayPaced: raw.canvas?.displayPaced ?? null,
    rafFrames: raw.frames.length,
    rafGapP95: round(pct(gaps, 0.95)),
    rafGapMax: round(gaps.length ? Math.max(...gaps) : null),
    stalls250: raw.stalls.length,
    windowMs: round(raw.now - t0),
    frameP50: round(pct(raw.doneGaps, 0.5)),
    frameP95: round(pct(raw.doneGaps, 0.95)),
    frameMax: round(raw.doneGaps.length ? Math.max(...raw.doneGaps) : null),
    pan: raw.pan,
    ...(RAW
      ? {
          rawLong: raw.longAt,
          rawDraws: raw.recs,
          rawFrames: raw.frameRecs,
          rawPaintOps: [...paints.ops],
        }
      : {}),
  };
}

// --------------------------------------------------------------- seam check
// `seam-<edition>-z<N>`: the map's slid layer against a fresh picture of the
// same view (apps/atlas/map-worker.ts). After each pan step (fractional
// amounts, and a long pan across several layer refreshes) the map settles
// (`engine.drawSettled()`: nothing in flight, no layer half drawn) and the
// Atlas window is captured; then `engine.redrawFresh()` lets every layer go
// and rebuilds the same view, and it is captured again. The two must match
// within the tolerance below, a pixel differing when a channel is more
// than --seam-level levels apart (default 1). Also captured, for the eye, are a
// frame mid-pan and the frame a background layer is swapped in on; the
// latter is compared too. --seam-out <dir> keeps every capture and a diff
// image per comparison. Run it with the CT fixture in CI. The Atlas window
// is first placed clear of the taskbar (whose clock changes).
// What a seam looks like, and what it does not. The layer is shown only
// while it covers the screen and is moved by whole device pixels, so its
// edges are never on screen; a crack, a shifted edge, a blurred copy or a
// stale strip would differ in thousands of pixels or along a whole edge
// of the window. What legitimately differs: the GPU computes a stroke's
// outline in device pixels in 32-bit floats, so the same stroke placed 300
// pixels further into one layer than into another can take another
// coverage level here and there (a few dozen isolated pixels, or a stretch
// of one long hairline such as a state border). Allowed: at most
// --seam-tolerance of the window's pixels (default 0.2%), no straight run
// of differing pixels longer than --seam-run (default 120 px; a window
// edge is 500+).
const SEAM_TOLERANCE = Number(arg("seam-tolerance", "0.002"));
const SEAM_RUN = Number(arg("seam-run", "120"));
// One level is noise outside the map: the Skia desktop's window chrome (the
// splitter's edge, the resize grip) comes out a level apart between two
// captures of a still window. A blurred or shifted copy differs by tens.
const SEAM_LEVEL = Number(arg("seam-level", "1"));
const SEAM_OUT = arg("seam-out", "");
if (SEAM_OUT) mkdirSync(SEAM_OUT, { recursive: true });
/** The scenario running (seam captures are named after it). */
let scenarioName = "";
const ENGINE = `(await (await import("/sdk/system/apps.ts")).loadAppModule("atlas")).active().context.engine`;

/** @param {Cdp} cdp */
async function settleMap(cdp) {
  await cdp.eval(`(async () => {
    const e = ${ENGINE};
    const t = performance.now();
    let ok = 0;
    // Longer than the idle margin rebuild (map-canvas.ts PREBUILD_MS).
    while (ok < 8) {
      await new Promise((r) => setTimeout(r, 100));
      ok = e.drawSettled() ? ok + 1 : 0;
      if (performance.now() - t > 60000) throw new Error("the map never settled");
    }
  })()`);
}

/** The Atlas window's pixels now.
 * @param {Cdp} cdp
 * @returns {Promise<{png: Buffer, width: number, height: number, data: Uint8Array}>} */
async function captureMap(cdp) {
  const { PNG } = await import("pngjs");
  const r = await atlasRect(cdp);
  const shot = /** @type {{data: string}} */ (
    await cdp.send("Page.captureScreenshot", {
      format: "png",
      clip: { x: r.x, y: r.y, width: r.w, height: r.h, scale: 1 },
    })
  );
  const png = Buffer.from(shot.data, "base64");
  const img = PNG.sync.read(png);
  return { png, width: img.width, height: img.height, data: img.data };
}

/** Pixels of `a` and `b` more than SEAM_LEVEL apart in any channel, the
 *  largest difference, the box they fall in, and a diff picture.
 * @param {{width: number, height: number, data: Uint8Array}} a
 * @param {{width: number, height: number, data: Uint8Array}} b */
async function seamDiff(a, b) {
  const { PNG } = await import("pngjs");
  if (a.width !== b.width || a.height !== b.height)
    return { pixels: -1, maxLevel: 255, box: null, longestRun: -1, png: null };
  const out = new PNG({ width: a.width, height: a.height });
  let pixels = 0;
  let maxLevel = 0;
  let box = /** @type {[number, number, number, number] | null} */ (null);
  for (let i = 0; i < a.data.length; i += 4) {
    let d = 0;
    for (let c = 0; c < 3; c++)
      d = Math.max(d, Math.abs((a.data[i + c] ?? 0) - (b.data[i + c] ?? 0)));
    maxLevel = Math.max(maxLevel, d);
    const p = i / 4;
    const x = p % a.width;
    const y = Math.floor(p / a.width);
    const g =
      Math.round(((a.data[i] ?? 0) + (a.data[i + 1] ?? 0) + (a.data[i + 2] ?? 0)) / 12) + 160;
    if (d > SEAM_LEVEL) {
      pixels++;
      box = box
        ? [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)]
        : [x, y, x, y];
      out.data.set([255, 0, 0, 255], i);
    } else out.data.set([g, g, g, 255], i);
  }
  // The longest straight run of differing pixels, across or down: a crack,
  // a shifted edge or a stale strip is a line; isolated antialiasing
  // differences are not.
  const differs = (/** @type {number} */ x, /** @type {number} */ y) =>
    out.data[(y * a.width + x) * 4] === 255 && out.data[(y * a.width + x) * 4 + 1] === 0;
  let longestRun = 0;
  for (let y = 0; y < a.height; y++)
    for (let x = 0, run = 0; x < a.width; x++) {
      run = differs(x, y) ? run + 1 : 0;
      longestRun = Math.max(longestRun, run);
    }
  for (let x = 0; x < a.width; x++)
    for (let y = 0, run = 0; y < a.height; y++) {
      run = differs(x, y) ? run + 1 : 0;
      longestRun = Math.max(longestRun, run);
    }
  return { pixels, maxLevel, box, longestRun, png: PNG.sync.write(out) };
}

/** @param {Cdp} cdp */
async function seamCheck(cdp) {
  const tag = (/** @type {string} */ s) => s.replace(/[^\w.-]+/g, "_");
  /** @typedef {{tier: string, step: string, share: number, pixels: number, maxLevel: number, longestRun: number, box: unknown, exact: boolean, note?: string}} SeamResult */
  /** @type {SeamResult[]} */
  const checks = [];
  const save = (/** @type {string} */ name, /** @type {Buffer | null} */ png) => {
    if (SEAM_OUT && png) writeFileSync(`${SEAM_OUT}/${tag(`${scenarioName}-${name}`)}.png`, png);
  };
  /** Compares two captures and records the result.
   * @param {string} tier
   * @param {string} step
   * @param {{png: Buffer, width: number, height: number, data: Uint8Array}} a
   * @param {{png: Buffer, width: number, height: number, data: Uint8Array}} b
   * @param {boolean} exact the two must match to the pixel
   * @param {string} [note] */
  const record = async (tier, step, a, b, exact, note) => {
    const d = await seamDiff(a, b);
    save(`${tier} ${step} a`, a.png);
    save(`${tier} ${step} b`, b.png);
    save(`${tier} ${step} diff`, d.png);
    checks.push({
      tier,
      step,
      share: d.pixels / (a.width * a.height),
      pixels: d.pixels,
      maxLevel: d.maxLevel,
      longestRun: d.longestRun,
      box: d.box,
      exact,
      ...(note ? { note } : {}),
    });
  };
  /** @param {boolean} sameAnchor */
  const fresh = async (sameAnchor) => {
    await cdp.eval(`(async () => { (${ENGINE}).redrawFresh(${String(sameAnchor)}); })()`);
    await settleMap(cdp);
    return captureMap(cdp);
  };
  /** The slid picture now against the same frame drawn afresh: anchored
   *  where the slid layer is (must match exactly: the same strokes at the
   *  same device pixels, so any difference is placement), and anchored at
   *  the view (what a new layer here would draw).
   * @param {string} step
   * @param {boolean} sameFrame no rebuild since the slid layer was drawn:
   *   then the control must match to the pixel. After a long pan the slid
   *   layer may come from an older frame of the same content, whose few
   *   strokes cut at its edge can differ, so the tolerance applies.
   */
  const compareSlid = async (step, sameFrame) => {
    const slid = await captureMap(cdp);
    await record("anchor", step, slid, await fresh(true), sameFrame);
    await record("fresh", step, slid, await fresh(false), false);
  };
  /** @param {number} dx
   * @param {number} dy */
  const panBy = (dx, dy) =>
    cdp.eval(`(async () => { (${ENGINE}).panBy(${String(dx)}, ${String(dy)}); })()`);
  await cdp.eval(`(async () => {
    const w = (await import("/sdk/system/apps.ts")).appWindows("atlas")[0];
    w.setGeometry({ left: 0, top: 0, width: innerWidth, height: innerHeight - 80 });
  })()`);
  await sleep(500);
  // Start from a settled, fresh picture.
  await fresh(false);
  const baselessBefore = Number(await cdp.eval(`(async () => (${ENGINE}).baselessPaints())()`));
  for (const [dx, dy] of [
    [0.3, 0],
    [0, 0.3],
    [0.5, 0.5],
    [7.25, -3.75],
    [-0.3, 7.25],
    [-13.7, -0.5],
  ]) {
    await panBy(dx, dy);
    await settleMap(cdp);
    await compareSlid(`step ${String(dx)},${String(dy)}`, true);
  }
  // A long pan, one move a display frame, across several layer refreshes
  // and margin rebuilds, stopped while a background layer is half drawn:
  // the picture then (the old layer, slid) against the picture once that
  // layer is done and swapped in, the view unmoved. That is the swap a
  // user sees.
  const swap = /** @type {{steps: number, pending: boolean}} */ (
    await cdp.eval(`(async () => {
      const e = ${ENGINE};
      let i = 0;
      return await new Promise((done) => {
        (function step() {
          const paints = window.yoreAtlasPan?.dump().last?.paints ?? [];
          const last = paints[paints.length - 1];
          // A refresh of the same content (not new content replacing a
          // stand-in: that swap shows what streamed in meanwhile).
          if (i > 60 && last?.more && !last.standIn) return done({ steps: i, pending: true });
          if (i >= 400) return done({ steps: i, pending: false });
          e.panBy(i % 120 < 60 ? 7.25 : -2.1, i % 90 < 45 ? 3.1 : -4.35);
          i++;
          requestAnimationFrame(step);
        })();
      });
    })()`)
  );
  // The view's last move painted (the layer may still be half drawn).
  await cdp.eval(`(async () => {
    const e = ${ENGINE};
    const t = performance.now();
    while (!e.drawSettled(false) && performance.now() - t < 5000)
      await new Promise((r) => requestAnimationFrame(r));
  })()`);
  const beforeSwap = await captureMap(cdp);
  await settleMap(cdp);
  await record(
    "swap",
    `long pan ${String(swap.steps)} moves`,
    beforeSwap,
    await captureMap(cdp),
    false,
    swap.pending ? "stopped with a same-content layer half drawn" : "no layer was pending",
  );
  await compareSlid("after the long pan", false);
  // A frame mid-flight, for the eye.
  await cdp.eval(`(async () => {
    const e = ${ENGINE};
    for (let i = 0; i < 30; i++) {
      e.panBy(-9.5, 2.25);
      await new Promise((r) => requestAnimationFrame(r));
    }
  })()`);
  save("mid-pan", (await captureMap(cdp)).png);
  await settleMap(cdp);
  await compareSlid("after a 30-move pan", false);
  // A real rebuild of the same view (new projection, new frame), for the
  // record: its base key says whether it shows the same content.
  const keyBefore = String(await cdp.eval(`(async () => (${ENGINE}).baseKey())()`));
  const slid = await captureMap(cdp);
  await cdp.eval(`(async () => { const e = ${ENGINE}; e.restoreView(e.currentView()); })()`);
  await settleMap(cdp);
  const keyAfter = String(await cdp.eval(`(async () => (${ENGINE}).baseKey())()`));
  await record(
    "rebuild",
    "same view rebuilt",
    slid,
    await captureMap(cdp),
    false,
    keyBefore === keyAfter ? "same base key" : "base key changed: different content",
  );
  // A theme flip and a resize let the canvas's layers go: no paint may
  // show the map without its base meanwhile.
  await scheme(cdp, "dark");
  await settleMap(cdp);
  await scheme(cdp, "light");
  await settleMap(cdp);
  await cdp.send("Emulation.setEmulatedMedia", { features: [] });
  await cdp.eval(`(async () => {
    const w = (await import("/sdk/system/apps.ts")).appWindows("atlas")[0];
    w.setGeometry({ left: 0, top: 0, width: innerWidth - 120, height: innerHeight - 140 });
  })()`);
  await settleMap(cdp);
  const baseless =
    Number(await cdp.eval(`(async () => (${ENGINE}).baselessPaints())()`)) - baselessBefore;
  console.log(`seam: ${JSON.stringify({ checks, baseless })}`);
  const failed = checks.filter((c) =>
    c.tier === "rebuild"
      ? false
      : c.pixels < 0 ||
        (c.exact ? c.pixels > 0 : c.share > SEAM_TOLERANCE || c.longestRun > SEAM_RUN),
  );
  const problems = failed.map(
    (c) =>
      `${c.tier} ${c.step}: ${String(c.pixels)} px differ (max ${String(c.maxLevel)} levels, longest run ${String(c.longestRun)}) in ${JSON.stringify(c.box)}`,
  );
  if (baseless > 0) problems.push(`${String(baseless)} paints drew the map without its base`);
  if (problems.length) throw new Error(`seam check: ${problems.join("; ")}`);
  return { seam: checks, seamBaseless: baseless };
}

// ---------------------------------------------------------------- scenarios
const LADDER_EDITIONS = arg("ladder-editions", "base,atlas-1992").split(",").filter(Boolean);
const LADDER_OVERLAYS = arg("ladder-overlays", "")
  .split(",")
  .filter(Boolean)
  .map((o) => `atlas-${o}`);
const LADDER_NEEDS = LADDER_OVERLAYS;
/** @type {Record<string, string>} */
const LADDER_STORAGE = Object.fromEntries(
  arg("ladder-storage", "")
    .split(",")
    .filter(Boolean)
    .map((kv) => /** @type {[string, string]} */ (kv.split("="))),
);

/** @type {Scenario[]} */
const SCENARIOS = [
  {
    name: "cold-open",
    // The whole open is the window: the recorder is born with the Atlas view.
    run: async () => {},
    wholeOpen: true,
  },
  { name: "pan-sweep-base", run: panSweep },
  { name: "zoom-sweep-base", run: zoomSweep },
  {
    name: "pan-sweep-detailed",
    edition: "atlas-data",
    needs: ["atlas-data"],
    optional: "atlas-data",
    run: panSweep,
  },
  {
    name: "pan-sweep-tiger-ct",
    edition: "atlas-1992",
    needs: ["atlas-1992"],
    // The CT fixture is small; zoom in so the sweep crosses its roads.
    warm: (cdp) => wheel(cdp, -120, 5),
    run: panSweep,
  },
  {
    name: "overlays-on",
    overlays: ["atlas-terrain", "atlas-hydro"],
    needs: ["atlas-terrain", "atlas-hydro"],
    warm: (cdp) => wheel(cdp, -120, 3),
    run: async (cdp) => {
      await panSweep(cdp);
      await wheel(cdp, -120, 4);
    },
  },
  { name: "pan-offset-base", run: panOffset, endShot: true },
  {
    name: "pan-offset-detailed",
    edition: "atlas-data",
    needs: ["atlas-data"],
    optional: "atlas-data",
    run: panOffset,
    endShot: true,
  },
  { name: "route-open", run: routeOpen },
  { name: "pan-sweep-tiger-city", edition: "atlas-1992", needs: ["atlas-1992"], run: tigerCity },
  {
    // The street disc's densest store view: Hartford at road zoom 10
    // (street-draw.ts zoomFor: 256 · 2^10 px span 360° of longitude).
    name: "pan-sweep-tiger-z10",
    edition: "atlas-1992",
    needs: ["atlas-1992"],
    warm: warmTigerZ10,
    run: panSweep,
    endShot: true,
  },
  {
    // The same view, one drag that ends away from the start (an --shot pair).
    name: "pan-offset-tiger-z10",
    edition: "atlas-1992",
    needs: ["atlas-1992"],
    warm: warmTigerZ10,
    run: panOffset,
    endShot: true,
  },
  {
    name: "tiger-route",
    edition: "atlas-1992",
    needs: ["atlas-1992"],
    storage: { "yore.atlas.routeDebug": "1" },
    run: tigerRoute,
  },
  { name: "theme-switch", run: themeSwitch, check: themeCheck, noDraws: true },
  // The road-zoom ladder: one pan lap at each zoom (ladder-<edition>-z<N>),
  // the same with trackpad wheel pans (wheel-…), and a static control
  // (static-…). --ladder-overlays terrain,hydro turns overlays on;
  // --ladder-storage k=v,… adds layer switches (businesses, places…).
  ...LADDER_EDITIONS.flatMap((ed) =>
    LADDER.flatMap(
      (z) =>
        /** @type {{kind: string, run: Run, noDraws?: boolean}[]} */ ([
          { kind: "ladder", run: panLap },
          { kind: "raf", run: rafLap },
          { kind: "wheel", run: wheelPanLap },
          { kind: "static", run: staticLap, noDraws: true },
          { kind: "seam", run: seamCheck },
        ]).map((v) => ({
          name: `${v.kind}-${ed}-z${String(z)}`,
          edition: ed,
          needs: ed === "base" ? LADDER_NEEDS : [ed, ...LADDER_NEEDS],
          overlays: LADDER_OVERLAYS,
          storage: LADDER_STORAGE,
          warm: goZoom(z, ed !== "base" && z >= 4),
          run: v.run,
          noDraws: v.noDraws,
          // A street year's pan at a zoom that draws roads must have drawn them.
          check:
            ed === "base" || z < 4 || v.kind === "static" || v.kind === "seam"
              ? undefined
              : /** @type {Step} */ (
                  async (cdp) => {
                    const line = await cdp.eval(
                      `(window.yoreAtlasPan?.pans() ?? []).some((p) => (p.ops.line ?? 0) > 0)`,
                    );
                    if (!line) throw new Error("no roads drawn during the pan");
                  }
                ),
        })),
    ),
  ),
];

/** @param {Cdp} cdp
 * @param {boolean} recorder
 * @param {string} label */
async function waitSettled(cdp, recorder, label) {
  if (!recorder) {
    await sleep(2500);
    return;
  }
  let last = -1;
  let since = Date.now();
  const deadline = Date.now() + 40000;
  while (Date.now() < deadline) {
    const s = /** @type {{draws: number, paintP95: number} | null} */ (await cdp.eval(SHAPE));
    if (s && s.draws === last && s.draws > 0 && Date.now() - since > 1200) return;
    if (!s || s.draws !== last) since = Date.now();
    last = s ? s.draws : -1;
    await sleep(250);
  }
  throw new Error(`${label}: draws never settled`);
}

/** @param {Cdp} cdp
 * @param {Scenario} sc
 * @param {Paints} paints
 * @param {{bootId?: string}} ctx */
async function runScenario(cdp, sc, paints, ctx) {
  scenarioName = sc.name;
  /** @type {string[]} */
  const missing = [];
  for (const id of sc.needs ?? []) {
    if (sc.optional === id && !DETAILED_FIXTURE) {
      const present = await cdp.eval(
        `import("/sdk/system/files.ts").then((v) => v.stat("/Home/Library/packages/Discs/${id}.iso"))`,
      );
      if (!present) missing.push(id);
    } else {
      await ensureFixture(cdp, id);
    }
  }
  if (missing.length) {
    return {
      name: sc.name,
      skipped: `${missing.join(", ")} disc not installed (pass --detailed-fixture to use the test fixture)`,
    };
  }

  if (ctx.bootId)
    await cdp.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: ctx.bootId });
  ctx.bootId = /** @type {{identifier: string}} */ (
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: bootScript(sc) })
  ).identifier;
  await cdp.send("Page.navigate", { url: `${BASE}/${QUERY}` });
  await sleep(800);
  await cdp.eval(`new Promise((res, rej) => {
    const t = Date.now();
    (function poll() {
      if (document.querySelector("#yore-taskbar, #yore-skia-desktop")) return res(true);
      if (Date.now() - t > 90000) return rej(new Error("desktop never booted"));
      setTimeout(poll, 250);
    })();
  })`);
  paints.length = 0;
  paints.ops.length = 0;
  paints.latency.length = 0;
  const t0 = Number(await cdp.eval("performance.now()"));
  // The app registry fills a moment after the desktop shows (Skia's canvas
  // appears before it): retry until Atlas is installed.
  await cdp.eval(`(async () => {
    const t = Date.now();
    for (;;) {
      try {
        return await (await import('/scripts/e2e/agent-open.ts')).agentOpen({app:'atlas'});
      } catch (e) {
        if (!/not installed/.test(String(e)) || Date.now() - t > 30000) throw e;
        await new Promise((r) => setTimeout(r, 250));
      }
    }
  })()`);
  await cdp.eval(`new Promise((res, rej) => {
    const t = Date.now();
    (function poll() {
      if (document.querySelector('.yore-window[app="atlas"]') || window.yoreAtlasPerf) return res(true);
      if (Date.now() - t > 30000) return rej(new Error("atlas window never opened"));
      setTimeout(poll, 100);
    })();
  })`);
  if (ATLAS_SIZE) {
    // The map fits the view to its size once, when its data lands. Resize
    // only after that, so every run fits the same (default) size and then
    // grows, instead of racing the data.
    await cdp.eval(`new Promise((res) => {
      const t = Date.now();
      (function poll() {
        const p = window.yoreAtlasPerf;
        if ((p && p.dump().draws > 0) || Date.now() - t > 30000) return res(true);
        setTimeout(poll, 100);
      })();
    })`);
    const [aw, ah] = ATLAS_SIZE.split("x").map(Number);
    await cdp.eval(`(async () => {
      const w = (await import("/sdk/system/apps.ts")).appWindows("atlas")[0];
      w.setGeometry({ left: 0, top: 0, width: ${String(aw)}, height: ${String(ah)} });
    })()`);
  }
  if (DARK) await scheme(cdp, "dark");
  await sleep(1500);
  const recorder = !!(await cdp.eval("!!window.yoreAtlasPerf"));
  await waitSettled(cdp, recorder, sc.name);

  /** @type {Awaited<ReturnType<typeof collect>>} */
  let result;
  if (sc.wholeOpen) {
    result = await collect(cdp, t0, paints, recorder);
  } else {
    if (sc.warm) {
      await sc.warm(cdp);
      await waitSettled(cdp, recorder, `${sc.name} warm-up`);
    }
    if (SHOT) {
      const r = await atlasRect(cdp);
      const shot = /** @type {{data: string}} */ (
        await cdp.send("Page.captureScreenshot", {
          format: "png",
          clip: { x: r.x, y: r.y, width: r.w, height: r.h, scale: 1 },
        })
      );
      writeFileSync(`${SHOT}-${sc.name}.png`, Buffer.from(shot.data, "base64"));
    }
    paints.length = 0;
    paints.ops.length = 0;
    paints.latency.length = 0;
    const w0 = Number(await cdp.eval("performance.now()"));
    const extra = await sc.run(cdp);
    await sleep(800);
    result = { ...(await collect(cdp, w0, paints, recorder)), ...extra };
    if (SHOT && sc.endShot) {
      if (END_REBUILD)
        await cdp.eval(`(async () => {
          const apps = await import("/sdk/system/apps.ts");
          const e = (await apps.loadAppModule("atlas")).active().context.engine;
          e.restoreView(e.currentView());
        })()`);
      await sleep(1500);
      const r = await atlasRect(cdp);
      const shot = /** @type {{data: string}} */ (
        await cdp.send("Page.captureScreenshot", {
          format: "png",
          clip: { x: r.x, y: r.y, width: r.w, height: r.h, scale: 1 },
        })
      );
      writeFileSync(`${SHOT}-${sc.name}-end.png`, Buffer.from(shot.data, "base64"));
    }
    if (sc.check) await sc.check(cdp);
  }
  return { name: sc.name, noDraws: !!sc.noDraws, ...result };
}

/** @param {Cdp} cdp */
async function environment(cdp) {
  return /** @type {Record<string, unknown>} */ (
    await cdp.eval(`(() => {
    const c = document.createElement("canvas");
    const gl = c.getContext("webgl");
    const ext = gl && gl.getExtension("WEBGL_debug_renderer_info");
    return {
      userAgent: navigator.userAgent,
      cores: navigator.hardwareConcurrency,
      dpr: devicePixelRatio,
      viewport: innerWidth + "x" + innerHeight,
      glVendor: ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : "unavailable",
      glRenderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : "unavailable",
    };
  })()`)
  );
}

// --------------------------------------------------------------------- main
if (BROWSER_ARGS) ab("--args", BROWSER_ARGS, "open", `${BASE}/${QUERY}`);
else ab("open", `${BASE}/${QUERY}`);
if (VIEWPORT) ab("set", "viewport", ...VIEWPORT.split("x"));
const cdp = await connect();
if (DPR) {
  const [vw, vh] = (VIEWPORT || "1280x577").split("x").map(Number);
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: vw,
    height: vh,
    deviceScaleFactor: DPR,
    mobile: false,
  });
}
/** @type {Paints} */
const paints = Object.assign(/** @type {number[]} */ ([]), {
  // Per-paint worker recording time by step kind (map-worker.ts).
  /** @type {Record<string, number>[]} */
  ops: [],
  // Ask → painted per posted frame (map-canvas.ts), waiting included.
  /** @type {number[]} */
  latency: [],
});
// `[atlas-route]` console lines (tiger-route reads the worker's search time).
/** @type {string[]} */
const routeLines = [];
cdp.on((m) => {
  if (m.method !== "Runtime.consoleAPICalled") return;
  const text = (m.params?.args ?? []).map((a) => String(a.value ?? "")).join(" ");
  if (text.startsWith("[atlas-route]")) routeLines.push(text);
  const lat = /\[atlas-perf\] latency ([\d.]+) ms/.exec(text);
  if (lat) paints.latency.push(Number(lat[1]));
  const hit = /\[atlas-perf\] paint ([\d.]+) ms ?(\{.*\})?/.exec(text);
  if (hit) {
    paints.push(Number(hit[1]));
    if (hit[2]) {
      try {
        paints.ops.push(/** @type {Record<string, number>} */ (JSON.parse(hit[2])));
      } catch {}
    }
  }
});
await sleep(1500);
// The first scenario may install fixtures through the VFS: wait for the desktop.
await cdp.eval(`new Promise((res) => {
  (function poll() {
    if (document.querySelector("#yore-taskbar, #yore-skia-desktop")) return res(true);
    setTimeout(poll, 250);
  })();
})`);
const env = {
  revisionUrl: BASE,
  tigerFixture: FIXTURES["atlas-1992"],
  browserArgs: BROWSER_ARGS || null,
  atlasSize: ATLAS_SIZE || null,
  dark: DARK,
  ...(await environment(cdp)),
};
/** @typedef {{name: string, skipped?: string, error?: string, noDraws?: boolean, recorder?: boolean, draws?: number | null} & Partial<Record<string, unknown>>} Result */
/** @type {Result[]} */
const results = [];
/** @type {{bootId?: string}} */
const ctx = {};
for (const sc of SCENARIOS) {
  // A trailing * matches a prefix (--only 'ladder-base-*').
  const picked = ONLY.some((o) =>
    o.endsWith("*") ? sc.name.startsWith(o.slice(0, -1)) : o === sc.name,
  );
  if (ONLY.length ? !picked : sc.name.includes("-z")) continue;
  if (sc.skip) {
    results.push({ name: sc.name, skipped: sc.skip });
    continue;
  }
  for (let rep = 0; rep < REPEAT; rep++) {
    const name = REPEAT > 1 ? `${sc.name}#${String(rep + 1)}` : sc.name;
    try {
      results.push({ ...(await runScenario(cdp, sc, paints, ctx)), name });
    } catch (err) {
      results.push({ name, error: err instanceof Error ? err.message : String(err) });
    }
  }
}
cdp.close();
try {
  ab("close");
} catch {}

// ------------------------------------------------------------------ report
const cols = [
  ["draws", "draws"],
  ["p50", "p50"],
  ["p95", "p95"],
  ["max", "max"],
  ["longestMain", "longestMain"],
  ["paintP95", "paintP95"],
  ["longTasks", "longTasks"],
  ["longestTask", "longestTask"],
  ["fFrames", "wFrames"],
  ["fps", "flushed/s"],
  ["askP50", "askP50"],
  ["askP95", "askP95"],
  ["folded", "folded"],
  ["latP50", "latP50"],
  ["latP95", "latP95"],
  ["msgP95", "msgP95"],
  ["runP95", "runP95"],
  ["flushP95", "flushP95"],
  ["rafFrames", "rafFrames"],
  ["rafGapP95", "rafGapP95"],
  ["rafGapMax", "rafGapMax"],
  ["stalls250", "stalls≥250"],
  ["panLongTasks", "panLong"],
  ["panLongest", "panLongest"],
  ["panMaxDraw", "panMaxDraw"],
  ["routeMs", "routeMs"],
  ["workerMs", "workerMs"],
];
/** @param {unknown} v */
const fmt = (v) => (v == null ? "-" : typeof v === "string" ? v : JSON.stringify(v));
const lines = [
  `| scenario | ${cols.map((c) => c[1]).join(" | ")} |`,
  `|---|${cols.map(() => "---").join("|")}|`,
];
for (const r of results) {
  if (r.skipped)
    lines.push(
      `| ${r.name} | skipped: ${r.skipped} |${cols
        .slice(1)
        .map(() => "")
        .join("|")}`,
    );
  else if (r.error)
    lines.push(
      `| ${r.name} | ERROR: ${r.error} |${cols
        .slice(1)
        .map(() => "")
        .join("|")}`,
    );
  else lines.push(`| ${r.name} | ${cols.map((c) => fmt(r[c[0]])).join(" | ")} |`);
}
console.log(`environment: ${JSON.stringify(env)}`);
console.log(lines.join("\n"));
console.log(
  "ms for p50/p95/max/longestMain (main-thread draw), paintP95 (worker Painter recording), long tasks and rAF gaps;" +
    " routeMs/workerMs: tiger-route's plan, page round trip and the worker's search;" +
    " panLong/panLongest/panMaxDraw: tiger-route's pan sweep alone.",
);

// The ladder's own table: one row per zoom-ladder scenario.
const ladder = results.filter((r) => /-z\d+(#\d+)?$/.test(r.name) && !r.error && !r.skipped);
if (ladder.length) {
  /** @param {Result} r
   * @param {string} k */
  const pv = (r, k) => /** @type {Record<string, unknown> | null} */ (r.pan)?.[k] ?? null;
  const head = [
    "scenario",
    "frameP50",
    "frameP95",
    "frameMax",
    "paintP95",
    "firstP95",
    "shiftP95",
    "flushP95",
    "mainP95",
    "mainMax",
    "mainBusy",
    "rebuilds",
    "answers",
    "held",
    "workerP95",
    "points",
    "paths",
    "longTasks",
  ];
  const rows = ladder.map((r) => [
    r.name,
    r.frameP50,
    r.frameP95,
    r.frameMax,
    r.paintP95,
    pv(r, "firstP95"),
    pv(r, "shiftP95"),
    r.flushP95,
    r.p95,
    r.max,
    pv(r, "mainBusy"),
    pv(r, "rebuilds"),
    pv(r, "answers"),
    pv(r, "held"),
    pv(r, "workerP95"),
    pv(r, "pointsMax"),
    pv(r, "pathsMax"),
    r.longTasks,
  ]);
  console.log(`\n| ${head.join(" | ")} |\n|${head.map(() => "---").join("|")}|`);
  for (const row of rows) console.log(`| ${row.map(fmt).join(" | ")} |`);
}
const report = { env, results, table: lines.join("\n") };
if (OUT) writeFileSync(OUT, JSON.stringify(report, null, 2));

// No vacuous pass: a measured scenario must have drawn (when a recorder exists);
// any scenario that errored fails too.
const bad = results.filter(
  (r) => r.error || (!r.skipped && r.recorder && !r.noDraws && !((r.draws ?? 0) > 0)),
);
if (bad.length) {
  console.error(`FAIL: ${bad.map((r) => `${r.name} (${r.error ?? "zero draws"})`).join(", ")}`);
  process.exit(1);
}
