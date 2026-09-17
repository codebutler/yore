// Retained Table widget (#950).

import { Widget } from "./widget.ts";

export class Table extends Widget {
  constructor() {
    super("data-table");
  }

  fixedLayout(): this {
    return this.layout({ tableLayout: "fixed" });
  }

  borderCollapse(): this {
    return this.layout({ borderCollapse: true });
  }
}
