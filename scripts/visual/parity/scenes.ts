import { required as requirePresent } from "../../../sdk/std/testing/required.ts";
/**
 * Renderer-neutral scene probe for the renderer parity harness.
 *
 * The same module runs inside a browser page (imported through agent-browser
 * `eval`, for both the DOM and the `?renderer=skia` desktop) and inside the
 * native desktop's Bun process. It only touches APIs every renderer binds —
 * the app registry, the semantic window list and `Window.frame()` — so the
 * three captures open the same windows, wait the same way and report the same
 * rectangles. The drivers own the pixels; this module owns "what is on screen
 * and where".
 *
 * Imports are relative (like scripts/e2e/agent-open.ts) so the module resolves
 * to the very same `/sdk/...` instances the page uses, and to the same files
 * under Bun.
 */

import type { Window } from "../../../sdk/gui/toolkit.ts";

export type SceneMode = "window" | "desktop";

export interface SceneSpec {
  readonly name: string;
  readonly mode: SceneMode;
  /** The registry app the scene launches (cleanup quits it). */
  readonly app?: string;
  /** Pixels that change on every run (a live clock, random content). Captured
   * and shown, but left out of the ranking. */
  readonly volatile?: boolean;
}

export interface Rect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface CapturedWindow {
  /** Stable across renderers: `<scene>__<title-slug>[-n]`. */
  readonly key: string;
  readonly title: string;
  readonly app: string | null;
  readonly frame: Rect;
  /** Another captured window of the scene overlaps this one. */
  readonly occluded: boolean;
}

export interface SceneResult {
  readonly name: string;
  readonly mode: SceneMode;
  readonly status: "ok" | "refused" | "error";
  readonly windows: readonly CapturedWindow[];
  readonly volatile: boolean;
  readonly refusal?: {
    readonly widget?: string;
    readonly required?: string;
    readonly message: string;
  };
  readonly error?: string;
}

// Files the capture-shell gallery opens these apps with; keeping the same
// arguments keeps the two harnesses' scenes comparable.
const APP_LAUNCH_ARGS: Record<string, readonly unknown[]> = {
  filer: ["/Home"],
  sheet: ["/Home/Visual Regression.sheet"],
  slide: ["/Home/Visual Regression.slide"],
};

// Content that differs on every run regardless of renderer.
const VOLATILE_APPS = new Set(["butler", "clock", "hearts", "solitaire"]);

const VISUAL_KINDS = new Set(["game", "wallpaper", "saver"]);
const REFUSAL_CODE = "ERR_SKIA_CAPABILITY_UNSUPPORTED";
const REFUSAL_TITLE = "Can't show this window";
const LAUNCH_WAIT_MS = 20_000;

/** The RNG seed a scene starts from: the same on every renderer, different
 * between scenes (a shared seed repeats `randomUUID`s across scenes, and the
 * stores that persist between them reject the duplicate ids). */
export function sceneSeed(name: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) hash = Math.imul(hash ^ name.charCodeAt(i), 0x01000193);
  return hash >>> 0;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const apps = () => import("../../../sdk/system/apps.ts");
const windowList = async () =>
  (await import("../../../sdk/system/windows/internal/index.ts")).listSemanticWindows();
const frameStateOf = async (win: Window) =>
  (await import("../../../sdk/gui/internal/window-system.ts")).windowSystem(win).frameState();

/** Secondary/system windows opened through their public (or shell) openers,
 * with the mock data capture-shell uses. Openers resolve once the window is
 * asked for; the probe waits for it to settle. */
const SECONDARY: Record<string, () => Promise<void>> = {
  "secondary-properties": async () => {
    const [files, props] = await Promise.all([
      import("../../../sdk/system/files.ts"),
      import("../../../shell/file-manager/properties-window.ts"),
    ]);
    const entry = (await files.stat("/Home/Documents")) || (await files.stat("/Home"));
    if (!entry) throw new Error("no /Home entry for Properties");
    (entry as { modifiedAt?: number }).modifiedAt = Date.UTC(2003, 8, 1, 9, 0, 0);
    await props.showProperties(entry);
  },
  "secondary-run": async () => {
    await (await import("../../../shell/run-dialog.ts")).openRunDialog("https://example.com");
  },
  "secondary-file-picker": async () => {
    const m = await import("../../../sdk/system/dialog/internal/file-picker.ts");
    void m.pickPath({ title: "Choose a file", startPath: "/Home" });
  },
  "secondary-dialog-alert": async () => {
    const m = await import("../../../sdk/system/dialog.ts");
    void m.alertDialog("Your changes have been saved.", { title: "Saved" });
  },
  "secondary-dialog-confirm": async () => {
    const m = await import("../../../sdk/system/dialog.ts");
    void m.confirmDialog("Move this item to the Trash?", { title: "Confirm" });
  },
  "secondary-dialog-prompt": async () => {
    const m = await import("../../../sdk/system/dialog.ts");
    void m.promptDialog("New name:", { title: "Rename", defaultValue: "untitled.txt" });
  },
  "secondary-mail-compose": async () => {
    const mail = (await (await apps()).loadAppModule("mail")) as {
      openCompose(o: Record<string, string>): Promise<unknown>;
    };
    await mail.openCompose({
      to: "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2",
      toName: "Ada Lovelace",
      subject: "Lunch Thursday?",
      body: "Are you free around noon?",
    });
  },
};

