// launch-visual — host-realm mount function for visual-kind apps (wallpapers and
// screensavers). Analogous to boot's `launchApp` for windowed apps, but instead
// of a shadow-root host div + mountWidget, it:
//
//   1. Loads the app source into a SES Compartment (same path as windowed apps).
//   2. Builds a per-launch pc-os/canvas module object (bound to the host canvas).
//   3. Calls App() — must return { start(): void; stop(): void; isActive(): boolean }.
//   4. Creates the host canvas via visual-manager (mutual exclusion enforced).
//   5. Populates the canvas facade with live methods bound to the real element.
//   6. Calls inst.start() to begin the animation loop.
//
// The canvas element stays 100% host-realm. No DOM reference crosses the membrane:
// the compartment reaches the canvas only through the narrow pc-os/canvas facade.
//
// HOST REALM: DOM-aware, not sandboxed. Import only from js/system/**.

import { buildModuleMap } from "./module-map.ts";
import { buildCanvasFacade } from "/js/lib/pc-os/canvas.ts";
import { startVisual, stopVisual, currentVisualId } from "./visual-manager.ts";
import { Compartment, harden } from "/vendor/ses/ses.mjs";
import { transpileToCjs } from "./transpile.ts";

/** The surface a visual-kind App() factory returns (inert value, compartment-safe). */
interface VisualInstance {
  start(): void;
  stop(): void;
  isActive(): boolean;
}

function hasKey(v: object, k: string): boolean {
  // oxlint-disable-next-line typescript/consistent-type-assertions
  return k in v && typeof (v as Record<string, unknown>)[k] === "function";
}

function isVisualInstance(v: unknown): v is VisualInstance {
  if (typeof v !== "object" || v === null) return false;
  return hasKey(v, "start") && hasKey(v, "stop") && hasKey(v, "isActive");
}

// ── Module loading (mirrors sandbox-host.ts internals) ───────────────────────
// loadAppWithExtras is a thin clone of sandbox-host.loadApp that merges extra
// module-map entries before evaluating — used here so visual apps can require
// "pc-os/canvas" without modifying the global default map (windowed apps never
// need the canvas facade).

const isRelative = (spec: string): boolean => spec.startsWith("./") || spec.startsWith("../");

