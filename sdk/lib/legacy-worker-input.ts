// Common desktop-to-worker input binding for canvas-hosted SDL guests. This
// layer owns focus, button/key release and local coordinates; each vendor
// worker still interprets its own SDL1/SDL2 event and text ABI.
interface Modifiers {
  readonly ctrl: boolean;
  readonly shift: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
}

interface PointerInput {
  readonly phase: "down" | "move" | "up" | "cancel" | "enter" | "leave";
  readonly pointerId: number;
  readonly button: number;
  readonly clientX: number;
  readonly clientY: number;
  readonly detail?: number;
  /** Relative motion; what a guest reads while the pointer is locked. */
  readonly movementX?: number;
  readonly movementY?: number;
  readonly modifiers: Modifiers;
}

interface WheelInput {
  readonly clientX: number;
  readonly clientY: number;
  readonly deltaX?: number;
  readonly deltaY: number;
  readonly unit: "pixel" | "line" | "page";
}

interface KeyInput extends Modifiers {
  readonly kind: "down" | "up";
  readonly key: string;
  readonly code: string;
  readonly keyCode: number;
  readonly location: number;
  readonly repeat: boolean;
  readonly composing?: boolean;
}

interface DesktopPointer extends Modifiers {
  readonly phase: "down" | "move" | "up" | "cancel" | "click" | "leave";
  readonly button: "left" | "middle" | "right" | null;
  readonly x: number;
  readonly y: number;
  readonly detail: number;
}

export interface LegacyWorkerInputCanvas {
  measure(): {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  };
  focus(): unknown;
  capturePointer(id: number): unknown;
  onPointer(handler: (event: PointerInput) => void): unknown;
  onWheel(
    handler: (event: WheelInput) => { readonly type: "prevent-default" } | undefined,
  ): unknown;
  onKeyStroke(
    handler: (event: KeyInput) => { readonly type: "prevent-default" | "consume" } | undefined,
  ): unknown;
  onBlur(handler: () => void): unknown;
}

export interface LegacyWorkerInputOptions {
  /** Captured up on the Canvas, or desktop-wide up for older SDL glue. */
  readonly release: "capture" | "desktop";
  readonly clickDetail?: boolean;
  readonly wheelDeltaMode?: boolean;
  /** A press or key went down: still inside the user's gesture, the moment
   *  a guest whose sound starts later can be allowed to play it. */
  readonly onGesture?: () => void;
  readonly onDesktopPointer?: (
    handler: (event: DesktopPointer) => void,
    signal: AbortSignal,
  ) => void;
}

