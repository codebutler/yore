import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { progressFixture } from "../../gui/internal/fixtures/progress.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Progress } from "../../gui/internal/widgets/progress.ts";
import { Window } from "../../gui/internal/widgets/window.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { themePalette } from "../theme-palette.ts";
import type { RenderSnapshot, WidgetId } from "./types.ts";
import { CORE_FONT_ASSETS } from "../font-assets.ts";
import { windowSystem } from "../../gui/internal/widgets/window.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const uiFont = new Uint8Array(
  readFileSync(new URL(`../../../${CORE_FONT_ASSETS.ui[0].path}`, import.meta.url)),
).buffer;

function sceneSnapshot(tree: ReturnType<SkiaWidgetRenderer["tree"]>, id: WidgetId): RenderSnapshot {
  const node = tree.scene.get(id);
  return {
    id: node.id,
    kind: node.kind,
    state: node.state,
    children: node.children.map((child) => sceneSnapshot(tree, child)),
  };
}

test("indeterminate progress uses the admitted clock and exact accepted attachment lifetime", () => {
  let time = 10;
  let reducedMotion = false;
  const surface = requireFixture(
    kit.MakeSurface(160, 18),
    "skia-progress.test.ts:39: expected kit.MakeSurface(160, 18)",
  );
  const text = new SkiaText(kit, { ui: uiFont, mono: uiFont });
  const renderer = new SkiaWidgetRenderer();
  const bar = new Progress().w(160).h(18).chunky();
  const sibling = new Progress(50).w(1).h(1);
  const root = new Box().flow("column").w(160).h(18).children([bar, sibling]);
  const target = {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    clock: { now: () => time },
    get reducedMotion() {
      return reducedMotion;
    },
    environment: {
      typography: { family: "ui" as const, size: 14 },
      metrics: {
        viewportWidth: 160,
        viewportHeight: 18,
        containingWidth: 160,
        containingHeight: 18,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, right: 0, top: 0, bottom: 0 },
      },
    },
  };
  const mounted = root.mount(renderer, target);
  const tree = renderer.tree(root.id);
  try {
    expect(tree.progressStarts.get(bar.id)).toBe(10);
    renderer.draw(tree);
    expect(tree.painter.animating).toBeTrue();
    const phaseZero = surface.makeImageSnapshot();
    time = 160;
    renderer.draw(tree);
    const phaseQuarter = surface.makeImageSnapshot();
    try {
      const read = (image: typeof phaseZero) =>
        requireFixture(
          image.readPixels(0, 0, {
            width: 160,
            height: 18,
            colorType: kit.ColorType.RGBA_8888,
            alphaType: kit.AlphaType.Unpremul,
            colorSpace: kit.ColorSpace.SRGB,
          }),
          "skia-progress.test.ts:80: expected image.readPixels(0, 0, { width: 160, height: 18, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRG",
        );
      const zero = read(phaseZero);
      const quarter = read(phaseQuarter);
      let changed = 0;
      for (let index = 0; index < zero.length; index += 4)
        if (
          zero[index] !== quarter[index] ||
          zero[index + 1] !== quarter[index + 1] ||
          zero[index + 2] !== quarter[index + 2]
        )
          changed++;
      expect(changed).toBeGreaterThan(1_000);
    } finally {
      phaseZero.delete();
      phaseQuarter.delete();
    }

    reducedMotion = true;
    renderer.observeProgressMotion(tree, true);
    renderer.draw(tree);
    expect(tree.painter.animating).toBeFalse();
    time = 200;
    reducedMotion = false;
    renderer.observeProgressMotion(tree, false);
    expect(tree.progressStarts.get(bar.id)).toBe(200);

    bar.value(50).flush();
    expect(tree.progressStarts.has(bar.id)).toBeFalse();
    time = 300;
    bar.value(null).flush();
    expect(tree.progressStarts.get(bar.id)).toBe(300);
    bar.hidden().flush();
    expect(tree.progressStarts.has(bar.id)).toBeFalse();
    time = 400;
    bar.hidden(false).flush();
    expect(tree.progressStarts.get(bar.id)).toBe(400);
    bar.hidden().flush();
    time = 450;
    renderer.apply(tree, [{ type: "layout", id: bar.id, changes: { hidden: undefined } }]);
    expect(tree.progressStarts.get(bar.id)).toBe(450);
    bar.hidden(false).flush();

    root.replaceChildren([sibling]).flush();
    expect(tree.progressStarts.has(bar.id)).toBeFalse();
    time = 500;
    root.replaceChildren([bar, sibling]).flush();
    expect(tree.progressStarts.get(bar.id)).toBe(500);
    root.replaceChildren([sibling, bar]).flush();
    expect(tree.progressStarts.get(bar.id)).toBe(500);

    const barSnapshot = sceneSnapshot(tree, bar.id);
    const siblingSnapshot = sceneSnapshot(tree, sibling.id);
    time = 600;
    renderer.apply(tree, [
      { type: "release", id: bar.id },
      { type: "children", id: root.id, children: [siblingSnapshot, barSnapshot] },
    ]);
    expect(tree.progressStarts.get(bar.id)).toBe(600);

    time = 700;
    renderer.apply(tree, [
      { type: "children", id: root.id, children: [siblingSnapshot] },
      { type: "children", id: root.id, children: [barSnapshot, siblingSnapshot] },
    ]);
    expect(tree.progressStarts.get(bar.id)).toBe(700);

    time = 800;
    renderer.apply(tree, [
      { type: "control", id: bar.id, changes: { progress: 50 } },
      { type: "control", id: bar.id, changes: { progress: null } },
    ]);
    expect(tree.progressStarts.get(bar.id)).toBe(800);

    const determinateSnapshot: RenderSnapshot = {
      ...barSnapshot,
      state: {
        ...barSnapshot.state,
        control: { ...barSnapshot.state.control, progress: 50 },
      },
    };
    time = 900;
    renderer.apply(tree, [
      { type: "children", id: root.id, children: [siblingSnapshot] },
      { type: "children", id: root.id, children: [determinateSnapshot, siblingSnapshot] },
      { type: "control", id: bar.id, changes: { progress: null } },
    ]);
    expect(tree.progressStarts.get(bar.id)).toBe(900);

    const nested = new Box().flow("column").child(bar);
    root.replaceChildren([nested]).flush();
    bar.value(50).flush();
    const nestedSnapshot = sceneSnapshot(tree, nested.id);
    const nestedBar = nestedSnapshot.children[0];
    time = 1_000;
    renderer.apply(tree, [
      {
        type: "children",
        id: root.id,
        children: [
          {
            ...nestedSnapshot,
            children: [
              {
                ...nestedBar,
                state: {
                  ...nestedBar.state,
                  control: { ...nestedBar.state.control, progress: null },
                },
              },
            ],
          },
        ],
      },
    ]);
    expect(tree.progressStarts.get(bar.id)).toBe(1_000);
  } finally {
    mounted.dispose();
    expect(() => {
      renderer.observeProgressMotion(tree, false);
    }).not.toThrow();
    text.dispose();
    surface.dispose();
  }
});

