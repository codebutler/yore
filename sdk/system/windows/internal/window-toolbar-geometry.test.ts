import { required as requireFixture } from "../../../std/testing/required.ts";
// A window whose view declares its toolbar after the window system placed
// it (setup runs after completeWindowMount) keeps a stable saved frame from
// one launch to the next: the real placement (initializeWindowSize +
// placeWindow) and its geometry-settled save, on the Skia renderer.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../../vendor/canvaskit/canvaskit.cjs";
import { Command } from "../../../gui/commands.ts";
import { Box } from "../../../gui/internal/widgets/box.ts";
import { Window, windowSystem } from "../../../gui/internal/widgets/window.ts";
import { SkiaText } from "../../../platform/renderer/skia-text.ts";
import { SkiaWidgetRenderer } from "../../../platform/renderer/skia-renderer.ts";
import { bindTestStorage } from "../../../platform/storage-test-fixture.ts";
import { themePalette } from "../../../platform/theme-palette.ts";
import type { NormalWindowPresentationRequest } from "./semantic-window-mounts.ts";
import { initializeWindowSize, placeWindow, type WindowPlacementHost } from "./window-placement.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;

let release: () => void;
beforeEach(() => {
  release = bindTestStorage(new Map());
});
afterEach(() => {
  release();
});

type Saved = { left: number; top: number; width: number; height: number };

/** One launch: mount, place as the window system does, build the view (which
 *  declares the toolbar), let the geometry settle, and quit. */
function launch(
  saved: Map<string, Saved>,
  sizing: { contentWidth?: number; contentHeight?: number },
) {
  const surface = requireFixture(
    kit.MakeSurface(800, 600),
    "window-toolbar-geometry.test.ts:41: expected kit.MakeSurface(800, 600)",
  );
  const text = new SkiaText(kit, { ui: face, mono: face });
  const renderer = new SkiaWidgetRenderer();
  const win = new Window({ frame: { name: "toolbar-geometry" } });
  win.child(new Box().grow());
  const mounted = win.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    reducedMotion: true,
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 800,
        viewportHeight: 600,
        containingWidth: 800,
        containingHeight: 600,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  windowSystem(win).reveal(false);
  windowSystem(win).configure({ app: "notes" });
  const settled: (() => void)[] = [];
  const host: WindowPlacementHost = {
    mobile: false,
    current: () => true,
    size: () => win.frame(),
    observeSize: () => () => {},
    microtask: () => {},
    screen: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    nextPosition: () => ({ left: 40, top: 40 }),
    geometryKey: () => "notes",
    appWindowPlaces: () => [],
    isSnapped: () => false,
    onGeometrySettled: (listener) => {
      settled.push(listener);
      return () => {};
    },
    workArea: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    maximize: () => {},
    onGestureStart: () => () => {},
    geometry: {
      load: (key) => saved.get(key) ?? null,
      save: (key, value) => saved.set(key, value),
    },
  };
  const request: NormalWindowPresentationRequest = {
    app: "notes",
    title: "toolbar-geometry",
    width: sizing.contentWidth ? null : 400,
    height: sizing.contentWidth ? null : 300,
    contentWidth: sizing.contentWidth ?? null,
    contentHeight: sizing.contentHeight ?? null,
    noResize: false,
    minWidth: null,
    minHeight: null,
    exactInitialSize: false,
    aspectBody: false,
    center: false,
    defaultRightInset: undefined,
    geometryKey: "notes",
    position: null,
    modal: false,
    sheet: null,
    dialog: undefined,
  };
  initializeWindowSize(win, request, host);
  placeWindow(win, request, host);
  // setup: the view adds its commands and declares its toolbar.
  win.addCommand(new Command("bold", "Bold").icon("format-bold"));
  win.toolbar(["bold"], { id: "main" });
  for (const listener of settled) listener();
  const tree = renderer.tree(windowSystem(win).frameId());
  tree.flush();
  const body = tree.layout.windowBodyViewport(win.id);
  const result = { frame: win.frame().height, body: { width: body.width, height: body.height } };
  mounted.dispose();
  text.dispose();
  surface.dispose();
  return result;
}

test("a restored frame keeps its saved height across launches", () => {
  const saved = new Map<string, Saved>([["notes", { left: 40, top: 40, width: 400, height: 300 }]]);
  const heights = [1, 2, 3].map(() => launch(saved, {}).frame);
  expect(heights).toEqual([300, 300, 300]);
  expect(
    requireFixture(
      saved.get("notes"),
      'window-toolbar-geometry.test.ts:127: expected saved.get("notes")',
    ).height,
  ).toBe(300);
});

test("a content-sized window is exact on first launch and stable after", () => {
  const saved = new Map<string, Saved>();
  const first = launch(saved, { contentWidth: 320, contentHeight: 200 });
  expect(first.body).toEqual({ width: 320, height: 200 });
  const later = [1, 2].map(() => launch(saved, { contentWidth: 320, contentHeight: 200 }));
  expect(later.map((l) => l.frame)).toEqual([first.frame, first.frame]);
  expect(later.map((l) => l.body)).toEqual([first.body, first.body]);
});
