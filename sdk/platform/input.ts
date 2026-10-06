// Renderer-neutral browser input capabilities.
//
// Applications receive value-shaped samples and flow controls. Native event
// objects, composed-path inspection, and the browser's global listeners stay
// inside this capability host.

import type {
  PointerSample,
  PointerStreamCtl,
  PointerStreamOpts,
} from "./renderer/pointer-stream-contract.ts";
import type { KeyInputContext } from "./keyboard.ts";

export type Dispose = () => void;
export type {
  PointerSample,
  PointerStreamCtl,
  PointerStreamOpts,
} from "./renderer/pointer-stream-contract.ts";

export interface KeySample {
  readonly kind: "down" | "up";
  readonly key: string;
  readonly code: string;
  readonly keyCode: number;
  readonly location: number;
  readonly repeat: boolean;
  readonly shift: boolean;
  readonly alt: boolean;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly inText: boolean;
  /** Whether the transition landed on a renderer-owned local control. */
  readonly inLocalControl?: boolean;
  /** Whether it landed in a MULTI-LINE text control (a textarea, a code or
   *  rich-text editor), where Enter types a new line rather than accepting
   *  the surrounding dialog. */
  readonly inMultilineText?: boolean;
  readonly composing: boolean;
  preventDefault(): void;
  /** Stop lower semantic/native routing without suppressing the browser default. */
  stopPropagation?(): void;
  consume(): void;
}

/** Observations of actual host input, before focused-control routing. */
export interface InputObservers {
  onUserActivity(callback: () => void): Dispose;
  onIdleResetActivity(callback: () => void): Dispose;
  onAwarenessActivity(callback: () => void): Dispose;
  onGlobalKeys(callback: (sample: KeySample) => void): Dispose;
  onWindowBlur(callback: () => void): Dispose;
  onGlobalPointerPosition(
    callback: (position: { readonly x: number; readonly y: number }) => void,
  ): Dispose;
  isAppInputCaptured(): boolean;
}
let inputObservers: InputObservers | null = null;
export function bindInputObservers(host: InputObservers): Dispose {
  if (inputObservers) throw new Error("Input observers are already bound");
  inputObservers = host;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (inputObservers === host) inputObservers = null;
  };
}

export function eventInText(event: Event): boolean {
  return targetInText(event.composedPath()[0] ?? event.target);
}

function targetInText(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT") {
    return true;
  }
  return target instanceof HTMLElement && target.isContentEditable;
}

/** A textarea or a contentEditable host (CodeMirror, the rich-text editor):
 *  somewhere Enter inserts a line. */
export function eventInMultilineText(event: Event): boolean {
  return targetInMultilineText(event.composedPath()[0] ?? event.target);
}

function targetInMultilineText(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.tagName === "TEXTAREA") return true;
  return target instanceof HTMLElement && target.isContentEditable;
}

/** Resolve browser target context from the one path captured for initial routing. */
export function keyContextFromPath(
  event: KeyboardEvent,
  path: readonly EventTarget[],
): KeyInputContext {
  return Object.freeze({
    inText: targetInText(path[0] ?? event.target),
    inMultilineText: targetInMultilineText(path[0] ?? event.target),
    inLocalControl: path.some(
      (node) => node instanceof Element && node.hasAttribute("data-yore-local-keys"),
    ),
  });
}

/** Convert one native transition using context already selected by its owner. */
export function keySampleWithContextFrom(
  event: KeyboardEvent,
  kind: "down" | "up",
  context: KeyInputContext,
): KeySample {
  return {
    kind,
    key: event.key,
    code: event.code,
    keyCode: event.keyCode,
    location: event.location,
    repeat: event.repeat,
    shift: event.shiftKey,
    alt: event.altKey,
    ctrl: event.ctrlKey,
    meta: event.metaKey,
    ...context,
    composing: event.isComposing,
    preventDefault: () => event.preventDefault(),
    stopPropagation: () => event.stopPropagation(),
    consume: () => {
      event.preventDefault();
      event.stopPropagation();
    },
  };
}

