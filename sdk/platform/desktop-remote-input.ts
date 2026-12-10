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

/** Remote pointer-lock forwarding delegate installed by the host service when
 *  the active controlling viewer supports relative pointer-lock forwarding.
 *  Renderer pointer-lock hosts delegate here instead of locking the host's
 *  physical pointer. */
export interface RemotePointerLockDelegate {
  request(onState: (locked: boolean) => void): void;
  exit(): void;
}

let bound: DesktopRemoteInput | null = null;
let remoteInputDepth = 0;
let remoteControlActive = false;
let pointerLockDelegate: RemotePointerLockDelegate | null = null;
const remoteControlListeners = new Set<(active: boolean) => void>();

/** Host control authority, including asynchronous guest callbacks that run
 * after the admitted remote input stack has returned. Renderer hosts use this
 * to avoid capturing the host's physical pointer on behalf of a viewer. */
export function remoteDesktopControlActive(): boolean {
  return remoteControlActive;
}

/** Active remote pointer-lock delegate when the controlling viewer supports
 *  relative-motion forwarding and host policy permits it. */
export function remoteDesktopPointerLockDelegate(): RemotePointerLockDelegate | null {
  return remoteControlActive ? pointerLockDelegate : null;
}

/** Installs or clears the active remote pointer-lock forwarding delegate. */
export function setRemoteDesktopPointerLockDelegate(
  delegate: RemotePointerLockDelegate | null,
): void {
  if (pointerLockDelegate === delegate) return;
  const previous = pointerLockDelegate;
  pointerLockDelegate = delegate;
  if (previous)
    try {
      previous.exit();
    } catch (error) {
      console.warn("[remote-desktop] pointer-lock delegate cleanup failed", error);
    }
}

/** The Remote Desktop host service owns this state for its active control lease. */
export function setRemoteDesktopControlActive(active: boolean): void {
  if (!active && pointerLockDelegate) setRemoteDesktopPointerLockDelegate(null);
  if (remoteControlActive === active) return;
  remoteControlActive = active;
  for (const listener of remoteControlListeners)
    try {
      listener(active);
    } catch (error) {
      console.warn("[remote-desktop] pointer capture cleanup failed", error);
    }
}

export function onRemoteDesktopControlChange(listener: (active: boolean) => void): () => void {
  remoteControlListeners.add(listener);
  return () => remoteControlListeners.delete(listener);
}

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
  // These wrappers forward the implementation's result unchanged; the public
  // input consumer ignores it, but this adapter must not erase a host result.
  const callbacks: {
    key(sample: DesktopKeySample): unknown;
    text(value: string): unknown;
    preedit(value: string, start: number, length: number): unknown;
    cancelComposition(): unknown;
    cancel(): unknown;
  } = input;
  const routed: DesktopRemoteInput = {
    pointer: (sample) => duringRemoteInput(() => input.pointer(sample)),
    wheel: (sample) => duringRemoteInput(() => input.wheel(sample)),
    key: (sample) => duringRemoteInput(() => callbacks.key(sample)),
    text: (value) => duringRemoteInput(() => callbacks.text(value)),
    preedit: (value, start, length) =>
      duringRemoteInput(() => callbacks.preedit(value, start, length)),
    cancelComposition: () => duringRemoteInput(() => callbacks.cancelComposition()),
    cancel: () => duringRemoteInput(() => callbacks.cancel()),
  };
  bound = routed;
  return () => {
    if (bound === routed) bound = null;
  };
}
