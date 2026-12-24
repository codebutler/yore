// What this program shows over a whole screen (a player's Full Screen, a slide
// show). They are layers of its own, not windows, so nothing else hears of them.
// Where a program's windows are apart from the desktop, the window one lies over
// takes the screen for it (native-window-host.ts).
import type { DesktopRect } from "../../platform/desktop-area.ts";
import { followScreen } from "../../platform/screens.ts";
import { signal, type ReadSignal } from "../../std/signal.ts";
import { widgetKernel } from "./widget-kernel-access.ts";
import type { WidgetNode } from "../widget-kernel.ts";

const shown = signal<readonly DesktopRect[]>([]);
const layers = new Map<WidgetNode, DesktopRect>();

/** The screen each of them fills. */
export const fullScreens: ReadSignal<readonly DesktopRect[]> = shown;

function tell(): void {
  shown.set(Array.from(layers.values()));
}

/** Whether a layer is to fill its screen. */
export const isFullScreen = (layer: WidgetNode): boolean => layers.has(layer);

/** Puts `layer`, which would lie over the whole desktop, on the one screen that
 *  shows the most of `at` (left out: the primary one), and says so. It follows
 *  that screen until the answer is run. */
export function fillScreen(layer: WidgetNode, at?: () => DesktopRect): () => void {
  const stop = followScreen((screen, inset) => {
    layers.set(layer, screen);
    widgetKernel(layer).layout({ inset });
    tell();
  }, at);
  return () => {
    stop();
    if (layers.delete(layer)) tell();
  };
}
