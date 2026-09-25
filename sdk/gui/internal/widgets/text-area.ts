// Retained TextArea widget infrastructure (#950).

import { TextControl } from "./text-control.ts";

export class TextArea extends TextControl {
  constructor() {
    super("text-area");
    this.wFull().boxBorder();
    // Deliberately left on the default `tabKey: "traverse"`. A multi-line
    // field in a form is still a form control: Tab must move to the next
    // control, not type a tab character, or every settings panel would trap
    // the keyboard. A caller that really is building a code surface uses
    // `CodeEditor`, which declares `tabKey: "input"`.
  }

  ruledNote(): this {
    return this.grow().paint({ recipe: "ruled-note" });
  }

  rows(value: number): this {
    return this.control({ rows: Math.max(1, Math.floor(value)) });
  }

  autoGrow(maxRows = 5): this {
    return this.control({ autoGrowRows: Math.max(1, Math.floor(maxRows)) });
  }

  resizable(mode: "both" | "horizontal" | "vertical" | "none"): this {
    return this.resize(mode);
  }
}

/** Search glyph + bare input + reactive clear affordance. The widget owns no
 * filtering policy; callers bind their two-way value signal and optional
 * key/blur actions. */
