import { effect, untrack } from "../../sdk/std/signal.ts";
import { on } from "../../sdk/system/bus.ts";
import { TOPIC_WINDOWS_CHANGED } from "../../sdk/system/windows/internal/index.ts";
import { desktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
// Taskbar hover previews — a LIVE thumbnail of the window above its task
// button. The thumbnail is a Canvas mirroring the window by frame identity:
// the renderer keeps that window's picture live while the popover is open —
// a minimized window included. DOM mirrors copy changed host pictures; Skia
// replays the retained source in the normal desktop frame. Releasing the mirror
// on hide lets a minimized window go idle again.

import { mirrorWindowOnCanvas, stopCanvasMirror } from "../../sdk/gui/canvas-surface.ts";
import {
  Canvas,
  Surface,
  foregroundColor,
  rgbColor,
  windowColor,
  Text,
} from "../../sdk/gui/toolkit.ts";
import type { Widget, Window } from "../../sdk/gui/toolkit.ts";
import { primaryScreen } from "../../sdk/platform/screens.ts";
import { taskbarEdge } from "./edge.ts";
import { previewCaptureEnabled } from "../../sdk/system/windows/internal/window-preview.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";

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
  const screen = primaryScreen();
  left = Math.max(screen.left + 6, Math.min(left, screen.left + screen.width - bounds.width - 6));
  top = Math.max(screen.top + 6, Math.min(top, screen.top + screen.height - bounds.height - 6));
  popover.left(Math.round(left)).top(Math.round(top));
}

export function attachPreview(btn: PreviewAnchor, getWindow: () => Window | null): void {
  if (!previewCaptureEnabled()) return;

  let previewWindow: Window | null = null;
  let popover: PreviewSurface | null = null;
  let title: Text | null = null;
  let thumbnail: Canvas | null = null;
  let stopPlacement: (() => void) | undefined;
  let showTimer: ReturnType<typeof setTimeout> | undefined;
  let hideTimer: ReturnType<typeof setTimeout> | undefined;

  const cancel = () => {
    if (showTimer !== undefined) clearTimeout(showTimer);
    showTimer = undefined;
  };

  const hide = () => {
    // Release first: the mirror is what keeps a minimized window laid out.
    previewWindow = null;
    stopPlacement?.();
    stopPlacement = undefined;
    if (thumbnail) stopCanvasMirror(thumbnail);
    if (!popover) return;
    popover.opacity(0).translate(0, 4).ariaHidden();
  };

  const ensurePopover = () => {
    if (popover) return;
    const titleWidget = new Text()
      .style("inline")
      .size(13)
      .lineHeight(1.1)
      .foreground(foregroundColor(0.85))
      .maxW(MAX_W)
      .clip()
      .ellipsis();
    title = titleWidget;
    thumbnail = new Canvas().border(foregroundColor(0.15)).background(windowColor());
    popover = new PreviewSurface()
      .flexCol()
      .gap(6)
      .p(8)
      .background(windowColor())
      .border(foregroundColor(0.25))
      .shadow(rgbColor(0, 0, 0, 0.28), 0, 6, 22)
      .noPointer()
      .opacity(0)
      .translate(0, 4)
      .motion(["opacity", "transform"], 120)
      .ariaHidden()
      .children([titleWidget, thumbnail])
      .open(desktopEnvironment());
  };

  const leave = () => {
    cancel();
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
    showTimer = setTimeout(() => {
      showTimer = undefined;
      const win = getWindow();
      if (!win || win.lifecycle !== "mounted") return;
      const state = windowSystem(win).frameState();
      if (state.closed || state.offDesktop || state.pinned || state.taskButtonHidden) return;
      previewWindow = win;
      ensurePopover();
      if (!popover || !title || !thumbnail) return;
      if (!mirrorWindowOnCanvas(thumbnail, windowSystem(win).frameId(), MAX_W, MAX_H)) return;
      title.text(win.taskLabel() || win.label() || win.name() || "Window");
      popover.opacity(1).translate(0, 0).ariaHidden(false);
      stopPlacement?.();
      stopPlacement = desktopEnvironment().services.scheduler.frame(() => {
        stopPlacement = undefined;
        if (popover) place(popover, btn);
      });
    }, HOVER_DELAY);
  });

  btn.onClick(() => {
    cancel();
    hide();
  });

  const dismiss = () => {
    cancel();
    hide();
  };
  btn.own(
    effect(() => {
      taskbarEdge.get();
      untrack(dismiss);
    }),
  );
  btn.own(desktopEnvironment().services.geometry.subscribe(dismiss));
  btn.own(
    on(TOPIC_WINDOWS_CHANGED, () => {
      const win = previewWindow;
      if (!win) return;
      const state = windowSystem(win).frameState();
      // Acquiring a DOM mirror itself changes host visibility. Only semantic
      // removal from this task should retire it, not that presentation update.
      if (
        win !== getWindow() ||
        win.lifecycle !== "mounted" ||
        state.closed ||
        state.offDesktop ||
        state.pinned ||
        state.taskButtonHidden
      )
        dismiss();
    }),
  );
  btn.own(() => {
    stopPlacement?.();
    cancel();
    if (hideTimer !== undefined) clearTimeout(hideTimer);
    // Explicit, though disposing the thumbnail would release it too: a held
    // mirror keeps a minimized window laid out and drawing.
    if (thumbnail) stopCanvasMirror(thumbnail);
    popover?.dispose();
    popover = null;
  });
}
