import {
  DEFAULT_CODE_FONT,
  DEFAULT_MONO_FONT,
  parseMonoFontId,
  type MonoFontId,
} from "./mono-font-options.ts";

export const CORE_FONT_FACES = {
  vt323: { id: "core-vt323", family: "VT323", path: "fonts/gf-22.woff2", probe: "gyp" },
  krypton: {
    id: "core-monaspace-krypton",
    family: "Monaspace Krypton",
    path: "fonts/MonaspaceKryptonVar.woff2",
    probe: "{}=>",
  },
  // Pixel faces: sharp only at their grid size or a whole multiple of it
  // (MONO_FACE_TRAITS' terminal size).
  spleen: {
    id: "core-spleen",
    family: "Spleen 8x16",
    path: "fonts/Spleen-8x16.woff2",
    probe: "{}=>",
  },
  departure: {
    id: "core-departure-mono",
    family: "Departure Mono",
    path: "fonts/DepartureMono-Regular.woff2",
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
  comicNeue: {
    id: "core-comic-neue",
    family: "Comic Neue",
    path: "fonts/gf-06.woff2",
    // The DOM's weight-700 face: bold handwriting is the real cut, not a
    // synthesized one, on both renderers.
    styles: ["fonts/gf-07.woff2"],
    probe: "Dear diary",
  },
  // Yoremoji's pixel-art colour emoji (COLRv0, built by
  // scripts/build-yoremoji-font.py). Second in every text stack: after
  // the primary face, which sets the line metrics (a Skia strut is the
  // first face's), and ahead of the symbol faces, which draw some emoji in
  // monochrome. An emoji it lacks (or a bare text-presentation symbol such
  // as ❤ or ↔) falls through to the faces after it, then the system's
  // colour emoji. In the code stack too, but not the mono one: a
  // terminal's cell grid has no room for a 16-pixel emoji (nor do the
  // monospace technical and classic-mono faces).
  emoji: {
    id: "core-yoremoji",
    family: "Yoremoji",
    path: "fonts/Yoremoji.ttf",
    probe: "😀",
  },
  symbols2: {
    id: "core-noto-symbols-2",
    family: "Noto Sans Symbols 2",
    path: "fonts/NotoSansSymbols2-Regular.ttf",
    probe: "⌘⌥",
  },
  // The faces below are the Google subsets fonts.css serves for one family
  // across several files (latin, latin-ext, …, split by unicode-range). A
  // Skia stack lists each subset as a face of its own, latin first, so the
  // line metrics are the latin face's, as in the DOM.
  instrumentSerif: {
    id: "core-instrument-serif",
    family: "Instrument Serif",
    path: "fonts/gf-15.woff2",
    probe: "Omnia",
  },
  instrumentSerifExt: {
    id: "core-instrument-serif-ext",
    family: "Instrument Serif",
    path: "fonts/gf-14.woff2",
    probe: "ŁŹ",
  },
  // Chakra Petch ships both Regular (400) and Bold (700) cuts so headings use
  // a real bold face on both renderers.
  heading: {
    id: "core-chakra-petch",
    family: "Chakra Petch",
    path: "fonts/ChakraPetch-Regular.woff2",
    styles: ["fonts/ChakraPetch-Bold.woff2"],
    probe: "READY.",
  },
  // Cairo is a variable face (wght): one file serves the DOM's 400, 500 and
  // 600, and the paragraph's `wght` variation picks the weight.
  cairo: { id: "core-cairo", family: "Cairo", path: "fonts/gf-05.woff2", probe: "Hello" },
  cairoExt: { id: "core-cairo-ext", family: "Cairo", path: "fonts/gf-04.woff2", probe: "ŁŹ" },
  cairoArabic: {
    id: "core-cairo-arabic",
    family: "Cairo",
    path: "fonts/gf-03.woff2",
    probe: "مرحبا",
  },
} as const;

/** One bundled face: its regular file (`path`) and any further style files
 *  (`styles`: a bold cut) registered under the same family. */
export interface BundledFontFace {
  readonly id: string;
  readonly family: string;
  readonly path: string;
  readonly styles?: readonly string[];
}

/** Every file a native package needs to register the core faces, including style cuts. */
export function coreFontFilePaths(): string[] {
  return Object.values(CORE_FONT_FACES).flatMap((face) => [
    face.path,
    ...("styles" in face ? face.styles : []),
  ]);
}

/** The face a Skia host draws a character no face in a stack covers with:
 * its `.notdef` is a visible box (tofu), where VT323's is blank. */
export const MISSING_GLYPH_FACE = CORE_FONT_FACES.krypton;

// Krypton also covers geometric symbols (including the shell submenu arrow U+25B8)
// absent from VT323 and Noto Sans Symbols. Noto Sans Symbols 2 carries the Mac
// shortcut glyphs (⌘ ⌥ ⌫ ⌦) no other face has; a Skia host has no OS font to
// fall back on for them. Each comes after the faces before it so existing
// glyphs retain their face.
/** Core stacks mirrored by sdk/platform/renderer/dom/styles/fonts.css; hosts load each unique face once. */
let selectedMonoFont: MonoFontId = DEFAULT_MONO_FONT;
let selectedCodeFont: MonoFontId = DEFAULT_CODE_FONT;
let selectedMonoSize: number | null = null;
let selectedCodeSize: number | null = null;

export const CORE_FONT_ASSETS = {
  ui: [
    CORE_FONT_FACES.vt323,
    CORE_FONT_FACES.emoji,
    CORE_FONT_FACES.symbols,
    CORE_FONT_FACES.krypton,
    CORE_FONT_FACES.symbols2,
  ],
  get mono() {
    return [CORE_FONT_FACES[selectedMonoFont], CORE_FONT_FACES.symbols];
  },
  get code() {
    return [CORE_FONT_FACES[selectedCodeFont], CORE_FONT_FACES.emoji, CORE_FONT_FACES.symbols];
  },
  technical: [CORE_FONT_FACES.technical, CORE_FONT_FACES.vt323],
  // A note pad's hand (Stickies); its Latin subset falls back to the UI
  // symbol faces.
  handwriting: [
    CORE_FONT_FACES.comicNeue,
    CORE_FONT_FACES.emoji,
    CORE_FONT_FACES.symbols,
    CORE_FONT_FACES.krypton,
    CORE_FONT_FACES.symbols2,
  ],
  display: [
    CORE_FONT_FACES.bitcount,
    CORE_FONT_FACES.emoji,
    CORE_FONT_FACES.vt323,
    CORE_FONT_FACES.symbols,
    CORE_FONT_FACES.krypton,
    CORE_FONT_FACES.symbols2,
  ],
  // `'Courier','Courier New',monospace` in the DOM: OS faces pc does not
  // bundle. A Skia host draws it in the bundled monospace face, as the
  // Painter worker already does (`faceFor` in canvaskit-surface.ts).
  "classic-mono": [CORE_FONT_FACES.krypton, CORE_FONT_FACES.symbols],
  serif: [
    CORE_FONT_FACES.instrumentSerif,
    CORE_FONT_FACES.emoji,
    CORE_FONT_FACES.instrumentSerifExt,
    CORE_FONT_FACES.symbols,
    CORE_FONT_FACES.krypton,
    CORE_FONT_FACES.symbols2,
  ],
  heading: [
    CORE_FONT_FACES.heading,
    CORE_FONT_FACES.emoji,
    CORE_FONT_FACES.symbols,
    CORE_FONT_FACES.krypton,
    CORE_FONT_FACES.symbols2,
  ],
  // `'Cairo','Monaspace Krypton',sans-serif` in the DOM.
  chat: [
    CORE_FONT_FACES.cairo,
    CORE_FONT_FACES.emoji,
    CORE_FONT_FACES.cairoExt,
    CORE_FONT_FACES.cairoArabic,
    CORE_FONT_FACES.krypton,
    CORE_FONT_FACES.symbols,
    CORE_FONT_FACES.symbols2,
  ],
  prose: [
    CORE_FONT_FACES.cairo,
    CORE_FONT_FACES.emoji,
    CORE_FONT_FACES.cairoExt,
    CORE_FONT_FACES.cairoArabic,
    CORE_FONT_FACES.symbols,
    CORE_FONT_FACES.krypton,
    CORE_FONT_FACES.symbols2,
  ],
} as const;

/** The Liberation faces: metric-compatible with Times New Roman, Arial and
 *  Courier New (same advance widths, different outlines), each with its
 *  regular, bold, italic and bold-italic files. Windows-1252 subsets; see
 *  fonts/CORE-RENDERER-SOURCE.md. */
function liberation(name: "Serif" | "Sans" | "Mono"): BundledFontFace {
  return {
    id: `document-liberation-${name.toLowerCase()}`,
    family: `Liberation ${name}`,
    path: `fonts/Liberation${name}-Regular.ttf`,
    styles: [
      `fonts/Liberation${name}-Bold.ttf`,
      `fonts/Liberation${name}-Italic.ttf`,
      `fonts/Liberation${name}-BoldItalic.ttf`,
    ],
  };
}
export const DOCUMENT_FONT_FACES = {
  serif: liberation("Serif"),
  sans: liberation("Sans"),
  mono: liberation("Mono"),
} as const;

/** Document family names a host WITHOUT system fonts (the browser's canvas
 *  mode, `?renderer=skia`) binds to bundled faces, so a document that names
 *  Times New Roman, Arial or Courier New (Page) lays out with the same
 *  advances it has in the DOM. A host with system fonts (native) resolves
 *  names through the OS and never loads these. Matched case-insensitively,
 *  as CSS matches family names; any other name is not found. */
export const DOCUMENT_FONT_FAMILIES: Readonly<Record<string, BundledFontFace>> = {
  "Times New Roman": DOCUMENT_FONT_FACES.serif,
  Times: DOCUMENT_FONT_FACES.serif,
  Arial: DOCUMENT_FONT_FACES.sans,
  Helvetica: DOCUMENT_FONT_FACES.sans,
  "Courier New": DOCUMENT_FONT_FACES.mono,
  Courier: DOCUMENT_FONT_FACES.mono,
};

export type CoreFontRole = keyof typeof CORE_FONT_ASSETS;
export interface NativeFontAssets<Family extends string = string> {
  /** Each face id's files: one, or its regular file and then further style
   *  files registered under the same family. */
  readonly faces: Readonly<Record<string, ArrayBuffer | readonly ArrayBuffer[]>>;
  readonly stacks: Readonly<Partial<Record<Family, readonly string[]>>>;
  /** Document family names this host draws in bundled faces (each a stack
   *  of face ids), for a host with no system fonts to resolve names with. */
  readonly documentFamilies?: Readonly<Record<string, readonly string[]>>;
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
  options: {
    /** Also bind DOCUMENT_FONT_FAMILIES: for a host with no system fonts. */
    readonly documentFamilies?: boolean;
  } = {},
): Promise<NativeFontAssets> {
  const bundled: BundledFontFace[] = Object.values(CORE_FONT_FACES);
  if (options.documentFamilies) bundled.push(...Object.values(DOCUMENT_FONT_FACES));
  const faces = Object.fromEntries(
    await Promise.all(
      bundled.map(
        async (face) =>
          [
            face.id,
            face.styles?.length
              ? await Promise.all([face.path, ...face.styles].map(read))
              : await read(face.path),
          ] as const,
      ),
    ),
  );
  const stacks = Object.fromEntries(
    Object.entries(CORE_FONT_ASSETS).map(([role, stack]) => [role, stack.map((face) => face.id)]),
  );
  if (!options.documentFamilies) return { faces, stacks };
  const documentFamilies = Object.fromEntries(
    Object.entries(DOCUMENT_FONT_FAMILIES).map(([name, face]) => [name, [face.id]]),
  );
  return { faces, stacks, documentFamilies };
}

export function coreFontStackNames(role: CoreFontRole): string {
  return CORE_FONT_ASSETS[role].map(({ family }) => `'${family}'`).join(",");
}

/** The system monospace stack for either preference, without changing the
 * active native font role. The early palette uses it for `--font-mono`. */
export function monoFontStack(id: MonoFontId): string {
  return (
    [CORE_FONT_FACES[id], CORE_FONT_FACES.symbols].map(({ family }) => `'${family}'`).join(",") +
    ",ui-monospace,monospace"
  );
}

/** A code stack: the mono stack with Yoremoji after the face. A code
 *  editor lays out a wide glyph; a terminal's cell grid (the mono stack)
 *  does not. */
export function codeFontStack(id: MonoFontId): string {
  return (
    [CORE_FONT_FACES[id], CORE_FONT_FACES.emoji, CORE_FONT_FACES.symbols]
      .map(({ family }) => `'${family}'`)
      .join(",") + ",ui-monospace,monospace"
  );
}

/** The selected stacks for general monospace text and code text. */
export let MONO_FONT_STACK = monoFontStack(selectedMonoFont);
export let CODE_FONT_STACK = codeFontStack(selectedCodeFont);

const monoFontListeners = new Set<(id: MonoFontId) => void>();
const codeFontListeners = new Set<(id: MonoFontId) => void>();

/** The system monospace face in use. */
export function coreMonoFont(): MonoFontId {
  return selectedMonoFont;
}

/** Select the terminal and general monospace face. Renderers that cached it
 * hear the change and update in place. */
export function configureCoreMonoFont(id: MonoFontId): void {
  const next = parseMonoFontId(id);
  if (next === selectedMonoFont) return;
  selectedMonoFont = next;
  MONO_FONT_STACK = monoFontStack(selectedMonoFont);
  for (const listener of Array.from(monoFontListeners))
    if (monoFontListeners.has(listener)) listener(next);
}

/** Hear each change of the system monospace face. */
export function onCoreMonoFontChange(listener: (id: MonoFontId) => void): () => void {
  monoFontListeners.add(listener);
  return () => monoFontListeners.delete(listener);
}

/** Set a terminal size override; the current face's grid size applies until one is chosen. */
export function configureCoreMonoSize(size: number | null): void {
  if (size === selectedMonoSize) return;
  selectedMonoSize = size;
  for (const listener of Array.from(monoFontListeners))
    if (monoFontListeners.has(listener)) listener(selectedMonoFont);
}

export function coreCodeFont(): MonoFontId {
  return selectedCodeFont;
}

export function configureCoreCodeFont(id: MonoFontId): void {
  const next = parseMonoFontId(id);
  if (next === selectedCodeFont) return;
  selectedCodeFont = next;
  CODE_FONT_STACK = codeFontStack(next);
  for (const listener of Array.from(codeFontListeners))
    if (codeFontListeners.has(listener)) listener(next);
}

export function onCoreCodeFontChange(listener: (id: MonoFontId) => void): () => void {
  codeFontListeners.add(listener);
  return () => codeFontListeners.delete(listener);
}

export function configureCoreCodeSize(size: number | null): void {
  if (size === selectedCodeSize) return;
  selectedCodeSize = size;
  for (const listener of Array.from(codeFontListeners))
    if (codeFontListeners.has(listener)) listener(selectedCodeFont);
}

export function coreCodeSize(): number | null {
  return selectedCodeSize;
}

/** What each system monospace face needs. A pixel face (Spleen, Departure
 *  Mono) is drawn on a grid: its terminal text size is that grid's size,
 *  where it is sharp, and its bold is faux bold (it has no bold cut). */
const MONO_FACE_TRAITS: Readonly<
  Record<MonoFontId, { readonly terminalSize: number; readonly pixel: boolean }>
> = {
  spleen: { terminalSize: 16, pixel: true },
  departure: { terminalSize: 11, pixel: true },
  iosevka: { terminalSize: 14, pixel: false },
  krypton: { terminalSize: 14, pixel: false },
};

/** Terminal text size in CSS px for a monospace face (the selected one by
 *  default). */
export function terminalFontSize(id?: MonoFontId): number {
  return id === undefined && selectedMonoSize !== null
    ? selectedMonoSize
    : MONO_FACE_TRAITS[id ?? selectedMonoFont].terminalSize;
}

/** Whether a monospace face has no bold cut, so bold in it is faux bold. */
export function monoFaceFauxBold(id: MonoFontId = selectedMonoFont): boolean {
  return MONO_FACE_TRAITS[id].pixel;
}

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

/** Font roles whose faces have no bold cut (VT323, Bitcount, Share Tech Mono,
 *  Instrument Serif; mono and code when the system monospace face is a pixel
 *  face, see `fauxBold`). Bold in them is FAUX BOLD: the glyph drawn again one
 *  pixel to the right, as bitmap-era UIs did it — a browser's or Skia's
 *  synthesized emboldening is sub-pixel at pixel-font sizes and barely shows.
 *  Both renderers draw it; the other roles (heading, chat, prose, handwriting,
 *  classic-mono, and mono/code in an outline face) have real bold faces. */
export const FAUX_BOLD_ROLES: ReadonlySet<string> = new Set([
  "ui",
  "display",
  "technical",
  "serif",
]);

/** Whether bold text in font role `family` is drawn as faux bold (no role
 *  given: the inherited UI face, VT323). */
export function fauxBold(family: string | undefined): boolean {
  if (family === "mono") return monoFaceFauxBold(selectedMonoFont);
  if (family === "code") return monoFaceFauxBold(selectedCodeFont);
  return FAUX_BOLD_ROLES.has(family ?? "ui");
}

/** Whether a weight is bold (what a bold face, or faux bold, draws). */
export function isBoldWeight(weight: "normal" | "medium" | "bold" | number | undefined): boolean {
  return weight === "bold" || (typeof weight === "number" && weight >= 600);
}

/** Inherited window text defaults, matching the DOM window body. */
export const WINDOW_TYPOGRAPHY = { family: "ui", size: 14, letterSpacing: 0.03 } as const;
