import { createDocumentUiEnvironment } from "./dom-ui-environment.ts";
import {
  adoptDesktopRendererStyles,
  adoptStartMenuRendererStyles,
  adoptTaskbarRendererStyles,
} from "./shell-styles.ts";
import { shellViewport } from "../viewport.ts";
import type { UiEnvironment } from "../ui-environment.ts";

/** Browser startup only. Viewport compatibility goes away as shell callers migrate. */
export function bootstrapDomUi(): { environment: UiEnvironment; dispose(): void } {
  adoptDesktopRendererStyles();
  adoptTaskbarRendererStyles();
  adoptStartMenuRendererStyles();
  const environment = createDocumentUiEnvironment();
  const restoreViewport = shellViewport.install({
    read: () => environment.services.geometry.read(),
    subscribe: (listener) => environment.services.geometry.subscribe(listener),
    scrollY: () => window.scrollY,
  });
  return {
    environment,
    dispose() {
      restoreViewport();
      environment.dispose();
    },
  };
}
