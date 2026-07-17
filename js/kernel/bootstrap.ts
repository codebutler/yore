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

import { registerService, notifyServicesChanged } from "../app-registry.js";
import { createKernel } from "./index.ts";
import { Stream } from "./stream.ts";
import { Process } from "./process.ts";

let kernel: {
  isActive: any;
  quit: any;
  spawn?: (spec: any) => Process;
  register?: (name: any, fn: any) => void;
  setWasiRunner?: (fn: any) => void;
  hasBuiltin?: (name: any) => boolean;
  get?: (pid: any) => any;
  wait?: (pid: any) => any;
  kill?: (pid: any, sig: any) => void;
  killpg?: (pgid: any, sig: any) => void;
  reap?: (pid: any) => boolean;
  list?: () => any[];
  pipe?: () => Stream;
  openDev?: (name: any) => {
    readonly closed: boolean;
    write: () => Promise<void>;
    end: () => void;
    read: () => Promise<any>;
    readAll: () => Promise<Uint8Array<ArrayBuffer>>;
    onData: () => () => void;
    onEnd: (cb: any) => () => void;
    [Symbol.asyncIterator](): { next: () => Promise<{ value: any; done: boolean }> };
  };
} | null = null;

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
