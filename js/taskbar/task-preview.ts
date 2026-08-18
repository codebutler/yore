// Taskbar hover previews — a live thumbnail of the window above its task
// button, the way Windows 7+ does it. Built on permanent html-canvas hosts:
// we copy the warm window-host bitmap and downscale it into the popover.
// Minimized hosts keep their last painted frame (display:none) — copy
// without requestPaint so we don't blank them. No-op when hosts are off.

import { hostsEnabled, captureWindow } from "../html-canvas.ts";
import { mountToDocumentBody } from "../../sdk/platform/dom.ts";
import { bgWindow, Box, Canvas, fg } from "../../sdk/gui/toolkit.ts";

const HOVER_DELAY = 320;
const MAX_W = 240;
const MAX_H = 160;

let popover: Box | null = null;
let title: Box | null = null;
let thumbnail: Canvas | null = null;
let hideTimer: ReturnType<typeof setTimeout> | undefined;

function ensurePopover() {
  if (popover) return;
  title = new Box()
    .size(13)
    .lineHeight(1.1)
    .color(fg(0.85))
    .maxW(MAX_W)
    .overflow("hidden")
    .ellipsis();
  thumbnail = new Canvas().border(fg(0.15)).bg(bgWindow());
  popover = new Box()
    .fixed()
    .z(100000)
    .flexCol()
    .gap(6)
    .p(8)
    .bg(bgWindow())
    .border(fg(0.25))
    .shadow("0 6px 22px rgb(0 0 0 / 0.28)")
    .noPointer()
    .opacity(0)
    .translate(0, 4)
    .transition("opacity, transform", 120)
    .ariaHidden()
    .children([title, thumbnail]);
  mountToDocumentBody(popover.__deprecated_el);
}

function place(btn: Element) {
  if (!popover) return;
  const r = btn.getBoundingClientRect();
  const bounds = popover.rect();
  let left = r.left + r.width / 2 - bounds.width / 2;
  left = Math.max(6, Math.min(left, window.innerWidth - bounds.width - 6));
  // Anchor above the button (taskbar sits at the bottom).
  const top = r.top - bounds.height - 8;
  popover.left(Math.round(left)).top(Math.round(top));
}

// Draw the captured window canvas into the thumbnail, fit within MAX bounds.
function paintThumb(cap: { canvas: HTMLCanvasElement; rect: { width: number; height: number } }) {
  if (!thumbnail) return;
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

function hide() {
  if (!popover) return;
  popover.opacity(0).translate(0, 4).ariaHidden();
}

// Public: attach hover-preview behavior to a task button. `getWindow` returns
// the live yore-window the button represents (resolved lazily so it tracks
// re-renders). Returns nothing; listeners live for the button's lifetime.
export function attachPreview(btn: HTMLElement, getWindow: () => HTMLElement | null) {
  if (!hostsEnabled()) return;
  let showTimer: ReturnType<typeof setTimeout> | undefined;
  let token = 0;

  const cancel = () => {
    clearTimeout(showTimer);
    showTimer = undefined;
  };

  btn.addEventListener("mouseenter", () => {
    clearTimeout(hideTimer);
    cancel();
    showTimer = setTimeout(async () => {
      const win = getWindow();
      if (!win || !win.isConnected) return;
      const myToken = ++token;
      // Minimized hosts are display:none but still hold the last frame.
      const minimized = win.classList.contains("minimized");
      const cap = await captureWindow(win, { fresh: !minimized });
      if (!cap || myToken !== token) return;
      ensurePopover();
      if (!popover || !title) return;
      title.text(btn.getAttribute("label") || win.getAttribute("name") || "Window");
      paintThumb(cap);
      // Suppress the text tooltip while the rich preview is up.
      popover.opacity(1).translate(0, 0).ariaHidden(false);
      // Measure after content set, then position.
      requestAnimationFrame(() => place(btn));
    }, HOVER_DELAY);
  });

  const leave = () => {
    cancel();
    token++; // invalidate any in-flight capture
    hideTimer = setTimeout(hide, 80);
  };
  btn.addEventListener("mouseleave", leave);
  btn.addEventListener("click", () => {
    cancel();
    token++;
    hide();
  });
}
