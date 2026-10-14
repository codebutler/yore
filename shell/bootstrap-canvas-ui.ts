import { browserInputContext } from "./bootstrap-input.ts";
// Canvas mode (`?renderer=skia`): the browser desktop drawn by the Skia
// renderer into one CanvasKit canvas, composed like the native host
// (scripts/native/desktop.ts) — the Skia environment, the display reads
// over its retained trees, the retained boot curtain, the
// shared desktop runtime with no DOM window root, and the shared input
// router. Storage, identity and files are the browser's own bootstraps.
import { bootstrapCanvasDesktop } from "../sdk/platform/renderer/canvas-bootstrap.ts";
import {
  skiaControlBounds,
  skiaKeyboardIngress,
} from "../sdk/platform/renderer/skia-desktop-queries.ts";
import { bindDisplayHost } from "../sdk/platform/display.ts";
import { bindBootPresentation } from "../sdk/platform/boot-presentation.ts";
import { onPageHide } from "../sdk/platform/lifecycle.ts";
import { DesktopInputRouter } from "../sdk/system/windows/internal/desktop-input-router.ts";
import { vfs } from "../sdk/system/files/internal/browser-files.ts";
import { createDesktopRuntime, PLAIN_DESKTOP_PRESENTATION } from "./desktop-runtime.ts";
import { browserHostPlatform } from "./browser-host-platform.ts";
import { createRetainedBootPresentation } from "./boot-curtain.ts";
import { BROWSER_HOST_RELEASES, runReleases } from "./browser-host-release.ts";

export async function bootstrapCanvasUi() {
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
    const { host } = desktop;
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
    cleanups.push(() => bootPresentation.dispose());
    cleanups.push(bindBootPresentation(bootPresentation));
    const router = new DesktopInputRouter(
      host.inputRoots,
      owner.windows,
      skiaKeyboardIngress(host, desktop.keyboard, desktop.keyDelivery),
    );
    cleanups.push(() => router.dispose());
    let active = true;
    cleanups.push(() => {
      active = false;
    });
    const admission = { current: () => active };
    cleanups.push(
      desktop.attach({
        pointer: (sample) =>
          router.pointer(
            { ...sample, background: desktop.backgroundAt(sample.x, sample.y) },
            admission,
          ),
        wheel: (sample) => router.wheel(sample, admission),
        key: (sample) => router.key(sample, admission),
        cancelPointer: (id) => router.cancelPointer(id),
        blur: () => router.blur(),
        resize: (publish) => router.recoverGeometry(publish),
      }),
    );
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
