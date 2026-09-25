// Emscripten engine hosting for programs: the one engine slot classic-glue
// engines share (acquireSlot/releaseSlot, EngineBusyError) and the boot gate
// that cancels a superseded boot. Implementation lives under
// emscripten/internal/.

export {
  EngineBusyError,
  acquireSlot,
  releaseSlot,
} from "./emscripten/internal/emscripten-slot.ts";
export {
  BootCancelledError,
  createBootGate,
  isBootCancelled,
} from "./emscripten/internal/engine-boot-gate.ts";
export type { BootAttempt } from "./emscripten/internal/engine-boot-gate.ts";
