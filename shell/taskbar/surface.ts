import {
  Surface,
  accentColor,
  foregroundColor,
  px,
  transparentColor,
  windowColor,
} from "../../sdk/gui/toolkit.ts";

/** Shared taskbar appearance; the desktop composition owns docking and children. */
export function createTaskbarSurface(): Surface {
  return new Surface({ shadow: false })
    .controlId("yore-taskbar")
    .z(1000)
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
      .z(801)
      .thinScrollbarScope()
      .font('"VT323", monospace')
      .size(15)
      .letterSpacing(0.03)
      .foreground(foregroundColor(0.9));
  }
}
