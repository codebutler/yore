import { isDesktopBackgroundTarget } from "./renderer/dom/chrome-hit.ts";
export { DESKTOP_BACKGROUND_CHROME, isDesktopBackgroundTarget } from "./renderer/dom/chrome-hit.ts";
import { overInteractiveChrome } from "./renderer/dom/chrome-hit.ts";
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
  onScreensaverPointerActivity?(handlers: ScreensaverPointerActivity): Dispose;
  onContextMenuShield?(shouldBlock: () => boolean): Dispose;
  onUserActivity(callback: () => void): Dispose;
  onIdleResetActivity(callback: () => void): Dispose;
  onAwarenessActivity(callback: () => void): Dispose;
  onGlobalKeys(callback: (sample: KeySample) => void): Dispose;
  onWindowBlur(callback: () => void): Dispose;
  onGlobalPointerPosition(
    callback: (position: { readonly x: number; readonly y: number }) => void,
  ): Dispose;
  isAppInputCaptured(): boolean;
  onDesktopPointer?(callback: (sample: DesktopPointerSample) => void): Dispose;
  onDesktopRightClick?(callback: (sample: DesktopRightClickSample) => void): Dispose;
}

/** One pointer press, release or move anywhere on the desktop. */
export interface DesktopPointerSample {
  readonly phase: "down" | "move" | "up";
  /** The button that went down or up (0 left, 1 middle, 2 right); -1 for a move. */
  readonly button: number;
  /** The buttons held, as bits (1 left, 2 right, 4 middle). */
  readonly buttons: number;
  readonly x: number;
  readonly y: number;
  /** Over a window, the taskbar, an icon or a control, not the bare desktop. */
  readonly overChrome: boolean;
  readonly shift: boolean;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
}

/** A right click on the bare desktop (not over a window, the taskbar, an
 *  icon, a menu, a popup or a dialog). */
export interface DesktopRightClickSample {
  readonly x: number;
  readonly y: number;
  readonly shift: boolean;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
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
  if (inputObservers?.onScreensaverPointerActivity)
    return inputObservers.onScreensaverPointerActivity(handlers);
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
  if (inputObservers?.onContextMenuShield) return inputObservers.onContextMenuShield(shouldBlock);
  if (typeof window === "undefined") return () => {};
  const guard = (event: Event) => {
    if (!shouldBlock()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  window.addEventListener("contextmenu", guard, true);
  return () => window.removeEventListener("contextmenu", guard, true);
}

/** Observe the pointer anywhere on the desktop: what a game playing over
 *  the desktop with its layer pointer-transparent watches (B4 of the
 *  game-rewrite readiness plan; sdk/system/screen.ts's onPointer). Passive
 *  capture listeners: nothing is taken from the windows, icons and taskbar
 *  beneath. */
export function onDesktopPointer(fn: (sample: DesktopPointerSample) => void): Dispose {
  if (inputObservers?.onDesktopPointer) return inputObservers.onDesktopPointer(fn);
  // No page (a headless test): nothing moves.
  if (typeof window === "undefined") return () => {};
  const options: AddEventListenerOptions = { capture: true, passive: true };
  const listen = (type: string, phase: DesktopPointerSample["phase"]): Dispose => {
    const listener = (event: Event) => {
      const e = event as PointerEvent;
      fn({
        phase,
        button: phase === "move" ? -1 : e.button,
        buttons: e.buttons,
        x: e.clientX,
        y: e.clientY,
        overChrome: overInteractiveChrome(e),
        shift: e.shiftKey,
        ctrl: e.ctrlKey,
        alt: e.altKey,
        meta: e.metaKey,
      });
    };
    window.addEventListener(type, listener, options);
    return () => window.removeEventListener(type, listener, options);
  };
  const disposers = [
    listen("pointerdown", "down"),
    listen("pointermove", "move"),
    listen("pointerup", "up"),
  ];
  return () => {
    for (const dispose of disposers) dispose();
  };
}

/** Take right clicks on the bare desktop: fn hears each, and the desktop's
 *  menu (`onDesktopContextRequest`) does not open for it. "Bare" is the
 *  desktop's own definition (`isDesktopBackgroundTarget`), so right clicks
 *  on windows, the taskbar, icons, menus, popups and dialogs are left alone. */
export function onDesktopRightClick(fn: (sample: DesktopRightClickSample) => void): Dispose {
  if (inputObservers?.onDesktopRightClick) return inputObservers.onDesktopRightClick(fn);
  if (typeof document === "undefined") return () => {};
  const listener = (event: MouseEvent): void => {
    if (!isDesktopBackgroundTarget(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    fn({
      x: event.clientX,
      y: event.clientY,
      shift: event.shiftKey,
      ctrl: event.ctrlKey,
      alt: event.altKey,
      meta: event.metaKey,
    });
  };
  document.addEventListener("contextmenu", listener, true);
  return () => document.removeEventListener("contextmenu", listener, true);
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
