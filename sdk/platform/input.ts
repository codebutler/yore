export { DESKTOP_BACKGROUND_CHROME, isDesktopBackgroundTarget } from "./renderer/dom/chrome-hit.ts";
// Renderer-neutral browser input capabilities.
//
// Applications receive value-shaped samples and flow controls. Native event
// objects, composed-path inspection, and the browser's global listeners stay
// inside this capability host.

import type { KeyInputContext } from "./keyboard.ts";
import type { DesktopPointerSample, DesktopRightClickSample } from "./input-contract.ts";
export type { DesktopPointerSample, DesktopRightClickSample } from "./input-contract.ts";

export type Dispose = () => void;

export interface PointerSample {
  readonly pointerId: number;
  readonly button: number;
  readonly clientX: number;
  readonly clientY: number;
  readonly movementX: number;
  readonly movementY: number;
  readonly shift: boolean;
  readonly alt: boolean;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly detail: number;
  readonly pointerType: "mouse" | "touch" | "pen";
  /** True when the pointer landed on desktop chrome rather than wallpaper. */
  readonly overInteractiveChrome: boolean;
  preventDefault(): void;
  consume(): void;
}

export interface PointerStreamCtl {
  capture(): void;
}

export interface PointerStreamOpts {
  readonly capture?: boolean;
  readonly phase?: "capture";
  readonly family?: "mouse";
  readonly onDown?: (sample: PointerSample, control: PointerStreamCtl) => void;
  readonly onMove?: (sample: PointerSample) => void;
  readonly onUp?: (sample: PointerSample) => void;
  readonly onCancel?: (sample: PointerSample) => void;
  /** Fires when the pointer leaves the browser document. */
  readonly onLeave?: () => void;
  readonly onClick?: (sample: PointerSample) => void;
  readonly onContextMenu?: (sample: PointerSample) => void;
}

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

/** One host observation, before focused-control routing. Hosts classify physical
 * input; this module owns activity, saver, awareness and desktop policy. */
export type RawInputSample =
  | {
      readonly type: "pointer" | "mouse-pointer";
      readonly sample: DesktopPointerSample;
      readonly movementX: number;
      readonly movementY: number;
      preventDefault?(): void;
      consume?(): void;
    }
  | { readonly type: "wheel" }
  | { readonly type: "touch-start" }
  | { readonly type: "key"; readonly sample: KeySample }
  | { readonly type: "blur" }
  | {
      readonly type: "contextmenu";
      readonly sample: DesktopRightClickSample;
      readonly background: boolean;
      consume(): void;
    };

export interface InputObservers {
  onInput(callback: (sample: RawInputSample) => void): Dispose;
  isAppInputCaptured(): boolean;
}

let inputObservers: InputObservers | null = null;
const shields = new Set<() => boolean>();
const desktopRightClicks = new Set<(sample: DesktopRightClickSample) => void>();
const desktopContextActions = new Set<(sample: DesktopRightClickSample) => "consume" | void>();
const desktopContextRequests = new Set<
  (point: { readonly x: number; readonly y: number }) => void
>();
function requireObservers(): InputObservers {
  if (!inputObservers) throw new Error("Input observers are not bound");
  return inputObservers;
}
const observations = new Set<(sample: RawInputSample) => void>();
function observe(callback: (sample: RawInputSample) => void): Dispose {
  observations.add(callback);
  return () => {
    observations.delete(callback);
  };
}
/** Shared shield applies only to context menus, never typing, scrolling or
 * pointer releases. Hosts do not reinterpret this as an input takeover. */
