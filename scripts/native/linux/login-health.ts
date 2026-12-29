// Whether somebody could log in at the login screen now: that JavaScript runs
// does not say that a picture reaches the screens, or a key this program.
import type { LinuxDisplay } from "../../../sdk/platform/native/linux/display.ts";
import type { LinuxSurfaceHost } from "../../../shell/platforms/linux-desktop/surface.ts";

export type HealthSurface = Pick<LinuxSurfaceHost, "isLit" | "drawFrame" | "shown"> & {
  readonly peer: { poll(): { readonly presentedFrame: number } };
};

/** Asks for a frame and waits for it to be shown. With the screens another
 *  session's, or no monitor on, nobody waits for one: that is no trouble. */
export async function isLoginWell(
  surface: HealthSurface,
  /** Null in a window of another session. */
  display: Pick<LinuxDisplay, "screens" | "hears"> | null,
): Promise<boolean> {
  if (display && !display.hears()) return false;
  if (!surface.isLit()) {
    // Those that are connected could not be lit.
    const screens = display?.screens() ?? [];
    return !screens.length || screens.some((each) => each.enabled);
  }
  const before = surface.peer.poll().presentedFrame;
  surface.drawFrame();
  await surface.shown();
  return surface.peer.poll().presentedFrame > before || !surface.isLit();
}
