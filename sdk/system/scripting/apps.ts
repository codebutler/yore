/**
 * Launches, arranges and controls other apps: the Standard Suite every app answers, and each app's own verbs.
 *
 * Apps are named by their id, a short lowercase name such as `calc`,
 * `text` or `mail`; `Apps.list()` shows every one. The Standard Suite —
 * `launch`, `activate`, `quit`, `kill`, `show`, `hide`, `isVisible`,
 * `isRunning`, `windows`, `windowCount` — works on every app. An app's own
 * verbs (Calc's `press`, Mail's `compose`) are called with `Apps.tell`; the
 * Scripting Reference lists them. Each call waits for the app.
 *
 * **Permission.** The first time a script tries to control an app (launch
 * it, quit it, call a verb, move or close one of its windows) the user is
 * asked "Allow scripts to control Calc?" with Always, Once and Never.
 * Always and Never are remembered; Once lasts until the script ends.
 * Questions that only look never ask. A refusal aborts with
 * `PERMISSION_DENIED`.
 *
 * **Errors.** A failed call aborts the fiber with a message that starts
 * with a code: `UNKNOWN_APP`, `UNKNOWN_VERB`, `BAD_ARGS`, `KIND_MISMATCH`,
 * `TIMEOUT`, `UNKNOWN_WINDOW`, `PERMISSION_DENIED`.
 *
 * @example
 * ```wren
 * import "system/scripting/apps" for Apps
 * if (!Apps.isRunning("calc")) Apps.launch("calc")
 * System.print(Apps.windowCount("calc")) //> 1
 * ```
 *
 * @example
 * ```ts
 * import { isRunning, launch, windowCount } from "../../sdk/system/scripting/apps.ts";
 * if (!(await isRunning("calc"))) await launch("calc");
 * console.log(await windowCount("calc")); // 1
 * ```
 *
 * @wren-service
 */

import type { JsonValue } from "../../std/json-value.ts";
import { createAppDispatcher } from "./internal/app-dispatch.ts";
import { programSpec, type Program } from "../program/internal/program.ts";
import { appControlGate } from "./internal/app-control.ts";
import { safeJsonable } from "./internal/safe-jsonable.ts";
import { provideAppWindows } from "./internal/app-windows.ts";
import { scriptingTellTransport } from "./internal/tell-transport.ts";
import { checkVerbMailKinds } from "./internal/verb-kinds.ts";

/** Who is asking: permission answered "Once" lasts as long as this signal.
 *  A Wren script's binding supplies an untrusted `program` and is asked before
 *  controlling an app; first-party desktop TypeScript (no `program`, or a
 *  trusted app-factory `Program`) is not asked. */
export interface CallerOptions {
  /** The calling program's lifetime (supplied for a script). */
  readonly signal?: AbortSignal;
  /** The program asking. A Wren program's binding supplies its own; the
   *  desktop's own TypeScript passes none (or its trusted factory `Program`)
   *  and is not prompted. */
  readonly program?: Program;
}

/** How `tell` calls a verb. */
export interface TellOptions {
  /** Milliseconds to wait for the verb before aborting with TIMEOUT. */
  readonly timeout?: number;
  /** Raise this window (its id or title) first, so the verb acts on it. */
  readonly window?: string;
  /** The calling program's lifetime (supplied for a script). */
  readonly signal?: AbortSignal;
  /** The program asking (see `CallerOptions.program`). */
  readonly program?: Program;
}

/** One app on the desktop, as `Apps.list` reports it. */
export interface AppInfo {
  /** Its id (`calc`). */
  readonly id: string;
  /** Its name as the Start menu shows it (`Calculator`). */
  readonly label: string;
  /** "app", "wallpaper" or "saver". */
  readonly kind: string;
  /** Its Start-menu category. */
  readonly category: string;
  /** Its icon's `px-*` class, if it has one. */
  readonly icon: string | null;
  /** Whether it is running now. */
  readonly isRunning: boolean;
}

