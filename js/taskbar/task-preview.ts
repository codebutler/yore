// Taskbar hover previews — a live thumbnail of the window above its task
// button, the way Windows 7+ does it. Built on permanent html-canvas hosts:
// we copy the warm window-host bitmap and downscale it into the popover.
// Minimized hosts keep their last painted frame (display:none) — copy
// without requestPaint so we don't blank them. No-op when hosts are off.

import { hostsEnabled, captureWindow } from "../html-canvas.ts";

const HOVER_DELAY = 320;
const MAX_W = 240;
const MAX_H = 160;

let popover: HTMLDivElement | null = null;
let titleEl: HTMLDivElement | null = null;
let thumbEl: HTMLCanvasElement | null = null;
let hideTimer: ReturnType<typeof setTimeout> | undefined;

function ensurePopover() {
  if (popover) return;
  popover = document.createElement("div");
  popover.className = "yore-task-preview";
  popover.setAttribute("aria-hidden", "true");
  titleEl = document.createElement("div");
  titleEl.className = "yore-task-preview-title";
  thumbEl = document.createElement("canvas");
  thumbEl.className = "yore-task-preview-thumb";
  popover.append(titleEl, thumbEl);
  document.body.appendChild(popover);
}

function place(btn: Element) {
  if (!popover) return;
  const r = btn.getBoundingClientRect();
  const pr = popover.getBoundingClientRect();
  let left = r.left + r.width / 2 - pr.width / 2;
  left = Math.max(6, Math.min(left, window.innerWidth - pr.width - 6));
  // Anchor above the button (taskbar sits at the bottom).
  const top = r.top - pr.height - 8;
  popover.style.left = `${Math.round(left)}px`;
  popover.style.top = `${Math.round(top)}px`;
}

// Draw the captured window canvas into the thumbnail, fit within MAX bounds.
function paintThumb(cap: { canvas: HTMLCanvasElement; rect: { width: number; height: number } }) {
  if (!thumbEl) return;
  const sw = cap.canvas.width;
  const sh = cap.canvas.height;
  const cssW = cap.rect.width;
  const cssH = cap.rect.height;
  const scale = Math.min(MAX_W / cssW, MAX_H / cssH, 1);
  const dpr = window.devicePixelRatio || 1;
  const tw = Math.round(cssW * scale);
  const th = Math.round(cssH * scale);
  thumbEl.width = Math.round(tw * dpr);
  thumbEl.height = Math.round(th * dpr);
  thumbEl.style.width = `${tw}px`;
  thumbEl.style.height = `${th}px`;
  const ctx = thumbEl.getContext("2d");
  if (!ctx) return;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(cap.canvas, 0, 0, sw, sh, 0, 0, thumbEl.width, thumbEl.height);
}

function hide() {
  if (!popover) return;
  popover.classList.remove("visible");
  popover.setAttribute("aria-hidden", "true");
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
      if (!popover || !titleEl) return;
      titleEl.textContent = btn.getAttribute("label") || win.getAttribute("name") || "Window";
      paintThumb(cap);
      // Suppress the text tooltip while the rich preview is up.
      popover.classList.add("visible");
      popover.setAttribute("aria-hidden", "false");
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