export function keySampleFrom(event: KeyboardEvent, kind: "down" | "up"): KeySample {
  const path = event.composedPath();
  return keySampleWithContextFrom(event, kind, keyContextFromPath(event, path));
}

export function overInteractiveChrome(event: Event): boolean {
  return event.composedPath().some((node) => {
    if (!(node instanceof Element)) return false;
    const tag = node.tagName.toLowerCase();
    return (
      node.classList.contains("yore-window") ||
      node.id === "yore-taskbar" ||
      node.classList.contains("yore-desktop-icon") ||
      tag === "a" ||
      tag === "button" ||
      tag === "input" ||
      tag === "textarea" ||
      tag === "select" ||
      tag === "label"
    );
  });
}

export function pointerSampleFrom(event: MouseEvent): PointerSample {
  const pointer = event as PointerEvent;
  const pointerType =
    pointer.pointerType === "touch" || pointer.pointerType === "pen"
      ? pointer.pointerType
      : "mouse";
  return {
    pointerId: typeof pointer.pointerId === "number" ? pointer.pointerId : -1,
    button: event.button,
    clientX: event.clientX,
    clientY: event.clientY,
    movementX: pointer.movementX || 0,
    movementY: pointer.movementY || 0,
    shift: event.shiftKey,
    alt: event.altKey,
    ctrl: event.ctrlKey,
    meta: event.metaKey,
    detail: event.detail,
    pointerType,
    overInteractiveChrome: overInteractiveChrome(event),
    preventDefault: () => event.preventDefault(),
    consume: () => {
      event.preventDefault();
      event.stopPropagation();
    },
  };
}

const NOOP_STREAM_CTL: PointerStreamCtl = { capture: () => {} };

/** Observe all key transitions, regardless of which app element has focus. */
export function onGlobalKeys(fn: (sample: KeySample) => void): Dispose {
  if (inputObservers) return inputObservers.onGlobalKeys(fn);
  if (typeof window === "undefined") return () => {};
  const down = (event: Event) => fn(keySampleFrom(event as KeyboardEvent, "down"));
  const up = (event: Event) => fn(keySampleFrom(event as KeyboardEvent, "up"));
  window.addEventListener("keydown", down, true);
  window.addEventListener("keyup", up, true);
  return () => {
    window.removeEventListener("keydown", down, true);
    window.removeEventListener("keyup", up, true);
  };
}

/** Observe pointer activity that is not owned by one app element. */
export function onGlobalPointerStream(opts: PointerStreamOpts): Dispose {
  const disposers: Dispose[] = [];
  const bind = (
    target: Window | Document,
    type: string,
    fn: (sample: PointerSample) => void,
    capture: boolean,
  ) => {
    const listener = (event: Event) => fn(pointerSampleFrom(event as MouseEvent));
    target.addEventListener(type, listener, capture);
    disposers.push(() => target.removeEventListener(type, listener, capture));
  };
  const capturePhase = opts.phase === "capture";
  const host: Window | Document = capturePhase ? document : window;
  const mouse = opts.family === "mouse";
  if (opts.onDown) {
    const onDown = opts.onDown;
    bind(
      host,
      mouse ? "mousedown" : "pointerdown",
      (sample) => onDown(sample, NOOP_STREAM_CTL),
      capturePhase,
    );
  }
  if (opts.onMove) bind(host, mouse ? "mousemove" : "pointermove", opts.onMove, capturePhase);
  if (opts.onUp) bind(host, mouse ? "mouseup" : "pointerup", opts.onUp, capturePhase);
  if (opts.onCancel) bind(host, "pointercancel", opts.onCancel, capturePhase);
  if (opts.onLeave) {
    const onLeave = opts.onLeave;
    document.addEventListener("mouseleave", onLeave, capturePhase);
    disposers.push(() => document.removeEventListener("mouseleave", onLeave, capturePhase));
  }
  if (opts.onClick) bind(document, "click", opts.onClick, true);
  if (opts.onContextMenu) bind(document, "contextmenu", opts.onContextMenu, true);
  return () => {
    for (const dispose of disposers) dispose();
  };
}

