// Retained TextArea widget infrastructure (#950).

import { RTextControl } from "./text-control.ts";

export class RTextArea extends RTextControl {
  constructor() {
    super("text-area");
    this.wFull().boxBorder();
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
