import { pointerButtonBit } from "../../../platform/pointer-buttons.ts";
import { contextMenuShielded, requestDesktopContextMenu } from "../../../platform/input.ts";
import { desktopInputGrab } from "../../../platform/desktop-input-grab.ts";
import { readLocalStorage } from "../../../platform/storage.ts";
import type { Window } from "../../../gui/toolkit.ts";
import type {
  DesktopInputAdmission,
  DesktopNativeInput,
  DesktopKeyboardIngress,
  DesktopKeySample,
  DesktopInputRootReceipt,
  DesktopInputRoots,
  DesktopPointerSample,
  DesktopWheelSample,
} from "../../../platform/desktop-input-routing.ts";
import type { KeyDispatchResult } from "../../../platform/keyboard.ts";
import type { WidgetId } from "../../../platform/renderer/widget-id-contract.ts";
import type { DesktopWindowRegistration } from "./desktop-window-system.ts";
import { DesktopWindowSystem } from "./desktop-window-system.ts";
import { windowSystem } from "../../../gui/internal/widgets/window.ts";

const MAX_HIT_RESTARTS = 8;

// localStorage["yore.desktop.pointerDebug"]="1" traces the physical
// sample, ordered root hit test and renderer handoff in a real session.
function pointerDebug(...values: unknown[]): void {
  if (readLocalStorage("yore.desktop.pointerDebug") === "1")
    console.log("[desktop-pointer]", ...values.map((value) => JSON.stringify(value)));
}

interface InputTarget {
  readonly presentationRevision: number;
  readonly window: Window | null;
  readonly registration: DesktopWindowRegistration | null;
  readonly root: DesktopInputRootReceipt;
}

interface PointerRoute {
  readonly target: InputTarget | null;
  buttons: number;
}

interface HoverRoute {
  readonly target: InputTarget;
}

type HitResult =
  | { readonly status: "hit"; readonly target: InputTarget }
  | { readonly status: "miss" }
  | { readonly status: "stale" };

function pointerId(sample: DesktopPointerSample): number {
  const id = sample.pointerId ?? 1;
  // WebIDL PointerEvent.pointerId is a signed 32-bit `long`; WebKit/iOS Safari
  // assigns negative touch pointer IDs in practice.
  if (!Number.isSafeInteger(id)) throw new Error("Desktop pointer id must be a safe integer");
  return id;
}

function validatePointer(sample: DesktopPointerSample): void {
  if (![sample.x, sample.y].every(Number.isFinite))
    throw new Error("Desktop pointer coordinates must be finite");
  pointerId(sample);
  if (sample.button !== undefined && (!Number.isSafeInteger(sample.button) || sample.button < 0))
    throw new Error("Desktop pointer button must be a non-negative safe integer");
  if (sample.buttons !== undefined && (!Number.isSafeInteger(sample.buttons) || sample.buttons < 0))
    throw new Error("Desktop pointer buttons must be a non-negative safe integer mask");
  if (sample.pressure !== undefined && !Number.isFinite(sample.pressure))
    throw new Error("Desktop pointer pressure must be finite");
  if (
    (sample.movementX !== undefined && !Number.isFinite(sample.movementX)) ||
    (sample.movementY !== undefined && !Number.isFinite(sample.movementY))
  )
    throw new Error("Desktop pointer movement must be finite");
}

function validateWheel(sample: DesktopWheelSample): void {
  if (![sample.x, sample.y, sample.deltaX, sample.deltaY].every(Number.isFinite))
    throw new Error("Desktop wheel values must be finite");
  if (sample.unit === "line" && (!Number.isFinite(sample.lineStep) || (sample.lineStep ?? 0) <= 0))
    throw new Error("Desktop line wheel input requires a positive finite line step");
}

