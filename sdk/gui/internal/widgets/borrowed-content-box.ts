import { Box } from "./box.ts";
import type { Widget } from "./widget.ts";

/** A virtual row can retire its wrapper without disposing caller-owned content.
 * The collection disposes the borrowed widgets when its data is replaced. */
export class BorrowedContentBox extends Box {
  constructor(private readonly borrowed: readonly Widget[]) {
    super();
  }

  override dispose(): void {
    for (const widget of this.borrowed) if (widget.parent === this) this.remove(widget);
    super.dispose();
  }
}
