import { DesktopInputRouter } from "../sdk/system/windows/internal/desktop-input-router.ts";
// Browser-owned realization. Application and window policy live in the common owner.
import { bootstrapDomUi } from "../sdk/platform/renderer/dom-bootstrap.ts";
import { browserWindowComposition } from "./browser-window-composition.ts";
import { vfs } from "../sdk/system/files/internal/browser-files.ts";
import { onPageHide } from "../sdk/platform/lifecycle.ts";
import { desktopRendererChoice } from "../sdk/system/environment/internal/boot-flags.ts";
import { createDesktopRuntime } from "./desktop-runtime.ts";
import { browserHostPlatform } from "./browser-host-platform.ts";
import { BROWSER_HOST_RELEASES, runReleases } from "./browser-host-release.ts";
import { bindDesktopCapture } from "../sdk/platform/desktop-capture.ts";
import { bindDesktopProbe } from "../sdk/platform/desktop-probe.ts";
import { bindDesktopImageDecoder } from "../sdk/platform/desktop-image.ts";
import { bindDesktopRemoteInput } from "../sdk/platform/desktop-remote-input.ts";
import { revokeRemoteDesktopControl } from "../sdk/net/remote-desktop-host.ts";
import { initDesignNotes } from "./design-notes/index.ts";

async function bootstrapBrowserUi() {
  let host: ReturnType<typeof bootstrapDomUi> | null = null;
  const cleanups: Array<() => void | Promise<void>> = [];
  const release = (first: readonly unknown[] = []) =>
    runReleases(
      [...cleanups.splice(0).reverse(), ...BROWSER_HOST_RELEASES, () => host?.dispose()],
      "Browser desktop cleanup failed",
      first,
    );
  try {
    host = bootstrapDomUi();
    cleanups.push(bindDesktopCapture(host.capture));
    cleanups.push(bindDesktopProbe(host.probe));
    cleanups.push(bindDesktopImageDecoder(host.imageDecoder));
    const owner = await createDesktopRuntime({
      environment: host.environment,
      vfs,
      onSuspend: onPageHide,
      platform: { ...browserHostPlatform, desktop: host.desktop },
      scrollY: host.scrollY,
      root: host.windowRoot(browserWindowComposition),
    });
    cleanups.push(owner.dispose);
    const router = new DesktopInputRouter(host.input.source, owner.windows, host.keyboard.ingress, {
      contextMenu: "host-event",
    });
    cleanups.push(() => {
      router.dispose();
    });
    let active = true;
    cleanups.push(() => {
      active = false;
    });
    const admission = { current: () => active };
    const remoteInput = host.input.remote;
    cleanups.push(
      bindDesktopRemoteInput({
        pointer: (sample) =>
          sample.type === "cancel"
            ? remoteInput.pointer(sample)
            : router.admitExternalTarget(
                remoteInput.target(sample.x, sample.y, sample.pointerId),
                sample.type === "down",
                admission,
                sample.pointerId,
              ) && remoteInput.pointer(sample),
        wheel: (sample) =>
          router.admitExternalTarget(
            remoteInput.target(sample.x, sample.y),
            false,
            admission,
            1,
            "wheel",
          ) && remoteInput.wheel(sample),
        key: (sample) => {
          router.key(sample, admission, "remote");
          remoteInput.key(sample);
        },
        text: (value) => {
          remoteInput.text(value);
        },
        preedit: (value, start, length) => {
          remoteInput.preedit(value, start, length);
        },
        cancelComposition: () => {
          remoteInput.cancelComposition();
        },
        cancel: () => {
          const failures: unknown[] = [];
          try {
            remoteInput.cancel();
          } catch (error) {
            failures.push(error);
          }
          try {
            router.cancelRemoteKeys();
          } catch (error) {
            failures.push(error);
          }
          if (failures.length)
            throw new AggregateError(failures, "Remote input cancellation failed");
        },
      }),
    );
    const stopKeys = host.keyboard.routeDesktop((sample) => {
      if (sample.kind === "down") revokeRemoteDesktopControl();
      return router.key(sample, admission);
    });
    cleanups.push(stopKeys);
    const stopPointer = host.input.attach({
      pointer: (sample) => {
        if (sample.type === "down") revokeRemoteDesktopControl();
        return router.pointer(sample, admission);
      },
      wheel: (sample) => {
        revokeRemoteDesktopControl();
        return router.wheel(sample, admission);
      },
      blur: () => {
        router.blur();
      },
    });
    cleanups.push(stopPointer);
    cleanups.push(initDesignNotes());
    const ownedHost = host;
    let disposal: Promise<void> | null = null;
    return {
      ...owner,
      apps: owner.runtime,
      revealWindows: ownedHost.revealWindows,
      dispose(): Promise<void> {
        return (disposal ??= release());
      },
    };
  } catch (error) {
    await release([error]);
    throw error;
  }
}

// `?renderer=skia` draws the same desktop into one CanvasKit canvas instead.
export const desktopUi =
  desktopRendererChoice() === "skia"
    ? await (await import("./bootstrap-canvas-ui.ts")).bootstrapCanvasUi()
    : await bootstrapBrowserUi();
