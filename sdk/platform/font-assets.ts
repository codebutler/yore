export const CORE_FONT_FACES = {
  vt323: { id: "core-vt323", family: "VT323", path: "fonts/gf-22.woff2", probe: "gyp" },
  bitcount: {
    id: "core-bitcount",
    family: "Bitcount Single Ink",
    path: "fonts/gf-02.woff2",
    probe: "Error",
  },
  symbols: {
    id: "core-noto-symbols",
    family: "Noto Sans Symbols",
    path: "fonts/NotoSansSymbols-Regular.ttf",
    probe: "←→",
  },
} as const;

/** Core stacks mirrored by css/fonts.css; hosts load each unique face once. */
export const CORE_FONT_ASSETS = {
  ui: [CORE_FONT_FACES.vt323, CORE_FONT_FACES.symbols],
  mono: [CORE_FONT_FACES.vt323, CORE_FONT_FACES.symbols],
  display: [CORE_FONT_FACES.bitcount, CORE_FONT_FACES.vt323, CORE_FONT_FACES.symbols],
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

export function coreFontStackNames(role: CoreFontRole): string {
  return CORE_FONT_ASSETS[role].map(({ family }) => `'${family}'`).join(",");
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

/** Inherited window text defaults, matching the DOM window body. */
export const WINDOW_TYPOGRAPHY = { family: "ui", size: 14, letterSpacing: 0.03 } as const;
