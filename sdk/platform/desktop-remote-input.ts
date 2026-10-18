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

export function desktopRemoteInput(): DesktopRemoteInput | null {
  return bound;
}

export function bindDesktopRemoteInput(input: DesktopRemoteInput): () => void {
  if (bound) throw new Error("Desktop remote input already bound");
  bound = input;
  return () => {
    if (bound === input) bound = null;
  };
}
