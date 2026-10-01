// Teapot view — one retained Canvas filling the window, handed to the render
// worker on show. The view owns the canvas + pointer wiring only; the worker
// lifecycle (spawn, transfer, resize, teardown) lives in index.ts.

import { Canvas, EmptyState, windowColor, type Window } from "../../sdk/gui/toolkit.ts";
import { effect } from "../../sdk/std/signal.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import { onCanvasWorkerFrameDue } from "../../sdk/gui/canvas-surface.ts";
import { pointerStream } from "../../sdk/gui/pointer-stream.ts";

export interface TeapotViewOpts {
  /** A left-button drag moved by (dx, dy) CSS pixels. */
  onOrbit: (dx: number, dy: number) => void;
  /** The canvas's CSS box changed. */
  onResize: (width: number, height: number) => void;
  /** Frame callback: the next display frame is starting, so draw the next one.
   *  A pacing signal, not proof the previous frame reached the screen. */
  onFrameDue: () => void;
}

export interface TeapotViewHandle {
  root: Window;
  canvas: Canvas;
  /** Run `fn` with whether anyone can see the window, now and on each change. */
  onSuspendedChange: (fn: (suspended: boolean) => void) => void;
  /** Show (or clear, with null) the "no WebGL" placeholder over the canvas. */
  setError: (message: string | null) => void;
}

function teapotView(cx: ViewCx, opts: TeapotViewOpts): TeapotViewHandle {
  let dragging = false;
  const canvas = onCanvasWorkerFrameDue(
    pointerStream(
      new Canvas()
        .fill()
        .display("block")
        .tabIndex(-1)
        .noOutline()
        // The worker's GL context is created with alpha: false.
        .opaque()
        .cursor("grab"),
      {
        capture: true,
        onDown: (s) => {
          if (s.button !== 0) return;
          dragging = true;
          s.preventDefault();
        },
        onMove: (s) => {
          if (dragging) opts.onOrbit(s.movementX, s.movementY);
        },
        onUp: () => {
          dragging = false;
        },
        onCancel: () => {
          dragging = false;
        },
      },
    ).onResize(({ width, height }) => opts.onResize(width, height)),
    opts.onFrameDue,
  );

  const error = new EmptyState().hidden();
  const root = cx.window;
  root.flexCol().fill().p(0).relative().clip().background(windowColor()).child(canvas).child(error);

  return {
    root,
    canvas,
    onSuspendedChange: (fn) => {
      root.own(effect(() => fn(root.suspended.get())));
    },
    setError: (message) => {
      if (message === null) {
        error.hidden();
        return;
      }
      error.text(message).hidden(false);
    },
  };
}

export function buildTeapotView(window: Window, opts: TeapotViewOpts): TeapotViewHandle {
  return mountView(window, (cx) => teapotView(cx, opts));
}
