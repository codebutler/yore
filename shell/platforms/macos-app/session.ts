// The package chooses the initial app, and the files are the Mac's own. A
// package boots only its own composition (./runtime.ts): the window system,
// its one app and the bindings it needs, whether the app is native or a
// Wrench `.wap` (whose package binds its reduced Wren bindings and worker
// before the session starts). Its optional bindings (the clipboard, the
// link opener, …) are the build's choice from its import graph, handed in
// by the emitted main.ts (scripts/native/scriptc/standalone/service-bindings.ts).
import type { DesktopHostPlatform } from "../yoreos.ts";
import { bindSeam } from "../seams.ts";
import { appWindows, getProc } from "../../../sdk/system/apps.ts";
import type { FileSystemHost } from "../../../sdk/system/files/internal/files-binding.ts";
import type { AppPackage } from "../../../scripts/native/scriptc/standalone/package.ts";
import { bindFontsReady } from "../../../sdk/platform/fonts.ts";
import { bindLifecycleHost } from "../../../sdk/platform/lifecycle.ts";
import { bindInputObservers, type RawInputSample } from "../../../sdk/platform/input.ts";
import { bindPortableLinkBase } from "../../../sdk/platform/portable-link-base.ts";
import type { UiEnvironment } from "../../../sdk/platform/ui-environment.ts";
import type { NativeAudioOutput } from "../../../sdk/platform/native/audio/output.ts";
import type { ClipboardHost } from "../../../sdk/platform/clipboard.ts";
import { bindPreferences, type AppearancePreferences } from "../../../sdk/platform/preferences.ts";
import {
  environmentRootHost,
  type DesktopRootHost,
} from "../../../sdk/system/windows/internal/semantic-window-mounts.ts";
import { bindImageScalingHost } from "../../../sdk/platform/blob.ts";
import { bindCanvasImageHost } from "../../../sdk/platform/canvas.ts";
import { bindPixelEncodingHost } from "../../../sdk/platform/pixel-encoding.ts";
import { createNativeCanvasImageHost } from "../../../sdk/platform/native/canvas-image-host.ts";
import { createNativeImageScaling } from "../../../sdk/platform/native/image-scaling.ts";
import { createNativePixelEncoding } from "../../../sdk/platform/native/pixel-encoding.ts";
import type { SkiaApi } from "../../../sdk/platform/renderer/skia-api.ts";
import type { SkiaText } from "../../../sdk/platform/renderer/skia-text.ts";
import { unavailable, type StandalonePlatform } from "../unavailable.ts";
import { createSingleAppRuntime, type SingleAppBinding } from "./runtime.ts";

export interface PackagedSessionOptions {
  readonly environment: UiEnvironment;
  /** What draws the app's windows, which decodes and encodes its pictures. */
  readonly kit: SkiaApi;
  /** The text its windows draw, for an app that exports PDFs (absent: a
   *  check that draws none). */
  readonly text?: SkiaText;
  /** Where windows are realized; the environment itself when absent. */
  readonly root?: DesktopRootHost;
  readonly platform: DesktopHostPlatform;
  /** Hears the app leaving (a quit, a restart). */
  readonly onSuspend: (callback: () => void) => () => void;
  /** The optional seams the app's code reaches (the build's choice). */
  readonly bindings: readonly SingleAppBinding[];
  /** The OS clipboard, for the clipboard binding (absent: none). */
  readonly clipboard?: ClipboardHost | null;
  /** The sound output, for the sound binding (absent: none). */
  readonly audio?: (() => NativeAudioOutput) | null;
  /** The appearance the app's windows paint with (the shared settings'
   *  accent and Light/Dark over macOS's), for code that reads it directly. */
  readonly preferences: AppearancePreferences;
  /** The root presenting the app ("macos-app" when absent). */
  readonly platformName?: StandalonePlatform;
  /** Whether the app's window is hidden (an iOS app in the background), and
   *  each change; absent where the host does not report it, which reaching
   *  the visibility then says. */
  readonly visibility?: {
    hidden(): boolean;
    onChange(callback: (hidden: boolean) => void): () => void;
  };
  /** Hears the window's every touch, pointer, wheel and key, for the input
   *  observers (the iOS app's); absent where the host does not report it,
   *  which leaves the observers unbound. */
  readonly input?: (callback: (sample: RawInputSample) => void) => () => void;
}

