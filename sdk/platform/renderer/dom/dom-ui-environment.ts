import { UiEnvironment } from "../../ui-environment.ts";
import { keyContextFromPath } from "../../browser-key-input.ts";
import type { BrowserKeyboardComposition } from "../browser-keyboard-composition.ts";
import { createBrowserUiServices } from "./browser-ui-services.ts";
import { hostsEnabled } from "./compositor.ts";
import { DomWidgetRenderer } from "./dom-renderer.ts";
import { domFontFamily } from "./dom-fonts.ts";
import { CORE_FONT_ASSETS } from "../../font-assets.ts";
import { windowBudget } from "../../window-budget.ts";

const coreStacks: Readonly<Partial<Record<string, readonly { family: string; probe: string }[]>>> =
  CORE_FONT_ASSETS;

/** Explicit browser host. Importing this module never selects a renderer. */
export function createDomUiEnvironment(
  target: HTMLElement,
  keyboard: BrowserKeyboardComposition,
): UiEnvironment {
  const document = target.ownerDocument;
  const view = document.defaultView;
  if (!view) throw new Error("UI target has no browser window");
  const binding = keyboard.bindDesktop(keyContextFromPath);
  let browser: ReturnType<typeof createBrowserUiServices>;
  try {
    browser = createBrowserUiServices(target, {
      keyboard: binding,
      fonts: {
        ready: async (families) => {
          const uiOverride = view.getComputedStyle(target).getPropertyValue("--font-ui").trim();
          await Promise.all(
            [...new Set(families)].flatMap((family) => {
              const stack = coreStacks[family];
              const concrete = stack
                ? stack.map(({ family: face, probe }) =>
                    document.fonts.load(`16px '${face}'`, probe),
                  )
                : [
                    document.fonts.load(
                      `16px ${String(domFontFamily(family, uiOverride || undefined))}`,
                    ),
                  ];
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
  } catch (error) {
    try {
      binding.dispose();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "DOM UI environment construction failed");
    }
    throw error;
  }
  try {
    const renderer = new DomWidgetRenderer(target, "broker", browser.services.preferences);
    // The browser lays out and paints the DOM in one document-wide pass no
    // window owns, so a window's budget here is its dispatch and updates, and
    // its frames close on the display clock.
    const unbindBudgetFrames = windowBudget().bindFrameClock((close) => {
      view.requestAnimationFrame(() => {
        close();
      });
    });
    return new UiEnvironment(
      {
        ...browser.services,
        selfPacedCanvases: () => !hostsEnabled(),
        // CodeMirror leaves out what a long line has beyond the view.
        longLines: "in-part",
      },
      (root, environment, options) => root._mountAsRoot(renderer, target, environment, options),
      () => {
        unbindBudgetFrames();
        browser.dispose();
      },
    );
  } catch (error) {
    try {
      browser.dispose();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "DOM UI environment construction failed");
    }
    throw error;
  }
}

/** Document selection belongs to the browser bootstrap, never toolkit imports. */
export function createDocumentUiEnvironment(keyboard: BrowserKeyboardComposition): UiEnvironment {
  return createDomUiEnvironment(document.body, keyboard);
}
