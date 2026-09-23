import { keyContextFromPath } from "/sdk/platform/input.ts";
import { BrowserKeyboardComposition } from "/sdk/platform/renderer/browser-keyboard-composition.ts";

function throwFailures(failures, message) {
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, message);
}

/** Explicit test composition owner. The supplied source must not already have
 * a browser keyboard composition. Canvas fixtures only borrow this owner. */
export function createCanvasKeyboardOwner(source, document) {
  if (!source || document.defaultView !== source)
    throw new Error("Canvas keyboard owner requires one exact browser Window and document");
  const keyboard = new BrowserKeyboardComposition(source);
  let desktop;
  try {
    desktop = keyboard.bindDesktop(keyContextFromPath);
  } catch (error) {
    const failures = [error];
    try {
      keyboard.dispose();
    } catch (cleanupError) {
      failures.push(cleanupError);
    }
    throwFailures(failures, "Canvas keyboard owner construction failed");
  }
  let active = true;
  return {
    source,
    document,
    keyboard,
    desktop: desktop.registrations,
    current: () => active,
    dispose() {
      if (!active) return;
      active = false;
      const failures = [];
      try {
        desktop.dispose();
      } catch (error) {
        failures.push(error);
      }
      try {
        keyboard.dispose();
      } catch (error) {
        failures.push(error);
      }
      throwFailures(failures, "Canvas keyboard owner disposal failed");
    },
  };
}