function validateKey(
  sample: Omit<DesktopKeySample, "kind" | "modifiers"> & {
    kind: unknown;
    modifiers: DesktopKeySample["modifiers"] | null | undefined;
  },
): void {
  if (sample.kind !== "down" && sample.kind !== "up")
    throw new Error("Desktop key kind must be down or up");
  if (typeof sample.key !== "string" || typeof sample.code !== "string")
    throw new Error("Desktop key and code must be strings");
  if (!sample.key && !sample.code) throw new Error("Desktop key requires a key or code identity");
  if (!Number.isSafeInteger(sample.keyCode) || sample.keyCode < 0)
    throw new Error("Desktop keyCode must be a non-negative safe integer");
  if (!Number.isSafeInteger(sample.location) || sample.location < 0 || sample.location > 3)
    throw new Error("Desktop key location must be an integer from 0 through 3");
  if (typeof sample.repeat !== "boolean" || typeof sample.composing !== "boolean")
    throw new Error("Desktop key repeat and composing values must be boolean");
  if (sample.kind === "up" && sample.repeat)
    throw new Error("Desktop key-up cannot be a repeat sample");
  const modifiers = sample.modifiers;
  if (
    !modifiers ||
    !["shift", "alt", "ctrl", "meta"].every(
      (name) => typeof modifiers[name as keyof typeof modifiers] === "boolean",
    )
  )
    throw new Error("Desktop key modifiers must be boolean");
}

function nextButtons(sample: DesktopPointerSample, previous: number): number {
  if (sample.buttons !== undefined) return sample.buttons;
  if (sample.type === "cancel") return 0;
  if (sample.type === "down") return previous | pointerButtonBit(sample.button);
  if (sample.type === "up") return previous & ~pointerButtonBit(sample.button);
  return previous;
}

function inside(
  x: number,
  y: number,
  rect: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  },
): boolean {
  return x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;
}

function throwFailures(failures: unknown[], message: string): void {
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, message);
}

export interface DesktopInputRouterOptions {
  /** Where the bare desktop's context-menu gesture comes from.
   *  `"secondary-press"` (the default): a secondary press on the bare
   *  desktop (a right click, or a touch host's long press) is the gesture,
   *  and the router reports it (`requestDesktopContextMenu`) — the native
   *  desktops, whose events have no context-menu event of their own.
   *  `"host-event"`: the host reports its own (the browser's `contextmenu`,
   *  which also covers a long press and the Menu key) through the input
   *  observers, so the router must not report it again. */
  readonly contextMenu?: "secondary-press" | "host-event";
}

/** Shared semantic pointer/wheel/key routing for one desktop composition.
 * Transport admission is supplied per event and never becomes stream state. */
