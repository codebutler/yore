import {
  Surface,
  accentColor,
  foregroundColor,
  px,
  transparentColor,
  windowColor,
} from "../../sdk/gui/toolkit.ts";
import { Z_LAYERS } from "../../sdk/platform/z-bands.ts";

/** Touch-friendly mobile top taskbar height (excluding safe-area-inset-top). */
export const MOBILE_TASKBAR_HEIGHT = 44;

/** Shared taskbar appearance; the desktop composition owns docking and children. */
export function createTaskbarSurface(): Surface {
  return new Surface({ shadow: false })
    .controlId("yore-taskbar")
    .z(Z_LAYERS.taskbar)
    .flexRow()
    .items("stretch")
    .boxBorder()
    .background(windowColor())
    .repeatingLinearGradient(0, [
      { color: transparentColor(), position: px(0) },
      { color: transparentColor(), position: px(1) },
      { color: accentColor(0.05), position: px(1) },
      { color: accentColor(0.05), position: px(2) },
    ])
    .uiFont()
    .letterSpacing(0.05)
    .foreground(foregroundColor(0.85))
    .size(15);
}

export class StartMenuSurface extends Surface {
  constructor() {
    super({ shadow: false });
    this.fixed()
      .z(Z_LAYERS.taskbar - 1)
      .thinScrollbarScope()
      .font('"VT323", monospace')
      .size(15)
      .letterSpacing(0.03)
      .foreground(foregroundColor(0.9));
  }
}