/** Every scene the harness knows: registry apps (windowed), visuals (whole
 * desktop) and the secondary/system windows. */
export async function sceneCatalog(): Promise<SceneSpec[]> {
  const { APPS } = await apps();
  const scenes: SceneSpec[] = [];
  for (const [id, entry] of Object.entries(APPS)) {
    const kind = (entry as { kind?: string }).kind;
    if (kind === "app")
      scenes.push({ name: `app-${id}`, mode: "window", app: id, volatile: VOLATILE_APPS.has(id) });
    else if (kind && VISUAL_KINDS.has(kind))
      scenes.push({ name: `visual-${id}`, mode: "desktop", app: id, volatile: true });
  }
  for (const name of Object.keys(SECONDARY)) scenes.push({ name, mode: "window" });
  return scenes.sort((a, b) => a.name.localeCompare(b.name));
}

const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "untitled";

const intersects = (a: Rect, b: Rect) =>
  a.left < b.left + b.width &&
  b.left < a.left + a.width &&
  a.top < b.top + b.height &&
  b.top < a.top + a.height;

async function shownWindows(exclude: ReadonlySet<Window>): Promise<Window[]> {
  const out: Window[] = [];
  for (const win of await windowList()) {
    if (exclude.has(win)) continue;
    const state = await frameStateOf(win);
    if (state.visible && !state.minimized && !state.closed && !state.offDesktop) out.push(win);
  }
  return out;
}

function errorText(error: unknown, includeStack = true): string {
  if (error instanceof Error) return includeStack ? error.stack || error.message : error.message;
  return String(error);
}

function refusalOf(error: unknown): SceneResult["refusal"] | null {
  if (
    typeof error !== "object" ||
    error === null ||
    !("code" in error) ||
    error.code !== REFUSAL_CODE
  )
    return null;
  const issue = "issue" in error ? error.issue : undefined;
  const detail = typeof issue === "object" && issue !== null ? issue : undefined;
  const widget = detail && "widget" in detail ? detail.widget : undefined;
  const kind =
    typeof widget === "object" && widget !== null && "kind" in widget ? widget.kind : undefined;
  const required = detail && "required" in detail ? detail.required : undefined;
  return {
    widget: typeof kind === "string" ? kind : undefined,
    required: typeof required === "string" ? required : undefined,
    message: errorText(error, false),
  };
}

let before = new Set<Window>();

/** The crash screen, if a fault raised it: it covers the whole desktop, so
 * a screenshot of the scene would be a picture of the crash. */
export async function crashScreen(): Promise<string | null> {
  const report = (await import("../../../shell/bsod.ts")).crashScreenReport();
  return report
    ? `${report.name}: ${report.message}${report.source ? ` (${report.source})` : ""}`
    : null;
}

/** Open one scene and wait until its windows stop moving. */
export async function runScene(name: string): Promise<SceneResult> {
  const result = await openScene(name);
  const crash = await crashScreen();
  if (!crash) return result;
  return { ...result, status: "error", windows: [], error: `crash screen: ${crash}` };
}

