// Executor preferences — decoration mode + the shortlist of upstream CLI
// flags the hub Settings tab exposes. Persisted in localStorage so they're
// user prefs, not a rebuild. Kept DOM-free (localStorage only) so the
// module stays bun-importable / no-DOM-gate clean.
//
// Window mode mirrors Wine's settings seam (js/apps/wine/settings.ts):
//
//   "frameless" — (default) rootless: every Mac window is a real Yore window
//                 with its own Platinum frame (CSD), the menubar is a strip
//                 at the top of the Yore desktop while Executor is focused,
//                 and dropdowns overlay the desktop. The engine runs with
//                 per-window backing buffers (YORE_ROOTLESS_WINDOWS=1).
//   "framed"    — the whole 640×480 Mac screen lives inside one Yore window
//                 (the classic mode; also the fallback for software that
//                 draws straight to screen memory).
//
// The other knobs map 1:1 onto Executor's CLI (see upstream src/main.cpp):
// appearance / system / applzone / refresh / sticky / nosound. Applied as
// boot args by executor-window.ts on the next engine launch.

export type ExecutorDecorations = "frameless" | "framed";

/** Upstream `--appearance`: Mac System-7 chrome, the Win3-style pack
 *  (Jim's CDEFs + Infinity Windoid — blue title bars), or native Platinum
 *  Appearance Manager paint (the codebutler/executor fork (`src/platinum/`)). */
export type ExecutorAppearance = "mac" | "windows" | "platinum";

/** Rootless guest screen depth (`--bpp`).
 *
 *  "auto" (default) boots COLOR (32-bit) — menubar, theme backgrounds, and
 *  plain B&W-port window content all live at the shared screen depth — and
 *  drops to 1-bit only for MacPaint, the bundled B&W screen-smasher whose
 *  rootless support (#792) needs screen-backed 1-bit windows. Explicit "1"
 *  or "32" always wins (engines are per-app instances, so the choice only
 *  affects Macs launched after the change). */
export type ExecutorBpp = "auto" | "1" | "32";

export interface ExecutorPrefs {
  appearance: ExecutorAppearance;
  /** Rootless screen depth — see ExecutorBpp. */
  bpp: ExecutorBpp;
  /** Reported system version, e.g. "7.0.0" / "6.0.7" / "7.5.3". */
  system: string;
  /** Application zone size for `--applzone`, e.g. "4M". `null` = engine
   *  default (64M on the non-24-bit wasm build). */
  applzone: string | null;
  /** Screen-memory refresh period in 60ths of a second (`--refresh N`).
   *  `null` = off (don't pass the flag). */
  refresh: number | null;
  /** Sticky menus (`--sticky`). */
  stickyMenus: boolean;
  /** Sound output enabled. `false` → `--nosound`. */
  sound: boolean;
}

// The Mac's disk in the Yore VFS (mirrored into the guest as vol:/mac).
// Lives here (DOM-free, bun-importable) so the lifecycle (index.ts) and
// the driver (executor-window.ts) share one definition without index.ts
// importing the DOM-typed driver. App-managed Library location — see the
// user-writable /Home/Library policy in js/vfs/index.ts.
export const MAC_DIR = "/Home/Library/Mac";
export const MAC_DISKS_DIR = MAC_DIR + "/Disks";

const DECOR_KEY = "yore.executor.decorations";
const PREFS_KEY = "yore.executor.prefs";
const DEFAULT_DECOR: ExecutorDecorations = "frameless";

/** Upstream default (`system_version = 0x700` in prefs/options.cpp). */
export const DEFAULT_SYSTEM = "7.0.0";

export const DEFAULT_PREFS: ExecutorPrefs = {
  appearance: "mac",
  bpp: "auto",
  system: DEFAULT_SYSTEM,
  applzone: null,
  refresh: null,
  stickyMenus: false,
  sound: true,
};

/** Screen-depth choices shown in the hub Settings tab. */
export const BPP_OPTIONS: { value: string; label: string }[] = [
  { value: "auto", label: "Auto (default)" },
  { value: "32", label: "Color (32-bit)" },
  { value: "1", label: "Black & white (1-bit)" },
];

/** Choices shown in the hub Settings tab. Values are passed to `--system`
 *  as-is (major.minor[.patch]; patch defaults to 0). */
