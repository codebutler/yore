// device-activity.ts — VirtualBox-style status-bar LED pulses for a running
// VM. Backends call `pulse(kind)` from hot paths (net frames, audio PCM, …);
// the host (index.ts) subscribes once via `onActivity` and the view flashes
// the matching glyph. Throttled per kind so a firehose (audio DMA, NIC floods)
// doesn't strobe — same 100ms cadence as the network tray modem flash
// (js/network/index.ts `noteActivity`). DOM-free / bun-testable.

import type { MachineDeviceKind } from "./backend-types.ts";

const DEFAULT_THROTTLE_MS = 100;

export interface DeviceActivityEmitter {
  /** Register the single host listener (the manager wires this once after boot). */
  onActivity(cb: (kind: MachineDeviceKind) => void): void;
  /** Fire a pulse for `kind`. No-ops when no listener is set or within the
   *  per-kind throttle window. */
  pulse(kind: MachineDeviceKind): void;
}

export function createActivityEmitter(throttleMs = DEFAULT_THROTTLE_MS): DeviceActivityEmitter {
  let listener: ((kind: MachineDeviceKind) => void) | null = null;
  const last: Partial<Record<MachineDeviceKind, number>> = {};
  return {
    onActivity(cb) {
      listener = cb;
    },
    pulse(kind) {
      if (!listener) return;
      const t = Date.now();
      if (t - (last[kind] ?? 0) < throttleMs) return;
      last[kind] = t;
      listener(kind);
    },
  };
}
