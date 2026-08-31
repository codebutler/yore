// Retained Table widget (#950).

import { RWidget } from "./widget.ts";

export class RTable extends RWidget {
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