type Dispatcher = ReturnType<typeof createAppDispatcher>;
type WindowSnapshot = ReturnType<Dispatcher["getWindow"]>;

/** Everything a dispatcher needs, loaded on first use (it pulls in the
 *  window manager). */
let depsPromise: Promise<
  Omit<Parameters<typeof createAppDispatcher>[0], "checkPermission">
> | null = null;
function deps() {
  return (depsPromise ??= (async () => {
    const [registry, wmIndex, actions, guiApp, dictionary] = await Promise.all([
      import("../apps.ts"),
      import("../windows/internal/index.ts"),
      import("../windows.ts"),
      import("../windows/toolkit-app.ts"),
      import("./dictionary.ts"),
    ]);
    return {
      registry,
      wm: {
        activateWindow: wmIndex.activateWindow,
        restoreWindow: actions.restoreWindow,
        frontmostWindow: guiApp.frontmostAppWindow,
        clampToViewport: wmIndex.clampToViewport,
      },
      serialize: safeJsonable,
      dictionary: { getVerbDecl: dictionary.getVerbDecl, validateArgs: dictionary.validateArgs },
    };
  })());
}

/** One gated dispatcher per untrusted script caller (`signal`), plus a shared
 *  trusted dispatcher for first-party desktop TypeScript (no `program`, or a
 *  `trusted` app-factory `Program`). An untrusted caller's "Once" answer lasts
 *  as long as its `signal` does (and covers the apps' own generated services
 *  too). */
const dispatchers = new WeakMap<AbortSignal, Promise<Dispatcher>>();
const anyCaller = new AbortController().signal;
let trustedDispatcher: Promise<Dispatcher> | null = null;

function isUntrustedProgram(program: Program | undefined): boolean {
  if (program === undefined) return false;
  const spec = programSpec(program);
  return !spec.trusted && !spec.shipped;
}

/** A program's `mailKind` arguments must be kinds its own app declares,
 *  shipped programs included (internal/verb-kinds.ts). */
async function checkMailKinds(
  id: string,
  verb: string,
  args: JsonValue | undefined,
  program: Program | undefined,
): Promise<void> {
  if (program === undefined) return;
  const { APPS } = await import("../apps.ts");
  checkVerbMailKinds(
    APPS[id]?.verbs?.[verb],
    args,
    programSpec(program),
    (app) => APPS[app]?.mailKinds ?? [],
  );
}

function dispatcher(options?: CallerOptions): Promise<Dispatcher> {
  if (!isUntrustedProgram(options?.program)) {
    return (trustedDispatcher ??= deps().then((base) => createAppDispatcher(base)));
  }
  const signal = options?.signal;
  const key = signal ?? anyCaller;
  let d = dispatchers.get(key);
  if (!d) {
    const gate = appControlGate(signal);
    d = deps().then((base) => createAppDispatcher({ ...base, checkPermission: gate.check }));
    dispatchers.set(key, d);
  }
  return d;
}

/** A JSON-able result as the JSON value it is. */
const json = (value: unknown): JsonValue => (value ?? null) as JsonValue;

/**
 * Every app on the desktop: id, label, kind, category, icon, and whether it is running.
 *
 * @example
 * ```wren
 * import "system/scripting/apps" for Apps
 * for (a in Apps.list()) if (a.id == "calc") System.print(a.label) //> Calculator
 * ```
 *
 * @example
 * ```ts
 * import { list } from "../../sdk/system/scripting/apps.ts";
 * for (const app of await list()) if (app.isRunning) console.log(app.label);
 * ```
 */
export async function list(): Promise<AppInfo[]> {
  return (await dispatcher(undefined)).listApps() as AppInfo[];
}

/** Whether an app with this id is installed. */
export async function exists(id: string): Promise<boolean> {
  return (await dispatcher(undefined)).exists(id);
}

/** Whether the app is running now (a window open, a tray icon, a service). */
export async function isRunning(id: string): Promise<boolean> {
  return (await dispatcher(undefined)).isRunning(id);
}

