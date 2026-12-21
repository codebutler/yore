// Retained Icon widget (#950): a small text-coloured symbol or a full file/app
// picture with explicit metrics, composites and badges.

import { effect, type ReadSignal } from "../../../std/signal.ts";
import type { Color } from "../../../std/color.ts";
import type { GlyphSpec, GlyphState, GlyphComposite } from "../../../platform/renderer/types.ts";
import { Widget, colorPaint } from "./widget.ts";

export type {
  GlyphComposite as IconComposite,
  GlyphIcon as IconName,
} from "../../../platform/renderer/types.ts";
export type IconSpec = GlyphSpec;

/** The sizes of a composed icon, in pixels. */
export interface IconMetrics {
  /** The square occupied by the icon. */
  readonly box: number;
  /** The main picture inside the square. */
  readonly icon: number;
  /** A file type mark over the picture. */
  readonly overlay?: number;
  /** How far the file type mark sits from the picture's corner. */
  readonly overlayOffset?: number;
  /** A symbol inside a folder. */
  readonly inside?: number;
  /** A badge in the corner (an alias arrow, a share mark). */
  readonly badge?: number;
  /** A small accent mark on the picture. */
  readonly accent?: number;
}

/** Sizes and badges for a file or app icon. */
export interface IconOptions extends IconMetrics {
  readonly isAlias?: boolean;
  readonly isShared?: boolean;
  readonly isSyncing?: boolean;
  /** Paint a subtle shadow behind the icon on busy backgrounds. */
  readonly shadow?: Color;
}

function iconName(value: string): string {
  return value.startsWith("px-") ? value.slice(3) : value;
}

/**
 * A desktop icon. A name alone makes a small symbol tinted in the text colour;
 * a spec with metrics makes a file or app picture with composites and badges.
 *
 * @example
 * ```wren
 * import "gui/pictures" for Icon
 * var action = Icon.new("play")
 * action.name("pause")
 * var file = Icon.new({"base": "px-folder", "inside": "px-mail"}, {"box": 32, "icon": 24})
 * ```
 *
 * @wren-control icon=smile size=16x16 min=8x8 event=Click
 * @wren-category Pictures
 */
export class Icon extends Widget {
  #glyph: GlyphState | null = null;
  #pictureShadow: Color | null = null;

  /** A small named icon by default; `options` selects a composed picture. */
  constructor(spec: string | GlyphComposite | null = "star", options?: IconOptions) {
    super("icon");
    if (options || spec === null || typeof spec !== "string") {
      this.#pictureShadow = options?.shadow ?? null;
      this.#glyph = {
        spec: typeof spec === "string" ? (`px-${iconName(spec)}` as IconSpec) : spec,
        metrics: options ?? { box: 32, icon: 24 },
        isAlias: options?.isAlias ?? false,
        isShared: options?.isShared ?? false,
        isSyncing: options?.isSyncing ?? false,
        shadow: options?.shadow ? colorPaint(options.shadow) : undefined,
      };
      this.content({ glyph: this.#glyph });
    } else {
      this.content({ icon: iconName(spec) });
    }
    this.semantics({ focusable: false });
  }

  /** Shows a small text-coloured icon by name. */
  name(value: string): this {
    this.#glyph = null;
    return this.content({ icon: iconName(value), glyph: undefined });
  }

  /** The small icon's name ("" when showing a composed picture). */
  getName(): string {
    return this.#glyph ? "" : (this.state.content.icon ?? "");
  }

  /** The named icon in either look (setting it replaces a composite picture).
   * @wren-design label=Icon format=icon
   * @wren-default "star"
   */
  iconName(value: string): this {
    return this.#glyph
      ? this.spec(value ? (`px-${iconName(value)}` as IconSpec) : null)
      : this.name(value);
  }

  /** `iconName()` that follows a signal. */
  bindIconName(value: ReadSignal<string>): this {
    return this.own(effect(() => this.iconName(value.get())));
  }

  /** The icon's name when its picture is a plain named icon, else "". */
  getIconName(): string {
    if (!this.#glyph) return this.getName();
    const spec = this.#glyph.spec;
    return typeof spec === "string" ? iconName(spec) : spec?.base ? iconName(spec.base) : "";
  }

  /** Draws a text-coloured symbol or a composed file/app picture.
   * @wren-design
   * @wren-default "symbol"
   */
  look(value: "symbol" | "picture"): this {
    if (value === "picture" && !this.#glyph)
      return this.spec(`px-${this.getName() || "file"}` as IconSpec);
    if (value === "symbol" && this.#glyph) return this.name(this.getIconName() || "file");
    return this;
  }

  /** Whether this is a small symbol or a composed picture. */
  getLook(): "symbol" | "picture" {
    return this.#glyph ? "picture" : "symbol";
  }

  /** `name()` that follows a signal. */
  bindName(value: ReadSignal<string>): this {
    return this.own(effect(() => this.name(value.get())));
  }

  /** Sets the sizes of a composed icon. */
  metrics(value: IconMetrics): this {
    this.#glyph = { ...this.#rich(), metrics: value };
    return this.content({ icon: undefined, glyph: this.#glyph });
  }

  /** The sizes of the composed picture, or null while the icon is a small symbol. */
  getMetrics(): IconMetrics | null {
    return this.#glyph?.metrics ?? null;
  }

  /** Shows an icon, image or composite picture (null: none). */
  spec(value: IconSpec | null): this {
    this.#glyph = { ...this.#rich(), spec: value };
    return this.content({ icon: undefined, glyph: this.#glyph });
  }

  /**
   * The composed picture's artwork (null where it has none, or while the icon is a small symbol).
   *
   * @wren-after-release Wren's bindings cannot yet return a value that is either a name or a composite picture; the reader comes when they can.
   */
  getSpec(): IconSpec | null {
    return this.#glyph?.spec ?? null;
  }

  /**
   * Tints the main symbol in the surrounding text colour.
   *
   * @wren-type value = Bool
   */
  inheritForeground(value: boolean | null = true): this {
    this.#glyph = { ...this.#rich(), inheritForeground: value ?? undefined };
    return this.content({ icon: undefined, glyph: this.#glyph });
  }

  /** Whether the composed picture's main symbol takes the text colour, or null where that was never set. */
  isInheritForeground(): boolean | null {
    return this.#glyph?.inheritForeground ?? null;
  }

  /** Changes the picture's shadow without replacing its artwork or badges. */
  pictureShadow(value: Color | null): this {
    this.#pictureShadow = value;
    this.#glyph = { ...this.#rich(), shadow: value ? colorPaint(value) : undefined };
    return this.content({ icon: undefined, glyph: this.#glyph });
  }

  /** The composed picture's shadow colour, or null where it has none. */
  getPictureShadow(): Color | null {
    return this.#glyph?.shadow ? this.#pictureShadow : null;
  }

  /** Shows or hides the syncing badge. */
  syncing(value: boolean): this {
    this.#glyph = { ...this.#rich(), isSyncing: value };
    return this.content({ icon: undefined, glyph: this.#glyph });
  }

  /** Whether the composed picture shows the syncing badge (false while the icon is a small symbol). */
  isSyncing(): boolean {
    return this.#glyph?.isSyncing ?? false;
  }

  #rich(): GlyphState {
    return (
      this.#glyph ?? {
        spec: this.state.content.icon ? (`px-${this.state.content.icon}` as IconSpec) : null,
        metrics: { box: 32, icon: 24 },
        isAlias: false,
        isShared: false,
        isSyncing: false,
      }
    );
  }
}
