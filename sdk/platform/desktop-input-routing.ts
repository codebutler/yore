import type { Dispose, WidgetId } from "../gui/widget-kernel.ts";
import type { KeyDispatchResult } from "./keyboard.ts";
import type { EventModifiers, Rect } from "./renderer/types.ts";

/** @internal Renderer hook invoked before the mounted input coordinator stops. */
export const RENDERER_ROOT_RETIREMENT = Symbol("renderer-root-retirement");

/** One transport-admitted observation. The transport owns this receipt and its
 * liveness; desktop routing never sees or compares protocol session metadata. */
export interface DesktopInputAdmission {
  current(): boolean;
}

/** Finite pointer vocabulary shared by desktop hosts and retained renderers. */
export interface DesktopPointerSample {
  readonly type: "move" | "down" | "up" | "cancel";
  /** Host hit projection: this press landed on the bare desktop. */
  readonly background?: boolean;
  /** Shared admission of the secondary context default, independent of pointer delivery. */
  readonly suppressContextMenu?: boolean;
  readonly x: number;
  readonly y: number;
  readonly pointerId?: number;
  readonly button?: number;
  readonly buttons?: number;
  readonly pointerType?: "mouse" | "touch" | "pen" | "unknown";
  readonly primary?: boolean;
  readonly pressure?: number;
  /** Physical relative motion, required while a browser pointer is locked. */
  readonly movementX?: number;
  readonly movementY?: number;
  readonly modifiers?: EventModifiers;
  /** Physical host stream retention, separate from widget logical capture. */
  readonly streamCapture?: "confirmed" | "refused" | "lost";
}

/** Finite wheel vocabulary shared by desktop hosts and retained renderers. */
export interface DesktopWheelSample {
  readonly x: number;
  readonly y: number;
  readonly deltaX: number;
  readonly deltaY: number;
  readonly unit?: "pixel" | "line" | "page";
  /** Host-selected logical pixels per line for line-mode input. */
  readonly lineStep?: number;
  readonly modifiers?: EventModifiers;
  /** A pinch the host recognized (the wheel event's `pinch`): `deltaY` is
   *  −100 × ln(the step's scale). */
  readonly pinch?: boolean;
}

/** One transport-admitted keyboard observation. Protocol identifiers and
 * numeric native mappings remain private to the transport adapter. */
export interface DesktopKeySample {
  readonly kind: "down" | "up";
  readonly key: string;
  readonly code: string;
  readonly keyCode: number;
  readonly location: number;
  readonly repeat: boolean;
  readonly composing: boolean;
  readonly modifiers: EventModifiers;
}

/** Exact callback-free cancellation receipt for broker sequences live when
 * capture began. `finish` may invoke only those captured routes. */
export interface DesktopKeyboardCancellation {
  finish(): void;
}

/** Composition-owned keyboard authority injected into shared desktop input.
 * The router deliberately owns no key sequence map. */
export interface DesktopKeyboardIngress {
  dispatch(sample: DesktopKeySample, source?: "remote"): KeyDispatchResult;
  captureCancellation(source?: "remote"): DesktopKeyboardCancellation;
  /** Whether text that arrives apart from its key goes to the focused widget
   *  (`UiKeyboard.admitsText`). */
  admitsText(source?: "remote"): boolean;
}

/** Explicit bridge for pointer-only compositions. Key delivery fails instead
 * of pretending that an unavailable keyboard authority accepted the sample. */
export const DESKTOP_KEYBOARD_INGRESS_UNAVAILABLE: DesktopKeyboardIngress = Object.freeze({
  dispatch(): never {
    throw new Error("Desktop keyboard ingress is unavailable");
  },
  captureCancellation(): DesktopKeyboardCancellation {
    return Object.freeze({ finish() {} });
  },
  admitsText: () => true,
});

/** Exact measurement of one root generation. */
export interface DesktopInputFrameReceipt {
  /** Where the root can take the pointer: its frame and its input margins. */
  readonly rect: Rect;
  readonly visible: boolean;
  /** Exact retained hit within the root; a pass-through overlay can occupy
   * the whole desktop yet admit input only at its interactive children. */
  hit(x: number, y: number): boolean;
  current(): boolean;
}

/** Exact renderer root generation. `current()` becomes false before retirement
 * callbacks run, while cancellation remains available through the roots port. */
export interface DesktopInputRootReceipt {
  readonly rootId: WidgetId;
  /** Only renderer-owned Surface roots bypass semantic Window activation. */
  readonly role: "window" | "surface";
  current(): boolean;
  measure(): DesktopInputFrameReceipt;
  /** On failure the implementation must retire only the failed mechanical
   * acquisition before throwing, preserving callback-created replacements. */
  pointer(sample: DesktopPointerSample): boolean;
  pointerLeave(pointerId: number): boolean;
  wheel(sample: DesktopWheelSample): boolean;
}

/** Immutable topmost-first view of one renderer-root ordering revision. */
export interface DesktopInputRootSnapshot {
  readonly roots: readonly DesktopInputRootReceipt[];
  current(): boolean;
}

/** Renderer realization required by shared pointer/wheel routing. */
export interface DesktopInputRoots {
  /** Callback-free capture of current root identities/order. Implementations
   * must not measure/layout, deliver input, or invoke application callbacks. */
  snapshot(): DesktopInputRootSnapshot;
  /** Cancel one exact physical pointer without clearing unrelated focus/input. */
  cancelPointer(root: DesktopInputRootReceipt, pointerId: number): void;
  /** Cancel the exact acquisitions in all supplied roots for geometry/session
   * loss, the keyboard focus among them. What it returns gives the focus back
   * to what had it, unless something else has taken it since: the keyboard
   * did not leave because the picture changed its size. */
  cancelSession(roots: readonly DesktopInputRootReceipt[]): () => void;
  /** Fires after delivery is refused but before the old renderer tree is stopped. */
  onRootRetiring(callback: (root: DesktopInputRootReceipt) => void): Dispose;
}

/** A host with native controls already has an exact physical hit target. The
 * router admits that target before native delivery, rather than synthesizing
 * a second pointer event into those controls. Identity is semantic. */
export interface DesktopNativeInput {
  target(): { readonly windowId: WidgetId | null; readonly background: boolean };
  cancelSession(): void;
}
