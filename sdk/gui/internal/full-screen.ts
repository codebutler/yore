// The films this program shows over a whole screen (a player's Full Screen).
// They are layers of its own, not windows, so nothing else hears of them.
import type { DesktopRect } from "../../platform/desktop-area.ts";
import { followScreen, primaryScreen } from "../../platform/screens.ts";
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
  const film = { screen: primaryScreen() };
  films.add(film);
  const stop = followScreen((screen, inset) => {
    film.screen = screen;
    widgetKernel(layer).layout({ inset });
    tell();
  }, at);
  return () => {
    stop();
    if (films.delete(film)) tell();
  };
}
