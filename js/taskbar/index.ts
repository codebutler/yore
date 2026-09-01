// Body-owned taskbar composition. Each feature module returns its retained
// Widget root; this entry point owns their order, docking geometry, and
// lifecycle without exposing or rediscovering native elements.

import { isMobile } from "../mobile.ts";
import { createDesktopBuzz } from "../virtual-desktops.ts";
import { Box, Icon, Widget, accent, bgWindow, computed, fg } from "../../sdk/gui/toolkit.ts";
import { adoptTaskbarStyles } from "../../sdk/gui/taskbar.ts";
import { mountToDocumentBody } from "../../sdk/platform/dom.ts";
import { applyEdge, edgeForPoint, getEdge, initEdge, isVertical, taskbarEdge } from "./edge.ts";
import { createClock } from "./clock.ts";
import { initTaskbarContextMenu } from "./context-menu.ts";
import { createQuickLaunch } from "./quick-launch.ts";
import { createShowDesktop } from "./show-desktop.ts";
import {
  closeStartMenu,
  initStartMenu,
  positionQuickLaunchRoot,
  startMenuOpen,
  toggleStartMenu,
} from "./start-menu.ts";
import { createTaskButtons } from "./task-buttons.ts";
import { createTray, flushPending as flushTray } from "./tray.ts";
import { initVolume } from "./volume.ts";

const EDGE_RULE = accent(0.55);
const GROUP_RULE = accent(0.35);
const START_BUTTON_TINT = `light-dark(${accent(0.07)}, ${accent(0.1)})`;
const START_BUTTON_BG =
  `linear-gradient(${START_BUTTON_TINT}, ${START_BUTTON_TINT}), ` +
  `light-dark(oklch(from ${bgWindow()} calc(l + 0.12) c h), ` +
  `oklch(from ${bgWindow()} calc(l + 0.12) calc(c + 0.06) h))`;

class TaskbarRoot extends Widget {
  constructor() {
    super("yore-surface");
    this.fixed().z(1000);
  }

  mount(): this {
    return this.own(mountToDocumentBody(this.node));
  }
}

