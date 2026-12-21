import { expect, test } from "bun:test";
import { Box, px, percent, signal } from "../../sdk/gui/toolkit.ts";
import { widgetKernel } from "../../sdk/gui/internal/widget-kernel-access.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { createTaskbar } from "./composition.ts";

test("hosted taskbar keeps explicit thickness before adoption so initEdge does not read a full-viewport strut", () => {
  const host = recordingEnvironment(1440, false);
  const edge = signal<"top" | "bottom" | "left" | "right">("bottom");
  const placed: Array<{ edge: string; thickness: number }> = [];
  let rootLayoutAtInitEdge: {
    position?: unknown;
    top?: unknown;
    bottom?: unknown;
    left?: unknown;
    right?: unknown;
    width?: unknown;
    height?: unknown;
  } | null = null;

  const bar = createTaskbar({
    desktopEnvironment: () => host.environment,
    isMobile: () => false,
    taskbarEdge: edge,
    isVertical: (value) => value === "left" || value === "right",
    taskbarOwnsFrame: () => true,
    placeTaskbar: (dockEdge, thickness) => {
      placed.push({ edge: dockEdge, thickness });
    },
    closeStartMenu: () => {},
    initStartMenu: () => () => {},
    positionQuickLaunchRoot: () => () => {},
    startMenuOpen: signal(false),
    toggleStartMenu: async () => {},
    createQuickLaunch: null,
    createTaskButtons: () => new Box(),
    createTray: null,
    createClock: () => new Box(),
    createDesktopPager: null,
    createShowDesktop: null,
    initEdge: (root) => {
      rootLayoutAtInitEdge = { ...widgetKernel(root).state.layout };
      return () => {};
    },
    initTaskbarContextMenu: () => {},
    initVolume: () => () => {},
    edgeForPoint: () => "bottom",
    getEdge: () => edge.get(),
    applyEdge: null,
  });

  try {
    expect(placed).toEqual([{ edge: "bottom", thickness: 28 }]);
    // Before shellMounted() adopts #yore-taskbar into its host canvas, it sits
    // on document.body. It must declare 28px height (not inset:0 + 100%) so
    // initEdge() reserves 28px instead of the entire viewport height.
    expect(rootLayoutAtInitEdge).toMatchObject({
      position: "absolute",
      top: px(0),
      left: px(0),
      width: percent(100),
      height: px(28),
    });
    expect(rootLayoutAtInitEdge?.bottom).toBeUndefined();
    expect(rootLayoutAtInitEdge?.right).toBeUndefined();

    edge.set("left");
    expect(placed.at(-1)).toEqual({ edge: "left", thickness: 132 });
    const leftLayout = widgetKernel(bar).state.layout;
    expect(leftLayout).toMatchObject({
      position: "absolute",
      top: px(0),
      left: px(0),
      width: px(132),
      height: percent(100),
    });
    expect(leftLayout.bottom).toBeUndefined();
    expect(leftLayout.right).toBeUndefined();
  } finally {
    bar.dispose();
    host.environment.dispose();
  }
});
