// Generic exclusive claim for engines that share classic Emscripten globals.
import { acquireSlot, releaseSlot } from "./emscripten-slot.ts";
let claims = 0;
export interface EngineSlotClaim {
  release(): void;
}
export function claimEngineSlot(label: string): EngineSlotClaim {
  const id = `engine-surface:${++claims}`;
  acquireSlot(id, label);
  let held = true;
  return {
    release() {
      if (!held) return;
      held = false;
      releaseSlot(id);
    },
  };
}
