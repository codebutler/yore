import { parseMonoFontId, type MonoFontId } from "./mono-font-options.ts";

export const CORE_FONT_FACES = {
  vt323: { id: "core-vt323", family: "VT323", path: "fonts/gf-22.woff2", probe: "gyp" },
  krypton: {
    id: "core-monaspace-krypton",
    family: "Monaspace Krypton",
    path: "fonts/MonaspaceKryptonVar.woff2",
    probe: "{}=>",
  },
  iosevka: {
    id: "core-iosevka-term-slab",
    family: "Iosevka Term Slab",
    path: "fonts/IosevkaTermSlab-Regular.woff2",
    probe: "{}=>",
  },
  bitcount: {
    id: "core-bitcount",
    family: "Bitcount Single Ink",
    path: "fonts/gf-02.woff2",
    probe: "Error",
  },
  technical: {
    id: "core-share-tech-mono",
    family: "Share Tech Mono",
    path: "fonts/gf-19.woff2",
    probe: "hostname",
  },
  symbols: {
    id: "core-noto-symbols",
    family: "Noto Sans Symbols",
    path: "fonts/NotoSansSymbols-Regular.ttf",
    probe: "←→",
  },
  symbols2: {
    id: "core-noto-symbols-2",
    family: "Noto Sans Symbols 2",
    path: "fonts/NotoSansSymbols2-Regular.ttf",
    probe: "⌘⌥",
  },
} as const;

/** The face a Skia host draws a character no face in a stack covers with:
 * its `.notdef` is a visible box (tofu), where VT323's is blank. */
export const MISSING_GLYPH_FACE = CORE_FONT_FACES.krypton;

// Krypton also covers geometric symbols (including the shell submenu arrow U+25B8)
// absent from VT323 and Noto Sans Symbols. Noto Sans Symbols 2 carries the Mac
// shortcut glyphs (⌘ ⌥ ⌫ ⌦) no other face has; a Skia host has no OS font to
// fall back on for them. Each comes after the faces before it so existing
// glyphs retain their face.
/** Core stacks mirrored by sdk/platform/renderer/dom/styles/fonts.css; hosts load each unique face once. */
let selectedMonoFont: MonoFontId = "iosevka";

export const CORE_FONT_ASSETS = {
  ui: [
    CORE_FONT_FACES.vt323,
    CORE_FONT_FACES.symbols,
    CORE_FONT_FACES.krypton,
    CORE_FONT_FACES.symbols2,
  ],
  get mono() {
    return [CORE_FONT_FACES[selectedMonoFont], CORE_FONT_FACES.symbols];
  },
  // One monospace face, as in the DOM renderer: "code" is the programming-text
  // spelling of "mono" (Page's find bar and Wrench's fields ask for it).
  get code() {
    return [CORE_FONT_FACES[selectedMonoFont], CORE_FONT_FACES.symbols];
  },
  technical: [CORE_FONT_FACES.technical, CORE_FONT_FACES.vt323],
  display: [
    CORE_FONT_FACES.bitcount,
    CORE_FONT_FACES.vt323,
    CORE_FONT_FACES.symbols,
    CORE_FONT_FACES.krypton,
    CORE_FONT_FACES.symbols2,
  ],
} as const;

export type CoreFontRole = keyof typeof CORE_FONT_ASSETS;
export interface NativeFontAssets<Family extends string = string> {
  readonly faces: Readonly<Record<string, ArrayBuffer>>;
  readonly stacks: Readonly<Partial<Record<Family, readonly string[]>>>;
}
export type LoadedCoreFonts = NativeFontAssets<CoreFontRole>;

/**
 * Assert that an already-loaded native manifest advertises every role a host
 * requires. NativeFontCollection remains the authority for validating stacks,
 * registering physical faces, and rejecting font-provider failures.
 */
