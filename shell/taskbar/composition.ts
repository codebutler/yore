import { calculatedLength, environmentLength } from "../../sdk/gui/toolkit.ts";
// Shared taskbar composition: one widget tree and docking behavior for every host.
import { taskbarCovered } from "./covered.ts";
import { Z_LAYERS } from "../../sdk/platform/z-bands.ts";
import { publishDesktopObstacle } from "../../sdk/system/wallpaper/internal/desktop-obstacles.ts";
import {
  Box,
  Icon,
  type Surface,
  accentColor,
  computed,
  effect,
  foregroundColor,
  percent,
  px,
} from "../../sdk/gui/toolkit.ts";
import { onScreensChange, primaryScreen, screens } from "../../sdk/platform/screens.ts";
import { viewport } from "../../sdk/platform/viewport.ts";
import { signal } from "../../sdk/std/signal.ts";
import { createTaskbarSurface, MOBILE_TASKBAR_HEIGHT } from "./surface.ts";
import { taskbarButton } from "./keyboard-button.ts";
import type { UiEnvironment } from "../../sdk/platform/ui-environment.ts";
import type { ReadSignal, Dispose } from "../../sdk/std/signal.ts";
import { widgetKernel } from "../../sdk/gui/internal/widget-kernel-access.ts";
/** How far the bar's screen is from each side of the desktop, and its size
 *  where the desktop is larger. */
interface ScreenInset {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
  readonly width: number | null;
  readonly height: number | null;
}
const NO_INSET: ScreenInset = {
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
  width: null,
  height: null,
};
function primaryInset(): ScreenInset {
  if (screens().length < 2) return NO_INSET;
  const { left, top, width, height } = primaryScreen();
  const all = viewport();
  return {
    top,
    right: all.width - left - width,
    bottom: all.height - top - height,
    left,
    width,
    height,
  };
}

