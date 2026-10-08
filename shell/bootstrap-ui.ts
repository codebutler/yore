// Browser-owned realization. Application and window policy live in the common owner.
import { bootstrapDomUi } from "../sdk/platform/renderer/dom-bootstrap.ts";
import { installDomStyles } from "../sdk/platform/renderer/dom/dom-styles.ts";
import { desktopRoot } from "../sdk/platform/renderer/dom/window.ts";
import { browserWindowRoot } from "../sdk/system/windows/internal/browser-window-mounts.ts";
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
    const presentation = { desktopRoot, loadCanvasKit: host.loadCanvasKit };
    const owner = await createDesktopRuntime({
      environment: host.environment,
      vfs,
      onSuspend: onPageHide,
      platform: browserHostPlatform,
      scrollY: host.scrollY,
      root: browserWindowRoot(host.environment, presentation),
    });
    const ownedHost = host;
    let disposal: Promise<void> | null = null;
    return {
      ...owner,
      apps: owner.runtime,
      dispose(): Promise<void> {
        return (disposal ??= runReleases(
          [owner.dispose, ...BROWSER_HOST_RELEASES, () => ownedHost.dispose()],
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
