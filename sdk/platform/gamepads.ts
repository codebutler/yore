/** Standard-layout controller snapshots shared by browser and native hosts. */
export interface GamepadSnapshot {
  /** Browser Gamepad.index or a stable native connection slot. */
  readonly index: number;
  readonly buttons: readonly boolean[];
  readonly axes: readonly number[];
}

export interface GamepadHost {
  snapshots(): readonly GamepadSnapshot[];
}

let selected: GamepadHost | null = null;
export function bindGamepadHost(host: GamepadHost): () => void {
  if (selected) throw new Error("Gamepad host is already bound");
  selected = host;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (selected === host) selected = null;
  };
}

export function gamepadSnapshots(): readonly GamepadSnapshot[] {
  return selected?.snapshots() ?? [];
}
