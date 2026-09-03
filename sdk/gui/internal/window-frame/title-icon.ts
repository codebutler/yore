import { Icon } from "../../widgets/icon.ts";

/** Document icon used inside the native window title pill. */
export class WindowTitleIcon extends Icon {
  constructor(name: string) {
    super(name.replace(/^px-/, ""));
  }
}
