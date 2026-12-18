// The iOS app root's own bindings: the packaged app's (the macOS app's
// bindings, every unavailable seam naming the iOS app), and the touch screen
// as the mobile host. A phone (short edge up to 600 points) gets the phone
// layout: its window fills the screen with no frame. An iPad keeps the
// desktop's, its window a window on the full-screen desktop.

import { bindSeam } from "../seams.ts";
import { bindStandaloneAppPlatform } from "../macos-app/bindings.ts";
import { bindMobileHost, isPhoneClass } from "../../../sdk/platform/mobile.ts";
import type { RealFileOperations } from "../../../sdk/platform/real-files.ts";
import type { StorageHost } from "../../../sdk/platform/storage-host.ts";
import type { IdentityPersistence } from "../../../sdk/system/identity/internal/identity-persistence.ts";

/** The screen, in points, once the app's window has read it (null before). */
export type IosScreen = () => { readonly width: number; readonly height: number } | null;

/** Binds the iOS app's seams; the returned function releases them. */
export function bindIosAppPlatform(
  storage: StorageHost,
  realFiles: RealFileOperations,
  identity: IdentityPersistence,
  screen: IosScreen,
): () => void {
  const release = bindStandaloneAppPlatform("ios-app", storage, realFiles, identity);
  try {
    // Decided once, by the first window that asks (the screen is read by
    // then); a rotation keeps the layout, as the browser's phone shell does.
    let phone: boolean | null = null;
    const unbind = bindSeam("bindMobileHost", () =>
      bindMobileHost({
        coarsePointer: () => true,
        initializeShell() {
          if (phone !== null) return phone;
          const size = screen();
          if (!size) throw new Error("The iOS app asked for its layout before its screen was read");
          phone = isPhoneClass(true, Math.min(size.width, size.height));
          return phone;
        },
      }),
    );
    return () => {
      try {
        unbind();
      } finally {
        release();
      }
    };
  } catch (error) {
    release();
    throw error;
  }
}
