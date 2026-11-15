import type { CanvasKitLoader } from "../../../sdk/platform/renderer/dom/canvas-presentation.ts";
import { installCursorSheet } from "../../../sdk/platform/renderer/dom/cursor-sheet.js";
import { installDocumentBaseSheets } from "../../../sdk/platform/renderer/dom/base-styles.ts";
import { bootstrapDomUi } from "../../../sdk/platform/renderer/dom-bootstrap.ts";
import { createBrowserUiServices } from "../../../sdk/platform/renderer/dom/browser-ui-services.ts";
import { DomWidgetRenderer } from "../../../sdk/platform/renderer/dom/dom-renderer.ts";
import { keyContextFromPath } from "../../../sdk/platform/browser-key-input.ts";
import { UiEnvironment } from "../../../sdk/platform/ui-environment.ts";

import { browserStorage } from "../../../sdk/platform/browser-storage.ts";
import { browserServiceStorage } from "../../../sdk/platform/browser-service-storage.ts";
import { bindStorageHost } from "../../../sdk/platform/storage-host.ts";
import { bindServiceStorageHost } from "../../../sdk/platform/service-storage-host.ts";
import {
  browserOsPreferences,
  projectBrowserPreferences,
} from "../../../sdk/platform/browser-preferences.ts";
import { bindPreferences } from "../../../sdk/platform/preferences.ts";
import { createAppearancePreferences } from "../../../sdk/system/appearance/internal/preferences.ts";

interface DomFixtureOwner {
  readonly environment: UiEnvironment;
  create(
    target: HTMLElement,
    loadCanvasKit?: CanvasKitLoader,
    renderer?: DomWidgetRenderer,
  ): UiEnvironment;
  dispose(): void;
}

let selected: DomFixtureOwner | null = null;

/** One fixture-only document owns its keyboard; individual hosts own local lanes. */
export function startFixtureDomOwner(): DomFixtureOwner {
  if (selected) throw new Error("DOM fixture document already has an owner");
  // Match the real desktop document's presentation before mounting native controls.
  installCursorSheet(document);
  installDocumentBaseSheets();
  const releaseStorage = bindStorageHost(browserStorage);
  const releaseServiceStorage = bindServiceStorageHost(browserServiceStorage);
  const os = browserOsPreferences();
  const appearance = createAppearancePreferences(browserStorage, os.read());
  const unbindPreferences = bindPreferences(appearance);
  const stopOs = os.subscribe(() => {
    appearance.updateOs(os.read());
  });
  const stopProjection = projectBrowserPreferences(appearance);
  const releasePreferences = () => {
    stopProjection();
    stopOs();
    unbindPreferences();
    appearance.dispose();
    releaseServiceStorage();
    releaseStorage();
  };
  let bootstrap: ReturnType<typeof bootstrapDomUi>;
  try {
    bootstrap = bootstrapDomUi();
  } catch (error) {
    releasePreferences();
    throw error;
  }
  const children = new Set<UiEnvironment>();
  let active = true;
  const owner: DomFixtureOwner = {
    environment: bootstrap.environment,
    create(target, loadCanvasKit, providedRenderer) {
      if (!active || target.ownerDocument !== document)
        throw new Error("DOM fixture target requires its live document owner");
      const keyboard = bootstrap.keyboard.bindLocal(target, keyContextFromPath);
      let browser: ReturnType<typeof createBrowserUiServices>;
      try {
        browser = createBrowserUiServices(target, {
          keyboard,
          fonts: bootstrap.environment.services.fonts,
        });
      } catch (error) {
        keyboard.dispose();
        throw error;
      }
      try {
        const renderer =
          providedRenderer ??
          new DomWidgetRenderer(target, "broker", browser.services.preferences, loadCanvasKit);
        const environment = new UiEnvironment(
          browser.services,
          (root, owningEnvironment, options) =>
            root._mountAsRoot(renderer, target, owningEnvironment, options),
          () => {
            browser.dispose();
          },
        );
        children.add(environment);
        environment.own(() => {
          children.delete(environment);
        });
        return environment;
      } catch (error) {
        browser.dispose();
        throw error;
      }
    },
    dispose() {
      if (!active) return;
      active = false;
      const failures: unknown[] = [];
      for (const environment of children) {
        try {
          environment.dispose();
        } catch (error) {
          failures.push(error);
        }
      }
      try {
        bootstrap.dispose();
      } catch (error) {
        failures.push(error);
      }
      try {
        releasePreferences();
      } catch (error) {
        failures.push(error);
      }
      if (selected === owner) selected = null;
      if (failures.length)
        throw new AggregateError(failures, "DOM fixture document disposal failed");
    },
  };
  selected = owner;
  return owner;
}

export function createFixtureDomEnvironment(
  target: HTMLElement,
  loadCanvasKit?: CanvasKitLoader,
  renderer?: DomWidgetRenderer,
): UiEnvironment {
  if (!selected) throw new Error("Open the isolated DOM fixture document before mounting fixtures");
  return selected.create(target, loadCanvasKit, renderer);
}

export function fixtureDomEnvironment(): UiEnvironment {
  if (!selected) throw new Error("The DOM fixture document has no owner");
  return selected.environment;
}
