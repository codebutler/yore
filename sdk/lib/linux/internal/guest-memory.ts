// Guest RAM for the Debian engine, sized by device (spec 2026-12-01: 2 GiB on
// desktops, less on small devices). The guest has no swap, so a desktop gets
// the full 2 GiB; a device that reports little memory, or a phone, gets less
// so the engine's allocation does not fail or push the tab out of memory.

export interface GuestMemoryDevice {
  /** `navigator.deviceMemory` in GiB (Chromium only, capped at 8); null when unknown. */
  deviceMemoryGiB: number | null;
  /** A phone or tablet (`isTouch()`): Safari reports no deviceMemory there. */
  touch: boolean;
}

export interface GuestCpuDevice extends GuestMemoryDevice {
  /** `navigator.hardwareConcurrency`, or null when unknown. */
  hardwareConcurrency: number | null;
}

export function guestMemoryMiB({ deviceMemoryGiB, touch }: GuestMemoryDevice): number {
  if (deviceMemoryGiB !== null && deviceMemoryGiB <= 2) return 512;
  if (touch || (deviceMemoryGiB !== null && deviceMemoryGiB <= 4)) return 1024;
  return 2048;
}

/** Guest vCPU count for the Debian SMP kernel (capped at 4 on desktops, 2 on small/touch devices). */
export function guestCpuCount({
  hardwareConcurrency,
  deviceMemoryGiB,
  touch,
}: GuestCpuDevice): number {
  const cap = touch || (deviceMemoryGiB !== null && deviceMemoryGiB <= 2) ? 2 : 4;
  if (hardwareConcurrency === null || !Number.isFinite(hardwareConcurrency)) return cap;
  return Math.max(1, Math.min(cap, Math.floor(hardwareConcurrency)));
}