export function initTaskbar(): Widget {
  adoptTaskbarStyles();

  const mobile = isMobile();
  const vertical = computed(() => !mobile && isVertical(taskbarEdge.get()));
  const atTop = computed(() => mobile || taskbarEdge.get() === "top");
  const atBottom = computed(() => !mobile && taskbarEdge.get() === "bottom");
  const atLeft = computed(() => !mobile && taskbarEdge.get() === "left");
  const atRight = computed(() => !mobile && taskbarEdge.get() === "right");

  const root = new TaskbarRoot()
    .controlId("yore-taskbar")
    .flexRow()
    .items("stretch")
    .boxBorder()
    .bg(bgWindow())
    .backgroundImage(
      "repeating-linear-gradient(0deg, transparent 0px, transparent 1px, rgb(var(--c-accent) / 0.05) 1px, rgb(var(--c-accent) / 0.05) 2px)",
    )
    .font('"VT323", monospace')
    .letterSpacing(0.05)
    .color(fg(0.85))
    .bindStyle(
      "flex-direction",
      computed(() => (vertical.get() ? "column" : "row")),
    )
    .bindStyle(
      "top",
      computed(() => (atTop.get() || vertical.get() ? "0px" : "")),
    )
    .bindStyle(
      "right",
      computed(() => (atRight.get() ? "0px" : vertical.get() ? "" : "0px")),
    )
    .bindStyle(
      "bottom",
      computed(() => (atBottom.get() || vertical.get() ? "0px" : "")),
    )
    .bindStyle(
      "left",
      computed(() => (atLeft.get() ? "0px" : vertical.get() ? "" : "0px")),
    )
    .bindStyle(
      "width",
      computed(() => (vertical.get() ? "132px" : "100%")),
    )
    .bindStyle(
      "height",
      computed(() =>
        mobile ? "calc(40px + env(safe-area-inset-top))" : vertical.get() ? "100%" : "28px",
      ),
    )
    .bindStyle(
      "padding-top",
      computed(() => (mobile ? "env(safe-area-inset-top)" : "0px")),
    )
    .bindStyle(
      "font-size",
      computed(() => (mobile ? "18px" : "15px")),
    )
    .bindStyle(
      "border-top",
      computed(() => (atBottom.get() ? `1px solid ${EDGE_RULE}` : "0")),
    )
    .bindStyle(
      "border-bottom",
      computed(() => (atTop.get() ? `1px solid ${EDGE_RULE}` : "0")),
    )
    .bindStyle(
      "border-left",
      computed(() => (atRight.get() ? `1px solid ${EDGE_RULE}` : "0")),
    )
    .bindStyle(
      "border-right",
      computed(() => (atLeft.get() ? `1px solid ${EDGE_RULE}` : "0")),
    );

  const start = new Box()
    .controlId("yore-start-button")
    .inlineFlex()
    .flexNone()
    .items("center")
    .justify("center")
    .bg(START_BUTTON_BG)
    .color(fg(0.85))
    .cursor("pointer")
    .ariaLabel("Start menu")
    .tooltip("Start menu")
    .hover((style) => style.bg(accent(0.12)))
    .active((style) => style.bg(accent(0.18)))
    .bindStyle(
      "background-color",
      computed(() => (startMenuOpen.get() ? accent(0.18) : "")),
    )
    .bindStyle(
      "background-image",
      computed(() => (startMenuOpen.get() ? "none" : "")),
    )
    .bindStyle(
      "padding",
      computed(() => (vertical.get() ? "8px 0" : mobile ? "0 14px" : "0 28px")),
    )
    .bindStyle(
      "border-right",
      computed(() => (vertical.get() ? "0" : `1px solid ${GROUP_RULE}`)),
    )
    .bindStyle(
      "border-bottom",
      computed(() => (vertical.get() ? `1px solid ${GROUP_RULE}` : "0")),
    )
    .child(new Icon("command").w(mobile ? 22 : 16).h(mobile ? 22 : 16))
    .onClick(() => void toggleStartMenu());

  const quickLaunch = createQuickLaunch(closeStartMenu);
  quickLaunch.own(positionQuickLaunchRoot(quickLaunch));
  const tasks = createTaskButtons();
  const tray = createTray();
  const clock = createClock()
    .controlId("yore-clock")
    .bindStyle(
      "flex-direction",
      computed(() => (mobile || vertical.get() ? "column" : "row")),
    )
    .bindStyle(
      "align-items",
      computed(() => (mobile ? "flex-end" : "center")),
    )
    .bindStyle(
      "justify-content",
      computed(() => (mobile ? "center" : "normal")),
    )
    .bindStyle(
      "gap",
      computed(() => (mobile || vertical.get() ? "0" : "8px")),
    )
    .bindStyle(
      "padding",
      computed(() => (vertical.get() ? "4px 0" : mobile ? "0 12px" : "0 10px")),
    )
    .bindStyle(
      "border-left",
      computed(() => (vertical.get() ? "0" : `1px solid ${GROUP_RULE}`)),
    )
    .bindStyle(
      "border-top",
      computed(() => (vertical.get() ? `1px solid ${GROUP_RULE}` : "0")),
    );
  const buzz = createDesktopBuzz()
    .controlId("yore-desktop-buzz")
    .bindStyle(
      "display",
      computed(() => (mobile ? "none" : "inline-flex")),
    )
    .bindStyle(
      "padding",
      computed(() => (vertical.get() ? "9px 0" : "0 9px")),
    )
    .bindStyle(
      "border-left",
      computed(() => (vertical.get() ? "0" : `1px solid ${GROUP_RULE}`)),
    )
    .bindStyle(
      "border-top",
      computed(() => (vertical.get() ? `1px solid ${GROUP_RULE}` : "0")),
    );
  const showDesktop = createShowDesktop()
    .controlId("yore-show-desktop")
    .bindStyle(
      "display",
      computed(() => (mobile ? "none" : "inline-flex")),
    )
    .bindStyle(
      "padding",
      computed(() => (vertical.get() ? "8px 0" : "0 8px")),
    )
    .bindStyle(
      "border-left",
      computed(() => (vertical.get() ? "0" : `1px solid ${GROUP_RULE}`)),
    )
    .bindStyle(
      "border-top",
      computed(() => (vertical.get() ? `1px solid ${GROUP_RULE}` : "0")),
    );

  root.children([start, quickLaunch, tasks, tray, clock, buzz, showDesktop]);
  root.own(initStartMenu());
  root.own(initEdge(root));
  initTaskbarContextMenu(root);
  root.own(initVolume());
  flushTray();

  if (!mobile) {
    let dragging = false;
    root.draggable({
      ignore:
        "#yore-start-button, #yore-quick-launch [data-id], #yore-tasks [data-id], #yore-tray, #yore-clock, #yore-desktop-buzz, #yore-show-desktop",
      cursor: "var(--cursor-grabbing)",
      onMove: ({ dx, dy, x, y }) => {
        if (!dragging && Math.hypot(dx, dy) < 12) return;
        dragging = true;
        const edge = edgeForPoint(x, y);
        if (edge !== getEdge()) applyEdge(edge, { persist: false });
      },
      onEnd: () => {
        if (!dragging) return;
        dragging = false;
        applyEdge(getEdge(), { persist: true });
      },
    });
  }

  return root.mount();
}
