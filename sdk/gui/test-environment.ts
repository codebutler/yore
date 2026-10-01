import { RecordingRenderer } from "./widget-kernel.ts";
import { UiEnvironment } from "../platform/ui-environment.ts";
import { ManualUiScheduler } from "../platform/ui-scheduler.ts";
import { UiKeyboard } from "../platform/ui-keyboard.ts";
import { themePalette } from "../platform/theme-palette.ts";
import { widgetKernel } from "./internal/widget-kernel-access.ts";

/** Deterministic recording host for behavioral tests; never a runtime fallback. */
export function recordingEnvironment(width = 320, reducedMotion = true) {
  const renderer = new RecordingRenderer();
  const scheduler = new ManualUiScheduler();
  const keyboard = new UiKeyboard();
  /** Every href a widget opened through the environment, in order. */
  const links: string[] = [];
  const environment = new UiEnvironment(
    {
      geometry: { read: () => ({ width, height: 240, scale: 1 }), subscribe: () => () => {} },
      preferences: {
        read: () => ({ palette: themePalette("light"), colorScheme: "light", reducedMotion }),
        subscribe: () => () => {},
      },
      scheduler,
      keyboard,
      assets: {
        read: async () => {
          throw new Error("No recording host assets");
        },
      },
      fonts: { ready: async () => {} },
      links: { open: (href) => links.push(href) },
    },
    (root, owner, options) => widgetKernel(root).mount(renderer, "recording", owner, options),
    () => {
      scheduler.dispose();
      keyboard.dispose();
    },
  );
  return { environment, renderer, scheduler, keyboard, links };
}
