import { browserInputContext } from "./bootstrap-input.ts";
import { installFrameClockDebug } from "../sdk/platform/browser-frame-clock-debug.ts";
// Canvas mode (`?renderer=skia`): the browser desktop drawn by the Skia
// renderer into one CanvasKit canvas, composed like the native host
// (scripts/native/desktop.ts) — the Skia environment, the display reads
// over its retained trees, the retained boot curtain, the
// shared desktop runtime with no DOM window root, and the shared input
// router. Storage, identity and files are the browser's own bootstraps.
import { bootstrapCanvasDesktop } from "../sdk/platform/renderer/canvas-bootstrap.ts";
import {
  skiaControlBounds,
  skiaDesktopProbe,
  skiaKeyboardIngress,
} from "../sdk/platform/renderer/skia-desktop-queries.ts";
import { bindDisplayHost } from "../sdk/platform/display.ts";
import { admittedText, type TypedText } from "../sdk/platform/typed-text.ts";
import { bindBootPresentation } from "../sdk/platform/boot-presentation.ts";
import { onPageHide } from "../sdk/platform/lifecycle.ts";
import { DesktopInputRouter } from "../sdk/system/windows/internal/desktop-input-router.ts";
import { vfs } from "../sdk/system/files/internal/browser-files.ts";
import { createDesktopRuntime, PLAIN_DESKTOP_PRESENTATION } from "./desktop-runtime.ts";
import { browserHostPlatform } from "./browser-host-platform.ts";
import { createRetainedBootPresentation } from "./boot-curtain.ts";
import { BROWSER_HOST_RELEASES, runReleases } from "./browser-host-release.ts";
import { bindDesktopCapture } from "../sdk/platform/desktop-capture.ts";
import { bindDesktopProbe } from "../sdk/platform/desktop-probe.ts";
import { bindDesktopImageDecoder } from "../sdk/platform/desktop-image.ts";
import {
  bindDesktopRemoteInput,
  remoteDesktopPointerId,
} from "../sdk/platform/desktop-remote-input.ts";
import { revokeRemoteDesktopControl } from "../sdk/net/remote-desktop-host.ts";
import { initDesignNotes } from "./design-notes/index.ts";

export async function bootstrapCanvasUi() {
  installFrameClockDebug();
  const cleanups: Array<() => void | Promise<void>> = [];
  const release = (first: readonly unknown[] = []) =>
    runReleases(
      [...cleanups.splice(0).reverse(), ...BROWSER_HOST_RELEASES],
      "Canvas desktop cleanup failed",
      first,
    );
  try {
    const desktop = await bootstrapCanvasDesktop();
    cleanups.push(() => desktop.dispose());
    cleanups.push(bindDesktopCapture(desktop.capture));
    cleanups.push(bindDesktopImageDecoder(desktop.imageDecoder));
    const { host } = desktop;
    cleanups.push(bindDesktopProbe({ at: (x, y, skip) => skiaDesktopProbe(host, x, y, skip) }));
    browserInputContext.background = (x, y) => desktop.backgroundAt(x, y);
    browserInputContext.key = (sample) => ({
      ...sample,
      inText: host.renderer.editingTarget() !== null,
      inMultilineText: host.renderer.editingTarget()?.multiline ?? false,
    });
    cleanups.push(() => {
      delete browserInputContext.background;
      delete browserInputContext.key;
    });
    cleanups.push(
      bindDisplayHost({
        onWindowResize: (callback) => host.environment.services.geometry.subscribe(callback),
        controlBounds: (id) => skiaControlBounds(host, id),
      }),
    );
    const owner = await createDesktopRuntime({
      environment: host.environment,
      vfs,
      onSuspend: onPageHide,
      platform: { ...browserHostPlatform, desktop: PLAIN_DESKTOP_PRESENTATION },
    });
    cleanups.push(() => owner.dispose());
    const bootPresentation = createRetainedBootPresentation(host.environment);
    cleanups.push(() => {
      bootPresentation.dispose();
    });
    cleanups.push(bindBootPresentation(bootPresentation));
    // The page's own contextmenu event (a right click, a long press, the
    // Menu key) raises the desktop's menu (browser-input.ts), so the router
    // must not raise it again from the secondary press.
    const router = new DesktopInputRouter(
      host.inputRoots,
      owner.windows,
      skiaKeyboardIngress(host, desktop.keyboard, desktop.keyDelivery),
      { contextMenu: "host-event" },
    );
    cleanups.push(() => {
      router.dispose();
    });
    let active = true;
    cleanups.push(() => {
      active = false;
    });
    const admission = { current: () => active };
    /** A remote viewer's text, unless its key was taken here. */
    const typeText = (input: TypedText) => {
      const admitted = admittedText(
        input,
        router.admitsText("remote"),
        host.renderer.editingTarget()?.composing ?? false,
      );
      if (admitted) host.renderer.textInput(admitted);
    };
    const remotePointers = new Set<number>();
    cleanups.push(
      bindDesktopRemoteInput({
        pointer: (sample) => {
          const pointerId = remoteDesktopPointerId(sample.pointerId);
          remotePointers.add(pointerId);
          return router.pointer(
            {
              ...sample,
              pointerId,
              background: desktop.backgroundAt(sample.x, sample.y),
            },
            admission,
          );
        },
        wheel: (sample) => router.wheel(sample, admission),
        key: (sample) => {
          router.key(sample, admission, "remote");
        },
        text: (value) => {
          typeText({ type: "text", text: value, source: "paste" });
        },
        preedit: (value, start, length) => {
          typeText({ type: "preedit", text: value, start, length });
        },
        cancelComposition: () => {
          host.renderer.textInput({ type: "cancel-composition" });
        },
        cancel: () => {
          const failures: unknown[] = [];
          for (const id of remotePointers)
            try {
              router.cancelPointer(id);
            } catch (error) {
              failures.push(error);
            }
          remotePointers.clear();
          try {
            router.cancelRemoteKeys();
          } catch (error) {
            failures.push(error);
          }
          try {
            host.renderer.textInput({ type: "cancel-composition" });
          } catch (error) {
            failures.push(error);
          }
          if (failures.length)
            throw new AggregateError(failures, "Remote input cancellation failed");
        },
      }),
    );
    cleanups.push(
      desktop.attach({
        pointer: (sample) => {
          if (sample.type === "down") revokeRemoteDesktopControl();
          return router.pointer(
            { ...sample, background: desktop.backgroundAt(sample.x, sample.y) },
            admission,
          );
        },
        wheel: (sample) => {
          revokeRemoteDesktopControl();
          return router.wheel(sample, admission);
        },
        key: (sample) => {
          if (sample.kind === "down") revokeRemoteDesktopControl();
          return router.key(sample, admission);
        },
        admitsText: () => router.admitsText(),
        cancelPointer: (id) => {
          router.cancelPointer(id);
        },
        blur: () => {
          router.blur();
        },
        resize: (publish) => {
          router.recoverGeometry(publish);
        },
      }),
    );
    cleanups.push(initDesignNotes());
    let disposal: Promise<void> | null = null;
    return {
      ...owner,
      apps: owner.runtime,
      // Windows here wait for the fonts, not the page's font-ready batch.
      revealWindows: () => {},
      dispose(): Promise<void> {
        return (disposal ??= release());
      },
    };
  } catch (error) {
    await release([error]);
    throw error;
  }
}
