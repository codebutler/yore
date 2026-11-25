import type {
  DesktopNativeInput,
  DesktopPointerSample,
  DesktopWheelSample,
} from "../../desktop-input-routing.ts";
import {
  cancelDomDesktopPointers,
  domDesktopInputTarget,
  domRemoteDesktopTarget,
  domRemoteDesktopPointer,
  domRemoteDesktopWheel,
  domRemoteDesktopKey,
  domRemoteDesktopText,
  domRemoteDesktopPreedit,
  domRemoteDesktopCancelComposition,
  cancelDomRemoteDesktopInput,
} from "./dom-renderer.ts";

/** DOM mechanism: let admitted events continue to native controls. A rejected
 * target never reaches its native default or its retained widget listeners. */
export function createBrowserDesktopInput(document: Document) {
  let delivering: Event | null = null;
  const source: DesktopNativeInput = {
    target() {
      if (!delivering) throw new Error("No DOM desktop input is being delivered");
      return domDesktopInputTarget(delivering);
    },
    cancelSession: cancelDomDesktopPointers,
  };
  return {
    source,
    remote: {
      target: domRemoteDesktopTarget,
      pointer: domRemoteDesktopPointer,
      wheel: domRemoteDesktopWheel,
      key: domRemoteDesktopKey,
      text: domRemoteDesktopText,
      preedit: domRemoteDesktopPreedit,
      cancelComposition: domRemoteDesktopCancelComposition,
      cancel: cancelDomRemoteDesktopInput,
    },
    attach(router: {
      pointer(sample: DesktopPointerSample): boolean;
      wheel(sample: DesktopWheelSample): boolean;
      blur(): void;
    }) {
      const view = document.defaultView;
      if (!view) throw new Error("DOM desktop requires a Window");
      const listeners: Array<[string, EventListener]> = [];
      const listen = (name: string, fn: (event: Event) => void) => {
        view.addEventListener(name, fn, true);
        listeners.push([name, fn]);
      };
      const deliver = (event: Event, route: () => boolean) => {
        const previous = delivering;
        delivering = event;
        try {
          if (!route()) {
            event.preventDefault();
            event.stopImmediatePropagation();
          }
        } finally {
          delivering = previous;
        }
      };
      for (const [name, type] of [
        ["pointerdown", "down"],
        ["pointermove", "move"],
        ["pointerup", "up"],
        ["pointercancel", "cancel"],
      ] as const)
        listen(name, (input) => {
          const event = input as PointerEvent;
          deliver(event, () =>
            router.pointer({
              type,
              x: event.clientX,
              y: event.clientY,
              pointerId: event.pointerId,
              ...(event.button >= 0 ? { button: event.button } : {}),
              buttons: event.buttons,
              modifiers: {
                shift: event.shiftKey,
                alt: event.altKey,
                ctrl: event.ctrlKey,
                meta: event.metaKey,
              },
            }),
          );
        });
      listen("wheel", (input) => {
        const event = input as WheelEvent;
        deliver(event, () =>
          router.wheel({
            x: event.clientX,
            y: event.clientY,
            deltaX: event.deltaX,
            deltaY: event.deltaY,
            unit: event.deltaMode === 1 ? "line" : event.deltaMode === 2 ? "page" : "pixel",
            lineStep: 16,
            // Ctrl marks a Chromium/Firefox trackpad pinch: keep it.
            modifiers: {
              shift: event.shiftKey,
              alt: event.altKey,
              ctrl: event.ctrlKey,
              meta: event.metaKey,
            },
          }),
        );
      });
      // Browser-generated click/contextmenu defaults follow pointerup and
      // must not bypass a modal that appeared during that sequence.
      for (const name of ["click", "dblclick", "contextmenu"])
        listen(name, (input) => {
          const event = input as MouseEvent;
          deliver(event, () =>
            router.pointer({ type: "move", x: event.clientX, y: event.clientY }),
          );
        });
      listen("blur", (event) => {
        if (event.target === view) router.blur();
      });
      return () => {
        for (const [name, fn] of listeners) view.removeEventListener(name, fn, true);
      };
    },
  };
}
