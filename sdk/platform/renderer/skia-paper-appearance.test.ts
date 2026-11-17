import { required as requireFixture } from "../../std/testing/required.ts";
import { Color } from "../../std/color.ts";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Window } from "../../gui/internal/widgets/window.ts";
import { themePalette } from "../theme-palette.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer, type SkiaTarget } from "./skia-renderer.ts";
import type { WindowFramePaperAppearance } from "./types.ts";
import { windowFrameNode as frameOf } from "../../gui/internal/window-frame/frame-node.ts";
import { windowSystem } from "../../gui/internal/widgets/window.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

function appearance(red: number, colorId = "paper"): WindowFramePaperAppearance {
  return {
    colorId,
    palette: {
      accent: { rgb: [red, 20, 30], opacity: 1 },
      paper: { rgb: [250, 240, 200], opacity: 1 },
      ink: { rgb: [40, 30, 20], opacity: 1 },
      lineColor: { rgb: [red, 20, 30], opacity: 0.25 },
      thumb: { rgb: [red, 20, 30], opacity: 1 },
    },
  };
}

function fixture(red: number) {
  const surface = requireFixture(
    kit.MakeSurface(40, 40),
    "skia-paper-appearance.test.ts:33: expected kit.MakeSurface(40, 40)",
  );
  const text = new SkiaText(kit, {});
  const renderer = new SkiaWidgetRenderer();
  const root = new Window({
    frame: {
      name: `paper-${String(red)}`,
      noTitlebar: true,
      noResize: true,
      width: 40,
      height: 40,
    },
  });
  const marker = new Box().w(20).h(20).background(Color.accent);
  const baseMarker = new Box().w(20).h(20).background(Color.danger);
  root.children([marker, baseMarker]);
  root.setPaperAppearance(appearance(red));
  let base = themePalette("light");
  let invalidations = 0;
  const target: SkiaTarget = {
    kit,
    surface,
    text,
    scale: 1,
    get palette() {
      return base;
    },
    reducedMotion: true,
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 40,
        viewportHeight: 40,
        containingWidth: 40,
        containingHeight: 40,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
    invalidate: () => invalidations++,
  };
  root.mount(renderer, target);
  windowSystem(root).reveal(false);
  root.setActive(true);
  const tree = renderer.tree(windowSystem(root).frameId());
  const pixel = (id = marker.id) => {
    renderer.draw(tree);
    const rect = tree.rect(id);
    const image = surface.makeImageSnapshot();
    try {
      return Array.from(
        requireFixture(
          image.readPixels(
            Math.floor(rect.left + rect.width / 2),
            Math.floor(rect.top + rect.height / 2),
            {
              width: 1,
              height: 1,
              colorType: kit.ColorType.RGBA_8888,
              alphaType: kit.AlphaType.Unpremul,
              colorSpace: kit.ColorSpace.SRGB,
            },
          ),
          "skia-paper-appearance.test.ts:78: expected image.readPixels( Math.floor(rect.left + rect.width / 2), Math.floor(rect.top + rect.height / 2), { width: 1, height: 1, colorType: kit.ColorType.RGBA",
        ),
      );
    } finally {
      image.delete();
    }
  };
  return {
    root,
    renderer,
    tree,
    pixel,
    baseMarker,
    invalidations: () => invalidations,
    base: () => base,
    setBase: (next: typeof base) => {
      base = next;
    },
    dispose: () => {
      root.dispose();
      surface.dispose();
      text.dispose();
    },
  };
}

test("paper accent is retained per Skia tree and reset restores the live base palette", () => {
  const first = fixture(180);
  const second = fixture(70);
  try {
    expect(first.pixel()).toEqual([180, 20, 30, 255]);
    expect(second.pixel()).toEqual([70, 20, 30, 255]);

    const beforeUpdate = first.invalidations();
    const originalBaseAccent = first.base().accent;
    first.root.setPaperAppearance(appearance(210, "next")).flush();
    expect(first.pixel()).toEqual([210, 20, 30, 255]);
    expect(second.pixel()).toEqual([70, 20, 30, 255]);
    expect(first.invalidations()).toBeGreaterThan(beforeUpdate);
    expect(first.base().accent).toBe(originalBaseAccent);

    const dark = themePalette("dark");
    const changedBase = { ...dark, danger: { rgb: [1, 2, 3] as const, opacity: 1 } };
    first.setBase(changedBase);
    expect(first.pixel()).toEqual([210, 20, 30, 255]);
    expect(first.pixel(first.baseMarker.id)).toEqual([1, 2, 3, 255]);
    first.root.setPaperAppearance(undefined).flush();
    expect(first.pixel()).toEqual([...changedBase.accent.rgb, 255]);
  } finally {
    first.dispose();
    second.dispose();
  }
});

test("Skia rejects nested or malformed paper updates before mutating the batch", () => {
  const host = fixture(120);
  try {
    const mountAppearance = appearance(130);
    const directRoot = new Window({
      frame: { name: "direct-paper", noTitlebar: true, noResize: true, width: 40, height: 40 },
    });
    const directSnapshot = frameOf(directRoot).snapshot();
    const directRenderer = new SkiaWidgetRenderer();
    const directTree = directRenderer.mount(
      {
        ...directSnapshot,
        state: {
          ...directSnapshot.state,
          content: { ...directSnapshot.state.content, windowPaper: mountAppearance },
        },
      },
      host.tree.target,
      host.tree.events,
      host.tree.inputs,
    );
    mountAppearance.palette.accent.rgb[0] = 1;
    expect(
      directTree.scene.get(directTree.scene.rootId).state.content.windowPaper?.palette.accent
        .rgb[0],
    ).toBe(130);
    directRenderer.unmount(directTree);

    const patchAppearance = appearance(140);
    host.renderer.apply(host.tree, [
      {
        type: "content",
        id: windowSystem(host.root).frameId(),
        changes: { windowPaper: patchAppearance },
      },
    ]);
    patchAppearance.palette.accent.rgb[0] = 2;
    expect(
      host.tree.scene.get(windowSystem(host.root).frameId()).state.content.windowPaper?.palette
        .accent.rgb[0],
    ).toBe(140);
    expect(host.pixel()).toEqual([140, 20, 30, 255]);

    const before = host.tree.scene.get(host.root.id).state.layout.width;
    const nested = new Window({
      frame: { name: "nested", paper: true, noTitlebar: true, noResize: true },
    });
    nested.setPaperAppearance(appearance(90));
    expect(() =>
      host.renderer.apply(host.tree, [
        { type: "children", id: host.root.id, children: [frameOf(nested).snapshot()] },
      ]),
    ).toThrow("only on the tree root");
    expect(host.tree.scene.has(windowSystem(nested).frameId())).toBe(false);

    expect(() => {
      // Deliberately send malformed protocol input with the original renderer receiver.
      // oxlint-disable-next-line typescript/unbound-method
      Reflect.apply(host.renderer.apply, host.renderer, [
        host.tree,
        [
          { type: "layout", id: host.root.id, changes: { width: 19 } },
          {
            type: "content",
            id: windowSystem(host.root).frameId(),
            changes: { windowPaper: false },
          },
        ],
      ]);
    }).toThrow("must be an object");
    expect(host.tree.scene.get(host.root.id).state.layout.width).toBe(before);
  } finally {
    host.dispose();
  }
});
