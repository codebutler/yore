// Browser owner of the shared Show Desktop button.
import { workingArea, listSemanticWindows } from "../../sdk/system/windows/internal/index.ts";
import { createShowDesktop as createInstance } from "./show-desktop-instance.ts";
let toggleCurrent: (() => void) | null = null;
export function toggleShowDesktop() {
  toggleCurrent?.();
}
export function createShowDesktop() {
  const { button, toggle } = createInstance({ workingArea, listSemanticWindows });
  toggleCurrent = toggle;
  button.own(() => {
    if (toggleCurrent === toggle) toggleCurrent = null;
  });
  return button;
}