/** Starts the app: a windowed app shows its window; a wallpaper, screensaver or game starts. */
export async function launch(id: string, options: CallerOptions = {}): Promise<void> {
  await (await dispatcher(options)).launch(id);
}

/** Launches the app if it is not running and brings a window of it to the front. */
export async function activate(id: string, options: CallerOptions = {}): Promise<void> {
  await (await dispatcher(options)).activate(id);
}

/** Asks the app to quit, as its Quit menu would: it may ask to save first. */
export async function quit(id: string, options: CallerOptions = {}): Promise<void> {
  await (await dispatcher(options)).quit(id);
}

/** Ends the app at once, without asking it to save. */
export async function kill(id: string, options: CallerOptions = {}): Promise<void> {
  await (await dispatcher(options)).kill(id);
}

/** Shows the app's windows (a windowed app only: others abort with KIND_MISMATCH). */
export async function show(id: string, options: CallerOptions = {}): Promise<void> {
  await (await dispatcher(options)).show(id);
}

/** Hides the app's windows without quitting it (a windowed app only). */
export async function hide(id: string, options: CallerOptions = {}): Promise<void> {
  await (await dispatcher(options)).hide(id);
}

/** Whether a window of the app shows (a wallpaper, screensaver or game: whether it runs). */
export async function isVisible(id: string): Promise<boolean> {
  return (await dispatcher(undefined)).isVisible(id);
}

/**
 * The app's open windows, as AppWindow handles (none for a wallpaper, screensaver or game).
 *
 * @example
 * ```wren
 * import "system/scripting/apps" for Apps
 * for (w in Apps.windows("calc")) System.print(w.label) //> Calculator
 * ```
 *
 * @example
 * ```ts
 * import { windows } from "../../sdk/system/scripting/apps.ts";
 * for (const w of await windows("calc")) console.log(w.label); // "Calculator"
 * ```
 */
export async function windows(id: string): Promise<AppWindow[]> {
  const d = await dispatcher(undefined);
  return d.windows(id).map((snapshot) => windowFor(snapshot));
}

/**
 * How many windows the app has open.
 *
 * @wren-int
 */
export async function windowCount(id: string): Promise<number> {
  return (await dispatcher(undefined)).windowCount(id);
}

function wireTellOptions(options: TellOptions): { timeout?: number; window?: string } | null {
  const opts: { timeout?: number; window?: string } = {};
  if (options.timeout !== undefined) opts.timeout = options.timeout;
  if (options.window !== undefined) opts.window = options.window;
  return Object.keys(opts).length ? opts : null;
}

/**
 * Calls a verb the app declares, with its arguments (a Map), and returns the verb's answer.
 *
 * `options`: `{"timeout": ms}` aborts with TIMEOUT when the verb takes
 * longer (it still finishes); `{"window": id or title}` raises that window
 * first, so the verb acts on it.
 *
 * @example
 * ```wren
 * import "system/scripting/apps" for Apps
 * var fiber = Fiber.new { Apps.tell("calc", "press", {"key": "7"}) }
 * fiber.try()
 * if (fiber.error != null) System.print("Couldn't use Calc: %(fiber.error)")
 * ```
 *
 * @example
 * ```ts
 * import { tell } from "../../sdk/system/scripting/apps.ts";
 * try {
 *   await tell("calc", "press", { key: "7" }, { timeout: 2000 });
 * } catch (error) {
 *   console.log(`Couldn't use Calc: ${String(error)}`); // TIMEOUT: …
 * }
 * ```
 */
export async function tell(
  id: string,
  verb: string,
  args?: JsonValue,
  options: TellOptions = {},
): Promise<JsonValue> {
  const wireOpts = wireTellOptions(options);
  await checkMailKinds(id, verb, args, options.program);
  const remote = scriptingTellTransport();
  if (remote && !isUntrustedProgram(options.program)) {
    return json(await remote(id, verb, args ?? null, wireOpts));
  }
  const d = await dispatcher(options);
  return json(await d.tell(id, verb, args ?? null, wireOpts));
}

