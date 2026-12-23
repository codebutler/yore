import { propertyAt } from "../../../std/record.ts";
// Wren↔registry bridge for the `Apps` namespace — pure JS, easier to test in
// isolation than wedged into stdlib.js. The dispatcher implements the
// Standard Suite (launch/activate/quit/kill/show/hide/isVisible/isRunning/
// windows/list/exists) plus a generic `tell` that calls a named method on
// the app's instance. Verb declarations (the dictionary) are NOT consulted
// here — that comes with PR C of docs/cross-app-scripting.md. v1's `tell`
// is back-compat with the existing ad-hoc intent methods (Mail.openCompose,
// Buzz.openIm, …) — any callable on the instance is fair game.
//
// Deps that are deliberately injected (not imported here) so
// app-dispatch.test.js can exercise the dispatch logic against stubs
// without booting the real app registry:
//
//   registry  — { APPS, openApp, quitApp, killApp, loadAppModule,
//                 appWindows, listRunningProcesses, isAppActive }
//   wm        — { activateWindow,            (window-manager bringToFront)
//                 restoreWindow?,            (window-actions un-minimize+raise;
//                                             lazy-imported when not injected)
//                 frontmostWindow? }         (focus-order lookup; falls back to
//                                             an appWindows heuristic)
//   serialize(value) → JSON-able             (drops DOM nodes etc.; falls
//                                             back to null on cycles)
//   dictionary — optional { getVerbDecl(apps, appId, verb), validateArgs }
//                (real impl from sdk/system/scripting/dictionary.js; tests pass
//                 stubs or omit to exercise the back-compat path)
//
// The dispatcher throws Error instances with a `.code` string so the
// stdlib glue can wrap them in the {__err:{code, message}} envelope every
// other stdlib host method already uses.

const WINDOWED_KINDS = new Set(["app"]);

// A {app, id} handle as vended to the Wren-side AppWindow proxy (arrives back
// via JSON, so fields are only trusted after the null checks).
type WinRef = { app?: string | null; id?: unknown } | null | undefined;

// Window surface the dispatcher reads. The real registry hands out semantic
// toolkit Windows; tests provide the same semantic test doubles.
export interface DispatchWindowBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}
export interface DispatchWindow {
  label(): string;
  name(): string;
  app(): string | null;
  frame(): DispatchWindowBounds;
  title: ((value: string) => DispatchWindow) | ((value: string) => void);
  setGeometry:
    | ((value: Partial<DispatchWindowBounds>) => DispatchWindow | DispatchWindowBounds)
    | ((value: Partial<DispatchWindowBounds>) => void);
}
export interface DispatchWindowSystem {
  instanceKey(): string | number | null | undefined;
  group(): string | null;
  frameState(): { minimized: boolean; closed: boolean; active: boolean; collapsed?: boolean };
}
type DispatchWin = DispatchWindow;

// The injected dependency shapes (method syntax on purpose — the real
// modules' narrower signatures stay assignable).
export type DispatchAppEntry = {
  label?: string;
  kind?: string;
  category?: string;
  icon?: string | null;
  scripting?: () => unknown;
  verbs?: Record<string, unknown>;
  events?: Record<string, unknown>;
  scriptClass?: string;
};
type DispatchRegistry<W extends DispatchWin = DispatchWin> = {
  APPS: Record<string, DispatchAppEntry>;
  openApp(id: string): unknown;
  quitApp(id: string): unknown;
  killApp(id: string): unknown;
  loadAppModule(id: string): Promise<unknown>;
  appWindows(id: string): W[];
  listRunningProcesses(): Array<{ id: string }>;
  isAppActive(id: string): boolean;
};
export type DispatchWm<W extends DispatchWin = Window> = {
  activateWindow(win: W): void;
  restoreWindow?(this: void, win: W): void;
  frontmostWindow?(app: string): W | null | undefined;
  clampToViewport?(win: W, left: number, top: number): { left: number; top: number };
};
// The slice of a normalized verb declaration the dispatcher reads/relays.
type VerbDeclLike = {
  args?: Record<string, unknown>;
  returns?: { type?: string };
  raises?: boolean;
};
type DictionaryLike = {
  getVerbDecl(
    apps: Record<string, DispatchAppEntry>,
    appId: string,
    verb: string,
  ): VerbDeclLike | null;
  validateArgs(decl: VerbDeclLike, args: unknown, ctx?: string): unknown;
};