export function requireNativeFontRoles<Family extends string>(
  fonts: Pick<NativeFontAssets<Family>, "stacks">,
  families: readonly Family[],
): void {
  for (const family of families) {
    if (!fonts.stacks[family]) throw new Error(`Font ${family} is unavailable in this host`);
  }
}

/** The core faces and role stacks as a Skia host registers them. `read`
 * fetches one face's bytes by its repository-relative path — a file read on
 * native, a same-origin fetch in the browser. */
export async function loadCoreFontAssets(
  read: (path: string) => Promise<ArrayBuffer>,
): Promise<NativeFontAssets> {
  const faces = Object.fromEntries(
    await Promise.all(
      Object.values(CORE_FONT_FACES).map(async (face) => [face.id, await read(face.path)] as const),
    ),
  );
  const stacks = Object.fromEntries(
    Object.entries(CORE_FONT_ASSETS).map(([role, stack]) => [role, stack.map((face) => face.id)]),
  );
  return { faces, stacks };
}

export function coreFontStackNames(role: CoreFontRole): string {
  return CORE_FONT_ASSETS[role].map(({ family }) => `'${family}'`).join(",");
}

/** The system monospace stack: code editors, terminals, consoles, tables.
 * sdk/platform/renderer/dom/styles/tokens.css mirrors it as `--font-mono` for stylesheet text; this
 * constant is for the places a CSS variable cannot reach (canvas `font`,
 * xterm/Ghostty options, `document.fonts.load`). */
export let MONO_FONT_STACK = `${coreFontStackNames("mono")},ui-monospace,monospace`;

/** Configure the one system monospace face before creating a desktop host.
 * A font switch restarts the desktop because terminals cache cell metrics. */
export function configureCoreMonoFont(id: MonoFontId): void {
  selectedMonoFont = parseMonoFontId(id);
  MONO_FONT_STACK = `${coreFontStackNames("mono")},ui-monospace,monospace`;
}

/** Terminal cell size in CSS px (xterm.js and Ghostty). */
export const TERMINAL_FONT_SIZE = 17;

/** Test/embedding adapter for hosts that intentionally provide one face per role. */
export function singleFaceFontAssets<Family extends string>(
  roles: Readonly<Partial<Record<Family, ArrayBuffer>>>,
): NativeFontAssets<Family> {
  const faces: Record<string, ArrayBuffer> = {};
  const stacks: Partial<Record<Family, readonly string[]>> = {};
  for (const [role, bytes] of Object.entries(roles) as [Family, ArrayBuffer][]) {
    const id = `single-${role}`;
    faces[id] = bytes;
    stacks[role] = [id];
  }
  return { faces, stacks };
}

/** Font roles whose faces have no bold cut (VT323, Bitcount, Workbench,
 *  Share Tech Mono, Instrument Serif). Bold in them is FAUX BOLD: the glyph
 *  drawn again one pixel to the right, as bitmap-era UIs did it — a
 *  browser's or Skia's synthesized emboldening is sub-pixel at pixel-font
 *  sizes and barely shows. Both renderers draw it; the other roles (mono,
 *  code, chat, prose, handwriting, classic-mono) have real bold faces. */
export const FAUX_BOLD_ROLES: ReadonlySet<string> = new Set([
  "ui",
  "display",
  "workbench",
  "technical",
  "serif",
]);

/** Whether bold text in font role `family` is drawn as faux bold (no role
 *  given: the inherited UI face, VT323). */
export function fauxBold(family: string | undefined): boolean {
  return FAUX_BOLD_ROLES.has(family ?? "ui");
}

/** Whether a weight is bold (what a bold face, or faux bold, draws). */
export function isBoldWeight(weight: "normal" | "medium" | "bold" | number | undefined): boolean {
  return weight === "bold" || (typeof weight === "number" && weight >= 600);
}

/** Inherited window text defaults, matching the DOM window body. */
export const WINDOW_TYPOGRAPHY = { family: "ui", size: 14, letterSpacing: 0.03 } as const;
