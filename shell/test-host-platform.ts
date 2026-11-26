// A DesktopHostPlatform for tests: records the fault listeners the crash
// screen installs and the restarts it asks for, so a test can inject a fault.

import type { BrowserFault } from "../sdk/platform/lifecycle.ts";
import { yoreFilePanelHost } from "../sdk/system/dialog/internal/file-picker.ts";
import { PLAIN_DESKTOP_PRESENTATION, type DesktopHostPlatform } from "./desktop-runtime.ts";

export function testHostPlatform(options: { isApple?: boolean; launchLink?: string } = {}) {
  const faults = new Set<(fault: BrowserFault) => void>();
  const unhandled = new Set<(error: Error) => void>();
  let restarts = 0;
  const platform: DesktopHostPlatform = {
    isApple: options.isApple ?? false,
    portableLinkBase: "https://desktop.test/",
    filePanels: yoreFilePanelHost,
    faults: {
      onFault(fn) {
        faults.add(fn);
        return () => faults.delete(fn);
      },
      onUnhandled(fn) {
        unhandled.add(fn);
        return () => unhandled.delete(fn);
      },
      restart() {
        restarts++;
      },
    },
    launchLink: () => options.launchLink ?? null,
    desktop: PLAIN_DESKTOP_PRESENTATION,
  };
  return {
    platform,
    fault(fault: BrowserFault) {
      for (const fn of faults) fn(fault);
    },
    reject(error: Error) {
      for (const fn of unhandled) fn(error);
    },
    get listeners() {
      return faults.size + unhandled.size;
    },
    get restarts() {
      return restarts;
    },
  };
}
