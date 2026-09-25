// Kernel bootstrap — the singleton kernel + its registry service (§8.3 of
// docs/terminal.md). This is the ONE kernel file that touches the DOM-coupled
// registry, so it stays out of `bun test`; the kernel core (index.js) is pure.
//
// The kernel is a long-lived, window-less background service (like net-fs's
// `sharing` / net-web's `web-server`): Internals surfaces it in the Processes
// tab with a Stop button that SIGKILLs every process. It is created lazily on
// first use — the terminal app calls getKernel() when it opens — so an idle
// desktop pays nothing and the service row appears once there's work.
//
// This is the sanctioned module-level singleton (a cross-app service that
// intentionally outlives any window), the documented exception to the
// no-module-state app rule.

import { registerService, notifyServicesChanged } from "../../sdk/system/apps.ts";
import { createKernel } from "./index.ts";

// The real shape createKernel() returns (spawn/register/pipe/openDev/…, all
// non-optional — createKernel always implements the full api). Deriving it
// here instead of hand-duplicating the interface keeps this in sync with
// index.ts by construction.
let kernel: ReturnType<typeof createKernel> | null = null;

export function getKernel() {
  if (kernel) return kernel;
  kernel = createKernel({ onChange: notifyServicesChanged });
  registerService("kernel", {
    label: "Kernel",
    isActive: () => kernel!.isActive(),
    quit: () => kernel!.quit(),
  });
  return kernel;
}