export class DesktopInputRouter {
  readonly #roots: DesktopInputRoots | null;
  #inputRoots(): DesktopInputRoots {
    if (!this.#roots)
      throw new Error("Desktop root input is unavailable in the native-only router");
    return this.#roots;
  }
  readonly #native: DesktopNativeInput | null;
  readonly #windows: DesktopWindowSystem;
  readonly #keyboard: DesktopKeyboardIngress;
  readonly #pointerRoutes = new Map<number, PointerRoute>();
  readonly #hoverRoutes = new Map<number, HoverRoute>();
  readonly #pointerOperations = new Map<number, object>();
  readonly #releaseRetirement: () => void;
  #keyAdmissionOperation: object | null = null;
  #stateRevision = 0;
  #blocked = false;
  #isBlocked(): boolean {
    return this.#blocked;
  }
  #recovering = false;
  #isRecovering(): boolean {
    return this.#recovering;
  }
  #disposed = false;
  #isDisposed(): boolean {
    return this.#disposed;
  }

  readonly #contextFromPress: boolean;

  constructor(
    roots: DesktopInputRoots | DesktopNativeInput,
    windows: DesktopWindowSystem,
    keyboard: DesktopKeyboardIngress,
    options: DesktopInputRouterOptions = {},
  ) {
    this.#contextFromPress = (options.contextMenu ?? "secondary-press") === "secondary-press";
    this.#roots = "snapshot" in roots ? roots : null;
    this.#native = "target" in roots ? roots : null;
    this.#windows = windows;
    this.#keyboard = keyboard;
    this.#releaseRetirement =
      this.#roots?.onRootRetiring((root) => {
        this.#retireRoot(root);
      }) ?? (() => {});
  }

  pointer(sample: DesktopPointerSample, admission: DesktopInputAdmission): boolean {
    this.#assertLive();
    validatePointer(sample);
    if (sample.type === "down" && sample.button === 2 && contextMenuShielded())
      sample = { ...sample, suppressContextMenu: true };
    if (this.#isBlocked() || !admission.current()) return false;
    if (sample.type === "down" || sample.type === "up") pointerDebug("sample", sample);
    // A pressed pointer goes on to the owner of its press, so a mode that
    // starts in the middle of a drag never leaves it held.
    const grab = this.#pointerRoutes.has(pointerId(sample)) ? null : desktopInputGrab();
    if (grab) {
      if (sample.type !== "cancel" && grab.pointer(sample) === "take") return false;
      // The mode's own controls are above every dialog.
      if (this.#native) return admission.current();
      if (sample.background) sample = { ...sample, background: false };
    }
    if (this.#native) {
      const target = this.#native.target();
      return this.#admitNativeTarget(target, sample.type === "down", admission, pointerId(sample));
    }
    if (sample.type === "down" && sample.background) this.#deactivateBackground();
    const id = pointerId(sample);
    if (sample.type === "cancel") {
      this.cancelPointer(id);
      return true;
    }
    const operation = {};
    this.#pointerOperations.set(id, operation);
    let taken: boolean;
    try {
      const existing = this.#pointerRoutes.get(id);
      if (existing) taken = this.#continuePointer(existing, id, sample, admission, operation);
      else if (sample.type === "down") taken = this.#beginPointer(id, sample, admission, operation);
      else if (sample.type === "up") taken = false;
      else taken = this.#hover(id, sample, admission, operation);
    } finally {
      if (this.#pointerOperations.get(id) === operation) this.#pointerOperations.delete(id);
    }
    // After the press is routed (the desktop surface takes its focus), as a
    // browser's contextmenu follows its pointerdown.
    if (
      this.#contextFromPress &&
      sample.type === "down" &&
      sample.button === 2 &&
      sample.background === true &&
      !this.#isDisposed() &&
      admission.current()
    ) {
      const modifiers = sample.modifiers;
      const outcome = requestDesktopContextMenu({
        x: sample.x,
        y: sample.y,
        shift: modifiers?.shift ?? false,
        ctrl: modifiers?.ctrl ?? false,
        alt: modifiers?.alt ?? false,
        meta: modifiers?.meta ?? false,
      });
      if (readLocalStorage("yore.desktop.contextDebug") === "1")
        console.log("[desktop-context]", JSON.stringify({ x: sample.x, y: sample.y, outcome }));
    }
    return taken;
  }

  wheel(sample: DesktopWheelSample, admission: DesktopInputAdmission): boolean {
    this.#assertLive();
    validateWheel(sample);
    if (this.#isBlocked() || !admission.current()) return false;
    const grab = desktopInputGrab();
    if (grab) {
      if (grab.wheel(sample) === "take") return false;
      if (this.#native) return admission.current();
    }
    if (this.#native)
      return this.#admitNativeTarget(this.#native.target(), false, admission, 1, "wheel");
    const hit = this.#hit(sample.x, sample.y, admission);
    if (
      hit.status !== "hit" ||
      (hit.target.window !== null && !this.#windows.acceptsWindowInput(hit.target.window)) ||
      !this.#targetCurrent(hit.target) ||
      !admission.current()
    )
      return false;
    return hit.target.root.wheel(sample);
  }

  /** DOM's external coordinate route presents a retained hit identity before
   * renderer delivery. Local browser events continue through native admission. */
  admitExternalTarget(
    target: ReturnType<DesktopNativeInput["target"]>,
    press: boolean,
    admission: DesktopInputAdmission,
    pointerId = 1,
    kind: "pointer" | "wheel" = "pointer",
  ): boolean {
    this.#assertLive();
    if (!this.#native || this.#isBlocked() || !admission.current()) return false;
    return this.#admitNativeTarget(target, press, admission, pointerId, kind);
  }

  key(
    sample: DesktopKeySample,
    admission: DesktopInputAdmission,
    source?: "remote",
  ): KeyDispatchResult | null {
    this.#assertLive();
    validateKey(sample);
    if (this.#isBlocked()) return null;
    const operation = {};
    const revision = this.#stateRevision;
    this.#keyAdmissionOperation = operation;
    try {
      if (!admission.current()) return null;
      if (
        this.#isDisposed() ||
        this.#isBlocked() ||
        this.#isRecovering() ||
        this.#stateRevision !== revision ||
        this.#keyAdmissionOperation !== operation
      )
        return null;
      return this.#keyboard.dispatch(sample, source);
    } finally {
      if (this.#keyAdmissionOperation === operation) this.#keyAdmissionOperation = null;
    }
  }

  /** Whether text a host delivers apart from its key goes to the focused
   *  widget: not when the key was taken, or while a menu has every key. */
  admitsText(source?: "remote"): boolean {
    this.#assertLive();
    return this.#keyboard.admitsText(source);
  }

  /** Cancel only remote-held key routes; local physical keys retain their owners. */
  cancelRemoteKeys(): void {
    this.#assertLive();
    this.#keyboard.captureCancellation("remote").finish();
  }

  /** Physical capture loss for one pointer. No hit test or fabricated sample. */
  cancelPointer(id: number): void {
    this.#assertLive();
    if (!Number.isSafeInteger(id)) throw new Error("Desktop pointer id must be a safe integer");
    this.#pointerOperations.delete(id);
    const roots: DesktopInputRootReceipt[] = [];
    const route = this.#pointerRoutes.get(id);
    if (route) {
      this.#pointerRoutes.delete(id);
      if (route.target) roots.push(route.target.root);
    }
    const hover = this.#hoverRoutes.get(id);
    if (hover) {
      this.#hoverRoutes.delete(id);
      if (!roots.includes(hover.target.root)) roots.push(hover.target.root);
    }
    const failures: unknown[] = [];
    for (const root of roots)
      try {
        this.#inputRoots().cancelPointer(root, id);
      } catch (error) {
        failures.push(error);
      }
    throwFailures(failures, "Desktop pointer cancellation failed");
  }

  /** Geometry/session recovery barrier. Exact old routes are removed before
   * renderer callbacks; publication runs only after complete batch cleanup.
   * A caller may acknowledge transport recovery only after this returns. The
   * keyboard focus is given back once the geometry is published. */
  recoverGeometry<T>(publishGeometry: () => T): T {
    const { result, giveFocusBack } = this.#recover(publishGeometry);
    giveFocusBack();
    return result;
  }

  #recover<T>(publishGeometry: () => T): { result: T; giveFocusBack: () => void } {
    this.#assertLive();
    if (this.#isRecovering()) throw new Error("Desktop input recovery is already in progress");
    this.#stateRevision++;
    this.#keyAdmissionOperation = null;
    this.#recovering = true;
    this.#blocked = true;
    this.#pointerOperations.clear();
    const failures: unknown[] = [];
    let keyboardCancellation: ReturnType<DesktopKeyboardIngress["captureCancellation"]> | null =
      null;
    try {
      // This detaches entry-time broker routes without callbacks. The roots
      // contract makes snapshot callback-free so neither authority can acquire
      // mismatched replacement state between these two exact captures.
      keyboardCancellation = this.#keyboard.captureCancellation();
    } catch (error) {
      failures.push(error);
    }
    let snapshot: ReturnType<DesktopInputRoots["snapshot"]> | null = null;
    try {
      snapshot = this.#roots?.snapshot() ?? null;
      this.#native?.cancelSession();
    } catch (error) {
      failures.push(error);
    }
    const pointerRoutes = [...this.#pointerRoutes];
    const hoverRoutes = [...this.#hoverRoutes];
    for (const [id, route] of pointerRoutes)
      if (this.#pointerRoutes.get(id) === route) this.#pointerRoutes.delete(id);
    for (const [id, route] of hoverRoutes)
      if (this.#hoverRoutes.get(id) === route) this.#hoverRoutes.delete(id);
    let giveFocusBack = () => {};
    if (snapshot)
      try {
        giveFocusBack = this.#inputRoots().cancelSession(snapshot.roots);
      } catch (error) {
        failures.push(error);
      }
    let rendererCallbackCancellation: ReturnType<
      DesktopKeyboardIngress["captureCancellation"]
    > | null = null;
    try {
      // Renderer cancellation may invoke application focus/input callbacks.
      // Detach sequences admitted there before retiring the old broker routes:
      // a same-widget down can otherwise reuse an old semantic operation and
      // leave a live broker route after that old operation is retired.
      rendererCallbackCancellation = this.#keyboard.captureCancellation();
    } catch (error) {
      failures.push(error);
    }
    if (keyboardCancellation)
      try {
        // Renderer cleanup runs first so focus/held-key callbacks cannot reach
        // an entry-time sequence. Replacements acquired by this finisher are
        // newer than both callback-free captures and remain live.
        keyboardCancellation.finish();
      } catch (error) {
        failures.push(error);
      }
    if (rendererCallbackCancellation)
      try {
        rendererCallbackCancellation.finish();
      } catch (error) {
        failures.push(error);
      }
    if (failures.length) {
      // Fail closed: publication and therefore transport acknowledgement do not run.
      this.#recovering = false;
      throwFailures(failures, "Desktop input recovery failed");
    }
    if (this.#isDisposed()) {
      this.#recovering = false;
      throw new Error("Desktop input router was disposed during recovery");
    }
    let result: T;
    try {
      result = publishGeometry();
      if (this.#isDisposed() || !this.#isRecovering() || !this.#isBlocked())
        throw new Error("Desktop input router changed lifetime during geometry publication");
      this.#blocked = false;
      this.#recovering = false;
    } catch (error) {
      this.#blocked = true;
      this.#recovering = false;
      throw error;
    }
    return { result, giveFocusBack };
  }

  dispose(): void {
    if (this.#isDisposed()) return;
    this.#stateRevision++;
    this.#keyAdmissionOperation = null;
    this.#disposed = true;
    this.#blocked = true;
    const failures: unknown[] = [];
    let keyboardCancellation: ReturnType<DesktopKeyboardIngress["captureCancellation"]> | null =
      null;
    try {
      keyboardCancellation = this.#keyboard.captureCancellation();
    } catch (error) {
      failures.push(error);
    }
    try {
      this.#releaseRetirement();
    } catch (error) {
      failures.push(error);
    }
    let snapshot: ReturnType<DesktopInputRoots["snapshot"]> | null = null;
    try {
      snapshot = this.#roots?.snapshot() ?? null;
      this.#native?.cancelSession();
    } catch (error) {
      failures.push(error);
    }
    this.#pointerRoutes.clear();
    this.#hoverRoutes.clear();
    this.#pointerOperations.clear();
    if (snapshot)
      try {
        this.#inputRoots().cancelSession(snapshot.roots);
      } catch (error) {
        failures.push(error);
      }
    if (keyboardCancellation)
      try {
        keyboardCancellation.finish();
      } catch (error) {
        failures.push(error);
      }
    throwFailures(failures, "Desktop input router disposal failed");
  }

  /** Losing the host ends physical sequences while preserving the selected
   * window, just as moving focus to browser chrome does. What it returns is
   * for when the host has the keyboard again: what had it then has it now. */
  blur(): () => void {
    return this.#recover(() => {}).giveFocusBack;
  }

  #deactivateBackground(): void {
    if (!this.#windows.modalityState().modalOpen) this.#windows.deactivateDesktop();
  }

  #admitNativeTarget(
    target: ReturnType<DesktopNativeInput["target"]>,
    press: boolean,
    admission: DesktopInputAdmission,
    pointerId = 1,
    kind: "pointer" | "wheel" = "pointer",
  ): boolean {
    if (!admission.current()) return false;
    const win =
      target.windowId === null
        ? null
        : this.#windows
            .windows()
            .find((semanticWindow) => windowSystem(semanticWindow).frameId() === target.windowId);
    if (target.windowId !== null && !win) return false;
    if (win) {
      const accepts = () =>
        kind === "pointer"
          ? this.#windows.acceptsWindowPointer(win)
          : this.#windows.acceptsWindowInput(win);
      if (!accepts()) return false;
      if (press && !this.#windows.activateFromPress(win, pointerId)?.current()) return false;
      return admission.current() && accepts();
    }
    if (this.#windows.modalityState().modalOpen) return false;
    if (press && target.background) this.#deactivateBackground();
    return admission.current();
  }

  #beginPointer(
    id: number,
    sample: DesktopPointerSample,
    admission: DesktopInputAdmission,
    operation: object,
  ): boolean {
    const buttons = nextButtons(sample, 0);
    const ownsOperation = () => this.#pointerOperations.get(id) === operation;
    const hit = this.#hit(sample.x, sample.y, admission, ownsOperation);
    if (hit.status === "stale" || !admission.current() || this.#isBlocked() || !ownsOperation())
      return false;
    const target = hit.status === "hit" ? hit.target : null;
    pointerDebug("begin", { hit: hit.status, root: target?.root.rootId, x: sample.x, y: sample.y });
    if (target) {
      const activation = target.window ? this.#windows.activateFromPress(target.window, id) : null;
      if (
        (target.window !== null && !activation?.current()) ||
        !this.#targetCurrent(target) ||
        !admission.current() ||
        this.#isBlocked() ||
        !ownsOperation()
      )
        return false;
      let frame;
      try {
        frame = target.root.measure();
      } catch (error) {
        if (!this.#targetCurrent(target) || !admission.current() || !ownsOperation()) return false;
        throw error;
      }
      if (
        !frame.current() ||
        !frame.visible ||
        !inside(sample.x, sample.y, frame.rect) ||
        !frame.hit(sample.x, sample.y) ||
        !this.#targetCurrent(target) ||
        !admission.current() ||
        !ownsOperation()
      )
        return false;
    }
    if (!ownsOperation()) return false;
    const route: PointerRoute = { target, buttons };
    this.#pointerRoutes.set(id, route);
    if (!target) return false;
    try {
      const handled = target.root.pointer({ ...sample, pointerId: id, buttons });
      pointerDebug("delivered", { root: target.root.rootId, handled });
      if (ownsOperation() && this.#pointerRoutes.get(id) === route && buttons === 0)
        this.#pointerRoutes.delete(id);
      return handled;
    } catch (error) {
      // Root delivery is transactional: it retires only its failed mechanical
      // acquisition before throwing. Never cancel a callback-owned replacement.
      if (this.#pointerRoutes.get(id) === route) this.#pointerRoutes.delete(id);
      throw error;
    }
  }

  #continuePointer(
    route: PointerRoute,
    id: number,
    sample: DesktopPointerSample,
    admission: DesktopInputAdmission,
    operation: object,
  ): boolean {
    const ownsOperation = () => this.#pointerOperations.get(id) === operation;
    const buttons = nextButtons(sample, route.buttons);
    const terminal = sample.type === "up" && buttons === 0;
    if (!route.target) {
      if (!ownsOperation()) return false;
      if (terminal && this.#pointerRoutes.get(id) === route) this.#pointerRoutes.delete(id);
      else if (this.#pointerRoutes.get(id) === route) route.buttons = buttons;
      return false;
    }
    if (!ownsOperation()) return false;
    if (!admission.current()) return false;
    if (!this.#targetCurrent(route.target)) {
      if (this.#pointerRoutes.get(id) === route) this.#pointerRoutes.delete(id);
      this.#inputRoots().cancelPointer(route.target.root, id);
      return false;
    }
    if (terminal) this.#pointerRoutes.delete(id);
    else route.buttons = buttons;
    try {
      const taken = route.target.root.pointer({ ...sample, pointerId: id, buttons });
      // A touch pointer exists only while the finger touches: lifted, it
      // hovers nothing (a browser's pointerleave after a touch's pointerup),
      // so the control it tapped does not stay lit.
      if (terminal && sample.pointerType === "touch" && this.#targetCurrent(route.target))
        route.target.root.pointerLeave(id);
      return taken;
    } catch (error) {
      if (this.#pointerRoutes.get(id) === route) this.#pointerRoutes.delete(id);
      throw error;
    }
  }

  #hover(
    id: number,
    sample: DesktopPointerSample,
    admission: DesktopInputAdmission,
    operation: object,
  ): boolean {
    const ownsOperation = () => this.#pointerOperations.get(id) === operation;
    const hit = this.#hit(sample.x, sample.y, admission, ownsOperation);
    if (hit.status === "stale") return false;
    const target = hit.status === "hit" ? hit.target : null;
    const previous = this.#hoverRoutes.get(id);
    if (previous && (!target || previous.target.root !== target.root)) {
      if (this.#hoverRoutes.get(id) === previous) this.#hoverRoutes.delete(id);
      if (this.#targetCurrent(previous.target)) previous.target.root.pointerLeave(id);
      else this.#inputRoots().cancelPointer(previous.target.root, id);
      if (
        this.#hoverRoutes.has(id) ||
        !admission.current() ||
        this.#isBlocked() ||
        !ownsOperation()
      )
        return false;
    }
    if (!target || !this.#targetCurrent(target) || !admission.current() || !ownsOperation())
      return false;
    const current = this.#hoverRoutes.get(id);
    if (current && current.target.root !== target.root) return false;
    const hover = current ?? { target };
    if (!current) this.#hoverRoutes.set(id, hover);
    try {
      return target.root.pointer({ ...sample, pointerId: id, buttons: 0 });
    } catch (error) {
      if (this.#hoverRoutes.get(id) === hover) this.#hoverRoutes.delete(id);
      throw error;
    }
  }

  /** The root a press at a place goes to: null for none, and undefined while
   *  that cannot be told. */
  rootAt(x: number, y: number): WidgetId | null | undefined {
    this.#assertLive();
    const hit = this.#hit(x, y, { current: () => true });
    return hit.status === "hit" ? hit.target.root.rootId : hit.status === "miss" ? null : undefined;
  }

  #hit(
    x: number,
    y: number,
    admission: DesktopInputAdmission,
    ownsOperation: () => boolean = () => true,
  ): HitResult {
    for (let attempt = 0; attempt < MAX_HIT_RESTARTS; attempt++) {
      if (this.#isDisposed() || this.#isBlocked() || !admission.current() || !ownsOperation())
        return { status: "stale" };
      const snapshot = this.#inputRoots().snapshot();
      const semanticWindows = new Map(
        this.#windows
          .windows()
          .map((semanticWindow) => [windowSystem(semanticWindow).frameId(), semanticWindow]),
      );
      let restart = false;
      for (const root of snapshot.roots) {
        const semanticWindow = root.role === "surface" ? null : semanticWindows.get(root.rootId);
        if (semanticWindow === undefined) continue;
        const registration = semanticWindow ? this.#windows.registration(semanticWindow) : null;
        if ((semanticWindow && !registration?.current()) || !root.current()) {
          restart = true;
          break;
        }
        let frame;
        try {
          frame = root.measure();
        } catch (error) {
          if (
            !snapshot.current() ||
            !root.current() ||
            (registration !== null && !registration.current()) ||
            !admission.current() ||
            !ownsOperation()
          ) {
            restart = true;
            break;
          }
          throw error;
        }
        if (
          !snapshot.current() ||
          !frame.current() ||
          !root.current() ||
          (registration !== null && !registration.current()) ||
          !admission.current() ||
          !ownsOperation()
        ) {
          restart = true;
          break;
        }
        pointerDebug("candidate", {
          root: root.rootId,
          role: root.role,
          visible: frame.visible,
          rect: frame.rect,
          inside: inside(x, y, frame.rect),
          accepts: semanticWindow ? this.#windows.acceptsWindowPointer(semanticWindow) : true,
        });
        if (frame.visible && inside(x, y, frame.rect) && frame.hit(x, y)) {
          if (!snapshot.current() || !frame.current() || !root.current()) {
            restart = true;
            break;
          }
          if (semanticWindow && !this.#windows.acceptsWindowPointer(semanticWindow))
            return { status: "miss" };
          return {
            status: "hit",
            target: {
              window: semanticWindow,
              registration,
              root,
              presentationRevision: this.#windows.presentationRevision,
            },
          };
        }
      }
      if (restart || !snapshot.current() || !ownsOperation()) continue;
      return { status: "miss" };
    }
    return { status: "stale" };
  }

  #targetCurrent(target: InputTarget): boolean {
    return (
      !this.#isDisposed() &&
      !this.#isBlocked() &&
      target.root.current() &&
      target.presentationRevision === this.#windows.presentationRevision &&
      (!target.window || this.#windows.acceptsWindowPointer(target.window)) &&
      (target.window === null
        ? target.root.role === "surface"
        : target.registration?.current() === true &&
          this.#windows.registration(target.window)?.generation === target.registration.generation)
    );
  }

  #retireRoot(root: DesktopInputRootReceipt): void {
    const ids = new Set<number>();
    for (const [id, route] of this.#pointerRoutes)
      if (route.target?.root === root && this.#pointerRoutes.get(id) === route) {
        this.#pointerRoutes.delete(id);
        ids.add(id);
      }
    for (const [id, route] of this.#hoverRoutes)
      if (route.target.root === root && this.#hoverRoutes.get(id) === route) {
        this.#hoverRoutes.delete(id);
        ids.add(id);
      }
    for (const id of ids) this.#pointerOperations.delete(id);
    const failures: unknown[] = [];
    for (const id of ids)
      try {
        this.#inputRoots().cancelPointer(root, id);
      } catch (error) {
        failures.push(error);
      }
    throwFailures(failures, "Desktop input root retirement failed");
  }

  #assertLive(): void {
    if (this.#isDisposed()) throw new Error("Desktop input router is disposed");
  }
}