/** Fires when the browser window loses focus, allowing held input to reset. */
export function onWindowBlur(fn: () => void): Dispose {
  if (inputObservers) return inputObservers.onWindowBlur(fn);
  if (typeof window === "undefined") return () => {};
  window.addEventListener("blur", fn);
  return () => window.removeEventListener("blur", fn);
}

/** Observe the global pointer position with the browser's passive capture listeners. */
export function onGlobalPointerPosition(
  handler: (position: { readonly x: number; readonly y: number }) => void,
): Dispose {
  if (inputObservers) return inputObservers.onGlobalPointerPosition(handler);
  // No page (a headless test importing a module that tracks the pointer): nothing moves.
  if (typeof window === "undefined") return () => {};
  const track = (event: PointerEvent) => handler({ x: event.clientX, y: event.clientY });
  const options: AddEventListenerOptions = { capture: true, passive: true };
  window.addEventListener("pointermove", track, options);
  window.addEventListener("pointerdown", track, options);
  return () => {
    window.removeEventListener("pointermove", track, options);
    window.removeEventListener("pointerdown", track, options);
  };
}

/** Observe broad keyboard/pointer activity for session-idle policy. */
export function onUserActivity(handler: () => void): Dispose {
  if (inputObservers) return inputObservers.onUserActivity(handler);
  if (typeof document === "undefined") return () => {};
  const options: AddEventListenerOptions = { passive: true };
  document.addEventListener("mousemove", handler, options);
  document.addEventListener("keydown", handler, options);
  return () => {
    document.removeEventListener("mousemove", handler, options);
    document.removeEventListener("keydown", handler, options);
  };
}

/** Observe the full set of user actions that reset the shell idle timer. */
export function onIdleResetActivity(handler: () => void): Dispose {
  if (inputObservers) return inputObservers.onIdleResetActivity(handler);
  if (typeof window === "undefined") return () => {};
  const options: AddEventListenerOptions = { capture: true, passive: true };
  const types = ["pointermove", "pointerdown", "wheel", "touchstart", "keydown"] as const;
  for (const type of types) window.addEventListener(type, handler, options);
  return () => {
    for (const type of types) window.removeEventListener(type, handler, options);
  };
}

/** Observe the shell's click, typing, scroll, and touch activity. */
export function onAwarenessActivity(handler: () => void): Dispose {
  if (inputObservers) return inputObservers.onAwarenessActivity(handler);
  if (typeof document === "undefined") return () => {};
  const options: AddEventListenerOptions = { passive: true };
  const types = ["pointerdown", "keydown", "wheel", "touchstart"] as const;
  for (const type of types) document.addEventListener(type, handler, options);
  return () => {
    for (const type of types) document.removeEventListener(type, handler, options);
  };
}

export interface ScreensaverPointerActivity {
  readonly onMove: (movementX: number, movementY: number) => void;
  readonly onPress: () => void;
}

/** Capture the pointer activity that wakes the full-screen saver. */
export function onScreensaverPointerActivity(handlers: ScreensaverPointerActivity): Dispose {
  if (typeof window === "undefined") return () => {};
  const options: AddEventListenerOptions = { capture: true, passive: true };
  const onMove = (event: PointerEvent) =>
    handlers.onMove(event.movementX || 0, event.movementY || 0);
  const onPress = () => handlers.onPress();
  window.addEventListener("pointermove", onMove, options);
  window.addEventListener("pointerdown", onPress, options);
  window.addEventListener("wheel", onPress, options);
  window.addEventListener("touchstart", onPress, options);
  return () => {
    window.removeEventListener("pointermove", onMove, options);
    window.removeEventListener("pointerdown", onPress, options);
    window.removeEventListener("wheel", onPress, options);
    window.removeEventListener("touchstart", onPress, options);
  };
}

