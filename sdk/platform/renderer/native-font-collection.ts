import type {
  SkiaApi as CanvasKit,
  SkiaTypefaceFontProvider as TypefaceFontProvider,
} from "./skia-api.ts";
import { MISSING_GLYPH_FACE, type NativeFontAssets } from "../font-assets.ts";
import type { TypographyState } from "./types.ts";

type FontFamily = NonNullable<TypographyState["family"]>;
const FONT_FAMILIES = new Set<string>([
  "ui",
  "mono",
  "code",
  "classic-mono",
  "serif",
  "display",
  "workbench",
  "technical",
  "chat",
  "handwriting",
  "prose",
]);
function isFontFamily(value: string): value is FontFamily {
  return FONT_FAMILIES.has(value);
}

/** Owns the single provider shared by every native paragraph measure and paint path. */
export class NativeFontCollection {
  readonly provider: TypefaceFontProvider;
  readonly #stacks = new Map<FontFamily, readonly string[]>();
  readonly #registered = new Set<string>();
  readonly #systemFamilies = new Map<string, readonly string[] | null>();
  #disposed = false;

  constructor(kit: CanvasKit, assets: NativeFontAssets<FontFamily>) {
    const entries: [FontFamily, readonly string[]][] = [];
    for (const [role, stack] of Object.entries(assets.stacks)) {
      if (!isFontFamily(role)) throw new Error(`Unknown native font role ${role}`);
      if (!stack) throw new Error(`Native font stack ${role} is unavailable`);
      if (!stack.length) throw new Error(`Native font stack ${role} is empty`);
      if (new Set(stack).size !== stack.length)
        throw new Error(`Native font stack ${role} contains duplicate faces`);
      for (const id of stack) {
        if (!assets.faces[id]) throw new Error(`Native font face ${id} is unavailable`);
      }
      entries.push([role, stack]);
    }
    this.provider = kit.TypefaceFontProvider.Make();
    try {
      const registered = this.#registered;
      for (const [role, stack] of entries) {
        for (const id of stack) {
          if (registered.has(id)) continue;
          const count = this.provider.countFamilies();
          this.provider.registerFont(assets.faces[id], id);
          if (this.provider.countFamilies() !== count + 1)
            throw new Error(`Unable to load native font face ${id}`);
          registered.add(id);
        }
        this.#stacks.set(role, Object.freeze([...stack]));
      }
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  /** Whether this collection carries a stack for role. */
  has(role: FontFamily): boolean {
    return this.#stacks.has(role);
  }

  familiesFor(role: FontFamily): readonly string[] {
    if (this.#disposed) throw new Error("Native font collection is disposed");
    const stack = this.#stacks.get(role);
    if (!stack) throw new Error(`Native font stack ${role} is not registered`);
    return stack;
  }

  /** The family that draws an uncovered character as a visible box, when
   * this collection loaded it. */
  missingGlyphFamilies(): readonly string[] | null {
    if (this.#disposed) throw new Error("Native font collection is disposed");
    return this.#registered.has(MISSING_GLYPH_FACE.id) ? [MISSING_GLYPH_FACE.id] : null;
  }

  /** Resolve an installed document family without changing semantic toolkit roles. */
  resolveSystemFamily(family: string): readonly string[] | null {
    if (this.#disposed) throw new Error("Native font collection is disposed");
    if (!family || family.includes("\0")) throw new Error("Invalid system font family");
    const cached = this.#systemFamilies.get(family);
    if (cached !== undefined) return cached;
    if (!this.provider.registerSystemFamily)
      throw new Error("System font family resolution is unavailable");
    let index = this.#systemFamilies.size;
    let alias = `yore-document-font-${index}`;
    while (this.#registered.has(alias)) alias = `yore-document-font-${++index}`;
    const found = this.provider.registerSystemFamily(family, alias);
    const stack = found ? Object.freeze([alias]) : null;
    if (found) this.#registered.add(alias);
    this.#systemFamilies.set(family, stack);
    return stack;
  }

  /** Capture only aliases owned by this provider before a layout is admitted. */
  captureFamilies(families: readonly string[]): readonly string[] {
    if (this.#disposed) throw new Error("Native font collection is disposed");
    if (!families.length) throw new Error("Document font stack is empty");
    for (const family of families)
      if (!this.#registered.has(family))
        throw new Error(`Document font family ${family} is not registered`);
    return Object.freeze([...families]);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#stacks.clear();
    this.#systemFamilies.clear();
    this.#registered.clear();
    this.provider.delete();
  }
}
