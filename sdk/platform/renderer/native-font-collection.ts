import { propertyAt } from "../../std/record.ts";
import type {
  SkiaApi as CanvasKit,
  SkiaFontCollection,
  SkiaTypefaceFontProvider as TypefaceFontProvider,
} from "./skia-api.ts";
import { MISSING_GLYPH_FACE, type NativeFontAssets } from "../font-assets.ts";
import type { TypographyState } from "./types.ts";

type FontFamily = NonNullable<TypographyState["family"]>;
// Keyed by the role type, so adding a typography role fails to compile here
// until the collection knows it.
const ROLES: Readonly<Record<FontFamily, true>> = {
  ui: true,
  mono: true,
  code: true,
  "classic-mono": true,
  serif: true,
  display: true,
  workbench: true,
  technical: true,
  chat: true,
  handwriting: true,
  prose: true,
};
/** Every typography role a widget can name; a complete host registers a
 *  stack for each. */
export const NATIVE_FONT_ROLES = Object.freeze(Object.keys(ROLES) as FontFamily[]);
const FONT_FAMILIES = new Set<string>(NATIVE_FONT_ROLES);
function isFontFamily(value: string): value is FontFamily {
  return FONT_FAMILIES.has(value);
}
function documentKey(family: string): string {
  return family.toLowerCase();
}

/** Owns the single provider shared by every native paragraph measure and paint path,
 *  and the one Skia font collection over it that every paragraph is built with. */
export class NativeFontCollection {
  readonly provider: TypefaceFontProvider;
  readonly #kit: CanvasKit;
  #collection: SkiaFontCollection | null = null;
  readonly #stacks = new Map<FontFamily, readonly string[]>();
  readonly #registered = new Set<string>();
  /** Faces the host bundled, registered on first use. */
  readonly #faces: NativeFontAssets<FontFamily>["faces"];
  /** Host-loaded fallbacks, kept after every role's own faces. */
  readonly #fallbacks: string[] = [];
  readonly #systemFamilies = new Map<string, readonly string[] | null>();
  /** Document families bound to bundled faces (a host without system fonts). */
  readonly #documentFamilies: Map<string, readonly string[]> | null;
  #disposed = false;

  constructor(kit: CanvasKit, assets: NativeFontAssets<FontFamily>) {
    this.#kit = kit;
    this.#faces = assets.faces;
    const entries: [FontFamily, readonly string[]][] = [];
    const checkStack = (what: string, stack: readonly string[] | undefined) =>
      this.#checkStack(what, stack);
    for (const [role, stack] of Object.entries(assets.stacks)) {
      if (!isFontFamily(role)) throw new Error(`Unknown native font role ${role}`);
      entries.push([role, checkStack(role, stack)]);
    }
    const documents: [string, readonly string[]][] = [];
    for (const [name, stack] of Object.entries(assets.documentFamilies ?? {})) {
      if (!name || name.includes("\0")) throw new Error("Invalid document font family");
      documents.push([documentKey(name), checkStack(`for document family ${name}`, stack)]);
    }
    this.#documentFamilies = assets.documentFamilies ? new Map() : null;
    this.provider = kit.TypefaceFontProvider.Make();
    try {
      const register = (id: string) => {
        this.#register(id);
      };
      for (const [role, stack] of entries) {
        for (const id of stack) register(id);
        this.#stacks.set(role, Object.freeze([...stack]));
      }
      for (const [name, stack] of documents) {
        for (const id of stack) register(id);
        if (!this.#documentFamilies)
          throw new Error("Document font family registry is unavailable");
        this.#documentFamilies.set(name, Object.freeze([...stack]));
      }
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  #faceFiles(id: string): readonly ArrayBuffer[] {
    const files = propertyAt(this.#faces, id);
    const list: readonly ArrayBuffer[] =
      files === undefined ? [] : Array.isArray(files) ? files : [files as ArrayBuffer];
    if (!list.length || list.some((file) => !file))
      throw new Error(`Native font face ${id} is unavailable`);
    return list;
  }

  #checkStack(what: string, stack: readonly string[] | undefined): readonly string[] {
    if (!stack) throw new Error(`Native font stack ${what} is unavailable`);
    if (!stack.length) throw new Error(`Native font stack ${what} is empty`);
    if (new Set(stack).size !== stack.length)
      throw new Error(`Native font stack ${what} contains duplicate faces`);
    for (const id of stack) this.#faceFiles(id);
    return stack;
  }

  /** One family per face id: its first file adds the family, any further
   *  style file (a bold cut) joins it. */
  #register(id: string): void {
    if (this.#registered.has(id)) return;
    this.#faceFiles(id).forEach((file, index) => {
      const count = this.provider.countFamilies();
      this.provider.registerFont(file, id);
      if (this.provider.countFamilies() !== count + (index === 0 ? 1 : 0))
        throw new Error(`Unable to load native font face ${id}`);
    });
    this.#registered.add(id);
  }

