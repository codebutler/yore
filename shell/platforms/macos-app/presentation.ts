import { composeDesktopHostServices } from "../../desktop-host-service-composition.ts";
import { PLAIN_DESKTOP_PRESENTATION } from "../yoreos.ts";
import { nativeExternalLinks } from "../../../scripts/native/external-links.ts";
import { nativeFaultHost } from "../../../scripts/native/faults.ts";
import type { AppPackage } from "../../../scripts/native/scriptc/standalone/package.ts";
import { startPackagedSession } from "./session.ts";
import { runStandaloneApp, type StandaloneAppSpec } from "./window.ts";
import { createRealFileSystem } from "../../../sdk/system/files/internal/real-file-system.ts";
import { realFileOperations } from "../../../sdk/platform/real-files.ts";
import {
  createNativeFilePanelHost,
  type NativeFilePanels,
} from "../../../sdk/platform/native/macos/file-panels.ts";
import {
  desktopNativeWindowPolicy,
  type NativeWindowHost,
} from "../../../sdk/system/windows/internal/native-window-host.ts";
import type { DesktopWindowSystem } from "../../../sdk/system/windows/internal/desktop-window-system.ts";
import { storageHost } from "../../../sdk/platform/storage-host.ts";

export async function presentPackage(
  pkg: AppPackage,
  native: Parameters<typeof runStandaloneApp>[0] & NativeFilePanels,
  layout: Parameters<typeof runStandaloneApp>[1],
  readAsset: (path: string) => Promise<ArrayBuffer>,
  /** Where app data folders are (`~/Library/Application Support/Yore`). */
  appDataRoot: string,
  /** Hears each run's window host and renderer (a probe's screenshots). */
  observe?: StandaloneAppSpec["observe"],
) {
  // The windows of the run in progress: each a borderless macOS window of
  // its own (NativeWindowHost), so the Mac's own Open/Save panels open as a
  // sheet on the window that asked.
  let host: NativeWindowHost | null = null;
  let windows: DesktopWindowSystem | null = null;
  const filePanels = createNativeFilePanelHost(native, {
    parentHandle: (win) => {
      const os = host?.nativeWindow(win);
      return os ? native.windowHandle(os) : null;
    },
  });
  const links = nativeExternalLinks((error) => {
    console.error(error);
  });
  // The app's quit (⌘Q, the Dock's Quit) is the runtime's: its documents'
  // close prompts run, and may cancel it. One at a time.
  let requestQuit: (() => Promise<boolean>) | null = null;
  let quitting = false;
  const policy = desktopNativeWindowPolicy(
    () => {
      if (!windows) throw new Error("The app's window system is not running");
      return windows;
    },
    () => {
      if (quitting || !requestQuit) return;
      quitting = true;
      requestQuit()
        .catch((error: unknown) => {
          console.error("[macos-app] quit failed", error);
        })
        .finally(() => {
          quitting = false;
        });
    },
  );
  for (;;) {
    const restart = new AbortController();
    await runStandaloneApp(native, layout, readAsset, {
      policy,
      storage: storageHost(),
      ...(observe ? { observe } : {}),
      openLink: (url) => {
        links.open(url);
      },
      async mount(environment, root) {
        host = root;
        const files = createRealFileSystem({ ops: realFileOperations(), appDataRoot });
        const suspendListeners = new Set<() => void>();
        const owner = await startPackagedSession(pkg, files, readAsset, {
          environment,
          root,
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
        windows = owner.windows;
        requestQuit = () => owner.requestQuit();
        return {
          closed: () => restart.signal.aborted || owner.signal.aborted,
          async dispose() {
            try {
              for (const listener of suspendListeners) listener();
            } finally {
              windows = null;
              host = null;
              requestQuit = null;
              await owner.dispose();
            }
          },
        };
      },
    });
    if (!restart.signal.aborted) return;
  }
}