export const SYSTEM_OPTIONS: { value: string; label: string }[] = [
  { value: "6.0.7", label: "6.0.7" },
  { value: "7.0.0", label: "7.0 (default)" },
  { value: "7.1.0", label: "7.1" },
  { value: "7.5.0", label: "7.5" },
  { value: "7.5.3", label: "7.5.3" },
  { value: "7.6.1", label: "7.6.1" },
  { value: "8.0.0", label: "8.0" },
  { value: "8.1.0", label: "8.1" },
];

/** Applzone presets. Empty value = omit the flag (engine default 64M). */
export const APPLZONE_OPTIONS: { value: string; label: string }[] = [
  { value: "", label: "Default (64M)" },
  { value: "2M", label: "2M" },
  { value: "4M", label: "4M" },
  { value: "8M", label: "8M" },
  { value: "16M", label: "16M" },
  { value: "32M", label: "32M" },
  { value: "64M", label: "64M" },
  { value: "128M", label: "128M" },
];

/** Refresh presets. Empty = off; otherwise the `--refresh N` period. */
export const REFRESH_OPTIONS: { value: string; label: string }[] = [
  { value: "", label: "Off (default)" },
  { value: "5", label: "Fast (5/60s)" },
  { value: "10", label: "Normal (10/60s)" },
  { value: "30", label: "Slow (30/60s)" },
];

type MaybeStorage = {
  localStorage?: {
    getItem(k: string): string | null;
    setItem(k: string, v: string): void;
  };
};

function ls(): MaybeStorage["localStorage"] | undefined {
  return (globalThis as MaybeStorage).localStorage;
}

export function executorDecorations(): ExecutorDecorations {
  try {
    return ls()?.getItem(DECOR_KEY) === "framed" ? "framed" : DEFAULT_DECOR;
  } catch {
    return DEFAULT_DECOR;
  }
}

export function setExecutorDecorations(mode: ExecutorDecorations): void {
  try {
    ls()?.setItem(DECOR_KEY, mode);
  } catch {
    /* private mode / disabled storage — falls back to default next read */
  }
}

function parsePrefs(raw: string | null): ExecutorPrefs {
  if (!raw) return { ...DEFAULT_PREFS };
  try {
    const j = JSON.parse(raw) as Partial<ExecutorPrefs>;
    const appearance: ExecutorAppearance =
      j.appearance === "windows" || j.appearance === "platinum" ? j.appearance : "mac";
    const bpp: ExecutorBpp = j.bpp === "1" || j.bpp === "32" ? j.bpp : "auto";
    const system =
      typeof j.system === "string" && /^\d+\.\d+(\.\d+)?$/.test(j.system)
        ? j.system
        : DEFAULT_SYSTEM;
    const applzone =
      typeof j.applzone === "string" && /^\d+(\.\d+)?[MmKkGg]?$/.test(j.applzone)
        ? j.applzone
        : null;
    const refresh =
      typeof j.refresh === "number" && Number.isFinite(j.refresh) && j.refresh > 0
        ? Math.floor(j.refresh)
        : null;
    return {
      appearance,
      bpp,
      system,
      applzone,
      refresh,
      stickyMenus: j.stickyMenus === true,
      sound: j.sound !== false,
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function executorPrefs(): ExecutorPrefs {
  try {
    return parsePrefs(ls()?.getItem(PREFS_KEY) ?? null);
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function setExecutorPrefs(patch: Partial<ExecutorPrefs>): ExecutorPrefs {
  const next: ExecutorPrefs = { ...executorPrefs(), ...patch };
  // Re-normalize through parsePrefs so bad patches can't stick.
  const clean = parsePrefs(JSON.stringify(next));
  try {
    ls()?.setItem(PREFS_KEY, JSON.stringify(clean));
  } catch {
    /* storage disabled */
  }
  return clean;
}

/** Extra CLI args derived from the persisted prefs. Concatenated onto the
 *  driver's `--size`/`--bpp`/startup-app args at boot. */
export function executorBootArgs(prefs: ExecutorPrefs = executorPrefs()): string[] {
  const args: string[] = ["--appearance", prefs.appearance, "--system", prefs.system];
  if (prefs.applzone) args.push("--applzone", prefs.applzone);
  if (prefs.refresh != null) args.push("--refresh", String(prefs.refresh));
  if (prefs.stickyMenus) args.push("--sticky");
  if (!prefs.sound) args.push("--nosound");
  return args;
}