  /** Point a registered role at other bundled faces (the system monospace
   *  choice), keeping host-loaded fallbacks after them. Text shaped before
   *  must be measured again: see `SkiaText.replaceFontStacks`. */
  replaceStack(role: FontFamily, stack: readonly string[]): void {
    if (this.#disposed) throw new Error("Native font collection is disposed");
    if (!this.#stacks.has(role)) throw new Error(`Native font stack ${role} is not registered`);
    this.#checkStack(role, stack);
    for (const id of stack) this.#register(id);
    this.#retireCollection();
    this.#stacks.set(
      role,
      Object.freeze([...stack, ...this.#fallbacks.filter((id) => !stack.includes(id))]),
    );
  }

  /** The Skia collection paragraphs are built with. Held, not made per
   *  paragraph: Skia keeps its typeface lookups and shaped runs in it, and a
   *  fresh one per build cost ~1 ms a paragraph (#1557). */
  get collection(): SkiaFontCollection {
    if (this.#disposed) throw new Error("Native font collection is disposed");
    if (!this.#collection) {
      const collection = this.#kit.FontCollection.Make();
      try {
        collection.setDefaultFontManager(this.provider);
        collection.enableFontFallback();
      } catch (error) {
        collection.delete();
        throw error;
      }
      this.#collection = collection;
    }
    return this.#collection;
  }

  /** Drops the held collection, so the next paragraph looks its faces up again. */
  #retireCollection(): void {
    const collection = this.#collection;
    this.#collection = null;
    collection?.delete();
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

  /** Add a host-loaded fallback to every role after its bundled faces. This
   * keeps existing Latin/symbol choices while covering scripts discovered
   * after a browser desktop has started. */
  registerFallbackFont(id: string, bytes: ArrayBuffer): void {
    if (this.#disposed) throw new Error("Native font collection is disposed");
    if (!id || this.#registered.has(id) || !bytes.byteLength)
      throw new Error(`Invalid native fallback font ${id}`);
    const before = this.provider.countFamilies();
    this.provider.registerFont(bytes, id);
    if (this.provider.countFamilies() !== before + 1)
      throw new Error(`Unable to load native fallback font ${id}`);
    this.#registered.add(id);
    this.#fallbacks.push(id);
    // Lookups cached before the face existed must not outlive it.
    this.#retireCollection();
    for (const [role, stack] of this.#stacks) this.#stacks.set(role, Object.freeze([...stack, id]));
    if (this.#documentFamilies)
      for (const [name, stack] of this.#documentFamilies)
        this.#documentFamilies.set(name, Object.freeze([...stack, id]));
  }

  /** The family that draws an uncovered character as a visible box, when
   * this collection loaded it. */
  missingGlyphFamilies(): readonly string[] | null {
    if (this.#disposed) throw new Error("Native font collection is disposed");
    return this.#registered.has(MISSING_GLYPH_FACE.id) ? [MISSING_GLYPH_FACE.id] : null;
  }

  /** Resolve a document's named family without changing semantic toolkit
   *  roles: through the OS where the provider has system fonts, else through
   *  the bundled document families the host bound (null: not one of them).
   *  A host with neither cannot resolve names, and says so. */
  resolveSystemFamily(family: string): readonly string[] | null {
    if (this.#disposed) throw new Error("Native font collection is disposed");
    if (!family || family.includes("\0")) throw new Error("Invalid system font family");
    const cached = this.#systemFamilies.get(family);
    if (cached !== undefined) return cached;
    if (!this.provider.registerSystemFamily) {
      if (!this.#documentFamilies) throw new Error("System font family resolution is unavailable");
      return this.#documentFamilies.get(documentKey(family)) ?? null;
    }
    let index = this.#systemFamilies.size;
    let alias = `yore-document-font-${String(index)}`;
    while (this.#registered.has(alias)) alias = `yore-document-font-${String(++index)}`;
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
    this.#documentFamilies?.clear();
    this.#registered.clear();
    // Release both owners; neither failure hides the other.
    const errors: unknown[] = [];
    for (const release of [
      () => {
        this.#retireCollection();
      },
      () => {
        this.provider.delete();
      },
    ])
      try {
        release();
      } catch (error) {
        errors.push(error);
      }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1)
      throw new AggregateError(errors, "Native font collection disposal failed");
  }
}
