// Show Desktop button — float visible windows toward their nearest edge and
// restore them to the exact authored frame on the next click.

import { RBox as Box } from "../../sdk/gui/widgets/box.ts";
import { RIcon as Icon } from "../../sdk/gui/widgets/icon.ts";
import { rAccent, rForeground } from "../../sdk/gui/widgets/widget.ts";
import { workingArea } from "../window-manager/index.ts";
import { WINDOW_SEL } from "../window-manager/window-el.ts";
import { windowHandle } from "../../sdk/platform/window.ts";

const FLOAT_MS = 300;
const PEEK = 28;

let toggleCurrent: (() => void) | null = null;

/** Compatibility entry point for callers that trigger the taskbar action. */
export function toggleShowDesktop(): void {
  toggleCurrent?.();
}

function isDesktopWidget(win: Element) {
  return win.getAttribute("app") === "stickies";
}

function isVisible(win: HTMLElement) {
  return (
    !win.classList.contains("minimized") && win.dataset.closed !== "1" && !isDesktopWidget(win)
  );
}

export function createShowDesktop(): Box {
  let snapshot: { win: HTMLElement; left: number; top: number }[] | null = null;
  let guards: { win: HTMLElement; handler: (e: PointerEvent) => void }[] = [];
  const transitionTimers = new Map<HTMLElement, ReturnType<typeof setTimeout>>();

  const moveWindow = (win: HTMLElement, left: number, top: number) => {
    const box = windowHandle(win).frameNode();
    void box.offsetWidth;
    box.style.transition = `left ${FLOAT_MS}ms ease, top ${FLOAT_MS}ms ease`;
    const previous = transitionTimers.get(box);
    if (previous !== undefined) clearTimeout(previous);
    windowHandle(win).setFrame({ left, top });
    const timer = setTimeout(() => {
      if (transitionTimers.get(box) !== timer) return;
      transitionTimers.delete(box);
      box.style.transition = "";
    }, FLOAT_MS);
    transitionTimers.set(box, timer);
  };

  const disarmRestoreGuards = () => {
    for (const { win, handler } of guards) {
      win.removeEventListener("pointerdown", handler, { capture: true });
    }
    guards = [];
  };

  const restoreSnapshot = (immediate = false) => {
    disarmRestoreGuards();
    const list = snapshot;
    snapshot = null;
    if (!list) return;
    for (const { win, left, top } of list) {
      if (!win.isConnected) continue;
      if (!immediate) {
        moveWindow(win, left, top);
        continue;
      }
      const handle = windowHandle(win);
      const frame = handle.frameNode();
      const timer = transitionTimers.get(frame);
      if (timer !== undefined) clearTimeout(timer);
      transitionTimers.delete(frame);
      frame.style.transition = "";
      handle.setFrame({ left, top });
      frame.style.transition = "";
    }
  };

  const armRestoreGuard = (win: HTMLElement) => {
    const handler = (e: PointerEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      restoreSnapshot();
    };
    win.addEventListener("pointerdown", handler, { capture: true });
    guards.push({ win, handler });
  };

  const floatToEdges = () => {
    const visible = [...document.querySelectorAll<HTMLElement>(WINDOW_SEL)].filter(isVisible);
    if (visible.length === 0) return;
    const wa = workingArea();
    snapshot = [];
    for (const win of visible) {
      const handle = windowHandle(win);
      const pos = handle.frame();
      const box = handle.frameNode().getBoundingClientRect();
      snapshot.push({ win, left: pos.left, top: pos.top });
      const dLeft = box.left - wa.left;
      const dRight = wa.right - (box.left + box.width);
      const dTop = box.top - wa.top;
      const dBottom = wa.bottom - (box.top + box.height);
      const nearest = Math.min(dLeft, dRight, dTop, dBottom);
      let left = pos.left;
      let top = pos.top;
      const cssW = pos.width || box.width;
      const cssH = pos.height || box.height;
      if (nearest === dLeft) left = wa.left - cssW + PEEK;
      else if (nearest === dRight) left = wa.right - PEEK;
      else if (nearest === dTop) top = wa.top - cssH + PEEK;
      else top = wa.bottom - PEEK;
      moveWindow(win, left, top);
      armRestoreGuard(win);
    }
  };

  const toggle = () => {
    if (snapshot) restoreSnapshot();
    else floatToEdges();
  };
  toggleCurrent = toggle;

  const button = new Box()
    .inlineFlex()
    .flexNone()
    .items("center")
    .justify("center")
    .padX(8)
    .borderLeft(rAccent(0.35))
    .color(rForeground(0.85))
    .cursor("pointer")
    .hover((style) => style.bg(rAccent(0.08)))
    .active((style) => style.bg(rAccent(0.18)))
    .semantics({ role: "button", focusable: true, tabIndex: 0 })
    .ariaLabel("Show desktop")
    .tooltip("Show desktop")
    .child(new Icon("grid-2x2").w(16).h(16))
    .onClick(toggle)
    .onKeyEvent((event) => {
      if (event.kind !== "down" || (event.key !== " " && event.key !== "Enter")) return;
      toggle();
      return { type: "consume" };
    });

  button.own(() => {
    if (toggleCurrent === toggle) toggleCurrent = null;
    restoreSnapshot(true);
    for (const [frame, timer] of transitionTimers) {
      clearTimeout(timer);
      frame.style.transition = "";
    }
    transitionTimers.clear();
  });
  return button;
}
