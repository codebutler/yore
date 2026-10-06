// IconGrid label widget (#950).

import { Input } from "./input.ts";
import { Widget, accentColor, inheritColor, transparentColor, windowColor } from "./widget.ts";

/** A tile label with a stable semantic marker for inline editing. */
export class IconGridLabel extends Widget {
  #renameRevision = 0;
  #renamePending = false;
  constructor(text?: string) {
    super("icon-grid-label");
    if (text !== undefined) this.text(text);
  }

  /** Temporarily replace this label with a toolkit input for name editing. */
  beginRename({
    onCommit,
    width: editWidth,
  }: { onCommit?: (next: string) => void | Promise<void>; width?: number } = {}): void {
    const parent = this.parent;
    if (!parent || this.lifecycle === "disposed" || this.#renamePending) return;
    const index = parent.childNodes.indexOf(this);
    if (index < 0) return;
    const original = this.state.content.text ?? "";
    const revision = ++this.#renameRevision;
    const input = new Input({ bare: true })
      .value(original)
      .font("inherit")
      .color(inheritColor())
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
    });
    const finish = (commit: boolean) => {
      if (finished) return;
      finished = true;
      const next = input.getValue().trim();
      parent.remove(input);
      input.dispose();
      this.text(commit && next ? next : original);
      parent.insert(this, index);
      if (commit && next && next !== original) {
        this.#renamePending = true;
        const failed = (error: unknown) => {
          this.#renamePending = false;
          if (
            this.lifecycle !== "disposed" &&
            this.#renameRevision === revision &&
            this.state.content.text === next
          )
            this.text(original);
          console.error("[icon-grid-label] rename commit:", error);
        };
        try {
          void Promise.resolve(onCommit?.(next)).then(() => {
            this.#renamePending = false;
          }, failed);
        } catch (error) {
          failed(error);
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