// A lazily-loaded scripting module: either `verbs` records built with
// `verb(input, output, run)` (preferred — validates both args and return
// values) or legacy named verb handlers plus an optional `schemas` table.
type VerbSchemaLike = { safeParse?: unknown };
type VerbRecordLike = {
  input?: VerbSchemaLike;
  output?: VerbSchemaLike;
  run?: unknown;
};
type ScriptingModuleLike = {
  verbs?: Record<string, VerbRecordLike | undefined>;
  schemas?: Record<string, VerbSchemaLike | undefined>;
} & Record<string, unknown>;

class DispatchError extends YoreError {
  constructor(code: string, message: string) {
    super(message, code);
  }
}
// Explicitly annotated so control-flow analysis treats calls as
// never-returning (an inferred arrow type doesn't qualify).
const fail: (code: string, message: string) => never = (code, message) => {
  throw new DispatchError(code, message);
};

function isBounds(value: unknown): value is [number, number, number, number] {
  return (
    Array.isArray(value) &&
    value.length === 4 &&
    value.every((entry) => typeof entry === "number" && Number.isFinite(entry))
  );
}

// Format a Zod parse error into a one-line BAD_ARGS message. Duck-typed on the
// `.issues` shape so we don't import zod here (the scripting module owns it).
function formatZodIssues(error: unknown) {
  const source: unknown =
    error !== null && typeof error === "object" && "issues" in error ? error.issues : undefined;
  if (source != null && !Array.isArray(source))
    throw new TypeError("Scripting validation issues are not an array");
  const raw: readonly unknown[] = source ?? [];
  const issues = raw.map((value) => {
    if (value === null || typeof value !== "object")
      throw new TypeError("Scripting validation issue is not an object");
    const path: unknown = "path" in value ? value.path : undefined;
    const message: unknown = "message" in value ? value.message : undefined;
    if (
      path !== undefined &&
      (!Array.isArray(path) ||
        !path.every((part: unknown) => typeof part === "string" || typeof part === "number"))
    )
      throw new TypeError("Scripting validation issue has an invalid path");
    if (message !== undefined && typeof message !== "string")
      throw new TypeError("Scripting validation issue has an invalid message");
    return { path, message };
  });
  return (
    issues
      .map((i) => (i.path?.length ? `${i.path.join(".")}: ${String(i.message)}` : i.message))
      .join("; ") || "invalid arguments"
  );
}

function entryOrThrow(registry: DispatchRegistry, id: string) {
  const entry = propertyAt(registry.APPS, id);
  if (!entry) fail("UNKNOWN_APP", `no app "${id}"`);
  return entry;
}

// Only show/hide need a window to act on. A wallpaper or screensaver
// is a full-desktop visual with none, so the queries
// (isVisible, windows, windowCount) still answer for it — it simply has no
// windows — and launch/quit are how a script starts and stops it.
function assertWindowed(entry: DispatchAppEntry, id: string, verb: string) {
  if (!WINDOWED_KINDS.has(entry.kind || "")) {
    fail(
      "KIND_MISMATCH",
      `${id} is a ${String(entry.kind)} with no window to ${verb}; use launch or quit instead`,
    );
  }
}

// Stamp a stable id on a window so the AppWindow proxy (Apps.windows) can
// re-find it later for property reads and actions. Cached windows
// (Text/Page/Sheet/Paint/Mail) already carry an instanceKey (the inode);
// uncached ones (Filer's per-folder, Buzz IM windows) get a fresh
// `w_<random>` minted lazily on first snapshot and stored in a WeakMap
// keyed by the interned handle. Stable until the window is collected.
const scriptIds = new WeakMap<object, string>();

function windowId<W extends object>(
  win: W | null | undefined,
  project: (win: W) => DispatchWindowSystem,
) {
  if (!win) return null;
  const instanceKey = project(win).instanceKey();
  if (instanceKey != null) return instanceKey;
  const existing = scriptIds.get(win);
  if (existing) return existing;
  const id = "w_" + Math.random().toString(36).slice(2, 10);
  scriptIds.set(win, id);
  return id;
}

export function ensureWindowId(win: Window | null | undefined) {
  return windowId(win, windowSystem);
}

