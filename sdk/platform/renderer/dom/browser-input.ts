import { bindInputObservers, type RawInputSample, type KeySample } from "../../input.ts";
import { keySampleFrom } from "../../browser-key-input.ts";
import { isDesktopBackgroundTarget, overInteractiveChrome } from "./chrome-hit.ts";

/** The browser's physical stream, shared by DOM and canvas desktops. Install
 * before the keyboard broker so observers see even consumed transitions. */
export function bindBrowserInput(
  document: Document = globalThis.document,
  context: {
    background?(x: number, y: number, event: Event): boolean;
    key?(sample: KeySample): KeySample;
  } = {},
): () => void {
  const view = document.defaultView;
  if (!view) throw new Error("Browser input requires a Window");
  const observers = new Set<(input: RawInputSample) => void>();
  const emit = (input: RawInputSample) => {
    for (const callback of Array.from(observers)) if (observers.has(callback)) callback(input);
  };
  const listeners: Array<[string, EventListener]> = [];
  const listen = <K extends keyof WindowEventMap>(
    type: K,
    callback: (event: WindowEventMap[K]) => void,
  ) => {
    const listener = callback as EventListener;
    view.addEventListener(type, listener, { capture: true });
    listeners.push([type, listener]);
  };
  const unbind = bindInputObservers({
    onInput(callback) {
      observers.add(callback);
      return () => {
        observers.delete(callback);
      };
    },
    isAppInputCaptured() {
      if (document.pointerLockElement) return true;
      const active = document.activeElement;
      return (
        (active?.shadowRoot?.activeElement ?? active)?.hasAttribute("data-capture-input") ?? false
      );
    },
    hasSelectedText: () => Boolean(view.getSelection()?.toString()),
  });
  const background = (event: MouseEvent) =>
    context.background?.(event.clientX, event.clientY, event) ??
    isDesktopBackgroundTarget(event.target);
  for (const [type, phase] of [
    ["pointerdown", "down"],
    ["pointermove", "move"],
    ["pointerup", "up"],
    ["pointercancel", "cancel"],
  ] as const)
    listen(type, (event: PointerEvent) => {
      emit({
        type: "pointer",
        movementX: event.movementX || 0,
        movementY: event.movementY || 0,
        preventDefault: () => {
          event.preventDefault();
        },
        consume: () => {
          event.preventDefault();
          event.stopImmediatePropagation();
        },
        sample: {
          phase,
          button: phase === "move" ? -1 : event.button,
          buttons: event.buttons,
          pointerId: event.pointerId,
          pointerType:
            event.pointerType === "mouse" ||
            event.pointerType === "touch" ||
            event.pointerType === "pen"
              ? event.pointerType
              : "unknown",
          detail: event.detail,
          x: event.clientX,
          y: event.clientY,
          overChrome: context.background ? !background(event) : overInteractiveChrome(event),
          shift: event.shiftKey,
          ctrl: event.ctrlKey,
          alt: event.altKey,
          meta: event.metaKey,
        },
      });
    });
  // Some wallpaper gestures rely on mouse compatibility events: canceling a
  // pointer transition must not silently remove their matching mouseup.
  for (const [type, phase] of [
    ["mousedown", "down"],
    ["mousemove", "move"],
    ["mouseup", "up"],
  ] as const)
    listen(type, (event: MouseEvent) => {
      emit({
        type: "mouse-pointer",
        movementX: event.movementX || 0,
        movementY: event.movementY || 0,
        preventDefault: () => {
          event.preventDefault();
        },
        consume: () => {
          event.preventDefault();
          event.stopImmediatePropagation();
        },
        sample: {
          phase,
          button: phase === "move" ? -1 : event.button,
          buttons: event.buttons,
          pointerId: 1,
          pointerType: "mouse",
          detail: event.detail,
          x: event.clientX,
          y: event.clientY,
          overChrome: context.background ? !background(event) : overInteractiveChrome(event),
          shift: event.shiftKey,
          ctrl: event.ctrlKey,
          alt: event.altKey,
          meta: event.metaKey,
        },
      });
    });
  // A click is its own browser event. Deriving it from pointerup would also
  // report drag releases as clicks and would lose the exact event that a
  // desktop game may consume before its target receives it.
  listen("click", (event: MouseEvent) => {
    emit({
      type: "pointer",
      movementX: 0,
      movementY: 0,
      preventDefault: () => {
        event.preventDefault();
      },
      consume: () => {
        event.preventDefault();
        event.stopImmediatePropagation();
      },
      sample: {
        phase: "click",
        button: event.button,
        buttons: event.buttons,
        pointerId: 1,
        pointerType: "mouse",
        detail: event.detail,
        x: event.clientX,
        y: event.clientY,
        overChrome: context.background ? !background(event) : overInteractiveChrome(event),
        shift: event.shiftKey,
        ctrl: event.ctrlKey,
        alt: event.altKey,
        meta: event.metaKey,
      },
    });
  });
  const leave = (event: MouseEvent) => {
    emit({
      type: "pointer",
      movementX: 0,
      movementY: 0,
      sample: {
        phase: "leave",
        button: -1,
        buttons: event.buttons,
        pointerId: 1,
        pointerType: "mouse",
        detail: event.detail,
        x: event.clientX,
        y: event.clientY,
        overChrome: false,
        shift: event.shiftKey,
        ctrl: event.ctrlKey,
        alt: event.altKey,
        meta: event.metaKey,
      },
    });
  };
  document.addEventListener("mouseleave", leave, true);
  // Touch contact is a distinct host observation. Keep it even where a browser
  // also sends pointerdown: legacy idle, awareness and saver all observed both.
  listen("touchstart", () => {
    emit({ type: "touch-start" });
  });
  listen("wheel", () => {
    emit({ type: "wheel" });
  });
  for (const [type, kind] of [
    ["keydown", "down"],
    ["keyup", "up"],
  ] as const)
    listen(type, (event: KeyboardEvent) => {
      const sample = keySampleFrom(event, kind);
      emit({ type: "key", sample: context.key?.(sample) ?? sample });
    });
  listen("blur", (event) => {
    if (event.target === view) emit({ type: "blur" });
  });
  listen("contextmenu", (event: MouseEvent) => {
    emit({
      type: "contextmenu",
      background: background(event),
      sample: {
        x: event.clientX,
        y: event.clientY,
        shift: event.shiftKey,
        ctrl: event.ctrlKey,
        alt: event.altKey,
        meta: event.metaKey,
      },
      consume() {
        event.preventDefault();
        event.stopImmediatePropagation();
      },
    });
  });
  return () => {
    document.removeEventListener("mouseleave", leave, true);
    for (const [type, listener] of listeners) view.removeEventListener(type, listener, true);
    unbind();
    observers.clear();
  };
}