export function bindLegacyWorkerInput(
  canvas: LegacyWorkerInputCanvas,
  worker: { postMessage(message: unknown): void },
  options: LegacyWorkerInputOptions,
): () => void {
  if (options.release === "desktop" && !options.onDesktopPointer)
    throw new Error("Desktop release requires the desktop pointer source");
  let active = true;
  const release = new AbortController();
  const buttons = [false, false, false];
  const keys = new Map<string, KeyInput>();
  let lastPoint = {
    x: 0,
    y: 0,
    detail: 1,
    mods: { ctrl: false, shift: false, alt: false, meta: false },
  };
  const buttonsMask = () => (buttons[0] ? 1 : 0) | (buttons[1] ? 4 : 0) | (buttons[2] ? 2 : 0);
  const fraction = (x: number, y: number) => {
    const rect = canvas.measure();
    return {
      fx: rect.width ? (x - rect.left) / rect.width : 0,
      fy: rect.height ? (y - rect.top) / rect.height : 0,
    };
  };
  const sendMouse = (
    kind: string,
    x: number,
    y: number,
    button: number,
    mods: Modifiers,
    detail: number,
    dx = 0,
    dy = 0,
  ) => {
    if (!active) return;
    lastPoint = { x, y, detail, mods };
    worker.postMessage({
      type: "input",
      ev: "mouse",
      kind,
      ...fraction(x, y),
      button,
      buttons: buttonsMask(),
      ...(dx || dy ? { dx, dy } : {}),
      ...(options.clickDetail ? { detail } : {}),
      ctrl: mods.ctrl,
      shift: mods.shift,
      alt: mods.alt,
      meta: mods.meta,
    });
  };
  const sendKey = (key: KeyInput, kind: "keydown" | "keyup") => {
    if (!active) return;
    worker.postMessage({
      type: "input",
      ev: "key",
      kind,
      key: key.key,
      code: key.code,
      keyCode: key.keyCode,
      charCode: 0,
      location: key.location,
      repeat: key.repeat,
      ...(key.composing ? { composing: true } : {}),
      ctrl: key.ctrl,
      shift: key.shift,
      alt: key.alt,
      meta: key.meta,
    });
  };
  const clearHeld = () => {
    for (const [code, key] of keys) {
      sendKey(key, "keyup");
      keys.delete(code);
    }
    for (let button = 0; button < 3; button++) {
      if (!buttons[button]) continue;
      buttons[button] = false;
      sendMouse("mouseup", lastPoint.x, lastPoint.y, button, lastPoint.mods, lastPoint.detail);
    }
  };

  canvas.onPointer((point) => {
    if (!active) return;
    const detail = point.detail ?? 1;
    if (point.phase === "down") {
      options.onGesture?.();
      canvas.focus();
      if (options.release === "capture") canvas.capturePointer(point.pointerId);
      if (point.button < 3) buttons[point.button] = true;
      sendMouse("mousedown", point.clientX, point.clientY, point.button, point.modifiers, detail);
    } else if (point.phase === "move")
      sendMouse(
        "mousemove",
        point.clientX,
        point.clientY,
        0,
        point.modifiers,
        detail,
        point.movementX,
        point.movementY,
      );
    else if (options.release === "capture" && point.phase === "up") {
      if (point.button < 3) buttons[point.button] = false;
      sendMouse("mouseup", point.clientX, point.clientY, point.button, point.modifiers, detail);
    } else if (point.phase === "cancel") clearHeld();
  });

  if (options.release === "desktop")
    options.onDesktopPointer?.((point) => {
      if (!active) return;
      if (point.phase === "cancel" || point.phase === "leave") {
        clearHeld();
        return;
      }
      if (point.phase !== "up") return;
      const button =
        point.button === "left"
          ? 0
          : point.button === "middle"
            ? 1
            : point.button === "right"
              ? 2
              : -1;
      if (button < 0 || !buttons[button]) return;
      buttons[button] = false;
      sendMouse("mouseup", point.x, point.y, button, point, point.detail);
    }, release.signal);

  canvas.onWheel((wheel) => {
    if (!active) return;
    worker.postMessage({
      type: "input",
      ev: "mouse",
      kind: "wheel",
      ...fraction(wheel.clientX, wheel.clientY),
      ...(wheel.deltaX ? { deltaX: wheel.deltaX } : {}),
      deltaY: wheel.deltaY,
      ...(options.wheelDeltaMode
        ? { deltaMode: wheel.unit === "line" ? 1 : wheel.unit === "page" ? 2 : 0 }
        : {}),
    });
    return { type: "prevent-default" };
  });
  canvas.onKeyStroke((key) => {
    if (!active) return;
    if (key.kind === "down") {
      options.onGesture?.();
      keys.set(key.code, key);
    } else keys.delete(key.code);
    sendKey(key, key.kind === "down" ? "keydown" : "keyup");
    // The guest owns the keyboard while it has focus: F-keys, Escape and
    // plain chords are its controls, not desktop shortcuts. The platform
    // modifier (Command) stays the desktop's.
    return key.meta ? { type: "prevent-default" } : { type: "consume" };
  });
  canvas.onBlur(clearHeld);
  return () => {
    if (!active) return;
    clearHeld();
    active = false;
    release.abort();
  };
}
