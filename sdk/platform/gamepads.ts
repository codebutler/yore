/** Standard-layout controller snapshots shared by browser and native hosts. */
export interface GamepadSnapshot {
  /** Browser Gamepad.index or a stable native connection slot. */
  readonly index: number;
  readonly buttons: readonly boolean[];
  readonly axes: readonly number[];
}

interface NativePad {
  readonly index: number;
  readonly buttons: Set<number>;
  readonly axes: Map<number, number>;
}

const nativePads = new Map<number, NativePad>();

// SDL3 gamepad buttons differ from the Web Gamepad standard after the face
// buttons. Normalize at the host boundary so programs have one mapping.
const SDL_BUTTON_TO_STANDARD = [0, 1, 2, 3, 8, 16, 9, 10, 11, 4, 5, 12, 13, 14, 15];

export function nativeGamepadEvent(
  kind: "added" | "removed" | "button" | "axis",
  id: number,
  index = 0,
  value = 0,
): void {
  if (kind === "removed") {
    nativePads.delete(id);
    return;
  }
  if (kind === "added") {
    if (nativePads.has(id)) return;
    const used = new Set([...nativePads.values()].map((pad) => pad.index));
    let index = 0;
    while (used.has(index)) index++;
    nativePads.set(id, { index, buttons: new Set(), axes: new Map() });
    return;
  }
  const pad = nativePads.get(id);
  if (!pad) return;
  if (kind === "button") {
    const standard = SDL_BUTTON_TO_STANDARD[index];
    if (standard === undefined) return;
    if (value) pad.buttons.add(standard);
    else pad.buttons.delete(standard);
  } else if (kind === "axis") {
    pad.axes.set(index, Math.max(-1, Math.min(1, value / 32767)));
  }
}

export function clearNativeGamepads(): void {
  nativePads.clear();
}

export function gamepadSnapshots(): readonly GamepadSnapshot[] {
  if (nativePads.size) {
    return [...nativePads.values()].map((pad) => {
      const buttons = Array.from({ length: 17 }, (_, index) => pad.buttons.has(index));
      const axes = Array.from({ length: 6 }, (_, index) => pad.axes.get(index) ?? 0);
      return { index: pad.index, buttons, axes };
    });
  }
  const browser = globalThis as {
    navigator?: {
      getGamepads?: () => readonly ({
        readonly index: number;
        readonly connected: boolean;
        readonly mapping: string;
        readonly buttons: readonly { readonly pressed: boolean }[];
        readonly axes: readonly number[];
      } | null)[];
    };
  };
  let pads: ReturnType<NonNullable<NonNullable<typeof browser.navigator>["getGamepads"]>> = [];
  try {
    pads = browser.navigator?.getGamepads?.() ?? [];
  } catch {
    // A page without gamepad permission still keeps keyboard play working.
    return [];
  }
  return [...pads]
    .filter((pad) => pad?.connected && pad.mapping === "standard")
    .map((pad) => ({
      index: pad!.index,
      buttons: pad!.buttons.map((button) => button.pressed),
      axes: [...pad!.axes],
    }));
}
