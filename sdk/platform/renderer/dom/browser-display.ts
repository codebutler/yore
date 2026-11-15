import { bindDisplayHost } from "../../display.ts";
import { documentControlBounds } from "./document-state.ts";

/** Realize the shared display capability against the browser document. */
export function bindBrowserDisplay(): () => void {
  return bindDisplayHost({
    onWindowResize(callback) {
      window.addEventListener("resize", callback);
      return () => {
        window.removeEventListener("resize", callback);
      };
    },
    controlBounds: documentControlBounds,
  });
}
