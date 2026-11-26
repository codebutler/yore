import { composeDesktopHostServices } from "../../desktop-host-service-composition.ts";
import { PLAIN_DESKTOP_PRESENTATION } from "../yoreos.ts";
import { nativeExternalLinks } from "../../../scripts/native/external-links.ts";
import { nativeFaultHost } from "../../../scripts/native/faults.ts";
import type { AppPackage } from "../../../scripts/native/scriptc/standalone/package.ts";
import { startPackagedSession } from "./session.ts";
import { runStandaloneWindow } from "./window.ts";
import { createRealFileSystem } from "../../../sdk/system/files/internal/real-file-system.ts";
import { realFileOperations } from "../../../sdk/platform/real-files.ts";
import {
  createNativeFilePanelHost,
  type NativeFilePanels,
} from "../../../sdk/platform/native/macos/file-panels.ts";

export async function presentPackage(
  pkg: AppPackage,
  native: Parameters<typeof runStandaloneWindow>[0] & NativeFilePanels,
  layout: Parameters<typeof runStandaloneWindow>[1],
  readAsset: (path: string) => Promise<ArrayBuffer>,
  /** Where app data folders are (`~/Library/Application Support/Yore`). */
  appDataRoot: string,
) {
  // The Mac's own Open/Save panels. They open free-standing: a panel gets no
  // parent window until the app has native windows of its own.
  const filePanels = createNativeFilePanelHost(native);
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
        const files = createRealFileSystem({ ops: realFileOperations(), appDataRoot });
        const suspendListeners = new Set<() => void>();
        const owner = await startPackagedSession(pkg, files, readAsset, {
          environment,
          services: composeDesktopHostServices({
            engine: () => null,
            webContent: () => null,
          }),
          platform: {
            isApple: true,
            portableLinkBase: "https://yore.computer/",
            filePanels,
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