export function contextMenuShielded(): boolean {
  return [...shields].some((block) => block());
}
export function bindInputObservers(host: InputObservers): Dispose {
  if (inputObservers) throw new Error("Input observers are already bound");
  inputObservers = host;
  let active = true;
  let off: Dispose;
  try {
    off = host.onInput((input) => {
      if (input.type === "contextmenu" && contextMenuShielded()) {
        input.consume();
        return;
      }
      if (input.type === "contextmenu" && input.background) {
        let handled = false;
        for (const callback of Array.from(desktopContextActions)) {
          if (desktopContextActions.has(callback) && callback(input.sample) === "consume")
            handled = true;
        }
        if (handled) {
          input.consume();
          return;
        }
        const callbacks = desktopRightClicks.size ? desktopRightClicks : desktopContextRequests;
        if (callbacks.size) input.consume();
        for (const callback of Array.from(callbacks)) callback(input.sample);
      }
      for (const callback of Array.from(observations)) {
        if (observations.has(callback)) callback(input);
      }
    });
  } catch (error) {
    inputObservers = null;
    throw error;
  }
  return () => {
    if (!active) return;
    active = false;
    inputObservers = null;
    off();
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

/** Observe all key transitions, regardless of which app element has focus. */
export function onGlobalKeys(fn: (sample: KeySample) => void): Dispose {
  return observe((input) => {
    if (input.type === "key") fn(input.sample);
  });
}

/** Fires when the browser window loses focus, allowing held input to reset. */
export function onWindowBlur(fn: () => void): Dispose {
  return observe((input) => {
    if (input.type === "blur") fn();
  });
}

/** Observe the global pointer position with the browser's passive capture listeners. */
export function onGlobalPointerPosition(
  handler: (position: { readonly x: number; readonly y: number }) => void,
): Dispose {
  return observe((input) => {
    if (input.type === "pointer" && input.sample.phase !== "up")
      handler({ x: input.sample.x, y: input.sample.y });
  });
}

/** Observe broad keyboard/pointer activity for session-idle policy. */
export function onUserActivity(handler: () => void): Dispose {
  return observe((input) => {
    if (
      (input.type === "pointer" && input.sample.phase === "move") ||
      (input.type === "key" && input.sample.kind === "down")
    )
      handler();
  });
}

/** Observe the full set of user actions that reset the shell idle timer. */
export function onIdleResetActivity(handler: () => void): Dispose {
  return observe((input) => {
    if (
      (input.type === "pointer" &&
        (input.sample.phase === "down" || input.sample.phase === "move")) ||
      input.type === "wheel" ||
      input.type === "touch-start" ||
      (input.type === "key" && input.sample.kind === "down")
    )
      handler();
  });
}

/** Observe the shell's click, typing, scroll, and touch activity. */
export function onAwarenessActivity(handler: () => void): Dispose {
  return observe((input) => {
    if (
      (input.type === "pointer" && input.sample.phase === "down") ||
      input.type === "wheel" ||
      input.type === "touch-start" ||
      (input.type === "key" && input.sample.kind === "down")
    )
      handler();
  });
}

export interface ScreensaverPointerActivity {
  readonly onMove: (movementX: number, movementY: number) => void;
  readonly onPress: () => void;
}

/** Capture the pointer activity that wakes the full-screen saver. */
export function onScreensaverPointerActivity(handlers: ScreensaverPointerActivity): Dispose {
  return observe((input) => {
    if (input.type === "pointer" && input.sample.phase === "move")
      handlers.onMove(input.movementX, input.movementY);
    else if (
      (input.type === "pointer" && input.sample.phase === "down") ||
      input.type === "wheel" ||
      input.type === "touch-start"
    )
      handlers.onPress();
  });
}

/** Suppress context menus while a full-screen takeover owns input. */
export function onContextMenuShield(shouldBlock: () => boolean): Dispose {
  shields.add(shouldBlock);
  return () => {
    shields.delete(shouldBlock);
  };
}

/** Observe the pointer anywhere on the desktop. Passive Screen.onPointer
 *  leaves host routing intact; a platform subscriber can synchronously
 *  suppress a default gesture or consume a transition. */
export function onDesktopPointer(
  fn: (sample: DesktopPointerSample) => "prevent-default" | "consume" | void,
  family: "pointer" | "mouse" = "pointer",
): Dispose {
  return observe((input) => {
    if (input.type !== (family === "pointer" ? "pointer" : "mouse-pointer")) return;
    const disposition = fn(input.sample);
    if (disposition === "consume") input.consume?.();
    else if (disposition === "prevent-default") input.preventDefault?.();
  });
}

/** The UI environment's synchronous desktop pointer capability. Browser and
 * native hosts share the same admission and disposition path. */
export function desktopPointerActionService(mouseFamilyAvailable = false) {
  return {
    subscribe: (
      fn: (sample: DesktopPointerSample) => "prevent-default" | "consume" | void,
      family: "pointer" | "mouse" = "pointer",
    ) => onDesktopPointer(fn, family === "mouse" && !mouseFamilyAvailable ? "pointer" : family),
    contextMenu: onDesktopContextMenuAction,
  };
}

/** Take right clicks on the bare desktop: fn hears each, and the desktop's
 *  menu (`onDesktopContextRequest`) does not open for it. "Bare" is the
 *  desktop's own definition (`isDesktopBackgroundTarget`), so right clicks
 *  on windows, the taskbar, icons, menus, popups and dialogs are left alone. */
export function onDesktopRightClick(fn: (sample: DesktopRightClickSample) => void): Dispose {
  desktopRightClicks.add(fn);
  return () => {
    desktopRightClicks.delete(fn);
  };
}

/** Conditionally handle a bare-desktop context menu before desktop policy. */
export function onDesktopContextMenuAction(
  fn: (sample: DesktopRightClickSample) => "consume" | void,
): Dispose {
  desktopContextActions.add(fn);
  return () => {
    desktopContextActions.delete(fn);
  };
}

/** Whether a renderer-owned application surface currently owns keyboard input. */
export function isAppInputCaptured(): boolean {
  return requireObservers().isAppInputCaptured();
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
  desktopContextRequests.add(handler);
  return () => {
    desktopContextRequests.delete(handler);
  };
}

/** Whether the browser currently has a non-empty text selection. */
export function hasSelectedText(): boolean {
  return Boolean(window.getSelection()?.toString());
}