// Lightweight window snapshot — what Apps.windows() returns. Wrapped on
// the Wren side into an AppWindow class (see stdlib/app.wren). `label()` already
// falls back to `name()`.
function snapshotWindowWith<W extends DispatchWin>(
  win: W,
  project: (win: W) => DispatchWindowSystem,
) {
  const r = win.frame();
  return {
    id: windowId(win, project),
    app: win.app() || null,
    label: win.label() || "",
    group: project(win).group(),
    minimized: project(win).frameState().minimized,
    collapsed: project(win).frameState().collapsed === true,
    focused: project(win).frameState().active,
    bounds: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
  };
}

// Settable AppWindow props vs the read-only remainder of the snapshot shape.
// `group` is deliberately read-only: regrouping a live window would orphan
// its cluster members (issue #63). Pure — bun-tested without a DOM.
const WINDOW_SETTABLE_PROPS = new Set(["title", "bounds"]);
const WINDOW_READ_ONLY_PROPS = new Set([
  "group",
  "app",
  "id",
  "label",
  "minimized",
  "collapsed",
  "focused",
]);

export function validateWindowSet(prop: string, value: unknown) {
  if (!WINDOW_SETTABLE_PROPS.has(prop)) {
    if (WINDOW_READ_ONLY_PROPS.has(prop)) {
      fail("WINDOW_PROP_READ_ONLY", `window property "${prop}" is read-only`);
    }
    fail("UNKNOWN_WINDOW_PROP", `unknown window property "${prop}"`);
  }
  if (prop === "title" && typeof value !== "string") {
    fail("BAD_ARGS", `title must be a string (got ${typeof value})`);
  }
  if (prop === "bounds") {
    if (!isBounds(value))
      fail("BAD_ARGS", `bounds must be [x, y, w, h] numbers (got ${JSON.stringify(value)})`);
    const [, , w, h] = value;
    if (w <= 0 || h <= 0)
      fail("BAD_ARGS", `bounds width/height must be positive (got ${String(w)}x${String(h)})`);
  }
}

export const STANDARD_VERBS = new Set([
  "launch",
  "activate",
  "quit",
  "kill",
  "show",
  "hide",
  "isVisible",
  "isRunning",
  "windows",
  "windowCount",
]);

export function isStandardVerb(verb: string) {
  return STANDARD_VERBS.has(verb);
}

/**
 * Build a dispatcher bound to a particular registry/wm/serialize triple.
 * The stdlib glue passes the real implementations; the test passes stubs.
 *
 * `checkPermission(appId, verb, label)` — optional first-use permission
 * gate (issue #66): awaited before any control verb (Standard Suite
 * mutations, every `tell` intent, window actions); throws to deny. Only
 * the Wren stdlib wires it (sdk/system/scripting/internal/permissions.js) — Butler's
 * tell_app tool and in-realm direct callers stay ungated.
 */
