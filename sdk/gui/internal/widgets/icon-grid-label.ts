// IconGrid label widget (#950).

import { Input } from "./input.ts";
import { Widget, accentColor, INHERIT_PAINT, transparentColor, windowColor } from "./widget.ts";
import { widgetKernel } from "../widget-kernel-access.ts";

let renameAt: (label: IconGridLabel, width: number) => Promise<string | null>;

/** Internal (the shared desktop): `beginRename` with the field `width` wide
 *  rather than the label's laid-out or maximum width. */
export function beginIconGridLabelRenameAt(
  label: IconGridLabel,
  width: number,
): Promise<string | null> {
  return renameAt(label, width);
}

/**
 * The name under an icon grid tile, editable in place.
 *
 * @example
 * ```wren
 * import "gui/lists" for IconGridLabel
 * var label = IconGridLabel.new("Notes.txt")
 * ```
 *
 * @wren-control icon=text-cursor size=76x18 min=20x12 rows=text
 * @wren-category Lists
 */
export class IconGridLabel extends Widget {
  static {
    renameAt = (label, width) => new Promise((resolve) => label.#rename(resolve, width));
  }

  /** A label showing `text`. */
  constructor(text = "") {
    super("icon-grid-label");
    if (text) this.text(text);
  }

  /**
   * Edits the name in place: the label becomes a field until Enter, Escape
   * or a click elsewhere. Resolves with the new name, or null when the edit
   * was cancelled or left the name as it was (the label shows the new name
   * either way; refusing it is the caller's, by setting the text back).
   */
  beginRename(): Promise<string | null> {
    return new Promise((resolve) => this.#rename(resolve));
  }

  #rename(done: (name: string | null) => void, editWidth?: number): void {
    const parent = this.parent;
    if (!parent || this.lifecycle === "disposed") return done(null);
    const index = parent.childNodes.indexOf(this);
    if (index < 0) return done(null);
    const original = this.state.content.text ?? "";
    const input = widgetKernel(new Input({ bare: true }).value(original).font("inherit"))
      .paint({ foreground: INHERIT_PAINT })
      .background(windowColor())
      .border(transparentColor(), 0)
      .outline(accentColor(), 1, 0)
      .padding(0)
      .margin(0)
      .block()
      .boxBorder()
      .textAlign("center");
    try {
      const rect = this.measure();
      const maxWidth = this.state.layout.maxWidth;
      const width = editWidth ?? (maxWidth?.unit === "px" ? maxWidth.value : rect.width);
      input.w(width).maxW(width).h(rect.height).lineHeight(rect.height);
    } catch {
      // Detached / recording renderers may not provide measurements.
    }
    parent.remove(this);
    parent.insert(input, index);

    let finished = false;
    // The label is detached while its editor is mounted. Retiring that editor
    // must also retire the label, without committing or resurrecting its parent.
    input.own(() => {
      if (finished) return;
      finished = true;
      this.dispose();
      done(null);
    });
    const finish = (commit: boolean) => {
      if (finished) return;
      finished = true;
      const next = input.getValue().trim();
      parent.remove(input);
      input.dispose();
      this.text(commit && next ? next : original);
      parent.insert(this, index);
      done(commit && next && next !== original ? next : null);
    };
    input
      .onEnter(() => finish(true))
      .onEscape(() => finish(false))
      .onBlurValue(() => finish(true));
    input.focus().setTextSelection({ start: 0, end: original.length });
  }
}
