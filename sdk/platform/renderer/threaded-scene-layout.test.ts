// A threaded scene layout over a real Bun Worker on real CanvasKit (#1974):
// it agrees with a synchronous SceneLayout node for node, scrolls without a
// request, survives a fallback plus a dropped answer, and answers an exact
// read after a host resize.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Text } from "../../gui/internal/widgets/text.ts";
import { percent } from "../../gui/internal/widgets/widget.ts";
import { bindModuleWorkerFactory } from "../make-worker.ts";
import { singleFaceFontAssets } from "../font-assets.ts";
import { RetainedScene } from "./retained-scene.ts";
import { SceneLayout, type SceneLayoutEnvironment } from "./scene-layout.ts";
import { SkiaText } from "./skia-text.ts";
import { ThreadedSceneLayout } from "./threaded-scene-layout.ts";
import { plainEqual } from "./plain-equal.ts";
import type { SkiaApi } from "./skia-api.ts";
import type { WidgetId } from "./types.ts";

// Real module workers, bound only while this file runs (other files bind
// fakes of their own inside their tests).
let unbind = () => {};
beforeAll(() => {
  unbind = bindModuleWorkerFactory((url) => new Worker(url, { type: "module" }));
});
afterAll(() => unbind());

const kit = (await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
})) as unknown as SkiaApi;
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;
const text = new SkiaText(kit, singleFaceFontAssets({ ui: face }));

function environment(
  width = 320,
  scrollOffset?: SceneLayoutEnvironment["scrollOffset"],
): SceneLayoutEnvironment {
  return {
    metrics: {
      viewportWidth: width,
      viewportHeight: 480,
      containingWidth: width,
      containingHeight: 480,
      fontSize: 14,
      characterWidth: 8,
      safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
    },
    typography: { family: "ui", size: 14 },
    measureText: (value, style, available, styled, wrap) =>
      text.measure(value, style, available, styled ? { state: styled } : null, wrap),
    intrinsicText: (value, style, styled) =>
      text.intrinsic(value, style, styled ? { state: styled } : null),
    ...(scrollOffset ? { scrollOffset } : {}),
  };
}

/** A threaded layout and a promise per landed delta. */
function threaded(scene: RetainedScene) {
  let landed: (() => void) | null = null;
  const layout = new ThreadedSceneLayout(scene, text, { laidOut: () => landed?.() }, null);
  const next = () =>
    new Promise<void>((resolve) => {
      landed = resolve;
    });
  return { layout, next };
}

function same(scene: RetainedScene, a: { get(id: WidgetId): unknown }, b: SceneLayout): number {
  let mismatches = 0;
  scene.walk((node) => {
    if (!plainEqual(a.get(node.id), b.get(node.id))) mismatches++;
  });
  return mismatches;
}

function sampleScene() {
  const rows = Array.from({ length: 30 }, (_, i) => new Text(`Row ${i}: some words to shape`));
  const list = new Box().w(percent(100)).h(120).scrollY().children(rows);
  const target = new Box().w(50).h(20);
  const root = new Box()
    .w(percent(50))
    .flexCol()
    .children([new Text("Title"), list, target]);
  return { root, list, rows, target, scene: new RetainedScene(root.snapshot()) };
}

test("a worker's layout matches a synchronous one node for node", async () => {
  const { scene } = sampleScene();
  const { layout, next } = threaded(scene);
  const sync = new SceneLayout();
  try {
    const landed = next();
    layout.flush(scene, environment());
    expect(layout.has(scene.rootId)).toBe(false); // nothing shown before the first delta
    await landed;
    sync.flush(scene, environment());
    expect(layout.current).toBe(true);
    expect(same(scene, layout, sync)).toBe(0);
    expect(layout.stats.full).toBe(1);
  } finally {
    layout.dispose();
    sync.dispose();
  }
}, 60_000);

test("a scroll while a layout is in flight is placed on read and needs no request", async () => {
  const { scene, list, target } = sampleScene();
  const { layout, next } = threaded(scene);
  const sync = new SceneLayout();
  const offsets = new Map<WidgetId, { left: number; top: number }>();
  try {
    let landed = next();
    layout.flush(
      scene,
      environment(320, (id) => offsets.get(id)),
    );
    await landed;
    // A change goes to the worker; the list scrolls before the answer.
    scene.apply([
      { type: "layout", id: target.id, changes: { height: { unit: "px", value: 30 } } },
    ]);
    landed = next();
    layout.flush(
      scene,
      environment(320, (id) => offsets.get(id)),
    );
    const requests = layout.stats.requests;
    offsets.set(list.id, { left: 0, top: 40 });
    layout.flush(
      scene,
      environment(320, (id) => offsets.get(id)),
    );
    expect(layout.stats.requests).toBe(requests); // the scroll asked nothing
    await landed;
    sync.flush(
      scene,
      environment(320, (id) => offsets.get(id)),
    );
    expect(same(scene, layout, sync)).toBe(0);
  } finally {
    layout.dispose();
    sync.dispose();
  }
}, 60_000);

test("a fallback, a dropped answer and a coalesced reversion end in agreement", async () => {
  // The review's sequence: X red (shown), X blue answered in-flight while
  // main lays out blue itself (the answer is dropped), then X red again.
  const { scene, target } = sampleScene();
  const { layout, next } = threaded(scene);
  const paint = (opacity: number) =>
    scene.apply([{ type: "paint", id: target.id, changes: { opacity } }]);
  try {
    paint(0.5);
    let landed = next();
    layout.flush(scene, environment());
    await landed;
    expect(layout.get(target.id).paint.opacity).toBe(0.5);
    paint(0.8);
    layout.flush(scene, environment()); // in flight
    layout.exact(() => layout.flush(scene, environment())); // falls back: blue here
    expect(layout.stats.settles).toBe(1);
    expect(layout.get(target.id).paint.opacity).toBe(0.8);
    paint(0.5);
    layout.flush(scene, environment()); // waits behind the in-flight answer
    landed = next();
    await landed;
    expect(layout.stats.dropped).toBe(1); // the in-flight blue answer
    expect(layout.get(target.id).paint.opacity).toBe(0.5);
    expect(layout.stats.full).toBe(2); // answered in full after the fallback
    expect(layout.current).toBe(true);
  } finally {
    layout.dispose();
  }
}, 60_000);

test("an exact read after a host resize sees the new size at an unchanged revision", async () => {
  const { scene, root } = sampleScene();
  const { layout, next } = threaded(scene);
  try {
    const landed = next();
    layout.flush(scene, environment(400));
    await landed;
    expect(layout.get(root.id).rect.width).toBe(200);
    const revision = scene.revision;
    const width = layout.exact(() => {
      layout.flush(scene, environment(600));
      return layout.get(root.id).rect.width;
    });
    expect(scene.revision).toBe(revision);
    expect(width).toBe(300);
  } finally {
    layout.dispose();
  }
}, 60_000);

test("reading a node before its first layout lays out here rather than failing", async () => {
  const { scene, target } = sampleScene();
  const { layout } = threaded(scene);
  try {
    layout.flush(scene, environment());
    expect(layout.get(target.id).rect.width).toBe(50);
    expect(layout.stats.settles).toBe(1);
  } finally {
    layout.dispose();
  }
}, 60_000);
