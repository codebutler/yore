/** @import * as CanvaskitTypes from "../../../vendor/canvaskit/canvaskit.cjs" */
/** @import * as BrowserGlobalsTypes from "./browser-globals.d.ts" */
import { browserStorage } from "../../../sdk/platform/browser-storage.ts";
import { browserServiceStorage } from "../../../sdk/platform/browser-service-storage.ts";
import { bindStorageHost } from "../../../sdk/platform/storage-host.ts";
import { bindServiceStorageHost } from "../../../sdk/platform/service-storage-host.ts";
import { bindPreferences } from "../../../sdk/platform/preferences.ts";
import {
  browserOsPreferences,
  projectBrowserPreferences,
} from "../../../sdk/platform/browser-preferences.ts";
import { createAppearancePreferences } from "../../../sdk/system/appearance/internal/preferences.ts";
import { keyContextFromPath } from "../../../sdk/platform/browser-key-input.ts";
import { BrowserKeyboardComposition } from "../../../sdk/platform/renderer/browser-keyboard-composition.ts";

/** @param {unknown[]} failures
 * @param {string} message */
function throwFailures(failures, message) {
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, message);
}

/** The standalone canvas document owns the same finite preference ports as a
 * desktop document. Children borrow them and must dispose before this owner. */
function createCanvasFixturePreferences() {
  /** @type {(()=>void)[]} */
  const releases = [];
  const release = () => {
    const failures = [];
    for (const dispose of releases.splice(0).reverse()) {
      try {
        dispose();
      } catch (error) {
        failures.push(error);
      }
    }
    throwFailures(failures, "Canvas fixture preference disposal failed");
  };
  try {
    releases.push(bindStorageHost(browserStorage));
    releases.push(bindServiceStorageHost(browserServiceStorage));
    const os = browserOsPreferences();
    const appearance = createAppearancePreferences(browserStorage, os.read());
    releases.push(() => {
      appearance.dispose();
    });
    releases.push(bindPreferences(appearance));
    releases.push(
      os.subscribe(() => {
        appearance.updateOs(os.read());
      }),
    );
    releases.push(projectBrowserPreferences(appearance));
    return release;
  } catch (error) {
    const failures = [error];
    try {
      release();
    } catch (cleanupError) {
      failures.push(cleanupError);
    }
    throwFailures(failures, "Canvas fixture preference construction failed");
    throw new Error("Unreachable canvas preference construction");
  }
}

/** Explicit test composition owner. The supplied source must not already have
 * a browser keyboard composition. Canvas fixtures only borrow this owner. */
/** @param {(Window & {CanvasKitInit?: typeof CanvaskitTypes.default}) | null} source
 * @param {Document} document
 * @returns {BrowserGlobalsTypes.CanvasKeyboardOwner} */
export function createCanvasKeyboardOwner(source, document) {
  if (!source || document.defaultView !== source)
    throw new Error("Canvas keyboard owner requires one exact browser Window and document");
  const releasePreferences = createCanvasFixturePreferences();
  let keyboard;
  try {
    keyboard = new BrowserKeyboardComposition(source);
  } catch (error) {
    const failures = [error];
    try {
      releasePreferences();
    } catch (cleanupError) {
      failures.push(cleanupError);
    }
    throwFailures(failures, "Canvas keyboard construction failed");
    throw new Error("Unreachable canvas keyboard construction");
  }
  /** @type {ReturnType<BrowserKeyboardComposition["bindDesktop"]> | undefined} */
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
    try {
      releasePreferences();
    } catch (cleanupError) {
      failures.push(cleanupError);
    }
    throwFailures(failures, "Canvas keyboard owner construction failed");
  }
  if (!desktop) throw new Error("Canvas keyboard owner did not bind its desktop");
  const desktopBinding = desktop;
  let active = true;
  return {
    source,
    document,
    keyboard,
    desktop: desktopBinding.registrations,
    current: () => active,
    dispose() {
      if (!active) return;
      active = false;
      const failures = [];
      try {
        desktopBinding.dispose();
      } catch (error) {
        failures.push(error);
      }
      try {
        keyboard.dispose();
      } catch (error) {
        failures.push(error);
      }
      try {
        releasePreferences();
      } catch (error) {
        failures.push(error);
      }
      throwFailures(failures, "Canvas keyboard owner disposal failed");
    },
  };
}