test("window visibility projection restarts Progress and rollback restores its exact phase", () => {
  let time = 10;
  const surface = requireFixture(
    kit.MakeSurface(180, 80),
    "skia-progress.test.ts:211: expected kit.MakeSurface(180, 80)",
  );
  const text = new SkiaText(kit, { ui: uiFont, mono: uiFont });
  const renderer = new SkiaWidgetRenderer();
  const bar = new Progress().w(120);
  const root = new Window({ frame: { name: "Progress" } });
  root.child(bar);
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    clock: { now: () => time },
    reducedMotion: false,
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 180,
        viewportHeight: 80,
        containingWidth: 180,
        containingHeight: 80,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, right: 0, top: 0, bottom: 0 },
      },
    },
  });
  const tree = renderer.tree(windowSystem(root).frameId());
  const state = {
    visible: true,
    minimized: false,
    active: false,
    closed: false,
    collapsed: false,
    maximized: false,
    attention: false,
    notResponding: false,
    offDesktop: false,
    taskButtonHidden: false,
    pinned: false,
    unsaved: false,
  } as const;
  try {
    const accepted = tree.frameProjectionAcceptedRevision;
    const firstRevision = tree.frameProjectionIssuedRevision + 1;
    const initialHide = renderer.prepareWindowFrameProjection(tree, {
      id: windowSystem(root).frameId(),
      revision: firstRevision,
      expectedAcceptedRevision: accepted,
      state: { ...state, visible: false },
    });
    initialHide.commit();
    const initialShow = renderer.prepareWindowFrameProjection(tree, {
      id: windowSystem(root).frameId(),
      revision: firstRevision + 1,
      expectedAcceptedRevision: firstRevision,
      state,
    });
    initialShow.commit();
    expect(tree.progressStarts.get(bar.id)).toBe(10);
    const hidden = renderer.prepareWindowFrameProjection(tree, {
      id: windowSystem(root).frameId(),
      revision: firstRevision + 2,
      expectedAcceptedRevision: firstRevision + 1,
      state: { ...state, visible: false },
    });
    hidden.commit();
    expect(tree.progressStarts.has(bar.id)).toBeFalse();
    hidden.rollback();
    expect(tree.progressStarts.get(bar.id)).toBe(10);

    const hide = renderer.prepareWindowFrameProjection(tree, {
      id: windowSystem(root).frameId(),
      revision: firstRevision + 3,
      expectedAcceptedRevision: firstRevision + 1,
      state: { ...state, visible: false },
    });
    hide.commit();
    time = 30;
    const show = renderer.prepareWindowFrameProjection(tree, {
      id: windowSystem(root).frameId(),
      revision: firstRevision + 4,
      expectedAcceptedRevision: firstRevision + 3,
      state,
    });
    show.commit();
    expect(tree.progressStarts.get(bar.id)).toBe(30);

    const collapsed = renderer.prepareWindowFrameProjection(tree, {
      id: windowSystem(root).frameId(),
      revision: firstRevision + 5,
      expectedAcceptedRevision: firstRevision + 4,
      state: { ...state, collapsed: true },
    });
    collapsed.commit();
    expect(tree.progressStarts.get(bar.id)).toBe(30);
    collapsed.rollback();
    expect(tree.progressStarts.get(bar.id)).toBe(30);
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("determinate progress lays out flat and chunky bars and repaints values", async () => {
  const { root, bars } = progressFixture();
  const surface = requireFixture(
    kit.MakeSurface(160, 80),
    "skia-progress.test.ts:318: expected kit.MakeSurface(160, 80)",
  );
  const text = new SkiaText(kit, {});
  const renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    clock: { now: () => 0 },
    reducedMotion: true,
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 160,
        viewportHeight: 80,
        containingWidth: 160,
        containingHeight: 80,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, right: 0, top: 0, bottom: 0 },
      },
    },
  });
  const tree = renderer.tree(root.id);
  const capture = () => {
    renderer.draw(tree);
    return surface.makeImageSnapshot();
  };
  try {
    expect(
      bars.map((bar) => {
        const state = tree.scene.get(bar.id).state;
        return {
          progress: state.control.progress,
          max: state.control.max,
          valueNow: state.semantics.valueNow,
          valueMin: state.semantics.valueMin,
          valueMax: state.semantics.valueMax,
        };
      }),
    ).toEqual([
      { progress: 0, max: 100, valueNow: 0, valueMin: 0, valueMax: 100 },
      { progress: 50, max: 100, valueNow: 50, valueMin: 0, valueMax: 100 },
      { progress: 100, max: 100, valueNow: 100, valueMin: 0, valueMax: 100 },
      { progress: 50, max: 100, valueNow: 50, valueMin: 0, valueMax: 100 },
    ]);
    expect(
      bars.map((bar) => {
        const { top, width, height } = bar.rect();
        return { top, width, height };
      }),
    ).toEqual(
      [0, 14, 28, 42].map((top, index) => ({ top, width: 160, height: index === 3 ? 18 : 8 })),
    );
    const image = capture();
    const sample = (image: ReturnType<typeof capture>, x: number, y: number) =>
      Array.from(
        requireFixture(
          image.readPixels(x, y, {
            width: 1,
            height: 1,
            colorType: kit.ColorType.RGBA_8888,
            alphaType: kit.AlphaType.Unpremul,
            colorSpace: kit.ColorSpace.SRGB,
          }),
          "skia-progress.test.ts:376: expected image.readPixels(x, y, { width: 1, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB, ",
        ),
      );
    let empty: number[];
    try {
      await Bun.write(
        join(tmpdir(), "yore-progress-skia.png"),
        requireFixture(
          image.encodeToBytes(),
          "skia-progress.test.ts:386: expected image.encodeToBytes()",
        ),
      );
      empty = sample(image, 5, 3);
      expect(sample(image, 5, 17)).not.toEqual(empty);
      expect(sample(image, 100, 17)).toEqual(empty);
      expect(sample(image, 100, 31)).not.toEqual(empty);
      expect(sample(image, 12, 45)).toEqual(empty);
      expect(sample(image, 14, 45)).not.toEqual(empty);
    } finally {
      image.delete();
    }
    bars[2].value(0).flush();
    expect(tree.scene.get(bars[2].id).state).toMatchObject({
      control: { progress: 0, max: 100 },
      semantics: { valueNow: 0, valueMin: 0, valueMax: 100 },
    });
    const updated = capture();
    try {
      expect(sample(updated, 100, 31)).toEqual(empty);
    } finally {
      updated.delete();
    }
    bars[1].value(null).flush();
    const indeterminate = tree.scene.get(bars[1].id).state;
    expect(indeterminate.control.progress).toBeNull();
    expect(indeterminate.semantics.valueNow).toBeUndefined();
    expect(indeterminate.semantics).toMatchObject({ valueMin: 0, valueMax: 100 });
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("determinate progress fill advances over its shared transition duration", () => {
  let time = 0;
  const surface = requireFixture(
    kit.MakeSurface(100, 8),
    "skia-progress.test.ts:421: expected kit.MakeSurface(100, 8)",
  );
  const text = new SkiaText(kit, {});
  const renderer = new SkiaWidgetRenderer();
  const bar = new Progress(0).w(100);
  const mounted = bar.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    clock: { now: () => time },
    reducedMotion: false,
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 100,
        viewportHeight: 8,
        containingWidth: 100,
        containingHeight: 8,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, right: 0, top: 0, bottom: 0 },
      },
    },
  });
  const tree = renderer.tree(bar.id);
  const sample = (x: number) => {
    renderer.draw(tree);
    const image = surface.makeImageSnapshot();
    try {
      return Array.from(
        requireFixture(
          image.readPixels(x, 4, {
            width: 1,
            height: 1,
            colorType: kit.ColorType.RGBA_8888,
            alphaType: kit.AlphaType.Unpremul,
            colorSpace: kit.ColorSpace.SRGB,
          }),
          "skia-progress.test.ts:452: expected image.readPixels(x, 4, { width: 1, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB, ",
        ),
      );
    } finally {
      image.delete();
    }
  };
  try {
    const empty = sample(25);
    bar.value(100).flush();
    expect(sample(25)).toEqual(empty);
    time = 100;
    expect(sample(25)).not.toEqual(empty);
    expect(sample(75)).toEqual(empty);
    time = 200;
    expect(sample(75)).not.toEqual(empty);
    expect(tree.painter.animating).toBeFalse();
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});
