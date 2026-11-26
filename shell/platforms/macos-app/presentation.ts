import { composeDesktopHostServices } from "../../desktop-host-service-composition.ts";
import { PLAIN_DESKTOP_PRESENTATION } from "../yoreos.ts";
import { createCatalogVfs } from "../../../sdk/system/apps/internal/catalog-vfs.ts";
import { nativeExternalLinks } from "../../../scripts/native/external-links.ts";
import { nativeFaultHost } from "../../../scripts/native/faults.ts";
import type { AppPackage } from "../../../scripts/native/scriptc/standalone/package.ts";
import { startPackagedSession } from "./session.ts";
import { runStandaloneWindow } from "./window.ts";
import type { UserFsBackend } from "../../../sdk/system/files/internal/user-fs-contract.ts";
import { mimeForName } from "../../../sdk/system/files/internal/mime.ts";
import { yoreFilePanelHost } from "../../../sdk/system/dialog/internal/file-picker.ts";

export async function presentPackage(
  pkg: AppPackage,
  native: Parameters<typeof runStandaloneWindow>[0],
  layout: Parameters<typeof runStandaloneWindow>[1],
  readAsset: (path: string) => Promise<ArrayBuffer>,
  openUserFs: () => UserFsBackend,
) {
  const links = nativeExternalLinks((error) => {
    console.error(error);
  });
  for (;;) {
    const restart = new AbortController();
    await runStandaloneWindow(native, layout, readAsset, {
      width: 640,
      height: 540,
      inset: 0,
      fitInitialWindow: true,
      openLink: (url) => {
        links.open(url);
      },
      async mount(environment) {
        const files = createCatalogVfs({
          userFs: openUserFs(),
          catalog: pkg.catalog,
          bundledWaps: pkg.bundledWaps,
          readBundledBody: async (path) => new TextDecoder().decode(await readAsset(path)),
          fileContent: {
            async readSiteFile(path) {
              return new Blob([await readAsset(path)], { type: mimeForName(path) });
            },
            createReadUrl(blob) {
              const url = URL.createObjectURL(blob);
              return {
                url,
                release: () => {
                  URL.revokeObjectURL(url);
                },
              };
            },
          },
        });
        const suspendListeners = new Set<() => void>();
        const owner = await startPackagedSession(pkg.initialApp, files, {
          environment,
          bundledWaps: pkg.bundledWaps,
          services: composeDesktopHostServices({
            engine: () => null,
            webContent: () => null,
          }),
          platform: {
            isApple: true,
            portableLinkBase: "https://yore.computer/",
            // The Yore picker until the app gets native panels.
            filePanels: yoreFilePanelHost,
            faults: nativeFaultHost(() => {
              restart.abort();
            }),
            launchLink: () => null,
            desktop: PLAIN_DESKTOP_PRESENTATION,
            openHttp(url) {
              links.open(url);
              return Promise.resolve({ disposition: "delegated", target: "external-os" });
            },
          },
          onSuspend: (callback) => {
            suspendListeners.add(callback);
            return () => {
              suspendListeners.delete(callback);
            };
          },
        });
        const windows = owner.windows;
        const front = () => windows.frontmost();
        return {
          get root() {
            return front();
          },
          closed: () => restart.signal.aborted || owner.signal.aborted,
          requestClose: () => owner.requestQuit(),
          activate(active) {
            const win = front();
            if (!active) windows.deactivateDesktop();
            else if (win) windows.bringToFront(win);
          },
          restoreInputLead() {
            const win = front();
            if (win) windows.bringToFront(win);
          },
          async dispose() {
            try {
              for (const listener of suspendListeners) listener();
            } finally {
              await owner.dispose();
            }
          },
        };
      },
    });
    if (!restart.signal.aborted) return;
  }
}
