// The macOS app root's own bindings: its storage and identity, and every seam the
// registry (../seams.ts) marks `unavailable` for it and does not leave
// unbound, bound to `unavailable()` so reaching one names the feature
// instead of failing as "not bound". The app's runtime (runtime.ts, or the
// YoreOS root for a Wrench package) binds the shared seams and the app's
// files, which are built over the real file operations bound here.

import { bindSeam, SEAMS, type SeamName } from "../seams.ts";
import { unavailable, type StandalonePlatform } from "../unavailable.ts";
import { bindBootPresentation } from "../../../sdk/platform/boot-presentation.ts";
import { bindImageScalingHost } from "../../../sdk/platform/blob.ts";
import { bindDisplayHost } from "../../../sdk/platform/display.ts";
import { createWorkContext } from "../../../sdk/platform/native/work-context.ts";
import { bindFrameProfileSwitch } from "../../../sdk/platform/native/window-host/frame-profile.ts";
import { bindMidiSynthFactory } from "../../../sdk/platform/midi-synth.ts";
import { bindNetworkHost } from "../../../sdk/platform/network-host.ts";
import { bindPixelEncodingHost } from "../../../sdk/platform/pixel-encoding.ts";
import { bindFlushDebugSwitch } from "../../../sdk/platform/renderer/skia-flush-debug.ts";
import { bindLayoutVerifySwitch } from "../../../sdk/platform/renderer/skia-layout-verify.ts";
import {
  bindOpaqueRegionsSwitch,
  bindOutputDamageSwitch,
} from "../../../sdk/platform/renderer/output-damage-debug.ts";
import {
  bindRealFileOperations,
  type RealFileOperations,
} from "../../../sdk/platform/real-files.ts";
import { bindServiceStorageHost } from "../../../sdk/platform/service-storage-host.ts";
import { bindStorageHost, type StorageHost } from "../../../sdk/platform/storage-host.ts";
import { bindWebDocumentHost } from "../../../sdk/platform/web-document-host.ts";
import { bindAlertAnnouncer } from "../../../sdk/system/dialog/internal/alert-announcer.ts";
import {
  bindIdentityPersistence,
  type IdentityPersistence,
} from "../../../sdk/system/identity/internal/identity-persistence.ts";
import { bindCallingContext } from "../../../sdk/system/program/internal/calling.ts";
import { bindStoragePersistence, nativeStoragePersistence } from "../../../sdk/system/storage.ts";

/** Binds the macOS app's seams; the returned function releases them. */
export function bindMacosAppPlatform(
  storage: StorageHost,
  realFiles: RealFileOperations,
  /** The identity every standalone app shares (./shared-store.ts). */
  identity: IdentityPersistence,
): () => void {
  return bindStandaloneAppPlatform("macos-app", storage, realFiles, identity);
}

/** Binds a packaged app's seams, the macOS app's and the iOS app's alike
 *  (the iOS root adds its own after them); an unavailable seam names
 *  `platform`. The returned function releases them. */
