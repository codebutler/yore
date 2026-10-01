import type {
  SkiaApi as CanvasKit,
  SkiaTypefaceFontProvider as TypefaceFontProvider,
} from "./skia-api.ts";
import type { NativeFontAssets } from "../font-assets.ts";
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
      const registered = new Set<string>();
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

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#stacks.clear();
    this.provider.delete();
  }
}
