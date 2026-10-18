// Browser-only document presentation for the desktop entry point. Shared
// startup code does not need to know how the DOM host installs its sheets or
// waits for the browser's font set.
import { installDocumentBaseSheets } from "./renderer/dom/base-styles.ts";
import { installFontReadyReveal } from "./renderer/dom/desktop-bootstrap.ts";
import * as domBootCurtain from "./renderer/dom/boot-curtain.ts";
import { bindFallbackBootPresentation } from "./boot-presentation.ts";

export function bindBrowserBootPresentation(): () => void {
  return bindFallbackBootPresentation(domBootCurtain);
}

export function installBrowserDesktopSheets(): void {
  installDocumentBaseSheets();
}

export function revealBrowserDesktopWhenFontsReady(onReady: () => void): void {
  installFontReadyReveal(onReady);
}
