// Browser realization of the semantic shell-state capability.
import { setScreenHostSaverMode } from "./renderer/dom/compositor.ts";
import { setDocumentSaverState } from "./renderer/dom/document-state.ts";
import type { ShellStateHost } from "./shell-state.ts";

export const browserShellStateHost: ShellStateHost = {
  setSaverMode(active) {
    setDocumentSaverState(active);
    setScreenHostSaverMode(active);
  },
};
