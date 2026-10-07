import { Text } from "../widgets/text.ts";

/** Document-menu disclosure glyph used inside the window title pill. */
export class WindowTitleChevron extends Text {
  constructor() {
    super("▾");
    this.style("inline");
  }
}
