// device-activity.ts — VirtualBox-style status-bar LED pulses for a running
// VM. Backends call `pulse(kind, id?)` from hot paths (net frames, disk IO,
// audio PCM, …); the host (index.ts) subscribes once via `onActivity` and the
// view flashes the matching glyph. Throttled per activity key so a firehose
// (audio DMA, NIC floods, sector storms) doesn't strobe — same 100ms cadence
// as the network tray modem flash (sdk/system/yorenet.ts `noteActivity`).
// DOM-free / bun-testable.
//
// When `id` is omitted, the throttle key is just `kind` (single-disk backends).
// When two devices share a kind (root vs yorevfs), pass distinct ids so they
// throttle and flash independently.

import type { DeviceActivityKey, MachineDeviceKind } from "./backend-types.ts";

const DEFAULT_THROTTLE_MS = 100;

export function activityKey(kind: MachineDeviceKind, id?: string): string {
  return id ? `${kind}:${id}` : kind;
}

export interface DeviceActivityEmitter {
  /** Register the single host listener (the manager wires this once after boot). */
  onActivity(cb: (key: DeviceActivityKey) => void): undefined;
  /** Fire a pulse for `kind` (optional `id` when siblings share a kind).
   *  No-ops when no listener is set or within the per-key throttle window. */
  pulse(kind: MachineDeviceKind, id?: string): undefined;
}

export function createActivityEmitter(throttleMs = DEFAULT_THROTTLE_MS): DeviceActivityEmitter {
  let listener: ((key: DeviceActivityKey) => void) | null = null;
  const last: Record<string, number> = {};
  return {
    onActivity(cb) {
      listener = cb;
    },
    pulse(kind, id) {
      if (!listener) return;
      const key = activityKey(kind, id);
      const t = Date.now();
      if (t - (last[key] ?? 0) < throttleMs) return;
      last[key] = t;
      listener(id !== undefined ? { kind, id } : { kind });
    },
  };
}
