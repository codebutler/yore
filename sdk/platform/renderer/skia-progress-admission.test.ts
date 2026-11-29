import { requiredProperty as requiredFixtureProperty } from "../../std/testing/required.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Progress } from "../../gui/internal/widgets/progress.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer, type SkiaTarget } from "./skia-renderer.ts";
import { themePalette } from "../theme-palette.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

function host(
  options: {
    readonly clock?: () => number;
    readonly reducedMotion?: () => boolean;
  } = {},
) {
  const surface = requireFixture(
    kit.MakeSurface(80, 24),
    "skia-progress-admission.test.ts:21: expected kit.MakeSurface(80, 24)",
  );
  const text = new SkiaText(kit, {});
  const target: SkiaTarget = {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    ...(options.clock ? { clock: { now: options.clock } } : {}),
    ...(options.reducedMotion
      ? {
          get reducedMotion() {
            return requiredFixtureProperty(
              options,
              "reducedMotion",
              "Missing test capability: reducedMotion",
            ).reducedMotion();
          },
        }
      : {}),
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 80,
        viewportHeight: 24,
        containingWidth: 80,
        containingHeight: 24,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  };
  return {
    target,
    dispose: () => {
      text.dispose();
      surface.dispose();
    },
  };
}

test("Progress capability failures happen before renderer registration", () => {
  const cases = [
    {
      options: { reducedMotion: () => false },
      message: "Skia Progress requires a host clock",
    },
    {
      options: { clock: () => 0 },
      message: "Skia Progress requires a host reduced-motion preference",
    },
    {
      options: { clock: () => Number.NaN, reducedMotion: () => false },
      message: "Invalid Skia animation time",
    },
    {
      options: { clock: () => Number.POSITIVE_INFINITY, reducedMotion: () => true },
      message: "Invalid Skia animation time",
    },
  ] as const;

  for (const { options, message } of cases) {
    const renderer = new SkiaWidgetRenderer();
    const progress = new Progress(50);
    const current = host(options);
    try {
      expect(() => progress.mount(renderer, current.target)).toThrow(message);
      expect(() => renderer.tree(progress.id)).toThrow(
        `No Skia tree mounted for ${String(progress.id)}`,
      );
      expect(progress.lifecycle).toBe("detached");
    } finally {
      progress.dispose();
      current.dispose();
    }
  }
});

test("inserting Progress rejects before mutating an admitted static scene", () => {
  const renderer = new SkiaWidgetRenderer();
  const root = new Box();
  const retained = new Box();
  root.append(retained);
  const current = host({ reducedMotion: () => true });
  const mounted = root.mount(renderer, current.target);
  const tree = renderer.tree(root.id);
  const revision = tree.scene.revision;
  const size = tree.scene.size;
  const retainedWidth = tree.scene.get(retained.id).state.layout.width;
  const progress = new Progress(25);
  try {
    retained.w(33);
    root.append(progress);
    expect(() => {
      root.flush();
    }).toThrow("Skia Progress requires a host clock");
    expect(tree.scene.revision).toBe(revision);
    expect(tree.scene.size).toBe(size);
    expect(tree.scene.has(retained.id)).toBeTrue();
    expect(tree.scene.get(retained.id).state.layout.width).toEqual(retainedWidth);
    expect(tree.scene.has(progress.id)).toBeFalse();
  } finally {
    mounted.dispose();
    current.dispose();
  }
});

test("reduced Progress paints phase zero without reading the admitted clock again", () => {
  let reads = 0;
  const renderer = new SkiaWidgetRenderer();
  const progress = new Progress();
  const current = host({
    clock: () => {
      if (++reads > 1) throw new Error("clock was read during reduced paint");
      return 25;
    },
    reducedMotion: () => true,
  });
  const mounted = progress.mount(renderer, current.target);
  const tree = renderer.tree(progress.id);
  try {
    expect(reads).toBe(1);
    expect(() => renderer.draw(tree)).not.toThrow();
    expect(reads).toBe(1);
    expect(tree.painter.animating).toBeFalse();
  } finally {
    mounted.dispose();
    current.dispose();
  }
});

test("motion observation ignores unrelated, foreign, and unmounted trees", () => {
  let reducedMotion = false;
  const staticRenderer = new SkiaWidgetRenderer();
  const staticRoot = new Box();
  const staticHost = host({ reducedMotion: () => reducedMotion });
  const staticMount = staticRoot.mount(staticRenderer, staticHost.target);
  const staticTree = staticRenderer.tree(staticRoot.id);
  try {
    expect(() => {
      staticRenderer.observeProgressMotion(staticTree);
    }).not.toThrow();
    reducedMotion = true;
    expect(() => {
      staticRenderer.observeProgressMotion(staticTree);
    }).not.toThrow();
    reducedMotion = false;
    expect(() => {
      staticRenderer.observeProgressMotion(staticTree);
    }).not.toThrow();
  } finally {
    staticMount.dispose();
    staticHost.dispose();
  }

  let throwPreference = false;
  const renderer = new SkiaWidgetRenderer();
  const foreign = new SkiaWidgetRenderer();
  const progress = new Progress();
  const current = host({
    clock: () => 0,
    reducedMotion: () => {
      if (throwPreference) throw new Error("preference getter was read");
      return false;
    },
  });
  const mounted = progress.mount(renderer, current.target);
  const tree = renderer.tree(progress.id);
  throwPreference = true;
  try {
    expect(() => {
      foreign.observeProgressMotion(tree);
    }).not.toThrow();
    mounted.dispose();
    expect(() => {
      renderer.observeProgressMotion(tree);
    }).not.toThrow();
  } finally {
    mounted.dispose();
    current.dispose();
  }
});
