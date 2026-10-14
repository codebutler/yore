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
  const cleanups: Array<() => void | Promise<void>> = [];
  const release = (first: readonly unknown[] = []) =>
    runReleases(
      [...cleanups.splice(0).reverse(), ...BROWSER_HOST_RELEASES, () => host?.dispose()],
      "Browser desktop cleanup failed",
      first,
    );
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
    cleanups.push(owner.dispose);
    const router = new DesktopInputRouter(host.input.source, owner.windows, host.keyboard.ingress);
    cleanups.push(() => router.dispose());
    let active = true;
    cleanups.push(() => {
      active = false;
    });
    const admission = { current: () => active };
    const stopKeys = host.keyboard.routeDesktop((sample) => router.key(sample, admission));
    cleanups.push(stopKeys);
    const stopPointer = host.input.attach({
      pointer: (sample) => router.pointer(sample, admission),
      wheel: (sample) => router.wheel(sample, admission),
      blur: () => router.blur(),
    });
    cleanups.push(stopPointer);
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
