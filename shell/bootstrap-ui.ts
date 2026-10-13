import { DesktopInputRouter } from "../sdk/system/windows/internal/desktop-input-router.ts";
// Browser-owned realization. Application and window policy live in the common owner.
import { bootstrapDomUi } from "../sdk/platform/renderer/dom-bootstrap.ts";
import { installDomStyles } from "../sdk/platform/renderer/dom/dom-styles.ts";
import { browserWindowComposition } from "../sdk/system/windows/internal/semantic-window.ts";
import { vfs } from "../sdk/system/files/internal/browser-files.ts";
import { onPageHide } from "../sdk/platform/lifecycle.ts";
import { desktopRendererChoice } from "../sdk/system/environment/internal/boot-flags.ts";
import { createDesktopRuntime } from "./desktop-runtime.ts";
import { browserHostPlatform } from "./browser-host-platform.ts";
import { BROWSER_HOST_RELEASES, runReleases } from "./browser-host-release.ts";

async function bootstrapBrowserUi() {
  let host: ReturnType<typeof bootstrapDomUi> | null = null;
  try {
    host = bootstrapDomUi();
    installDomStyles();
    const owner = await createDesktopRuntime({
      environment: host.environment,
      vfs,
      onSuspend: onPageHide,
      platform: { ...browserHostPlatform, desktop: host.desktop },
      scrollY: host.scrollY,
      root: host.windowRoot(browserWindowComposition),
    });
    const router = new DesktopInputRouter(host.input.source, owner.windows, host.keyboard.ingress);
    let active = true;
    const admission = { current: () => active };
    const stopKeys = host.keyboard.routeDesktop((sample) => router.key(sample, admission));
    const stopPointer = host.input.attach({
      pointer: (sample) => router.pointer(sample, admission),
      wheel: (sample) => router.wheel(sample, admission),
      blur: () => router.blur(),
    });
    const stopInput = () => {
      active = false;
      stopKeys();
      stopPointer();
      router.dispose();
    };
    const ownedHost = host;
    let disposal: Promise<void> | null = null;
    return {
      ...owner,
      apps: owner.runtime,
      revealWindows: ownedHost.revealWindows,
      dispose(): Promise<void> {
        return (disposal ??= runReleases(
          [stopInput, owner.dispose, ...BROWSER_HOST_RELEASES, () => ownedHost.dispose()],
          "Browser desktop cleanup failed",
        ));
      },
    };
  } catch (error) {
    const owned = host;
    await runReleases(
      [...BROWSER_HOST_RELEASES, () => owned?.dispose()],
      "Browser desktop acquisition and rollback failed",
      [error],
    );
    throw error;
  }
}

// `?renderer=skia` draws the same desktop into one CanvasKit canvas instead.
export const desktopUi =
  desktopRendererChoice() === "skia"
    ? await (await import("./bootstrap-canvas-ui.ts")).bootstrapCanvasUi()
    : await bootstrapBrowserUi();
