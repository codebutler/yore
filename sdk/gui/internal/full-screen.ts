// The films this program shows over a whole screen (a player's Full Screen).
// They are layers of its own, not windows, so nothing else hears of them.
import type { DesktopRect } from "../../platform/desktop-area.ts";
import { onScreensChange, primaryScreen, screenOf, screens } from "../../platform/screens.ts";
import { viewport } from "../../platform/viewport.ts";
import { signal, type ReadSignal } from "../../std/signal.ts";
import { widgetKernel } from "./widget-kernel-access.ts";
import type { Widget } from "./widgets/widget.ts";

const shown = signal<readonly DesktopRect[]>([]);
const films = new Set<{ screen: DesktopRect }>();

/** The screen each of them fills. */
export const fullScreens: ReadSignal<readonly DesktopRect[]> = shown;

function tell(): void {
  shown.set(Array.from(films, (film) => film.screen));
}

/** Puts `layer`, which would lie over the whole desktop, on the one screen that
 *  shows the most of `at`, and says so. It follows that screen until the answer
 *  is run. */
export function fillScreen(layer: Widget, at: () => DesktopRect): () => void {
  const film = { screen: screens().length > 1 ? at() : primaryScreen() };
  const place = () => {
    film.screen = screenOf(film.screen);
    const { left, top, width, height } = film.screen;
    const all = viewport();
    widgetKernel(layer).layout({
      inset:
        screens().length > 1
          ? {
              top,
              right: all.width - left - width,
              bottom: all.height - top - height,
              left,
            }
          : { top: 0, right: 0, bottom: 0, left: 0 },
    });
    tell();
  };
  films.add(film);
  place();
  const stop = onScreensChange(place);
  return () => {
    stop();
    if (films.delete(film)) tell();
  };
}
