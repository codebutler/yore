// pointer-stream.ts — a pointer gesture as one options bag (down, move, up,
// cancel, click, right-click), with the sample flattened, for TypeScript
// gesture code: engine canvases (the emulators, Wine, Executor), Brush's
// canvas, Atlas's map, the toy games, the Artboard's handles.
//
// It is an adapter over Widget's own pointer events — `onPointer`,
// `onClick`, `onRightClick` and `capturePointer` — which Wren programs use
// directly; nothing here reaches the renderer. It is not a Wren service and
// toolkit.ts does not export it (as canvas-surface.ts). New code uses the
// Widget events; this module shrinks as its callers move onto them.

import type {
  PointerSample as StreamPointerSample,
  PointerStreamOpts,
} from "../platform/renderer/pointer-stream-contract.ts";
import type { WidgetEventResponse } from "../platform/renderer/types.ts";
import type { PointerSample } from "./internal/widgets/widget.ts";
import type { Widget } from "./internal/widgets/widget.ts";

export type { StreamPointerSample as PointerStreamSample, PointerStreamOpts };

/**
 * Wires a pointer gesture onto `widget`: `onDown` (with `capture()`),
 * `onMove`, `onUp`, `onCancel`, `onClick` and `onContextMenu`, each given a
 * flat sample whose `preventDefault()`/`consume()` answer the event.
 * `capture: true` captures the pointer on every press. Returns the widget.
 */
export function pointerStream<W extends Widget>(widget: W, options: PointerStreamOpts): W {
  const sample = (
    event: PointerSample,
    request: (response: WidgetEventResponse) => void,
  ): StreamPointerSample => ({
    pointerId: event.pointerId,
    button: event.button,
    clientX: event.clientX,
    clientY: event.clientY,
    movementX: event.movementX,
    movementY: event.movementY,
    shift: event.modifiers.shift,
    alt: event.modifiers.alt,
    ctrl: event.modifiers.ctrl,
    meta: event.modifiers.meta,
    detail: event.detail ?? 1,
    pointerType: event.pointerType === "unknown" ? "mouse" : event.pointerType,
    overInteractiveChrome: false,
    preventDefault: () => request({ type: "prevent-default" }),
    consume: () => request({ type: "consume" }),
  });
  widget.onPointer((event) => {
    let response: WidgetEventResponse | undefined;
    const pointer = sample(event, (next) => {
      response = next;
    });
    if (event.phase === "down") {
      if (options.capture) widget.capturePointer(event.pointerId);
      options.onDown?.(pointer, { capture: () => widget.capturePointer(event.pointerId) });
    } else if (event.phase === "move") options.onMove?.(pointer);
    else if (event.phase === "up") options.onUp?.(pointer);
    else if (event.phase === "cancel") options.onCancel?.(pointer);
    return response;
  });
  if (options.onClick) {
    widget.onClick((event) => {
      let response: WidgetEventResponse | undefined;
      options.onClick?.({
        pointerId: 0,
        button: 0,
        clientX: event.x,
        clientY: event.y,
        movementX: 0,
        movementY: 0,
        shift: event.shift,
        alt: event.alt,
        ctrl: event.ctrl,
        meta: event.meta,
        detail: 1,
        pointerType: "mouse",
        overInteractiveChrome: false,
        preventDefault: () => {
          response = { type: "prevent-default" };
        },
        consume: () => {
          response = { type: "consume" };
        },
      });
      if (response?.type === "prevent-default") event.preventDefault();
      if (response?.type === "consume") event.consume();
    });
  }
  if (options.onContextMenu) {
    widget.onRightClick((event) => {
      let response: WidgetEventResponse | undefined;
      options.onContextMenu?.({
        pointerId: 0,
        button: 2,
        clientX: event.x,
        clientY: event.y,
        movementX: 0,
        movementY: 0,
        shift: event.modifiers.shift,
        alt: event.modifiers.alt,
        ctrl: event.modifiers.ctrl,
        meta: event.modifiers.meta,
        detail: 1,
        pointerType: "mouse",
        overInteractiveChrome: false,
        preventDefault: () => {
          response = { type: "prevent-default" };
        },
        consume: () => {
          response = { type: "consume" };
        },
      });
      return response ?? { type: "prevent-default" };
    });
  }
  return widget;
}