export interface TaskbarDependencies {
  desktopEnvironment: () => UiEnvironment;
  isMobile: () => boolean;
  taskbarEdge: ReadSignal<"top" | "bottom" | "left" | "right">;
  isVertical: (edge: string) => boolean;
  /** The renderer gives the taskbar a frame of its own, which it fills. */
  taskbarOwnsFrame: () => boolean;
  /** Tell the renderer the taskbar's edge and thickness (taskbar-placement.ts). */
  placeTaskbar: (edge: "top" | "bottom" | "left" | "right", thickness: number) => void;
  closeStartMenu: () => void;
  initStartMenu: (trigger: Box) => Dispose;
  positionQuickLaunchRoot: (root: Box) => Dispose;
  startMenuOpen: ReadSignal<boolean>;
  toggleStartMenu: () => Promise<void>;
  createQuickLaunch: ((close: () => void) => Box) | null;
  createTaskButtons: () => Box;
  createTray: (() => Box) | null;
  createClock: () => Box;
  createDesktopPager: (() => Box) | null;
  createShowDesktop: (() => Box) | null;
  initEdge: (root: Surface) => Dispose;
  initTaskbarContextMenu: (root: Surface) => void;
  initVolume: () => Dispose;
  edgeForPoint: (x: number, y: number) => "top" | "bottom" | "left" | "right";
  getEdge: () => "top" | "bottom" | "left" | "right";
  applyEdge: ((edge: string, options: { persist: boolean }) => void) | null;
}
export function createTaskbar(dependencies: TaskbarDependencies) {
  const {
    desktopEnvironment,
    isMobile,
    taskbarEdge,
    isVertical,
    taskbarOwnsFrame,
    placeTaskbar,
    closeStartMenu,
    initStartMenu,
    positionQuickLaunchRoot,
    startMenuOpen,
    toggleStartMenu,
    createQuickLaunch,
    createTaskButtons,
    createTray,
    createClock,
    createDesktopPager,
    createShowDesktop,
    initEdge,
    initTaskbarContextMenu,
    initVolume,
    edgeForPoint,
    getEdge,
    applyEdge,
  } = dependencies;
  const mobile = isMobile();
  const vertical = computed(() => !mobile && isVertical(taskbarEdge.get()));
  const atTop = computed(() => mobile || taskbarEdge.get() === "top");
  const atBottom = computed(() => !mobile && taskbarEdge.get() === "bottom");
  const atLeft = computed(() => !mobile && taskbarEdge.get() === "left");
  const atRight = computed(() => !mobile && taskbarEdge.get() === "right");

  // The bar is on the primary screen, wherever that is in the desktop.
  const screenInset = signal(primaryInset());

  const root = createTaskbarSurface();
  root.own(
    onScreensChange(() => {
      screenInset.set(primaryInset());
    }),
  );
  try {
    // Interactive wallpapers keep clear of the bar.
    root.own(publishDesktopObstacle("taskbar", root));
    // A taskbar in a renderer-owned frame fills that frame.
    if (taskbarOwnsFrame()) root.absolute();
    else root.fixed();
    root.size(mobile ? 18 : 15);
    root.own(
      effect(() => {
        // Over the icons still, under every window.
        root.z(taskbarCovered.get() ? Z_LAYERS.desktop + 1 : Z_LAYERS.taskbar);
      }),
    );
    root.own(
      effect(() => {
        const upright = vertical.get();
        const hosted = taskbarOwnsFrame();
        if (hosted) {
          const thickness = mobile ? MOBILE_TASKBAR_HEIGHT : upright ? 132 : 28;
          placeTaskbar(mobile ? "top" : taskbarEdge.get(), thickness);
        }
        const inset = hosted ? NO_INSET : screenInset.get();
        // The bar reaches the screen's edge and pads itself into the host's
        // safe area there (iOS's status bar and home indicator, a notch), so
        // its face runs under them and its controls stay clear; the strut
        // (edge.ts) leaves out what the safe area already reserves. A frame
        // the renderer places is its own thickness and keeps no safe area.
        const edge = mobile ? "top" : taskbarEdge.get();
        // Which of the bar's sides pad into the safe area: the docked one,
        // and the two the bar runs along (a mobile bar's spacers do those).
        const safe = (side: "top" | "right" | "bottom" | "left"): 0 | undefined => {
          if (hosted) return undefined;
          if (side === edge) return 0;
          if (mobile) return undefined;
          const along = upright
            ? side === "top" || side === "bottom"
            : side === "left" || side === "right";
          return along ? 0 : undefined;
        };
        const thick = (base: number) =>
          hosted || mobile
            ? px(base)
            : calculatedLength(px(base), "add", environmentLength(`safe-area-inset-${edge}`));
        widgetKernel(root)
          .layout({
            paddingTopSafeArea: safe("top"),
            paddingRightSafeArea: safe("right"),
            paddingBottomSafeArea: safe("bottom"),
            paddingLeftSafeArea: safe("left"),
            position: hosted ? "absolute" : "fixed",
            mode: upright ? "column" : "row",
            top: hosted || atTop.get() || upright ? px(inset.top) : undefined,
            right: hosted || atRight.get() || !upright ? px(inset.right) : undefined,
            bottom: hosted || atBottom.get() || upright ? px(inset.bottom) : undefined,
            left: hosted || atLeft.get() || !upright ? px(inset.left) : undefined,
          })
          .w(hosted ? percent(100) : upright ? thick(132) : (inset.width ?? percent(100)))
          .h(
            hosted
              ? percent(100)
              : mobile
                ? calculatedLength(
                    px(MOBILE_TASKBAR_HEIGHT),
                    "add",
                    environmentLength("safe-area-inset-top"),
                  )
                : upright
                  ? (inset.height ?? percent(100))
                  : thick(28),
          )
          .borderTop(
            atBottom.get() ? accentColor(0.55) : foregroundColor(0.85),
            atBottom.get() ? 1 : 0,
          )
          .borderBottom(
            atTop.get() ? accentColor(0.55) : foregroundColor(0.85),
            atTop.get() ? 1 : 0,
          )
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

    const start = taskbarButton(new Box("taskbar-start"), () => void toggleStartMenu())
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
    // A press on the bar's own background focuses the bar; Tab then walks
    // its buttons.
    root.takeFocusOnPress();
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

    const quickLaunch = createQuickLaunch?.(closeStartMenu);
    quickLaunch?.own(positionQuickLaunchRoot(quickLaunch));
    const tasks = createTaskButtons();
    const tray = createTray?.();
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
    const pager = createDesktopPager?.().controlId("yore-desktop-pager");
    if (pager) {
      if (mobile) pager.hidden();
      else pager.inlineFlex();
      pager.own(
        effect(() => {
          const upright = vertical.get();
          pager
            .h(upright ? "auto" : "100%")
            .flexNone()
            .padY(upright ? 9 : 0)
            .padX(upright ? 0 : 9)
            .borderLeft(upright ? foregroundColor(0.85) : accentColor(0.35), upright ? 0 : 1)
            .borderTop(upright ? accentColor(0.35) : foregroundColor(0.85), upright ? 1 : 0);
        }),
      );
    }
    const showDesktop = createShowDesktop?.().controlId("yore-show-desktop");
    if (showDesktop) {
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
    }
    const leftSafeSpacer = mobile
      ? new Box().flexNone().w(environmentLength("safe-area-inset-left"))
      : null;
    const rightSafeSpacer = mobile
      ? new Box().flexNone().w(environmentLength("safe-area-inset-right"))
      : null;
    root.children(
      [
        leftSafeSpacer,
        start,
        quickLaunch,
        tasks,
        tray?.noDrag(),
        clock.noDrag(),
        pager?.noDrag(),
        showDesktop?.noDrag(),
        rightSafeSpacer,
      ].filter((widget): widget is Box => !!widget),
    );
    root.open(desktopEnvironment());
    root.own(initStartMenu(start));
    root.own(initEdge(root));
    initTaskbarContextMenu(root);
    root.own(initVolume());

    if (!mobile && applyEdge) {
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
        // Start and move returned above; end/cancel both persist the final edge.
        if (!dragging) return;
        dragging = false;
        applyEdge(getEdge(), { persist: true });
      });
    }

    return root;
  } catch (error) {
    try {
      root.dispose();
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], "Taskbar setup failed");
    }
    throw error;
  }
}
