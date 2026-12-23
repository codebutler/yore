// The key that opens Run: the desktop's own, and on Linux that of Yore's
// programs, which ask the desktop for it.
import { isTextInput, pushHandler } from "../sdk/system/keyboard.ts";

export function onRunKey(run: () => void): () => void {
  // The GLOBAL tier: a desktop shortcut yields to the focused widget, so a
  // control that gives F2 a meaning of its own (PropertyGrid's "edit value")
  // keeps it; F2 anywhere else still opens Run. Alt+F2 is everywhere, as on
  // other Linux desktops: no field or program has a use for it.
  return pushHandler(
    "run-dialog-launcher",
    (e) => {
      if (e.key !== "F2") return false;
      if (e.meta || e.ctrl || e.shift) return false;
      if (!e.alt && isTextInput(e)) return false;
      // Held, it is still the one press.
      if (!e.repeat) run();
      return true;
    },
    { tier: "global" },
  );
}
