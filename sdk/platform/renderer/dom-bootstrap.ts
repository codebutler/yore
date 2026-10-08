import { createDocumentUiEnvironment } from "./dom/dom-ui-environment.ts";
import { adoptStartMenuRendererStyles, adoptTaskbarRendererStyles } from "./dom/shell-styles.ts";
import type { UiEnvironment } from "../ui-environment.ts";
import { installDomWindowEffects } from "./dom/dom-window-effects.ts";
import { setDomScreenAmbience } from "./dom/screen-ambience.ts";
import { bindScreenAmbience } from "../screen-ambience.ts";
import { hostsEnabled, setHostedTaskbarDock } from "./dom/compositor.ts";
import { registerTaskbarPlacement } from "../taskbar-placement.ts";
import { registerWindowPreviews } from "./window-preview.ts";
import { BrowserKeyboardComposition } from "./browser-keyboard-composition.ts";
import { createBrowserCanvasKitLoader, type CanvasKitLoader } from "./canvas-presentation.ts";

/** Browser-owned rendering/input realization; shared runtime owns viewport policy binding. */
export function bootstrapDomUi(): {
  environment: UiEnvironment;
  loadCanvasKit: CanvasKitLoader;
  scrollY(): number;
  dispose(): void;
} {
  adoptTaskbarRendererStyles();
  adoptStartMenuRendererStyles();
  const restoreWindowEffects = installDomWindowEffects();
  const unbindAmbience = bindScreenAmbience({ set: setDomScreenAmbience });
  // Taskbar previews mirror a window only through the html-in-canvas hosts.
  const unregisterPreviews = registerWindowPreviews(hostsEnabled);
  // The compositor lifts the taskbar into a host of its own when hosts are on.
  const unregisterTaskbar = registerTaskbarPlacement({
    ownsFrame: hostsEnabled,
    place: setHostedTaskbarDock,
  });
  let keyboard: BrowserKeyboardComposition | null = null;
  let environment: UiEnvironment;
  try {
    keyboard = new BrowserKeyboardComposition(window);
    environment = createDocumentUiEnvironment(keyboard);
  } catch (error) {
    const failures: unknown[] = [error];
    if (keyboard) {
      try {
        keyboard.dispose();
      } catch (cleanupError) {
        failures.push(cleanupError);
      }
    }
    try {
      restoreWindowEffects();
    } catch (cleanupError) {
      failures.push(cleanupError);
    }
    unbindAmbience();
    unregisterPreviews();
    unregisterTaskbar();
    if (failures.length === 1) throw error;
    throw new AggregateError(failures, "DOM UI bootstrap construction failed");
  }
  const keyboardOwner = keyboard;
  const loadCanvasKit = createBrowserCanvasKitLoader(document);
  return {
    environment,
    loadCanvasKit,
    scrollY: () => window.scrollY,
    dispose() {
      const failures: unknown[] = [];
      try {
        environment.dispose();
      } catch (error) {
        failures.push(error);
      }
      try {
        keyboardOwner.dispose();
      } catch (error) {
        failures.push(error);
      }
      try {
        restoreWindowEffects();
      } catch (error) {
        failures.push(error);
      }
      setDomScreenAmbience({ scanlines: false, sweep: false });
      unbindAmbience();
      unregisterPreviews();
      unregisterTaskbar();
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1)
        throw new AggregateError(failures, "DOM UI bootstrap disposal failed");
    },
  };
}
