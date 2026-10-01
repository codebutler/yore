import { desktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
// Body-owned taskbar composition. Each feature module returns its retained
// Widget root; this entry point owns their order, docking geometry, and
// lifecycle without exposing or rediscovering native elements.

import { isMobile } from "../../sdk/system/environment/internal/mobile.ts";
import { createDesktopBuzz } from "../../sdk/system/desktops.ts";
import {
  Box,
  Icon,
  Surface,
  Widget,
  accentColor,
  computed,
  effect,
  foregroundColor,
  percent,
  px,
  transparentColor,
  windowColor,
} from "../../sdk/gui/toolkit.ts";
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
import { createTray } from "./tray.ts";
import { initVolume } from "./volume.ts";
import { installDomStyles } from "../../sdk/platform/renderer/dom-styles.ts";
import { hostsEnabled, setHostedTaskbarDock } from "../../sdk/platform/compositor.ts";
import { widgetKernel } from "../../sdk/gui/internal/widget-kernel-access.ts";

installDomStyles();

export function initTaskbar(): Widget {
  const mobile = isMobile();
  const vertical = computed(() => !mobile && isVertical(taskbarEdge.get()));
  const atTop = computed(() => mobile || taskbarEdge.get() === "top");
  const atBottom = computed(() => !mobile && taskbarEdge.get() === "bottom");
  const atLeft = computed(() => !mobile && taskbarEdge.get() === "left");
  const atRight = computed(() => !mobile && taskbarEdge.get() === "right");

  const root = new Surface({ shadow: false }).controlId("yore-taskbar");
  // Hosted: fill the compositor's taskbar canvas (that canvas is placed
  // on the desktop face). Unhosted: fixed to the viewport as before.
  if (hostsEnabled()) root.absolute();
  else root.fixed();
  root
    .z(1000)
    .flexRow()
    .items("stretch")
    .boxBorder()
    .background(windowColor())
    .repeatingLinearGradient(0, [
      { color: transparentColor(), position: px(0) },
      { color: transparentColor(), position: px(1) },
      { color: accentColor(0.05), position: px(1) },
      { color: accentColor(0.05), position: px(2) },
    ])
    .uiFont()
    .letterSpacing(0.05)
    .foreground(foregroundColor(0.85))
    .size(mobile ? 18 : 15);
  if (mobile) root.padTSafeArea();
  root.own(
    effect(() => {
      const upright = vertical.get();
      const hosted = hostsEnabled();
      if (hosted) {
        const thickness = mobile ? 40 : upright ? 132 : 28;
        setHostedTaskbarDock(mobile ? "top" : taskbarEdge.get(), thickness);
      }
      widgetKernel(root)
        .layout({
          position: hosted ? "absolute" : "fixed",
          mode: upright ? "column" : "row",
          top: hosted || atTop.get() || upright ? px(0) : undefined,
          right: hosted ? px(0) : atRight.get() ? px(0) : upright ? undefined : px(0),
          bottom: hosted || atBottom.get() || upright ? px(0) : undefined,
          left: hosted ? px(0) : atLeft.get() ? px(0) : upright ? undefined : px(0),
        })
        .w(hosted ? percent(100) : upright ? 132 : percent(100))
        .h(
          hosted
            ? percent(100)
            : mobile
              ? "calc(40px + env(safe-area-inset-top))"
              : upright
                ? percent(100)
                : 28,
        )
        .borderTop(
          atBottom.get() ? accentColor(0.55) : foregroundColor(0.85),
          atBottom.get() ? 1 : 0,
        )
        .borderBottom(atTop.get() ? accentColor(0.55) : foregroundColor(0.85), atTop.get() ? 1 : 0)
        .borderLeft(
          atRight.get() ? accentColor(0.55) : foregroundColor(0.85),
          atRight.get() ? 1 : 0,
        )
        .borderRight(
          atLeft.get() ? accentColor(0.55) : foregroundColor(0.85),
          atLeft.get() ? 1 : 0,
        );
    }),
  );

  const start = new Box("taskbar-start")
    .controlId("yore-start-button")
    .inlineFlex()
    .flexNone()
    .items("center")
    .justify("center")
    .foreground(foregroundColor(0.85))
    .cursor("pointer")
    .noDrag()
    .ariaLabel("Start menu")
    .tooltip("Start menu")
    .bindPressed(startMenuOpen)
    .child(new Icon("command").w(mobile ? 22 : 16).h(mobile ? 22 : 16))
    .onClick(() => void toggleStartMenu());
  start.own(
    effect(() => {
      const upright = vertical.get();
      widgetKernel(start)
        .layout({
          padding: {
            top: upright ? 8 : 0,
            right: upright ? 0 : mobile ? 14 : 28,
            bottom: upright ? 8 : 0,
            left: upright ? 0 : mobile ? 14 : 28,
          },
        })
        .borderRight(upright ? foregroundColor(0.85) : accentColor(0.35), upright ? 0 : 1)
        .borderBottom(upright ? accentColor(0.35) : foregroundColor(0.85), upright ? 1 : 0);
    }),
  );

  const quickLaunch = createQuickLaunch(closeStartMenu);
  quickLaunch.own(positionQuickLaunchRoot(quickLaunch));
  const tasks = createTaskButtons();
  const tray = createTray();
  const clock = createClock().controlId("yore-clock");
  clock.own(
    effect(() => {
      const upright = vertical.get();
      if (mobile || upright) clock.flexCol();
      else clock.flexRow();
      clock
        .items(mobile ? "end" : "center")
        .justify(mobile ? "center" : "start")
        .gap(mobile || upright ? 0 : 8)
        .padY(upright ? 4 : 0)
        .padX(upright ? 0 : mobile ? 12 : 10)
        .borderLeft(upright ? foregroundColor(0.85) : accentColor(0.35), upright ? 0 : 1)
        .borderTop(upright ? accentColor(0.35) : foregroundColor(0.85), upright ? 1 : 0);
    }),
  );
  const buzz = createDesktopBuzz().controlId("yore-desktop-buzz");
  if (mobile) buzz.hidden();
  else buzz.inlineFlex();
  buzz.own(
    effect(() => {
      const upright = vertical.get();
      buzz
        .padY(upright ? 9 : 0)
        .padX(upright ? 0 : 9)
        .borderLeft(upright ? foregroundColor(0.85) : accentColor(0.35), upright ? 0 : 1)
        .borderTop(upright ? accentColor(0.35) : foregroundColor(0.85), upright ? 1 : 0);
    }),
  );
  const showDesktop = createShowDesktop().controlId("yore-show-desktop");
  if (mobile) showDesktop.hidden();
  else showDesktop.inlineFlex();
  showDesktop.own(
    effect(() => {
      const upright = vertical.get();
      showDesktop
        .padY(upright ? 8 : 0)
        .padX(upright ? 0 : 8)
        .borderLeft(upright ? foregroundColor(0.85) : accentColor(0.35), upright ? 0 : 1)
        .borderTop(upright ? accentColor(0.35) : foregroundColor(0.85), upright ? 1 : 0);
    }),
  );

  root.children([
    start,
    quickLaunch,
    tasks,
    tray.noDrag(),
    clock.noDrag(),
    buzz.noDrag(),
    showDesktop.noDrag(),
  ]);
  root.open(desktopEnvironment());
  root.own(initStartMenu(start));
  root.own(initEdge(root));
  initTaskbarContextMenu(root);
  root.own(initVolume());

  if (!mobile) {
    let dragging = false;
    root.onDrag((event) => {
      if (event.phase === "start") return;
      if (event.phase === "move") {
        if (!dragging && Math.hypot(event.deltaX, event.deltaY) < 12) return;
        dragging = true;
        root.cursor("grabbing");
        const edge = edgeForPoint(event.clientX, event.clientY);
        if (edge !== getEdge()) applyEdge(edge, { persist: false });
        return;
      }
      widgetKernel(root).paint({ cursor: undefined });
      if (event.phase === "end" || event.phase === "cancel") {
        if (!dragging) return;
        dragging = false;
        applyEdge(getEdge(), { persist: true });
      }
    });
  }

  return root;
}