/** The seams every packaged native app is given: Copy Link's web address, and
 *  its pictures' sizes, scaling and encoding. */
function packagedBindings(platform: DesktopHostPlatform, kit: SkiaApi): SingleAppBinding[] {
  return [
    () => bindSeam("bindPortableLinkBase", () => bindPortableLinkBase(platform.portableLinkBase)),
    () =>
      bindSeam("bindCanvasImageHost", () => bindCanvasImageHost(createNativeCanvasImageHost(kit))),
    () =>
      bindSeam("bindImageScalingHost", () => bindImageScalingHost(createNativeImageScaling(kit))),
    () =>
      bindSeam("bindPixelEncodingHost", () =>
        bindPixelEncodingHost(createNativePixelEncoding(kit)),
      ),
  ];
}

export async function startPackagedSession(
  pkg: AppPackage,
  files: FileSystemHost,
  options: PackagedSessionOptions,
) {
  const cleanup: Array<() => Promise<void> | void> = [];
  let stopping: Promise<void> | undefined;
  function dispose() {
    return (stopping ??= (async () => {
      const errors: unknown[] = [];
      for (const release of cleanup.splice(0).reverse()) {
        try {
          await release();
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length) throw new AggregateError(errors, "Packaged session cleanup failed");
    })());
  }
  try {
    // The app's lifecycle: leaving (quit, a restart) is the window host's
    // suspend; the window's visibility is the host's where it reports it.
    const platformName = options.platformName ?? "macos-app";
    const visibility = options.visibility;
    cleanup.push(
      bindSeam("bindLifecycleHost", () =>
        bindLifecycleHost({
          onUnhandledRejection(callback) {
            process.on("unhandledRejection", callback);
            return () => {
              process.off("unhandledRejection", callback);
            };
          },
          onPageHide: options.onSuspend,
          isPageHidden: () =>
            visibility ? visibility.hidden() : unavailable("Window visibility", platformName),
          onVisibilityChange: (callback) =>
            visibility
              ? visibility.onChange(callback)
              : unavailable("Window visibility", platformName),
        }),
      ),
    );
    const input = options.input;
    if (input)
      cleanup.push(
        bindSeam("bindInputObservers", () =>
          bindInputObservers({
            onInput: input,
            // No app surface takes the input for itself on this host yet.
            isAppInputCaptured: () => false,
          }),
        ),
      );
    cleanup.push(bindSeam("bindPreferences", () => bindPreferences(options.preferences)));
    // "The fonts are ready" is the window environment's answer: the native
    // host loaded its faces before the first window, so it resolves at once,
    // and rejects by name for a role the host did not load. The roles are
    // the ones a window waits for before it is revealed (macos-app/window.ts).
    cleanup.push(
      bindSeam("bindFontsReady", () =>
        bindFontsReady(() => options.environment.services.fonts.ready(["ui", "mono", "display"])),
      ),
    );
    const manifest = pkg.catalog[pkg.initialApp];
    if (!manifest) throw new Error(`The package has no app “${pkg.initialApp}”`);
    const { [pkg.initialApp]: _initial, ...companions } = pkg.catalog;
    const runtime = await createSingleAppRuntime({
      app: { id: pkg.initialApp, manifest },
      companions,
      environment: options.environment,
      root: options.root ?? environmentRootHost(options.environment),
      files,
      platform: options.platform,
      clipboard: options.clipboard ?? null,
      audio: options.audio ?? null,
      drawing: options.text ? { kit: options.kit, text: options.text } : null,
      bindings: [...packagedBindings(options.platform, options.kit), ...options.bindings],
      platformName,
    });
    cleanup.push(() => runtime.dispose());
    return {
      windows: runtime.windows,
      signal: runtime.signal,
      /** Opens the initial app as it opens by itself (a document app's
       *  Draft): what a launch with nothing to open shows. */
      openApp: () => runtime.open(),
      /** Whether the initial app has a window. */
      hasWindow: () => appWindows(pkg.initialApp).length > 0,
      /** Whether it does something that needs no window. */
      isKept: () => getProc(pkg.initialApp).isKept(),
      /** While it quits or a window of it is closing, the end of that. */
      ending: () => getProc(pkg.initialApp).ending(),
      requestQuit: () => runtime.requestQuit(),
      dispose,
    };
  } catch (error) {
    try {
      await dispose();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Packaged session startup failed");
    }
    throw error;
  }
}