type DispatcherCommon<W extends DispatchWin> = {
  wm: DispatchWm<W>;
  serialize?: (value: unknown) => unknown;
  dictionary?: DictionaryLike | null;
  checkPermission?: ((id: string, verb: string, label: unknown) => Promise<void>) | null;
};
// Production dependencies keep the real Window route. A semantic fixture must
// supply its consumed system capabilities explicitly, without claiming to be
// a complete toolkit Window.
export type DispatcherDependencies = DispatcherCommon<Window> & {
  registry: DispatchRegistry<Window>;
  projectWindowSystem?: never;
};
type ProjectedDispatcherDependencies<W extends DispatchWin> = DispatcherCommon<W> & {
  registry: DispatchRegistry<W>;
  projectWindowSystem: (win: W) => DispatchWindowSystem;
};
export function createAppDispatcher<W extends DispatchWin>(
  options: ProjectedDispatcherDependencies<W>,
): ReturnType<typeof buildAppDispatcher<W>>;
export function createAppDispatcher(
  options: DispatcherDependencies,
): ReturnType<typeof buildAppDispatcher<Window>>;
export function createAppDispatcher<W extends DispatchWin>(
  options: DispatcherDependencies | ProjectedDispatcherDependencies<W>,
) {
  if (options.projectWindowSystem) return buildAppDispatcher(options);
  return buildAppDispatcher(options);
}
function buildAppDispatcher<W extends DispatchWin>({
  registry,
  wm,
  serialize = (value) => value,
  dictionary = null,
  checkPermission = null,
  projectWindowSystem,
}: DispatcherCommon<W> & {
  registry: DispatchRegistry<W>;
  projectWindowSystem?: (win: W) => DispatchWindowSystem;
}) {
  const toolkitWindow = (win: W): Window => {
    if (!(win instanceof Window))
      fail("UNKNOWN_WINDOW", "This window action requires a toolkit Window");
    return win;
  };
  const project = (win: W): DispatchWindowSystem =>
    projectWindowSystem ? projectWindowSystem(win) : windowSystem(toolkitWindow(win));
  const ensureWindowId = (win: W | null | undefined) => windowId(win, project);
  const snapshotWindow = (win: W) => snapshotWindowWith(win, project);
  async function gate(id: string, verb: string) {
    if (!checkPermission) return;
    await checkPermission(id, verb, registry.APPS[id]?.label || id);
  }

  // Verb handlers may live in a module the manifest points at via
  // `scripting: () => import("./scripting.ts")` — loaded lazily on the first
  // tell and cached, so a verb's implementation stays out of the create()
  // instance. Intent methods that double as verbs (Mail.openCompose) keep
  // resolving off the instance via the fallback in intentCall.
  const scriptingModules = new Map<string, Promise<unknown>>();
  function loadScripting(id: string) {
    const thunk = registry.APPS[id]?.scripting;
    if (!thunk) return Promise.resolve(null);
    if (!scriptingModules.has(id)) scriptingModules.set(id, Promise.resolve(thunk()));
    return scriptingModules.get(id);
  }
  // ── Window targeting (issue #440) ──────────────────────────────────
  // Un-minimize + raise a window so a verb's effect is visible. restoreWindow
  // already brings to front, so the two branches never double-raise.
  async function raiseWindow(win: W | null | undefined) {
    if (!win) return;
    // flag("closed") covers a hidden window still mid-fade (hideWindowGroup
    // adds minimized only after the fade-out completes).
    const state = project(win).frameState();
    if (state.minimized || state.closed) {
      const restore = wm.restoreWindow;
      if (restore) restore(win);
      else (await import("../../windows.ts")).restoreWindow(toolkitWindow(win));
    } else {
      wm.activateWindow(win);
    }
  }

  // The window a windowless tell should show its effect on: focus order
  // when the WM lookup is injected (matches toolkit apps' active()), else
  // the active window, else the most recently opened.
  function frontWindowOf(id: string) {
    if (wm.frontmostWindow) {
      const w = wm.frontmostWindow(id);
      if (w && !project(w).frameState().closed) return w;
    }
    const wins = registry.appWindows(id);
    return wins.find((w) => project(w).frameState().active) || wins[wins.length - 1] || null;
  }

  // Resolve an explicit `opts.window` selector — a stable window id
  // (instanceKey / scriptId, as vended by Apps.windows / Butler's list_open)
  // or a window title. Throws UNKNOWN_WINDOW listing what IS open so a
  // caller (or LLM) can self-correct.
  function resolveNamedWindow(id: string, selector: string) {
    const wins = registry.appWindows(id);
    for (const w of wins) {
      if (ensureWindowId(w) === selector) return w;
    }
    for (const w of wins) {
      if (w.label() === selector || w.name() === selector) return w;
    }
    const open = wins.map((w) => w.label() || w.name() || ensureWindowId(w)).filter(Boolean);
    fail(
      "UNKNOWN_WINDOW",
      `${id} has no window "${selector}" (open: ${open.join(", ") || "none"})`,
    );
  }

  // ── Registry queries ───────────────────────────────────────────────
  function listApps() {
    const running = new Set<string>();
    for (const row of registry.listRunningProcesses()) running.add(row.id);
    const out = [];
    for (const [id, entry] of Object.entries(registry.APPS)) {
      out.push({
        id,
        label: entry.label,
        kind: entry.kind,
        category: entry.category || entry.kind,
        icon: entry.icon || null,
        isRunning: running.has(id),
      });
    }
    return out;
  }

  function exists(id: string) {
    return !!registry.APPS[id];
  }

  function isRunning(id: string) {
    if (!propertyAt(registry.APPS, id)) return false;
    for (const row of registry.listRunningProcesses()) {
      if (row.id === id) return true;
    }
    return false;
  }

  // ── Standard Suite ─────────────────────────────────────────────────
  // For windowed apps, we await mod.show() directly rather than going
  // through openApp — the registry's openApp deliberately doesn't await
  // mod.show() (many callers don't care), but scripts need deterministic
  // completion ("Apps.launch then Apps.windows" must see the mounted window).
  // For visuals we still go through openApp so mutual exclusion holds.
  async function launch(id: string) {
    const entry = entryOrThrow(registry, id);
    await gate(id, "launch");
    if (WINDOWED_KINDS.has(entry.kind || "")) {
      const mod = (await registry.loadAppModule(id)) as Record<string, unknown>;
      const showFn = mod.show;
      if (typeof showFn !== "function") {
        fail("VERB_NOT_IMPLEMENTED", `${id} doesn't export show()`);
      }
      await Reflect.apply(showFn, undefined, []);
    } else {
      await registry.openApp(id);
    }
  }

  async function activate(id: string) {
    const entry = entryOrThrow(registry, id);
    await gate(id, "activate");
    await launch(id);
    // For windowed apps, also bring a window to the front. Visual kinds
    // are already foreground by virtue of starting.
    if (WINDOWED_KINDS.has(entry.kind || "")) {
      const wins = registry.appWindows(id);
      const first = wins.find((w) => !project(w).frameState().minimized) || wins.at(0);
      if (first) wm.activateWindow(first);
    }
  }

  async function quit(id: string) {
    entryOrThrow(registry, id);
    await gate(id, "quit");
    await registry.quitApp(id);
  }

  async function kill(id: string) {
    entryOrThrow(registry, id);
    await gate(id, "kill");
    registry.killApp(id);
  }

  async function show(id: string) {
    const entry = entryOrThrow(registry, id);
    assertWindowed(entry, id, "show");
    await gate(id, "show");
    const mod = (await registry.loadAppModule(id)) as Record<string, unknown>;
    const showFn = mod.show;
    if (typeof showFn !== "function") {
      fail("VERB_NOT_IMPLEMENTED", `${id} doesn't export show()`);
    }
    await Reflect.apply(showFn, undefined, []);
  }

  async function hide(id: string) {
    const entry = entryOrThrow(registry, id);
    assertWindowed(entry, id, "hide");
    await gate(id, "hide");
    const mod = (await registry.loadAppModule(id)) as Record<string, unknown>;
    const hideFn = mod.hide;
    if (typeof hideFn !== "function") {
      fail("VERB_NOT_IMPLEMENTED", `${id} doesn't export hide()`);
    }
    await Reflect.apply(hideFn, undefined, []);
  }

  // For a full-screen visual, "visible" is "running": it shows while it
  // runs (the registry's isAppActive already answers per kind).
  function isVisible(id: string) {
    entryOrThrow(registry, id);
    return registry.isAppActive(id);
  }

  function windows(id: string) {
    entryOrThrow(registry, id);
    return registry.appWindows(id).map(snapshotWindow);
  }

  function windowCount(id: string) {
    return windows(id).length;
  }

  // ── AppWindow proxy operations ───────────────────────────────────────────
  // resolveWinRef walks the app's windows looking for a matching id.
  // The Wren-side AppWindow caches its ref, so the JS side has to handle
  // "this window has been closed since the ref was minted" gracefully:
  // missing → UNKNOWN_WINDOW; the script can wrap in Fiber.try() to
  // tolerate races.
  function resolveWinRef(ref: WinRef) {
    const app = ref?.app;
    const id = ref?.id;
    if (!app || id == null) {
      fail("UNKNOWN_WINDOW", `window ref must carry {app, id} (got ${JSON.stringify(ref)})`);
    }
    if (typeof id !== "string" && typeof id !== "number")
      fail("UNKNOWN_WINDOW", "window ref id must be a string or number");
    const all = registry.appWindows(app);
    for (const w of all) {
      const wid = ensureWindowId(w);
      if (wid === id) return w;
    }
    fail("UNKNOWN_WINDOW", `${app}#${String(id)} not found (closed since vended?)`);
  }

  function getWindow(ref: WinRef) {
    return snapshotWindow(resolveWinRef(ref));
  }

  /** The snapshot of a desktop window an app owns (its obstacle, B5), or
   *  null for a window of no app. */
  function windowSnapshot(win: W) {
    return win.app() ? snapshotWindow(win) : null;
  }

  async function actOnWindow(ref: WinRef, method: string) {
    const win = resolveWinRef(ref);
    await gate(ref?.app || "", method);
    // Lazy-load to dodge a startup cycle: the window-actions module
    // depends on a bunch of UI plumbing we don't want at app-dispatch
    // load time.
    const wa = await import("../../windows.ts");
    switch (method) {
      case "close":
        await wa.closeWindow(toolkitWindow(win));
        return null;
      case "focus":
        wm.activateWindow(win);
        return null;
      case "minimize":
        wa.minimizeWindow(toolkitWindow(win));
        return null;
      case "restore":
        wa.restoreWindow(toolkitWindow(win));
        return null;
      case "collapse":
      case "expand":
        wa.setWindowCollapsed(toolkitWindow(win), method === "collapse");
        return null;
      default:
        fail("UNKNOWN_VERB", `window method "${method}" not supported`);
    }
  }

  // window.set — property setters on the AppWindow proxy (issue #63). Validation
  // is pure (bun-testable); the bounds clamp goes through the injected
  // wm.clampToViewport (real impl: window-manager's helper) so a script
  // can't strand a window's titlebar off-screen.
  async function setWindowProp(ref: WinRef, prop: string, value: unknown) {
    validateWindowSet(prop, value);
    const win = resolveWinRef(ref);
    await gate(ref?.app || "", "window.set");
    switch (prop) {
      case "title": {
        if (typeof value !== "string") fail("BAD_ARGS", "title must be a string");
        win.title(value);
        break;
      }
      case "bounds": {
        if (!isBounds(value)) {
          fail("BAD_ARGS", "bounds must be numbers");
        }
        const [rawX, rawY, rawW, rawH] = value;
        const x = Math.round(rawX),
          y = Math.round(rawY),
          w = Math.round(rawW),
          h = Math.round(rawH);
        const pos = wm.clampToViewport ? wm.clampToViewport(win, x, y) : { left: x, top: y };
        win.setGeometry({ left: pos.left, top: pos.top, width: w, height: h });
        break;
      }
      default:
        // validateWindowSet only lets title/bounds through.
        fail("UNKNOWN_WINDOW_PROP", `window property "${prop}" not settable`);
    }
    return snapshotWindow(win);
  }

  // ── Generic tell ───────────────────────────────────────────────────
  // Standard Suite checked first so an app can't shadow `launch`/`quit`
  // with an identically-named intent verb. Then `scripting.ts` `verbs.<verb>`
  // (Zod input + output schemas) or legacy handler / instance method fallback.
  // `opts` (optional, 4th arg) carries:
  //   timeout — ms: the verb call is raced against setTimeout and TIMEOUT is
  //     thrown on expiry (issue #64, AppleScript's `with timeout`). No
  //     cancellation — the underlying JS call still runs to completion; only
  //     the caller's fiber wakes early so the script can react.
  //   window — a window id or title (issue #440): the named window is
  //     restored + raised BEFORE the verb runs, so the per-app frontmost
  //     targeting every app already uses picks exactly that window. Omitted →
  //     today's frontmost behavior. Intent verbs only — Standard Suite verbs
  //     are app-level (use the AppWindow proxy's focus/minimize for those).
  function parseTellOpts(verb: string, opts: unknown) {
    const o = opts as { timeout?: unknown; window?: unknown } | null | undefined;
    const timeout = o?.timeout ?? null;
    if (
      timeout != null &&
      (typeof timeout !== "number" || !Number.isFinite(timeout) || timeout <= 0)
    ) {
      fail(
        "BAD_ARGS",
        `opts.timeout must be a positive number of milliseconds (got ${JSON.stringify(timeout)})`,
      );
    }
    const windowSel = o?.window ?? null;
    if (windowSel != null && typeof windowSel !== "string") {
      fail(
        "BAD_ARGS",
        `opts.window must be a window id or title string (got ${JSON.stringify(windowSel)})`,
      );
    }
    if (windowSel != null && STANDARD_VERBS.has(verb)) {
      fail(
        "BAD_ARGS",
        `opts.window doesn't apply to Standard Suite verb "${verb}" — use the window proxy (focus/minimize/restore/close) to act on one window`,
      );
    }
    return { timeout, windowSel };
  }

  async function withTimeout<T>(
    id: string,
    verb: string,
    timeout: number | null,
    call: Promise<T>,
  ): Promise<T> {
    if (timeout == null) return await call;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expiry = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new DispatchError("TIMEOUT", `${id}.${verb} exceeded ${String(timeout)}ms`));
      }, timeout);
    });
    try {
      return await Promise.race([call, expiry]);
    } finally {
      clearTimeout(timer);
      // If the race was lost to the timeout, the still-running call must
      // not surface an unhandled rejection when it eventually settles.
      call.catch(() => {});
    }
  }

  function bytesArgName(decl: VerbDeclLike | null): string {
    for (const [name, spec] of Object.entries(decl?.args ?? {})) {
      if (
        typeof spec === "object" &&
        spec !== null &&
        (spec as { type?: unknown }).type === "bytes"
      ) {
        return name;
      }
    }
    return "bytes";
  }

  function mergeBinaryArgs(
    decl: VerbDeclLike | null,
    args: unknown,
    bytes: Uint8Array | null | undefined,
    ctx: string,
  ): unknown {
    if (bytes == null) return args;
    if (args != null && (typeof args !== "object" || Array.isArray(args))) {
      fail("BAD_ARGS", `${ctx}: args must be a record`);
    }
    const base = (args as Record<string, unknown> | null) ?? {};
    return { ...base, [bytesArgName(decl)]: bytes };
  }

  function toBytes(value: unknown, ctx: string): Uint8Array {
    if (value == null) return new Uint8Array(0);
    if (value instanceof Uint8Array) return value;
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    if (ArrayBuffer.isView(value))
      return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    fail("BAD_RESULT", `${ctx}: expected binary bytes result (got ${typeof value})`);
  }

  /** `caller`: the calling program's name, for a verb that says who asked. */
  async function tell(
    id: string,
    verb: string,
    args: unknown,
    opts: unknown = null,
    caller?: string,
  ) {
    entryOrThrow(registry, id);
    const { timeout, windowSel } = parseTellOpts(verb, opts);
    const call = STANDARD_VERBS.has(verb)
      ? // Mutating standard verbs gate inside their own implementations;
        // read-only ones stay ungated.
        standardCall(id, verb, args)
      : intentCall(id, verb, args, windowSel, false, caller);
    return withTimeout(id, verb, timeout, call);
  }

  async function tellBin(
    id: string,
    verb: string,
    args: unknown = null,
    bytes: Uint8Array | null = null,
    opts: unknown = null,
  ): Promise<Uint8Array> {
    entryOrThrow(registry, id);
    if (STANDARD_VERBS.has(verb)) {
      fail("BAD_ARGS", `Standard Suite verb "${verb}" does not return binary bytes`);
    }
    const { timeout, windowSel } = parseTellOpts(verb, opts);
    const decl = dictionary?.getVerbDecl ? dictionary.getVerbDecl(registry.APPS, id, verb) : null;
    const merged = mergeBinaryArgs(decl, args, bytes, `${id}.${verb}`);
    const call = intentCall(id, verb, merged, windowSel, true) as Promise<Uint8Array>;
    return withTimeout(id, verb, timeout, call);
  }

  async function tellBytes(
    id: string,
    verb: string,
    bytes: Uint8Array,
    args: unknown = null,
    opts: unknown = null,
  ): Promise<unknown> {
    entryOrThrow(registry, id);
    if (STANDARD_VERBS.has(verb)) {
      fail("BAD_ARGS", `Standard Suite verb "${verb}" does not accept binary bytes`);
    }
    const { timeout, windowSel } = parseTellOpts(verb, opts);
    const decl = dictionary?.getVerbDecl ? dictionary.getVerbDecl(registry.APPS, id, verb) : null;
    const merged = mergeBinaryArgs(decl, args, bytes, `${id}.${verb}`);
    const call = intentCall(id, verb, merged, windowSel, false);
    return withTimeout(id, verb, timeout, call);
  }

  function runSchema(
    schema: VerbSchemaLike,
    value: unknown,
    code: "BAD_ARGS" | "BAD_RESULT",
    prefix: string,
  ): unknown {
    if (typeof schema.safeParse !== "function") {
      throw new TypeError(`${prefix}: schema has no safeParse()`);
    }
    const r: unknown = Reflect.apply(schema.safeParse, schema, [value]);
    if (
      r === null ||
      typeof r !== "object" ||
      !("success" in r) ||
      typeof r.success !== "boolean"
    ) {
      throw new TypeError("Scripting schema returned no validation result");
    }
    if (!r.success) {
      fail(code, `${prefix}: ${formatZodIssues("error" in r ? r.error : undefined)}`);
    }
    return "data" in r ? r.data : undefined;
  }

  async function intentCall(
    id: string,
    verb: string,
    args: unknown,
    windowSel: string | null = null,
    binaryResult = false,
    caller?: string,
  ) {
    // Every non-standard tell is a control verb — gate before loading
    // the app module so a denied script doesn't even boot the target.
    await gate(id, verb);
    // Explicit window targeting: restore + raise the named window FIRST,
    // making it the app's frontmost — which is exactly what every app's
    // verb targeting (active() / frontEntry()) drives. Resolved after the
    // gate so a denied script never mutates window state.
    const targetWin = windowSel != null ? resolveNamedWindow(id, windowSel) : null;
    if (targetWin) await raiseWindow(targetWin);
    const mod = (await registry.loadAppModule(id)) as Record<string, unknown>;
    const handlers = (await loadScripting(id)) as ScriptingModuleLike | null;
    const decl = dictionary?.getVerbDecl ? dictionary.getVerbDecl(registry.APPS, id, verb) : null;
    const verbDef = handlers?.verbs?.[verb];
    let result: unknown;
    if (verbDef && typeof verbDef.run === "function") {
      const validatedArgs = verbDef.input
        ? runSchema(verbDef.input, args ?? {}, "BAD_ARGS", `${id}.${verb}`)
        : args;
      const rawResult: unknown = await Reflect.apply(verbDef.run, undefined, [
        validatedArgs,
        caller,
      ]);
      result = verbDef.output
        ? runSchema(verbDef.output, rawResult, "BAD_RESULT", `${id}.${verb}`)
        : rawResult;
    } else {
      const pick = (name: string) =>
        typeof handlers?.[name] === "function" ? handlers[name] : mod[name];
      const fn = pick(verb);
      if (typeof fn !== "function") {
        fail(
          decl ? "VERB_NOT_IMPLEMENTED" : "UNKNOWN_VERB",
          decl
            ? `${id}'s manifest declares "${verb}" but neither its scripting module nor instance exports ${verb}()`
            : `${id} doesn't respond to "${verb}"`,
        );
      }
      // Validate args: a Zod schema on the scripting module (`schemas.<verb>`)
      // wins; else the manifest's verb declaration. Duck-typed so the dispatcher
      // never imports zod (the scripting module owns it, lazily).
      const schema = handlers?.schemas?.[verb];
      let validatedArgs = args;
      if (schema && typeof schema.safeParse === "function") {
        validatedArgs = runSchema(schema, args ?? {}, "BAD_ARGS", `${id}.${verb}`);
      } else if (decl && dictionary) {
        validatedArgs = dictionary.validateArgs(decl, args, `${id}.${verb}`);
      }
      result = await Reflect.apply(fn, undefined, [validatedArgs]);
    }
    // Raise the target so the effect is visible (issue #440) — no invisible
    // edits into a minimized/background window. Only after SUCCESS (a failed
    // verb changes nothing worth showing); skipped for verbs declared
    // `raises: false` (read-only queries, or verbs like filer.showDesktop
    // whose whole point a raise would undo) and when an explicit target was
    // already raised before the verb. Best-effort: a raise hiccup must not
    // fail a verb that already succeeded.
    if (!targetWin && (!decl || decl.raises !== false)) {
      try {
        await raiseWindow(frontWindowOf(id));
      } catch (e) {
        console.warn(`[app-dispatch] raise after ${id}.${verb} failed:`, e);
      }
    }
    return binaryResult ? toBytes(result, `${id}.${verb}`) : serialize(result);
  }

  async function standardCall(id: string, verb: string, _args: unknown) {
    switch (verb) {
      case "launch":
        await launch(id);
        return null;
      case "activate":
        await activate(id);
        return null;
      case "quit":
        await quit(id);
        return null;
      case "kill":
        await kill(id);
        return null;
      case "show":
        await show(id);
        return null;
      case "hide":
        await hide(id);
        return null;
      case "isVisible":
        return isVisible(id);
      case "isRunning":
        return isRunning(id);
      case "windows":
        return windows(id);
      case "windowCount":
        return windowCount(id);
      default:
        fail("UNKNOWN_VERB", `Standard verb "${verb}" not implemented`);
    }
  }

  return {
    listApps,
    exists,
    isRunning,
    launch,
    activate,
    quit,
    kill,
    show,
    hide,
    isVisible,
    windows,
    windowCount,
    tell,
    tellBin,
    tellBytes,
    getWindow,
    actOnWindow,
    windowSnapshot,
    setWindowProp,
  };
}

export { DispatchError };
import { YoreError } from "../../../std/errors.ts";
import { Window, windowSystem } from "../../../gui/internal/widgets/window.ts";