async function openScene(name: string): Promise<SceneResult> {
  const spec = (await sceneCatalog()).find((scene) => scene.name === name);
  if (!spec) throw new Error(`unknown scene: ${name}`);
  const volatile = spec.volatile ?? false;
  before = new Set(await windowList());
  const registry = await apps();
  try {
    // A launch may wait on the user (a picker, a first-run dialog) before it
    // resolves; its windows are on screen by then, so stop waiting and look.
    const opened = spec.app
      ? registry.openApp(spec.app, ...(APP_LAUNCH_ARGS[spec.app] ?? []))
      : SECONDARY[name]();
    await Promise.race([opened, sleep(LAUNCH_WAIT_MS)]);
  } catch (error) {
    const refusal = refusalOf(error);
    if (refusal)
      return { name, mode: spec.mode, status: "refused", windows: [], volatile, refusal };
    return {
      name,
      mode: spec.mode,
      status: "error",
      windows: [],
      volatile,
      error: errorText(error),
    };
  }

  if (spec.mode === "desktop") {
    for (let i = 0; i < 100 && !registry.isAppActive(requirePresent(spec.app, "spec.app")); i++)
      await sleep(50);
    await sleep(800);
    if (!registry.isAppActive(requirePresent(spec.app, "spec.app")))
      return {
        name,
        mode: spec.mode,
        status: "error",
        windows: [],
        volatile,
        error: "visual never became active",
      };
    return { name, mode: spec.mode, status: "ok", windows: [], volatile };
  }

  // Settle: at least one new window, and two identical samples of every new
  // window's frame in a row (launchers may mount a companion window late).
  let previous = "";
  let stable = 0;
  let wins: Window[] = [];
  await sleep(300);
  for (let attempt = 0; attempt < 120 && stable < 3; attempt++) {
    wins = await shownWindows(before);
    const sample = JSON.stringify(wins.map((win) => [win.getTitle(), win.frame()]));
    if (wins.length && sample === previous) stable++;
    else stable = 0;
    previous = sample;
    await sleep(100);
  }
  if (!wins.length)
    return {
      name,
      mode: spec.mode,
      status: "error",
      windows: [],
      volatile,
      error: "no window appeared",
    };

  const refused = wins.find((win) => win.getTitle() === REFUSAL_TITLE);
  if (refused)
    return {
      name,
      mode: spec.mode,
      status: "refused",
      windows: [],
      volatile,
      refusal: { message: "a window was refused after launch (see the alert)" },
    };

  // The app's own window in front, as a user who just launched it sees it.
  const primary =
    wins.find((win) => win.app() === spec.app) ?? requirePresent(wins.at(-1), "wins.at(-1)");
  try {
    primary.activate();
  } catch {
    // It closed between the listing and now (a launcher's companion window);
    // the settle loop below captures what is left.
  }
  // Reveal effects and focus repaint; reduced motion keeps this short.
  await sleep(700);

  const sorted = [...wins].sort(
    (a, b) =>
      a.getTitle().localeCompare(b.getTitle()) || (a.app() ?? "").localeCompare(b.app() ?? ""),
  );
  const used = new Map<string, number>();
  const frames = sorted.map((win) => {
    const f = win.frame();
    return { left: f.left, top: f.top, width: f.width, height: f.height };
  });
  const windows = sorted.map((win, index): CapturedWindow => {
    const base = `${name}__${slug(win.getTitle())}`;
    const n = (used.get(base) ?? 0) + 1;
    used.set(base, n);
    const frame = frames[index];
    return {
      key: n === 1 ? base : `${base}-${String(n)}`,
      title: win.getTitle(),
      app: win.app(),
      frame,
      occluded: frames.some((other, j) => j !== index && intersects(frame, other)),
    };
  });
  return { name, mode: spec.mode, status: "ok", windows, volatile };
}

/** Quit the scene's app and close anything it left, so a driver that cannot
 * reload (native) starts the next scene from the same empty desktop. */
export async function cleanupScene(name: string): Promise<{ stragglers: string[] }> {
  const spec = (await sceneCatalog()).find((scene) => scene.name === name);
  const registry = await apps();
  if (spec?.app) {
    try {
      if (spec.mode === "desktop") registry.stopApp(spec.app);
      else registry.killApp(spec.app);
      await Promise.resolve();
    } catch {}
  }
  const { destroyWindowGroup } = await import("../../../sdk/system/windows.ts");
  const stragglers: string[] = [];
  for (let attempt = 0; attempt < 3; attempt++) {
    const left = (await windowList()).filter((win) => !before.has(win));
    if (!left.length) break;
    for (const win of left) {
      // A secondary scene has no app to quit: closing its window IS the
      // cleanup. Only an app scene's leftovers are worth reporting.
      if (attempt === 0 && spec?.app) stragglers.push(`${win.app() ?? "?"}: ${win.getTitle()}`);
      try {
        destroyWindowGroup(win);
      } catch {}
    }
    await sleep(200);
  }
  await sleep(200);
  return { stragglers };
}