const DEPLOY_BASE = location.pathname.replace(/[^/]*$/, "");
const toFetchUrl = (logicalPath: string): string => DEPLOY_BASE + logicalPath.replace(/^\//, "");

function resolveModulePath(fromPath: string, spec: string): string {
  return new URL(spec, `app:${fromPath}`).pathname;
}

const RELATIVE_REQUIRE = /require\(\s*(['"])(\.\.?\/[^'"]+)\1\s*\)/g;

async function loadSources(
  path: string,
  sources: Map<string, string>,
  id: string,
  confine: (resolved: string) => string,
): Promise<void> {
  if (sources.has(path)) return;
  const res = await fetch(`${toFetchUrl(path)}?raw=1`, { cache: "no-cache" });
  if (!res.ok) throw new Error(`app "${id}" module fetch failed: ${path} (${res.status})`);
  const cjs = transpileToCjs(await res.text(), path);
  sources.set(path, cjs);
  const deps = new Set<string>();
  for (const m of cjs.matchAll(RELATIVE_REQUIRE)) deps.add(confine(resolveModulePath(path, m[2])));
  for (const dep of deps) await loadSources(dep, sources, id, confine);
}

type AppFn = () => unknown;
interface LoadedApp { App: AppFn; }

function isAppFn(v: unknown): v is AppFn {
  return typeof v === "function";
}

async function loadAppWithExtras(
  id: string,
  extras: Record<string, object>,
): Promise<LoadedApp> {
  const entryPath = `/js/apps/${id}/index.tsx`;
  const appDir = `/js/apps/${id}/`;
  const confine = (resolved: string): string => {
    if (!resolved.startsWith(appDir))
      throw new Error(`app "${id}" relative import escapes its directory: ${resolved}`);
    return resolved;
  };
  const sources = new Map<string, string>();
  await loadSources(entryPath, sources, id, confine);

  const moduleMap: Record<string, object> = { ...buildModuleMap(id), ...extras };

  const appConsole = harden({
    log: (...args: unknown[]): void => console.log(`[${id}]`, ...args),
    warn: (...args: unknown[]): void => console.warn(`[${id}]`, ...args),
    error: (...args: unknown[]): void => console.error(`[${id}]`, ...args),
    info: (...args: unknown[]): void => console.info(`[${id}]`, ...args),
    debug: (...args: unknown[]): void => console.debug(`[${id}]`, ...args),
  });
  const compartment = new Compartment({ globals: { console: appConsole }, __options__: true });

  const evaluated = new Map<string, Record<string, unknown>>();

  function evalModule(path: string): Record<string, unknown> {
    const cached = evaluated.get(path);
    if (cached) return cached;
    const cjs = sources.get(path);
    if (cjs == null) throw new Error(`app "${id}" module not pre-loaded: ${path}`);
    const moduleObj: { exports: Record<string, unknown> } = { exports: {} };
    evaluated.set(path, moduleObj.exports);
    const factory: (
      m: { exports: Record<string, unknown> },
      e: Record<string, unknown>,
      r: (s: string) => object,
    ) => void = compartment.evaluate(`(function (module, exports, require) {\n${cjs}\n})`);
    factory(moduleObj, moduleObj.exports, makeRequire(path));
    evaluated.set(path, moduleObj.exports);
    return moduleObj.exports;
  }

  function makeRequire(fromPath: string): (spec: string) => object {
    return harden((spec: string): object => {
      if (isRelative(spec)) return evalModule(confine(resolveModulePath(fromPath, spec)));
      if (Object.prototype.hasOwnProperty.call(moduleMap, spec)) return moduleMap[spec];
      throw new Error(`app "${id}" required unmapped specifier: ${spec}`);
    });
  }

  const exports = evalModule(entryPath);
  const App = exports.App;
  if (!isAppFn(App)) throw new Error(`app "${id}" must export a function App()`);
  return { App };
}

// ── Canvas module namespace object ────────────────────────────────────────────
// Sucrase's _interopRequireWildcard returns the object AS-IS when it carries
// `__esModule: true` — so a live mutable namespace object lets us populate
// methods AFTER the canvas is created and have the app see them when start() runs.
// This is the "live binding" approach: create the object before App() runs, set
// methods after the canvas exists, and the app's closure over the object sees
// the real methods. Methods must not be called BEFORE start() is invoked.

interface CanvasModuleNs {
  __esModule: true;
  getSize(): { w: number; h: number };
  redraw(fn: (ctx: unknown) => void): void;
}

function makeCanvasModuleNs(): CanvasModuleNs {
  // Placeholder implementations that throw clearly if called before the canvas
  // is wired (i.e., before start() is called and canvasFacade is set).
  const ns: CanvasModuleNs = {
    __esModule: true as const,
    getSize(): { w: number; h: number } {
      throw new Error("[pc-os/canvas] getSize() called before canvas was mounted (call only from start())");
    },
    redraw(_fn: (ctx: unknown) => void): void {
      throw new Error("[pc-os/canvas] redraw() called before canvas was mounted (call only from start())");
    },
  };
  return ns;
}

/**
 * Launch a visual-kind app (wallpaper or saver).
 *
 * If a visual is already active it is stopped first (mutual exclusion). The
 * visual's App() must export `{ start(): void; stop(): void; isActive(): boolean }`.
 *
 * @param id    Registry app id (matches the directory under js/apps/<id>/).
 * @param kind  "wallpaper" (z = background, hides blueprint grid) | "saver"
 *              (z = Z.saver = 2000, above taskbar).
 */
export async function launchVisual(id: string, kind: "wallpaper" | "saver"): Promise<void> {
  // Build a live canvas module namespace object. Methods are initially stubs;
  // they're replaced with real implementations after the canvas element exists.
  // The object is passed to the module map BEFORE App() runs, so the app's
  // top-level `import * as canvasMod from "pc-os/canvas"` resolves it
  // (sucrase's _interopRequireWildcard returns it as-is due to __esModule flag).
  const canvasNs = makeCanvasModuleNs();

  const { App } = await loadAppWithExtras(id, { "pc-os/canvas": canvasNs });

  // App() builds the closure (captures `canvasNs` indirectly via module-level
  // binding). The factory runs; `start()` is NOT yet called.
  const raw = App();
  if (!isVisualInstance(raw)) {
    throw new Error(
      `visual app "${id}" App() must return { start(): void; stop(): void; isActive(): boolean }`,
    );
  }
  const inst = raw;

  // Mount the canvas + enforce mutual exclusion. startVisual appends the canvas
  // at the correct z-index, hides the blueprint grid for wallpapers, and returns
  // the canvas element.
  const canvas = startVisual(id, kind, () => inst.stop());

  // NOW wire the real facade methods into the live namespace object. The app's
  // closure over `canvasNs` will see these when start() calls getSize()/redraw().
  const facade = buildCanvasFacade(canvas);
  canvasNs.getSize = () => facade.getSize();
  canvasNs.redraw = (fn) => facade.redraw(fn);

  // Start the visual (begins the rAF loop via pc-os/time.frame inside the app).
  try {
    inst.start();
  } catch (err) {
    // start() failed — clean up the canvas + restore the grid.
    stopVisual();
    throw err;
  }
}

export { stopVisual, currentVisualId };
