// launch-visual — host-realm mount function for visual-kind apps (wallpapers and
// screensavers). Analogous to boot's `launchApp` for windowed apps, but instead
// of a shadow-root host div + mountWidget, it:
//
//   1. Loads the app source into a SES Compartment (shared compartment-loader),
//      merging a per-launch pc-os/canvas module into the regular app map.
//   2. Calls App() — must return { start(): void; stop(): void; isActive(): boolean }.
//   3. Creates the host canvas via visual-manager (mutual exclusion enforced).
//   4. Populates the canvas facade with live methods bound to the real element.
//   5. Calls inst.start() to begin the animation loop.
//
// The canvas element stays 100% host-realm. No DOM reference crosses the membrane:
// the compartment reaches the canvas only through the narrow pc-os/canvas facade.
//
// HOST REALM: DOM-aware, not sandboxed. Import only from js/system/**.

import { loadCompartmentModule } from "./compartment-loader.ts";
import { buildModuleMap } from "./module-map.ts";
import { appRoot } from "./app-registry.ts";
import { buildCanvasFacade } from "/js/runtime/capabilities/canvas.ts";
import { activePlatform } from "/js/platform/contract.ts";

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

function isAppFn(v: unknown): v is () => unknown {
  return typeof v === "function";
}

/**
 * Load a visual-kind app's App() factory. The regular app module map is merged
 * with `extras` (here, the live pc-os/canvas namespace) so the app can require
 * "pc-os/canvas" without modifying the global default map — windowed apps never
 * need the canvas facade.
 */
async function loadVisualApp(id: string, extras: Record<string, object>): Promise<() => unknown> {
  const appDir = `${appRoot(id)}${id}/`;
  const exports = await loadCompartmentModule({
    id,
    entryPath: `${appDir}index.tsx`,
    moduleMap: { ...buildModuleMap(id), ...extras },
    confineRoot: appDir,
    escapeMessage: (resolved) => `app "${id}" relative import escapes its directory: ${resolved}`,
  });
  const App = exports.App;
  if (!isAppFn(App)) throw new Error(`app "${id}" must export a function App()`);
  return App;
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

  const App = await loadVisualApp(id, { "pc-os/canvas": canvasNs });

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
  // an opaque VisualHandle (the canvas/ctx stay inside the platform).
  const surface = activePlatform().renderer.startVisual(id, kind, () => inst.stop());

  // NOW wire the real facade methods into the live namespace object. The app's
  // closure over `canvasNs` will see these when start() calls getSize()/redraw().
  const facade = buildCanvasFacade(surface);
  canvasNs.getSize = () => facade.getSize();
  canvasNs.redraw = (fn) => facade.redraw(fn);

  // Start the visual (begins the rAF loop via pc-os/time.frame inside the app).
  try {
    inst.start();
  } catch (err) {
    // start() failed — clean up the canvas + restore the grid.
    activePlatform().renderer.stopVisual();
    throw err;
  }
}

// Re-exported for boot's __pcBoot bridge — delegate to the active platform.
export function stopVisual(): void {
  activePlatform().renderer.stopVisual();
}
export function currentVisualId(): string | null {
  return activePlatform().renderer.currentVisualId();
}