/**
 * Calls a verb that returns raw bytes, optionally passing JSON arguments and a raw byte payload.
 *
 * Rides the binary host channel (`Host.callBin`) so arbitrary bytes cross without
 * UTF-8 transcoding or JSON escaping. When `bytes` is provided, it is placed into
 * the verb's declared `bytes` argument (or `"bytes"` if the verb has no manifest
 * declaration).
 *
 * @example
 * ```wren
 * import "system/scripting/apps" for Apps
 * var fiber = Fiber.new { Apps.tellBin("paint", "exportPng") }
 * fiber.try()
 * if (fiber.error != null) System.print("Couldn't export: %(fiber.error)")
 * ```
 *
 * @example
 * ```ts
 * import { tellBin } from "../../sdk/system/scripting/apps.ts";
 * try {
 *   const png = await tellBin("paint", "exportPng", { scale: 2 });
 *   console.log(png.byteLength);
 * } catch (error) {
 *   console.log(String(error));
 * }
 * ```
 */
export async function tellBin(
  id: string,
  verb: string,
  args?: JsonValue,
  bytes?: Uint8Array,
  options: TellOptions = {},
): Promise<Uint8Array> {
  const wireOpts = wireTellOptions(options);
  const d = await dispatcher(options);
  await checkMailKinds(id, verb, args, options.program);
  return await d.tellBin(id, verb, args ?? null, bytes ?? null, wireOpts);
}

/**
 * Calls a verb with a raw byte payload (and optional JSON arguments) and returns its JSON answer.
 *
 * Rides the binary host channel (`Host.callBin`) so `bytes` crosses without UTF-8
 * transcoding or JSON escaping, then decodes the verb's JSON response. `bytes` is
 * placed into the verb's declared `bytes` argument (or `"bytes"` when undeclared).
 *
 * @example
 * ```wren
 * import "system/scripting/apps" for Apps
 * var fiber = Fiber.new { Apps.tellBytes("paint", "importPng", "\x89PNG", {"name": "dot.png"}) }
 * fiber.try()
 * if (fiber.error != null) System.print("Couldn't import: %(fiber.error)")
 * ```
 *
 * @example
 * ```ts
 * import { tellBytes } from "../../sdk/system/scripting/apps.ts";
 * try {
 *   await tellBytes("paint", "importPng", new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
 *     name: "dot.png",
 *   });
 * } catch (error) {
 *   console.log(String(error));
 * }
 * ```
 */
export async function tellBytes(
  id: string,
  verb: string,
  bytes: Uint8Array,
  args?: JsonValue,
  options: TellOptions = {},
): Promise<JsonValue> {
  const wireOpts = wireTellOptions(options);
  const d = await dispatcher(options);
  await checkMailKinds(id, verb, args, options.program);
  return json(await d.tellBytes(id, verb, bytes, args ?? null, wireOpts));
}

// ── Windows ──────────────────────────────────────────────────────────────

/** One AppWindow per window a script has been handed, so identity survives. */
const windowObjects = new Map<string, AppWindow>();

/** Makes or refreshes a Win: assigned by AppWindow's static block, the
 *  only code that may call its private constructor or replace its snapshot. */
let windowFor: (snapshot: WindowSnapshot) => AppWindow;

/**
 * One window of an app, as Apps.windows hands it over: read where it is, move it, close it.
 *
 * Its properties are as of when it was handed over (or last refreshed):
 * `refresh()` reads them again. A window closed since aborts the next
 * action with `UNKNOWN_WINDOW`.
 *
 * @example
 * ```wren
 * import "system/scripting/apps" for Apps
 * var w = Apps.windows("calc")[0]
 * w.setBounds([40, 40, 300, 400])
 * System.print(w.bounds) //> [40, 40, 300, 400]
 * ```
 *
 * @example
 * ```ts
 * import { windows } from "../../sdk/system/scripting/apps.ts";
 * const [calc] = await windows("calc");
 * if (calc) await calc.setBounds([40, 40, 300, 400]);
 * ```
 */
