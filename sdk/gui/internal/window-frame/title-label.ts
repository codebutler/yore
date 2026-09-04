import { Span as TitleSpan } from "../../widgets/span.ts";
import { Widget } from "../../widgets/widget.ts";
import type { Dispose } from "../../widget-kernel.ts";
import type { WindowFrameTitleEdit } from "../../../platform/renderer/window-frame-contract.ts";

/** Editable semantic title label used by document windows. */
export class WindowTitleLabel extends Widget {
  #edit: WindowFrameTitleEdit | null = null;

  constructor(label: string, suffixText?: string) {
    super("window-title-label");
    this.content({ windowTitleLabel: label });
    if (suffixText) {
      this.child(new TitleSpan(suffixText));
    }
    this.onWindowTitleLabelEditEvent(({ outcome }) => {
      const opts = this.#edit;
      if (!opts) return;
      this.#edit = null;
      if (outcome.type === "commit") opts.onCommit(outcome.value);
      else opts.onCancel();
    });
  }

  setLabel(label: string): void {
    this.content({ windowTitleLabel: label });
  }

  beginEdit(opts: WindowFrameTitleEdit): Dispose {
    this.invokeRenderer({
      type: "window-title-label",
      id: this.id,
      action: { type: "begin-edit", initial: opts.initial },
    });
    this.#edit = opts;
    let requested = false;
    return () => {
      if (requested || this.#edit !== opts) return;
      requested = true;
      this.invokeRenderer({
        type: "window-title-label",
        id: this.id,
        action: { type: "cancel-edit" },
      });
    };
  }
}
