// Taskbar hover previews — a live thumbnail of the window above its task
// button. The button and popover are toolkit widgets; only window capture
// crosses the existing html-canvas boundary.

import { hostsEnabled, captureWindow } from "../html-canvas.ts";
import {
  Canvas,
  Span,
  Surface,
  foregroundColor,
  rgbColor,
  windowColor,
} from "../../sdk/gui/toolkit.ts";
import type { Widget } from "../../sdk/gui/toolkit.ts";
import { taskbarEdge } from "./edge.ts";

const HOVER_DELAY = 320;
const MAX_W = 240;
const MAX_H = 160;

type PreviewAnchor = Pick<Widget, "rect" | "onHoverChange" | "onClick" | "own">;

class PreviewSurface extends Surface {
  constructor() {
    super({ shadow: false });
    this.fixed().z(1000);
  }
}

function paintThumb(
  thumbnail: Canvas,
  cap: { canvas: HTMLCanvasElement; rect: { width: number; height: number } },
) {
  const sw = cap.canvas.width;
  const sh = cap.canvas.height;
  const cssW = cap.rect.width;
  const cssH = cap.rect.height;
  const scale = Math.min(MAX_W / cssW, MAX_H / cssH, 1);
  const dpr = window.devicePixelRatio || 1;
  const tw = Math.round(cssW * scale);
  const th = Math.round(cssH * scale);
  const bitmapW = Math.round(tw * dpr);
  const bitmapH = Math.round(th * dpr);
  thumbnail.setBacking(bitmapW, bitmapH).w(tw).h(th);
  const ctx = thumbnail.context();
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(cap.canvas, 0, 0, sw, sh, 0, 0, bitmapW, bitmapH);
}

function place(popover: PreviewSurface, btn: PreviewAnchor) {
  const r = btn.rect();
  const bounds = popover.rect();
  let left: number;
  let top: number;
  switch (taskbarEdge.get()) {
    case "top":
      left = r.left + r.width / 2 - bounds.width / 2;
      top = r.bottom + 8;
      break;
    case "left":
      left = r.right + 8;
      top = r.top + r.height / 2 - bounds.height / 2;
      break;
    case "right":
      left = r.left - bounds.width - 8;
      top = r.top + r.height / 2 - bounds.height / 2;
      break;
    case "bottom":
    default:
      left = r.left + r.width / 2 - bounds.width / 2;
      top = r.top - bounds.height - 8;
      break;
  }
  left = Math.max(6, Math.min(left, window.innerWidth - bounds.width - 6));
  top = Math.max(6, Math.min(top, window.innerHeight - bounds.height - 6));
  popover.left(Math.round(left)).top(Math.round(top));
}

export function attachPreview(btn: PreviewAnchor, getWindow: () => HTMLElement | null): void {
  if (!hostsEnabled()) return;

  let popover: PreviewSurface | null = null;
  let title: Span | null = null;
  let thumbnail: Canvas | null = null;
  let showTimer: ReturnType<typeof setTimeout> | undefined;
  let hideTimer: ReturnType<typeof setTimeout> | undefined;
  let token = 0;

  const cancel = () => {
    if (showTimer !== undefined) clearTimeout(showTimer);
    showTimer = undefined;
  };

  const hide = () => {
    if (!popover) return;
    popover.opacity(0).translate(0, 4).ariaHidden();
  };

  const ensurePopover = () => {
    if (popover) return;
    const titleWidget = new Span()
      .size(13)
      .lineHeight(1.1)
      .color(foregroundColor(0.85))
      .maxW(MAX_W)
      .clip()
      .ellipsis();
    title = titleWidget;
    thumbnail = new Canvas().border(foregroundColor(0.15)).bg(windowColor());
    popover = new PreviewSurface()
      .flexCol()
      .gap(6)
      .p(8)
      .bg(windowColor())
      .border(foregroundColor(0.25))
      .shadow(rgbColor(0, 0, 0, 0.28), 0, 6, 22)
      .noPointer()
      .opacity(0)
      .translate(0, 4)
      .motion(["opacity", "transform"], 120)
      .ariaHidden()
      .children([titleWidget, thumbnail])
      .open();
  };

  const leave = () => {
    cancel();
    token++;
    if (hideTimer !== undefined) clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      hideTimer = undefined;
      hide();
    }, 80);
  };

  btn.onHoverChange((hovered) => {
    if (!hovered) {
      leave();
      return;
    }
    if (hideTimer !== undefined) clearTimeout(hideTimer);
    hideTimer = undefined;
    cancel();
    showTimer = setTimeout(async () => {
      showTimer = undefined;
      const win = getWindow();
      if (!win || !win.isConnected) return;
      const myToken = ++token;
      const minimized = win.classList.contains("minimized");
      const cap = await captureWindow(win, { fresh: !minimized });
      if (!cap || myToken !== token) return;
      ensurePopover();
      if (!popover || !title || !thumbnail) return;
      title.text(
        win.getAttribute("task-label") ||
          win.getAttribute("label") ||
          win.getAttribute("name") ||
          "Window",
      );
      paintThumb(thumbnail, cap);
      popover.opacity(1).translate(0, 0).ariaHidden(false);
      requestAnimationFrame(() => {
        if (popover) place(popover, btn);
      });
    }, HOVER_DELAY);
  });

  btn.onClick(() => {
    cancel();
    token++;
    hide();
  });

  btn.own(() => {
    cancel();
    if (hideTimer !== undefined) clearTimeout(hideTimer);
    token++;
    popover?.dispose();
    popover = null;
  });
}
