import { createDocumentUiEnvironment } from "./dom-ui-environment.ts";
import {
  adoptDesktopRendererStyles,
  adoptStartMenuRendererStyles,
  adoptTaskbarRendererStyles,
} from "./shell-styles.ts";
import { shellViewport } from "../viewport.ts";
import type { UiEnvironment } from "../ui-environment.ts";
import { installDomWindowEffects } from "./dom-window-effects.ts";
import { BrowserKeyboardComposition } from "./browser-keyboard-composition.ts";
import { createBrowserCanvasKitLoader, type CanvasKitLoader } from "./canvas-presentation.ts";

/** Browser startup only. Viewport compatibility goes away as shell callers migrate. */
export function bootstrapDomUi(): {
  environment: UiEnvironment;
  loadCanvasKit: CanvasKitLoader;
  dispose(): void;
} {
  adoptDesktopRendererStyles();
  adoptTaskbarRendererStyles();
  adoptStartMenuRendererStyles();
  const restoreWindowEffects = installDomWindowEffects();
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
    if (failures.length === 1) throw error;
    throw new AggregateError(failures, "DOM UI bootstrap construction failed");
  }
  const keyboardOwner = keyboard;
  const loadCanvasKit = createBrowserCanvasKitLoader(document);
  const restoreViewport = shellViewport.install({
    read: () => environment.services.geometry.read(),
    subscribe: (listener) => environment.services.geometry.subscribe(listener),
    scrollY: () => window.scrollY,
  });
  return {
    environment,
    loadCanvasKit,
    dispose() {
      const failures: unknown[] = [];
      try {
        restoreViewport();
      } catch (error) {
        failures.push(error);
      }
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
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1)
        throw new AggregateError(failures, "DOM UI bootstrap disposal failed");
    },
  };
}