export class AppWindow {
  #snapshot: WindowSnapshot;

  private constructor(snapshot: WindowSnapshot) {
    this.#snapshot = snapshot;
  }

  static {
    windowFor = (snapshot) => {
      const key = `${String(snapshot.app)}#${String(snapshot.id)}`;
      const have = windowObjects.get(key);
      if (have) {
        have.#snapshot = snapshot;
        return have;
      }
      const win = new AppWindow(snapshot);
      windowObjects.set(key, win);
      return win;
    };
    provideAppWindows(async (win) => {
      const snapshot = (await dispatcher(undefined)).windowSnapshot(win);
      return snapshot ? windowFor(snapshot) : null;
    });
  }

  #ref() {
    return { app: this.#snapshot.app, id: this.#snapshot.id };
  }

  /** The id of the app it belongs to. */
  get app(): string {
    return this.#snapshot.app ?? "";
  }
  /** Its id, stable while it is open. */
  get id(): string {
    return String(this.#snapshot.id ?? "");
  }
  /** Its title. */
  get label(): string {
    return this.#snapshot.label;
  }
  /** Its group, shared by the windows of one app cluster; null when it has none. */
  get group(): string | null {
    return this.#snapshot.group ?? null;
  }
  /** Whether it is minimized. */
  get minimized(): boolean {
    return this.#snapshot.minimized;
  }
  /** Whether it is rolled up to its titlebar (`collapse`). */
  get collapsed(): boolean {
    return this.#snapshot.collapsed;
  }
  /** Whether it is the active window. */
  get focused(): boolean {
    return this.#snapshot.focused;
  }
  /** Where it is: [left, top, width, height] in pixels. */
  get bounds(): number[] {
    return [...this.#snapshot.bounds];
  }

  /** Reads its properties again, now. */
  async refresh(): Promise<void> {
    this.#snapshot = (await dispatcher(undefined)).getWindow(this.#ref());
  }

  /** Changes its title. */
  async setTitle(title: string, options: CallerOptions = {}): Promise<void> {
    const d = await dispatcher(options);
    this.#snapshot = await d.setWindowProp(this.#ref(), "title", title);
  }

  /** Moves and sizes it: [left, top, width, height] in pixels (kept on screen). */
  async setBounds(bounds: readonly number[], options: CallerOptions = {}): Promise<void> {
    const d = await dispatcher(options);
    this.#snapshot = await d.setWindowProp(this.#ref(), "bounds", [...bounds]);
  }

  /** Closes it, as its close box would (the app may ask to save). */
  async close(options: CallerOptions = {}): Promise<void> {
    await (await dispatcher(options)).actOnWindow(this.#ref(), "close");
  }
  /** Brings it to the front and makes it the active window. */
  async focus(options: CallerOptions = {}): Promise<void> {
    await (await dispatcher(options)).actOnWindow(this.#ref(), "focus");
  }
  /** Minimizes it. */
  async minimize(options: CallerOptions = {}): Promise<void> {
    await (await dispatcher(options)).actOnWindow(this.#ref(), "minimize");
  }
  /** Restores it from minimized and raises it. */
  async restore(options: CallerOptions = {}): Promise<void> {
    await (await dispatcher(options)).actOnWindow(this.#ref(), "restore");
  }
  /** Rolls it up to its titlebar, as its titlebar's collapse does (nothing when it already is). */
  async collapse(options: CallerOptions = {}): Promise<void> {
    await (await dispatcher(options)).actOnWindow(this.#ref(), "collapse");
  }
  /** Rolls it back down from its titlebar (nothing when it is not collapsed). */
  async expand(options: CallerOptions = {}): Promise<void> {
    await (await dispatcher(options)).actOnWindow(this.#ref(), "expand");
  }
}