/** Suppress context menus while a full-screen takeover owns input. */
export function onContextMenuShield(shouldBlock: () => boolean): Dispose {
  if (typeof window === "undefined") return () => {};
  const guard = (event: Event) => {
    if (!shouldBlock()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  window.addEventListener("contextmenu", guard, true);
  return () => window.removeEventListener("contextmenu", guard, true);
}

/** Whether a renderer-owned application surface currently owns keyboard input. */
export function isAppInputCaptured(): boolean {
  if (inputObservers) return inputObservers.isAppInputCaptured();
  if (typeof document === "undefined") return false;
  if (document.pointerLockElement) return true;
  const host = document.activeElement;
  if (!host) return false;
  const deep = host.shadowRoot?.activeElement ?? host;
  return deep.hasAttribute("data-capture-input");
}

/** Install the mobile long-press gesture that emits the platform context-menu action. */
export function installLongPressContextMenu(holdMs = 500, moveTolerancePx = 8): Dispose {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let startX = 0;
  let startY = 0;
  let target: EventTarget | null = null;
  let pointerId: number | null = null;

  const cancel = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    target = null;
    pointerId = null;
  };
  const down = (event: PointerEvent): void => {
    if (event.pointerType !== "touch" || (event.button !== 0 && event.button !== -1)) return;
    cancel();
    startX = event.clientX;
    startY = event.clientY;
    target = event.target;
    pointerId = event.pointerId;
    timer = setTimeout(() => {
      timer = null;
      if (!target) return;
      target.dispatchEvent(
        new PointerEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: startX,
          clientY: startY,
          pointerType: "touch",
          button: 2,
        }),
      );
      target = null;
      pointerId = null;
    }, holdMs);
  };
  const move = (event: PointerEvent): void => {
    if (pointerId === null || event.pointerId !== pointerId) return;
    const dx = event.clientX - startX;
    const dy = event.clientY - startY;
    if (dx * dx + dy * dy > moveTolerancePx * moveTolerancePx) cancel();
  };
  document.addEventListener("pointerdown", down, true);
  document.addEventListener("pointermove", move, true);
  document.addEventListener("pointerup", cancel, true);
  document.addEventListener("pointercancel", cancel, true);
  document.addEventListener("contextmenu", cancel, true);
  return () => {
    cancel();
    document.removeEventListener("pointerdown", down, true);
    document.removeEventListener("pointermove", move, true);
    document.removeEventListener("pointerup", cancel, true);
    document.removeEventListener("pointercancel", cancel, true);
    document.removeEventListener("contextmenu", cancel, true);
  };
}

/** Chrome that owns its own pointer stream. Empty-desktop gestures (context
 *  menu, rubber-band) listen on `document` because permanent html-canvas
 *  hosts punch `pointer-events: none` through `.yore-desktop` so window hosts
 *  stay clickable — the wallpaper canvas or screen host is the actual target. */
export const DESKTOP_BACKGROUND_CHROME =
  ".yore-window, #yore-taskbar, #yore-start-menu, .yore-desktop-icon, .yore-surface, " +
  ".yore-context-menu, .yore-popup, a, button, input, textarea, select, label, " +
  "dialog.yore-dialog-sheet, .yore-dialog-sheet-dim";

export function isDesktopBackgroundTarget(target: EventTarget | null): boolean {
  if (target == null || typeof target !== "object" || !("closest" in target)) return true;
  const closest = (target as { closest: (selector: string) => unknown }).closest;
  return typeof closest !== "function" || !closest.call(target, DESKTOP_BACKGROUND_CHROME);
}

/** Observe context-menu requests that land on the desktop background itself. */
export function onDesktopContextRequest(
  handler: (point: { readonly x: number; readonly y: number }) => void,
): Dispose {
  if (typeof document === "undefined") return () => {};
  const listener = (event: MouseEvent): void => {
    if (!isDesktopBackgroundTarget(event.target)) return;
    event.preventDefault();
    handler({ x: event.clientX, y: event.clientY });
  };
  document.addEventListener("contextmenu", listener);
  return () => document.removeEventListener("contextmenu", listener);
}

/** Whether the browser currently has a non-empty text selection. */
export function hasSelectedText(): boolean {
  return Boolean(window.getSelection()?.toString());
}
