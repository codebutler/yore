import type { GamepadHost } from "./gamepads.ts";

export const browserGamepadHost: GamepadHost = {
  snapshots() {
    let pads: readonly (Gamepad | null)[] = [];
    try {
      const browser: Partial<Navigator> = navigator;
      pads = browser.getGamepads?.() ?? [];
    } catch {
      // A page without gamepad permission still keeps keyboard play working.
      return [];
    }
    return [...pads]
      .filter((pad): pad is Gamepad => !!pad?.connected && pad.mapping === "standard")
      .map((pad) => ({
        index: pad.index,
        buttons: pad.buttons.map((button) => button.pressed),
        axes: [...pad.axes],
      }));
  },
};
