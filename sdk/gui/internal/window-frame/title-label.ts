import { Text } from "../widgets/text.ts";
import { Widget, foregroundColor, windowColor } from "../widgets/widget.ts";
import { Input } from "../widgets/input.ts";
import type { Dispose } from "../../widget-kernel.ts";
import type { WindowFrameTitleEdit } from "../../../platform/renderer/window-frame-contract.ts";

/** Editable semantic title label used by document windows. */
export class WindowTitleLabel extends Widget {
  #cancelEdit: Dispose | null = null;

  constructor(label: string, suffixText?: string) {
    super("window-title-label");
    this.relative().content({ windowTitleLabel: label });
    if (suffixText) this.child(new Text(suffixText).style("inline"));
    this.own(() => this.#cancelEdit?.());
  }

  setLabel(label: string): void {
    this.content({ windowTitleLabel: label });
  }

  beginEdit(opts: WindowFrameTitleEdit): Dispose {
    this.#cancelEdit?.();
    if (this.lifecycle === "disposed") return () => {};
    const priorLayout = { width: this.state.layout.width, height: this.state.layout.height };
    const bounds = this.measure();
    // An absolute editor must not erase the label's intrinsic contribution.
    this.w(Math.max(80, bounds.width)).h(Math.max(16, bounds.height));
    const input = new Input({ bare: true })
      .value(opts.initial)
      .absolute()
      .inset(0)
      .w("100%")
      .h("100%")
      .font("inherit")
      .foreground(foregroundColor())
      .background(windowColor())
      .padding(0)
      .margin(0)
      .boxBorder();
    let finished = false;
    const finish = (commit: boolean) => {
      if (finished) return;
      finished = true;
      this.#cancelEdit = null;
      const value = input.getValue().trim();
      this.remove(input);
      input.dispose();
      this.layout(priorLayout);
      if (commit) opts.onCommit(value);
      else opts.onCancel();
    };
    const cancel = () => {
      finish(false);
    };
    this.#cancelEdit = cancel;
    input
      .onEnter(() => {
        finish(true);
      })
      .onEscape(cancel)
      .onBlurValue(() => {
        finish(input.getValue().trim() !== opts.initial);
      });
    this.child(input);
    input.focus().setTextSelection({ start: 0, end: opts.initial.length });
    return cancel;
  }
}