export function bindStandaloneAppPlatform(
  platform: StandalonePlatform,
  storage: StorageHost,
  realFiles: RealFileOperations,
  identity: IdentityPersistence,
): () => void {
  const missing = (feature: string): never => unavailable(feature, platform);
  /** The same, as the rejection of an answer a caller awaits. */
  const missingLater = (feature: string) =>
    new Promise<never>(() => {
      missing(feature);
    });
  const releases: Array<() => void> = [];
  /** Whether `platform` provides the seam itself: its own root then binds it. */
  const provides = (seam: SeamName) =>
    SEAMS.find((entry) => entry.seam === seam)?.owner[platform] === "platform";
  try {
    releases.push(bindSeam("bindStorageHost", () => bindStorageHost(storage)));
    releases.push(
      bindSeam("bindStoragePersistence", () => bindStoragePersistence(nativeStoragePersistence)),
    );
    releases.push(bindSeam("bindIdentityPersistence", () => bindIdentityPersistence(identity)));
    releases.push(bindSeam("bindRealFileOperations", () => bindRealFileOperations(realFiles)));
    releases.push(bindSeam("bindCallingContext", () => bindCallingContext(createWorkContext())));
    // The output-damage kill switches, read per frame from the environment
    // as the full-screen Bun desktop reads them (scripts/native/desktop.ts):
    // YORE_SKIA_OUTPUT_DAMAGE=0 draws every frame in full, and
    // YORE_SKIA_OPAQUE_REGIONS=0 composes roots under opaque windows too.
    releases.push(
      bindSeam("bindOutputDamageSwitch", () =>
        bindOutputDamageSwitch(() => process.env["YORE_SKIA_OUTPUT_DAMAGE"] === "0"),
      ),
    );
    releases.push(
      bindSeam("bindOpaqueRegionsSwitch", () =>
        bindOpaqueRegionsSwitch(() => process.env["YORE_SKIA_OPAQUE_REGIONS"] === "0"),
      ),
    );
    // The layout-flush watch (skia-flush-debug.ts): YORE_SKIA_FLUSH_DEBUG=1.
    releases.push(
      bindSeam("bindFlushDebugSwitch", () =>
        bindFlushDebugSwitch(() => process.env["YORE_SKIA_FLUSH_DEBUG"] === "1"),
      ),
    );
    // The layout oracle (skia-layout-verify.ts): YORE_SKIA_LAYOUT_VERIFY=1.
    releases.push(
      bindSeam("bindLayoutVerifySwitch", () =>
        bindLayoutVerifySwitch(() => process.env["YORE_SKIA_LAYOUT_VERIFY"] === "1"),
      ),
    );
    // The native frame profile (frame-profile.ts): YORE_NATIVE_FRAME_PROFILE=1.
    releases.push(
      bindSeam("bindFrameProfileSwitch", () =>
        bindFrameProfileSwitch(() => process.env["YORE_NATIVE_FRAME_PROFILE"] === "1"),
      ),
    );
    releases.push(
      bindSeam("bindBootPresentation", () =>
        bindBootPresentation({
          mountBootCurtain: () => missing("The boot curtain"),
          mountEnteringBootCurtain: () => missing("The boot curtain"),
          dismissBootCurtain: () => missing("The boot curtain"),
          setBootCurtainReadout: () => missing("The boot curtain"),
        }),
      ),
    );
    releases.push(
      bindSeam("bindDisplayHost", () =>
        bindDisplayHost({
          onWindowResize: () => missing("Display observation"),
          controlBounds: () => missing("Display observation"),
        }),
      ),
    );
    releases.push(
      bindSeam("bindImageScalingHost", () =>
        bindImageScalingHost({
          scaleImage: () => missingLater("Image scaling"),
          sampleImage: () => missingLater("Image sampling"),
        }),
      ),
    );
    releases.push(
      bindSeam("bindMidiSynthFactory", () =>
        bindMidiSynthFactory(() => missing("The MIDI synthesizer")),
      ),
    );
    if (!provides("bindNetworkHost"))
      releases.push(
        bindSeam("bindNetworkHost", () =>
          bindNetworkHost({
            read: () => missing("Network status"),
            subscribe: () => missing("Network status"),
            probe: () => missingLater("Network status"),
          }),
        ),
      );
    releases.push(
      bindSeam("bindPixelEncodingHost", () =>
        bindPixelEncodingHost({ encodePixels: () => missingLater("Image encoding") }),
      ),
    );
    if (!provides("bindServiceStorageHost"))
      releases.push(
        bindSeam("bindServiceStorageHost", () =>
          bindServiceStorageHost({ transaction: () => missingLater("Service storage") }),
        ),
      );
    // An alert with Talking Alerts on says why it is silent; with them off
    // the announcer is never asked.
    releases.push(
      bindSeam("bindAlertAnnouncer", () => bindAlertAnnouncer(() => missing("Talking Alerts"))),
    );
    releases.push(
      bindSeam("bindWebDocumentHost", () =>
        bindWebDocumentHost({
          prepare: () => missing("Web serving"),
          rewriteLinks: () => missing("Web serving"),
          serveAsset: () => missingLater("Web serving"),
        }),
      ),
    );
  } catch (error) {
    for (const release of releases.reverse()) release();
    throw error;
  }
  return () => {
    for (const release of releases.splice(0).reverse()) release();
  };
}
