// Cyber FX boot readout policy (pure): the phase table startSession reports
// against, and the legibility floor that holds the curtain up long enough to
// read. Listed in the order shell/main.ts's startSession actually runs them, so
// the bar only ever moves forward.

export const BOOT_PHASES = [
  ["vfs", "MOUNTING YOREFS"],
  ["defaults", "SEEDING SYSTEM DEFAULTS"],
  ["taskbar", "STARTING TASKBAR"],
  ["hosts", "COMPOSITOR ONLINE"],
  ["network", "NETWORK SERVICE"],
  ["startup", "STARTUP ITEMS"],
  ["desktop", "DESKTOP"],
] as const;

export type BootPhaseId = (typeof BOOT_PHASES)[number][0];

export function phaseIndex(id: BootPhaseId): number {
  return BOOT_PHASES.findIndex(([p]) => p === id);
}

/** Bar position for a phase: 0 at the first, 1 at the last. */
export function phaseFraction(id: BootPhaseId): number {
  return phaseIndex(id) / (BOOT_PHASES.length - 1);
}

export function phaseLabel(id: BootPhaseId): string {
  return BOOT_PHASES[phaseIndex(id)]![1];
}

/** Ms still to wait so the readout is legible; 0 when skipped or elapsed. */
export function bootFloorRemaining(
  shownAt: number,
  now: number,
  skip: boolean,
  floorMs = 1200,
): number {
  return skip ? 0 : Math.max(0, floorMs - (now - shownAt));
}
