// The Debian engine's flag-gated trace (spec 2026-12-01, "Instrumentation"):
// localStorage["yore.linux.unkernelDebug"]="1" turns on `[linux-unkernel-<area>]`
// console lines across the page and the engine worker. Areas: boot (image
// pieces, boot stages, ptys), vsock (connect/close per port), net (NIC attach,
// link changes), wayland (surface open/destroy/bind), sound (format, stop),
// sync (guest sync results), disk (changes-disk flushes), fs (every /mnt/yore
// request and answer). The worker cannot read localStorage, so the page reads
// the flag once and passes it in the boot request.
import { readLocalStorage } from "../../storage.ts";

export const UNKERNEL_DEBUG_KEY = "yore.linux.unkernelDebug";

export type UnkernelDebugArea =
  | "boot"
  | "vsock"
  | "net"
  | "wayland"
  | "sound"
  | "sync"
  | "disk"
  | "fs";

/** Whether the page has the trace on. Read it once per service, not per message. */
export function unkernelDebugEnabled(): boolean {
  return readLocalStorage(UNKERNEL_DEBUG_KEY) === "1";
}

export interface UnkernelLog {
  (...args: unknown[]): void;
  /** Whether lines are written: check before building an expensive one. */
  readonly enabled: boolean;
}
const quiet: UnkernelLog = Object.assign(() => {}, { enabled: false });

/** A logger for one area; a no-op when the trace is off. */
export function unkernelLog(
  area: UnkernelDebugArea,
  enabled: boolean = unkernelDebugEnabled(),
): UnkernelLog {
  if (!enabled) return quiet;
  const prefix = `[linux-unkernel-${area}]`;
  return Object.assign(
    (...args: unknown[]) => {
      console.debug(prefix, ...args);
    },
    { enabled: true },
  );
}
