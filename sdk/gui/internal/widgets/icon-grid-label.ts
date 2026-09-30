// IconGrid label widget (#950).

import { Input } from "./input.ts";
import { Widget, accentColor, INHERIT_PAINT, transparentColor, windowColor } from "./widget.ts";

/** A tile label with a stable semantic marker for inline editing. */
export class IconGridLabel extends Widget {
  constructor(text?: string) {
    super("icon-grid-label");
    if (text !== undefined) this.text(text);
  }

  /** Temporarily replace this label with a toolkit input for name editing. */
  beginRename({ onCommit }: { onCommit?: (next: string) => void | Promise<void> } = {}): void {
    const parent = this.parent;
    if (!parent || this.lifecycle === "disposed") return;
    const index = parent.childNodes.indexOf(this);
    if (index < 0) return;
    const original = this.state.content.text ?? "";
    const input = new Input({ bare: true })
      .value(original)
      .font("inherit")
      .paint({ foreground: INHERIT_PAINT })
      .bg(windowColor())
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
      const width = maxWidth?.unit === "px" ? maxWidth.value : rect.width;
      input.w(width).maxW(width).h(rect.height).lineHeight(rect.height);
    } catch {
      // Detached / recording renderers may not provide measurements.
    }
    parent.remove(this);
    parent.insert(input, index);

    let finished = false;
    const finish = (commit: boolean) => {
      if (finished) return;
      finished = true;
      const next = input.getValue().trim();
      parent.remove(input);
      input.dispose();
      this.text(commit && next ? next : original);
      parent.insert(this, index);
      if (commit && next && next !== original) {
        try {
          void onCommit?.(next);
        } catch (error) {
          console.error("[icon-grid-label] rename commit:", error);
        }
      }
    };
    input
      .onEnter(() => finish(true))
      .onEscape(() => finish(false))
      .onBlurValue(() => finish(true));
    input.focus().setTextSelection({ start: 0, end: original.length });
  }
}
