import type {
  DesktopKeySample,
  DesktopPointerSample,
  DesktopWheelSample,
} from "./desktop-input-routing.ts";

/** Host-composition input entry point. Only the desktop service may use this
 * binding; admission and renderer realization remain on the host. */
export interface DesktopRemoteInput {
  pointer(sample: DesktopPointerSample): boolean;
  wheel(sample: DesktopWheelSample): boolean;
  key(sample: DesktopKeySample): void;
  text(value: string): void;
  preedit(value: string, start: number, length: number): void;
  cancelComposition(): void;
  cancel(): void;
}

/** Remote pointer IDs occupy a range outside browser PointerEvent's 32-bit IDs. */
export function remoteDesktopPointerId(id = 1): number {
  if (!Number.isSafeInteger(id) || id < 0 || id > 16)
    throw new Error("Remote pointer ID is outside the admitted range");
  return 0x1_0000_0000 + id;
}

let bound: DesktopRemoteInput | null = null;
let remoteInputDepth = 0;

/** Synchronous provenance for callbacks entered by an authorized remote
 * sample. A retained widget action can consult this without renderer names or
 * synthetic browser events. Asynchronous work must carry its own receipt. */
export function remoteDesktopInputActive(): boolean {
  return remoteInputDepth > 0;
}

function duringRemoteInput<T>(deliver: () => T): T {
  remoteInputDepth++;
  try {
    return deliver();
  } finally {
    remoteInputDepth--;
  }
}

export function desktopRemoteInput(): DesktopRemoteInput | null {
  return bound;
}

export function bindDesktopRemoteInput(input: DesktopRemoteInput): () => void {
  if (bound) throw new Error("Desktop remote input already bound");
  const routed: DesktopRemoteInput = {
    pointer: (sample) => duringRemoteInput(() => input.pointer(sample)),
    wheel: (sample) => duringRemoteInput(() => input.wheel(sample)),
    key: (sample) => duringRemoteInput(() => input.key(sample)),
    text: (value) => duringRemoteInput(() => input.text(value)),
    preedit: (value, start, length) => duringRemoteInput(() => input.preedit(value, start, length)),
    cancelComposition: () => duringRemoteInput(() => input.cancelComposition()),
    cancel: () => duringRemoteInput(() => input.cancel()),
  };
  bound = routed;
  return () => {
    if (bound === routed) bound = null;
  };
}
