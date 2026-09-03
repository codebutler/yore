import { Span as TitleSpan } from "../../widgets/span.ts";
import { Widget } from "../legacy/widget.ts";
import type { Dispose } from "../../../platform/dom.ts";
import type { TitleEditOpts } from "../../../platform/window.ts";
import { leadingText, listen, selectLeadingText, setLeadingText } from "./support.ts";

/** Editable native title label used by document windows. */
export class WindowTitleLabel extends Widget {
  private readonly suffix: TitleSpan | null;

  constructor(label: string, suffixText?: string) {
    super("yore-title-label");
    this.text(label);
    if (suffixText) {
      this.suffix = new TitleSpan(suffixText);
      this.child(this.suffix);
    } else {
      this.suffix = null;
    }
  }

  setLabel(label: string): void {
    setLeadingText(this.node, label);
  }

  beginEdit(opts: TitleEditOpts): Dispose {
    const priorText = leadingText(this.node);
    setLeadingText(this.node, opts.initial);
    this.node.setAttribute("contenteditable", "plaintext-only");
    selectLeadingText(this.node);
    this.node.focus();

    let done = false;
    let offKey: Dispose = () => {};
    let offBlur: Dispose = () => {};
    const teardown = () => {
      this.node.removeAttribute("contenteditable");
      if (this.suffix) this.child(this.suffix);
      offKey();
      offBlur();
    };
    const cancel = () => {
      if (done) return;
      done = true;
      teardown();
      setLeadingText(this.node, priorText);
      opts.onCancel();
    };
    const commit = () => {
      if (done) return;
      done = true;
      const next = leadingText(this.node).trim();
      teardown();
      opts.onCommit(next);
    };
    offKey = listen(this.node, "keydown", (event) => {
      const key = (event as KeyboardEvent).key;
      if (key === "Enter") {
        event.preventDefault();
        commit();
      } else if (key === "Escape") {
        event.preventDefault();
        cancel();
      }
    });
    offBlur = listen(this.node, "blur", () => {
      if (leadingText(this.node).trim() === opts.initial) cancel();
      else commit();
    });
    return cancel;
  }
}
