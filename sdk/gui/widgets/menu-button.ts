// Retained MenuButton widget (#950).

import { Span } from "./span.ts";
import { ToolButton } from "./tool-button.ts";

export type { MenuButtonItems } from "./tool-button.ts";

/** A labeled menubar item (File, Emulation, Help) that owns an anchored
 *  popup menu — `ToolButton.menu()` with a trailing chevron after its label.
 *  An icon-only menu button is a `ToolButton().icon(…).menu(…)`, whose caret
 *  the renderer draws. */
export class MenuButton extends ToolButton {
  constructor(label?: string) {
    super(label);
    this.child(new Span("▾").inlineFlex().mL(4).size(11).lineHeight(1).opacity(0.7));
  }
}
