import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Window } from "../../gui/internal/widgets/window.ts";
import { themePalette } from "../theme-palette.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

function fixture() {
  const surface = kit.MakeSurface(300, 200)!;
  const text = new SkiaText(kit, {});
  const renderer = new SkiaWidgetRenderer();
  const root = new Window({
    frame: { name: "motion", noTitlebar: true, width: 80, height: 80 },
  });
  const clock = {
    time: 0,
    frames: new Set<(time: number) => void>(),
    now() {
      return this.time;
    },
    frame(callback: (time: number) => void) {
      this.frames.add(callback);
      return () => {
        this.frames.delete(callback);
      };
    },
  };
  const frames = clock.frames;
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    reducedMotion: false,
    clock,
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 300,
        viewportHeight: 200,
        containingWidth: 300,
        containingHeight: 200,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  root.reveal(false);
  return {
    root,
    frames,
    advance(time: number) {
      clock.time = time;
      const callbacks = [...frames];
      frames.clear();
      for (const callback of callbacks) callback(time);
    },
    dispose() {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}

test("Skia window movement animates on host frames and settles once", async () => {
  const f = fixture();
  try {
    const settled: number[] = [];
    f.root.onGeometryChange((frame) => settled.push(frame.left));
    const completion = f.root.moveTo(100, 40, 300);
    expect(f.root.frame()).toMatchObject({ left: 0, top: 0 });
    f.advance(75);
    // A quarter into CSS ease-in-out is roughly 13%, not smoothstep's 16%.
    expect(f.root.frame().left).toBeCloseTo(12.916, 2);
    f.advance(150);
    expect(f.root.frame().left).toBeCloseTo(50, 3);
    expect(f.root.frame().top).toBeCloseTo(20, 3);
    expect(settled).toEqual([]);
    f.advance(300);
    await completion;
    expect(f.root.frame()).toMatchObject({ left: 100, top: 40 });
    expect(settled).toEqual([100]);
    expect(f.frames.size).toBe(0);
  } finally {
    f.dispose();
  }
});

test("a new geometry command cancels Skia window movement", async () => {
  const f = fixture();
  try {
    const completion = f.root.moveTo(100, 40, 300);
    f.advance(150);
    f.root.setGeometry({ left: 25, top: 30 });
    await completion;
    expect(f.frames.size).toBe(0);
    f.advance(300);
    expect(f.root.frame()).toMatchObject({ left: 25, top: 30 });
  } finally {
    f.dispose();
  }
});

test("unmount cancels a pending Skia window movement", async () => {
  const f = fixture();
  const completion = f.root.moveTo(100, 40, 300);
  f.dispose();
  await completion;
  expect(f.frames.size).toBe(0);
});
