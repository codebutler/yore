import { Z_BANDS, type ZBand } from "../floating-layer.ts";
import { Surface } from "./surface.ts";

let nextMenuSurfaceId = 1;

export class MenuSurface extends Surface {
  private leftPosition = 0;
  private topPosition = 0;

  constructor() {
    super({ marker: "context-menu" });
    this.controlId(`yore-context-menu-${String(nextMenuSurfaceId++)}`);
    this.fixed().z(Z_BANDS.modal).thinScrollbarScope();
    this.semantics({ role: "menu" });
    // A right-click on an open menu is not a request for the browser's own
    // menu. A row or content with its own context press still wins (the
    // route looks innermost-first); anything else stops here.
    this.onContextPressEvent(() => ({ type: "consume" }));
  }

  band(band: ZBand): this {
    return this.z(Z_BANDS[band]);
  }

  layoutSize(): { width: number; height: number } {
    const bounds = this.measureLayout();
    return { width: bounds.width, height: bounds.height };
  }

  currentPosition(): { left: number; top: number } {
    return { left: this.leftPosition, top: this.topPosition };
  }

  position(left: number, top: number): this {
    this.leftPosition = left;
    this.topPosition = top;
    return this.left(left).top(top);
  }
}
