// The desktop's picture worker: a painter worker with no program in it. It
// holds the surfaces of every canvas that shows a retained picture
// (PictureCommand[]) but has no drawing thread of its own — a Shape, Line or
// PictureBox at design time in Wrench or Slide, or under a main-thread VM
// (Help's examples) — and draws each picture with CanvasKit when it changes.
// The page's side is sdk/gui/internal/picture-thread.ts: one of these for the
// whole page, however many canvases, so a designer full of shapes costs one
// CanvasKit, not one each.

import { servePainterWorker } from "./painter-worker-runtime.ts";

// Pictures are drawn by the surface host as they arrive; there is no
// program here to run an Update or a Paint, or to hear a message.
servePainterWorker({ update() {}, paint() {}, message() {} });
