import { UiEnvironment } from "../ui-environment.ts";
import { keySampleFrom } from "../input.ts";
import { createBrowserUiServices } from "./browser-ui-services.ts";
import { DomWidgetRenderer } from "./dom-renderer.ts";
import { domFontFamily } from "./dom-fonts.ts";
import { CORE_FONT_ASSETS } from "../font-assets.ts";

const coreStacks: Readonly<Record<string, readonly { family: string; probe: string }[]>> =
  CORE_FONT_ASSETS;

/** Explicit browser host. Importing this module never selects a renderer. */
export function createDomUiEnvironment(target: HTMLElement): UiEnvironment {
  const document = target.ownerDocument;
  const view = document.defaultView;
  if (!view) throw new Error("UI target has no browser window");
  const browser = createBrowserUiServices(target, {
    keyInput: keySampleFrom,
    fonts: {
      ready: async (families) => {
        const uiOverride = view.getComputedStyle(target).getPropertyValue("--font-ui").trim();
        await Promise.all(
          [...new Set(families)].flatMap((family) => {
            const stack = coreStacks[family];
            const concrete = stack
              ? stack.map(({ family: face, probe }) => document.fonts.load(`16px '${face}'`, probe))
              : [document.fonts.load(`16px ${domFontFamily(family, uiOverride || undefined)}`)];
            return family === "ui"
              ? [
                  ...(uiOverride ? [document.fonts.load(`16px ${uiOverride}`, "←→gyp")] : []),
                  ...concrete,
                ]
              : concrete;
          }),
        );
        await document.fonts.ready;
      },
    },
  });
  const renderer = new DomWidgetRenderer(target, "broker", browser.services.preferences);
  return new UiEnvironment(
    browser.services,
    (root, environment, options) => root._mountAsRoot(renderer, target, environment, options),
    browser.dispose,
  );
}

/** Document selection belongs to the browser bootstrap, never toolkit imports. */
export function createDocumentUiEnvironment(): UiEnvironment {
  return createDomUiEnvironment(document.body);
}
