// Where a press on a window's frame goes when the frame is a borderless OS
// window of its own (a standalone app) and the OS moves the window from the
// titlebar and resizes it from the edges and the grip. That is a measurement
// mode only (`YORE_NATIVE_OS_DRAG=1`): by default Yore moves and resizes the
// window itself, so no AppKit tracking loop runs. Everything is read from the
// laid-out frame, so a compact or utility titlebar, a toolbar or a rolled-up
// window answers with its own geometry.

import type { Window } from "../widgets/window.ts";
import type { WidgetNode } from "../../widget-kernel.ts";
import { windowFrameNode } from "./frame-node.ts";
import { WinButton } from "./frame-button.ts";
import { WindowResizeHandle } from "./resize-handle.ts";
import { WindowTitle } from "./title.ts";
import { WindowTitleBar } from "./title-bar.ts";
import { Widget } from "../widgets/widget.ts";
import { WINDOW_RESIZE_EDGE_BAND } from "../../../platform/renderer/window-resize.ts";

/** A resizing edge or corner of a window. */
export type FrameResizeEdge =
  | "top-left"
  | "top"
  | "top-right"
  | "right"
  | "bottom-right"
  | "bottom"
  | "bottom-left"
  | "left";

/** One region of a frame, in points from its top-left corner. */
export interface FrameHitRegion {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly kind: "drag" | "normal" | FrameResizeEdge;
}

/** How far into the frame its resizing edges reach, in points: where the
 *  renderer's own edge resize starts too. */
const EDGE = WINDOW_RESIZE_EDGE_BAND;

/**
 * The frame's hit regions, first match wins: the resizing corners, edges and
 * grip (unless the frame cannot resize); then the caption buttons and the
 * title, which stay presses on the frame (the title opens the Command
 * Palette); then the titlebar, which drags the window. Elsewhere is normal.
 */
export function frameHitRegions(win: Window): FrameHitRegion[] {
  const frame = windowFrameNode(win);
  const origin = frame.measureLayout();
  const width = origin.width;
  const height = origin.height;
  const bar: WindowTitleBar[] = [];
  const controls: WidgetNode[] = [];
  const grips: WindowResizeHandle[] = [];
  const walk = (node: WidgetNode) => {
    // The window's content is the app's: a window frame drawn there (a form
    // designer's picture of a window) is not this frame's chrome.
    if (node === win || (node instanceof Widget && node.isHidden())) return;
    if (node instanceof WindowTitleBar) bar.push(node);
    else if (node instanceof WinButton || node instanceof WindowTitle) controls.push(node);
    else if (node instanceof WindowResizeHandle) grips.push(node);
    for (const child of node.childNodes) walk(child);
  };
  walk(frame);
  const place = (node: WidgetNode, kind: FrameHitRegion["kind"]): FrameHitRegion => {
    const rect = node.measureLayout();
    return {
      x: rect.left - origin.left,
      y: rect.top - origin.top,
      width: rect.width,
      height: rect.height,
      kind,
    };
  };
  const regions: FrameHitRegion[] = [];
  if (grips.length) {
    const far = (size: number) => Math.max(0, size - EDGE);
    const inner = (size: number) => Math.max(0, size - 2 * EDGE);
    regions.push(
      { x: 0, y: 0, width: EDGE, height: EDGE, kind: "top-left" },
      { x: far(width), y: 0, width: EDGE, height: EDGE, kind: "top-right" },
      { x: 0, y: far(height), width: EDGE, height: EDGE, kind: "bottom-left" },
      { x: far(width), y: far(height), width: EDGE, height: EDGE, kind: "bottom-right" },
      ...grips.map((grip) => place(grip, "bottom-right")),
      { x: EDGE, y: 0, width: inner(width), height: EDGE, kind: "top" },
      { x: far(width), y: EDGE, width: EDGE, height: inner(height), kind: "right" },
      { x: EDGE, y: far(height), width: inner(width), height: EDGE, kind: "bottom" },
      { x: 0, y: EDGE, width: EDGE, height: inner(height), kind: "left" },
    );
  }
  for (const control of controls) regions.push(place(control, "normal"));
  for (const titlebar of bar) regions.push(place(titlebar, titlebar.drags ? "drag" : "normal"));
  return regions;
}

/** Whether the frame can be resized by its user (it has a resize grip). */
export function frameResizes(win: Window): boolean {
  const walk = (node: WidgetNode): boolean =>
    node !== win && (node instanceof WindowResizeHandle || node.childNodes.some(walk));
  return walk(windowFrameNode(win));
}
