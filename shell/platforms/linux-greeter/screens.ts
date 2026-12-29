// Where the login screen can stand. The desktop's runtime says how large it is
// and which monitors it covers; the login has no such runtime, and says it here.
// Unsaid, both are nothing, and the login's window would be nowhere to be seen.
import { installScreens } from "../../../sdk/platform/screens.ts";
import type { LinuxDisplay } from "../../../sdk/platform/native/linux/display.ts";
import type { UiEnvironmentServices } from "../../../sdk/platform/ui-environment.ts";
import { shellViewport } from "../../../sdk/platform/viewport.ts";

/** Says it until the returned function is called. `display` is null in a
 *  window of another session: that window is the one screen. */
export function installLoginScreens(
  geometry: UiEnvironmentServices["geometry"],
  display: Pick<LinuxDisplay, "screens"> | null,
): () => void {
  const subscribe = (listener: () => void) => geometry.subscribe(listener);
  const releaseViewport = shellViewport.install({
    read: () => geometry.read(),
    subscribe,
    scrollY: () => 0,
  });
  const releaseScreens =
    display &&
    installScreens({
      read: () =>
        display
          .screens()
          .filter((screen) => screen.enabled)
          .map(({ x, y, width, height }) => ({ left: x, top: y, width, height })),
      subscribe,
    });
  return () => {
    releaseScreens?.();
    releaseViewport();
  };
}
