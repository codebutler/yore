// Pure configuration helpers for PumpkinOS (browser-free, unit-tested).

export type PumpkinMode = "desktop" | "handheld";

export const PUMPKIN_DIMENSIONS: Readonly<
  Record<PumpkinMode, { readonly width: number; readonly height: number }>
> = {
  desktop: { width: 800, height: 600 },
  handheld: { width: 320, height: 544 },
};

/** Bump whenever bundled system PRCs under vendor/pumpkin/prcs/system/ change. */
export const PUMPKIN_SYSTEM_VERSION = "1";

export const SYSTEM_PRC_FILES = [
  "BOOT.prc",
  "Launcher.prc",
  "Preferences.prc",
  "Command.prc",
  "CompatDB.prc",
] as const;

export const STARTER_APP_FILES: readonly string[] = [
  "vexed-hires.prc",
  "Classic Levels.pdb",
  "calc_en.prc",
  "MathLib.prc",
];

/** Generate `/vfs/pumpkin.lua` for the requested display mode. */
export function buildPumpkinLua(mode: PumpkinMode): string {
  const { width, height } = PUMPKIN_DIMENSIONS[mode];
  const modeLines =
    mode === "handheld" ? ["  mode        = 2,", "  dia         = true,"] : ["  mode        = 0,"];
  return [
    "function cleanup_callback()",
    "  if pumpkin then",
    "    pumpkin.finish()",
    "  end",
    "end",
    "",
    "pit.cleanup(cleanup_callback)",
    'pit.loadlib("liblsdl2")',
    'pit.mount("./vfs/", "/")',
    "",
    'pumpkin = pit.loadlib("libos")',
    "pumpkin.init()",
    "",
    "pumpkin.start {",
    ...modeLines,
    "  software    = true,",
    "  fullrefresh = true,",
    "  density     = 144,",
    `  width       = ${String(width)},`,
    `  height      = ${String(height)},`,
    "  hdepth      = 16,",
    "  depth       = 16",
    "}",
    "",
  ].join("\n");
}

/** Extract a safe single-segment filename for `/vfs/app_install/`. */
export function sanitizeInstallName(name: string): string {
  const base = name
    .replace(/\\/g, "/")
    .split("/")
    .filter((part) => part && part !== "." && part !== "..")
    .pop();
  return base && base.length > 0 ? base : "app.prc";
}
