import { wasmYogaEngine } from "./yoga-wasm-engine.ts";
import { fixturePromise } from "../../std/testing/promise.ts";
// A threaded scene layout over a real Bun Worker on real CanvasKit (#1974):
// it agrees with a synchronous SceneLayout node for node, scrolls without a
// request, survives a fallback plus a dropped answer, and answers an exact
// read after a host resize.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Color } from "../../std/color.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Text } from "../../gui/internal/widgets/text.ts";
import { percent } from "../../gui/internal/widgets/widget.ts";
import { bindModuleWorkerFactory } from "../make-worker.ts";
import { singleFaceFontAssets } from "../font-assets.ts";
import { RecordingRenderer } from "../../gui/widget-kernel.ts";
import { RetainedScene } from "./retained-scene.ts";
import { SceneLayout, type LaidOutNode, type SceneLayoutEnvironment } from "./scene-layout.ts";
import { SkiaText } from "./skia-text.ts";
import { ThreadedSceneLayout, hitDiffers } from "./threaded-scene-layout.ts";
import { endLayoutThreads } from "./skia-layout-thread.ts";
import { plainEqual } from "./plain-equal.ts";
import type { SkiaApi } from "./skia-api.ts";
import type { WidgetId } from "./types.ts";

// Real module workers, bound only while this file runs (other files bind
// fakes of their own inside their tests).
let unbind: () => void | Promise<void> = () => {};
const workers: Worker[] = [];
beforeAll(() => {
  // Workers another test file started are still pooled: start from none, so
  // every worker here is one this file made (and can kill).
  endLayoutThreads();
  unbind = bindModuleWorkerFactory((url) => {
    const worker = new Worker(url, { type: "module" });
    workers.push(worker);
    return worker;
  });
});
afterAll(async () => {
  endLayoutThreads();
  await Promise.resolve(unbind());
});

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
function threaded(scene: RetainedScene, measurer: SkiaText = text) {
  let landed: (() => void) | null = null;
  const relayouts = { count: 0 };
  const layout = new ThreadedSceneLayout(
    wasmYogaEngine,
    scene,
    measurer,
    { laidOut: () => landed?.(), relayout: () => relayouts.count++ },
    null,
  );
  const next = () =>
    new Promise<void>((resolve) => {
      landed = resolve;
    });
  return { layout, next, relayouts };
}

function same(scene: RetainedScene, a: { get(id: WidgetId): unknown }, b: SceneLayout): number {
  let mismatches = 0;
  scene.walk((node) => {
    if (!plainEqual(a.get(node.id), b.get(node.id))) mismatches++;
  });
  return mismatches;
}

function sampleScene() {
  const rows = Array.from(
    { length: 30 },
    (_, i) => new Text(`Row ${String(i)}: some words to shape`),
  );
  const list = new Box().w(percent(100)).h(120).scrollY().children(rows);
  const target = new Box().w(50).h(20);
  const root = new Box()
    .w(percent(50))
    .flexCol()
    .children([new Text("Title"), list, target]);
  return { root, list, rows, target, scene: new RetainedScene(root.snapshot()) };
}

test("hit differences cover every geometry, clip and eligibility input", () => {
  const { scene, target } = sampleScene();
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment());
    const base = layout.get(target.id);
    const withPaint = (changes: Partial<LaidOutNode["paint"]>): LaidOutNode => ({
      ...base,
      paint: { ...base.paint, ...changes },
    });
    const withLayout = (changes: Partial<LaidOutNode["layout"]>): LaidOutNode => ({
      ...base,
      layout: { ...base.layout, ...changes },
    });
    const border = { width: 2, color: Color.rgb(0, 0, 0), pattern: "solid" as const };
    const cases: Array<[string, LaidOutNode]> = [
      ["rect", { ...base, rect: { ...base.rect, left: base.rect.left + 1 } }],
      [
        "contentRect",
        { ...base, contentRect: { ...base.contentRect, top: base.contentRect.top + 1 } },
      ],
      ["transform", { ...base, transform: [1, 0, 0, 1, 1, 0] }],
      ["scrollbarGutter", { ...base, scrollbarGutter: { right: 12, bottom: 0 } }],
      ["layout.hidden", withLayout({ hidden: true })],
      ["layout.overflowX", withLayout({ overflowX: "hidden" })],
      ["layout.overflowY", withLayout({ overflowY: "hidden" })],
      ["paint.visibility", withPaint({ visibility: "hidden" })],
      ["paint.pointerEvents", withPaint({ pointerEvents: "none" })],
      ["paint.radius", withPaint({ radius: 4 })],
      ["paint.border", withPaint({ border })],
      ["paint.borderLeft", withPaint({ borderLeft: border })],
      ["paint.borderTop", withPaint({ borderTop: border })],
      ["paint.borderRight", withPaint({ borderRight: border })],
      ["paint.borderBottom", withPaint({ borderBottom: border })],
    ];
    expect(hitDiffers(base, base)).toBe(false);
    for (const [field, changed] of cases)
      expect({ field, changed: hitDiffers(base, changed) }).toEqual({ field, changed: true });
    for (const [field, changed] of [
      ["opacity", withPaint({ opacity: 0.5 })],
      ["color", withPaint({ background: Color.rgb(12, 34, 56) })],
      ["cursor", withPaint({ cursor: "pointer" })],
    ] as const)
      expect({ field, changed: hitDiffers(base, changed) }).toEqual({ field, changed: false });
  } finally {
    layout.dispose();
  }
});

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
    expect(layout.lastDelta).toBeNull();
    expect(layout.fullDamageRevision).toBeGreaterThan(0);
  } finally {
    layout.dispose();
    sync.dispose();
  }
}, 60_000);

test("paint-only deltas keep hit revision while hit style changes advance it", async () => {
  const { scene, target } = sampleScene();
  const { layout, next } = threaded(scene);
  try {
    let landed = next();
    layout.flush(scene, environment());
    await landed;
    const initial = layout.hitRevision;
    const geometry = layout.geometryRevision;

    scene.apply([{ type: "paint", id: target.id, changes: { opacity: 0.5 } }]);
    landed = next();
    layout.flush(scene, environment());
    await landed;
    expect(layout.hitRevision).toBe(initial);
    expect(layout.geometryRevision).toBe(geometry);
    expect(layout.lastDelta?.has(target.id)).toBe(true);

    scene.apply([{ type: "paint", id: target.id, changes: { pointerEvents: "none" } }]);
    landed = next();
    layout.flush(scene, environment());
    await landed;
    expect(layout.hitRevision).toBeGreaterThan(initial);
    expect(layout.geometryRevision).toBe(geometry);
    expect(layout.lastDelta?.has(target.id)).toBe(true);
  } finally {
    layout.dispose();
  }
}, 60_000);

test("scroll revision ignores sibling and hit-only changes, then tracks child geometry", async () => {
  const { scene, list, rows, target } = sampleScene();
  const { layout, next } = threaded(scene);
  try {
    let landed = next();
    layout.flush(scene, environment());
    await landed;
    const before = layout.scrollRevisionFor(list.id);

    scene.apply([{ type: "paint", id: target.id, changes: { pointerEvents: "none" } }]);
    landed = next();
    layout.flush(scene, environment());
    await landed;
    expect(layout.scrollRevisionFor(list.id)).toBe(before);

    scene.apply([
      { type: "layout", id: target.id, changes: { height: { unit: "px", value: 40 } } },
    ]);
    landed = next();
    layout.flush(scene, environment());
    await landed;
    expect(layout.scrollRevisionFor(list.id)).toBe(before);

    scene.apply([
      { type: "layout", id: rows[0].id, changes: { height: { unit: "px", value: 50 } } },
    ]);
    landed = next();
    layout.flush(scene, environment());
    await landed;
    expect(layout.scrollRevisionFor(list.id)).not.toBe(before);
  } finally {
    layout.dispose();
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
    const fullBeforeScroll = layout.fullDamageRevision;
    scene.apply([
      { type: "layout", id: target.id, changes: { height: { unit: "px", value: 30 } } },
    ]);
    landed = next();
    layout.flush(
      scene,
      environment(320, (id) => offsets.get(id)),
    );
    const requests = layout.stats.requests;
    const hitBeforeScroll = layout.hitRevision;
    offsets.set(list.id, { left: 0, top: 40 });
    layout.flush(
      scene,
      environment(320, (id) => offsets.get(id)),
    );
    expect(layout.stats.requests).toBe(requests); // the scroll asked nothing
    expect(layout.hitRevision).toBeGreaterThan(hitBeforeScroll);
    expect(layout.fullDamageRevision).toBeGreaterThan(fullBeforeScroll);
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

test("escalating a scrolled synchronous layout shows it where it was, then agrees", async () => {
  const { scene, list, rows } = sampleScene();
  const offsets = new Map<WidgetId, { left: number; top: number }>([
    [list.id, { left: 0, top: 60 }],
  ]);
  const env = () => environment(320, (id) => offsets.get(id));
  const sync = new SceneLayout();
  let landed: (() => void) | null = null;
  let layout: ThreadedSceneLayout | null = null;
  try {
    sync.flush(scene, env());
    const before = new Map<WidgetId, unknown>();
    scene.walk((node) => {
      before.set(node.id, sync.get(node.id));
    });
    // The seed is read at its own offsets: a scrolled row shows where the
    // synchronous layout placed it, before any delta lands.
    layout = new ThreadedSceneLayout(
      wasmYogaEngine,
      scene,
      text,
      { laidOut: () => landed?.(), relayout: () => {} },
      sync,
    );
    const row = rows[3];
    if (!row) throw new Error("no row");
    expect(layout.get(row.id)).toEqual(sync.get(row.id));
    expect(layout.get(row.id).rect.top).toBe(sync.scrollFree(row.id).rect.top - 60);
    let mismatches = 0;
    scene.walk((node) => {
      if (!plainEqual(layout?.get(node.id), before.get(node.id))) mismatches++;
    });
    expect(mismatches).toBe(0);
    // The first delta lays the scene out again at the same offsets.
    const first = new Promise<void>((resolve) => {
      landed = resolve;
    });
    layout.flush(scene, env());
    await first;
    expect(same(scene, layout, sync)).toBe(0);
    // A scroll after escalation moves the rows and needs no request.
    const requests = layout.stats.requests;
    offsets.set(list.id, { left: 0, top: 20 });
    layout.flush(scene, env());
    sync.flush(scene, env());
    expect(layout.stats.requests).toBe(requests);
    expect(same(scene, layout, sync)).toBe(0);
  } finally {
    layout?.dispose();
    sync.dispose();
  }
}, 60_000);

test("a fallback, a dropped answer and a coalesced reversion end in agreement", async () => {
  // The review's sequence: X red (shown), X blue answered in-flight while
  // main lays out blue itself (the answer is dropped), then X red again.
  const { scene, target } = sampleScene();
  const { layout, next } = threaded(scene);
  const paint = (opacity: number) => {
    scene.apply([{ type: "paint", id: target.id, changes: { opacity } }]);
  };
  try {
    paint(0.5);
    let landed = next();
    layout.flush(scene, environment());
    await landed;
    expect(layout.get(target.id).paint.opacity).toBe(0.5);
    paint(0.8);
    layout.flush(scene, environment()); // in flight
    const hitBeforeFallback = layout.hitRevision;
    layout.exact(() => {
      layout.flush(scene, environment());
    }); // falls back: blue here
    expect(layout.stats.settles).toBe(1);
    expect(layout.hitRevision).toBeGreaterThan(hitBeforeFallback);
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

test("reading a node before its first layout lays out here rather than failing", () => {
  return fixturePromise(() => {
    const { scene, target } = sampleScene();
    const { layout } = threaded(scene);
    try {
      layout.flush(scene, environment());
      expect(layout.get(target.id).rect.width).toBe(50);
      expect(layout.stats.settles).toBe(1);
    } finally {
      layout.dispose();
    }
  });
}, 60_000);

test("a font change reaches the worker's measurer, which is not the disposed one", async () => {
  const measurer = new SkiaText(kit, singleFaceFontAssets({ ui: face }));
  const { scene, target } = sampleScene();
  const { layout, next } = threaded(scene, measurer);
  const sync = new SceneLayout();
  try {
    let landed = next();
    layout.flush(scene, environment());
    await landed;
    await measurer.registerFallbackFont("extra", face.slice(0));
    scene.apply([
      { type: "layout", id: target.id, changes: { height: { unit: "px", value: 44 } } },
    ]);
    landed = next();
    layout.flush(scene, environment());
    await landed;
    expect(layout.stats.failed).toBeNull();
    sync.flush(scene, environment());
    expect(layout.get(target.id).rect.height).toBe(44);
  } finally {
    layout.dispose();
    sync.dispose();
    measurer.dispose();
  }
}, 60_000);

test("a fallback measured with estimates is relaid out when the exact measurement lands", async () => {
  // A main-thread SkiaText made with a worker factory bound answers a long
  // paragraph with an estimate first (#1984); a fallback that used it must
  // not stay current once the exact answer is in.
  const measurer = new SkiaText(kit, singleFaceFontAssets({ ui: face }));
  const long = new Text("i ".repeat(128) + "WWWW ".repeat(3000)).w(398).shrink(0);
  const root = new Box().w(400).flexCol().child(long);
  const scene = new RetainedScene(root.snapshot());
  const env = (): SceneLayoutEnvironment => ({
    ...environment(400),
    measureText: (value, style, available, styled, wrap) =>
      measurer.measure(value, style, available, styled ? { state: styled } : null, wrap),
    intrinsicText: (value, style, styled) =>
      measurer.intrinsic(value, style, styled ? { state: styled } : null),
  });
  const { layout, next } = threaded(scene, measurer);
  const exact = new SceneLayout();
  try {
    const exactLanded = new Promise<void>((resolve) => {
      const stop = measurer.onMeasurementsChanged(() => {
        stop();
        resolve();
      });
    });
    layout.flush(scene, env());
    layout.exact(() => {
      layout.flush(scene, env());
    }); // falls back: an estimate
    const estimated = layout.get(long.id).rect.height;
    expect(layout.stats.settles).toBe(1);
    await exactLanded;
    // What SkiaTree does when its text measurements change.
    layout.invalidateTextMeasurements();
    expect(layout.current).toBe(false);
    let landed = next();
    layout.flush(scene, env());
    await landed;
    // The in-flight answer from before the fallback may be dropped; wait for
    // the one that answers the latest request.
    for (let i = 0; i < 4 && !layout.current; i++) {
      landed = next();
      await landed;
    }
    exact.flush(scene, env());
    expect(layout.current).toBe(true);
    expect(layout.get(long.id).rect.height).toBe(exact.get(long.id).rect.height);
    expect(layout.get(long.id).rect.height).not.toBe(estimated);
  } finally {
    layout.dispose();
    exact.dispose();
    measurer.dispose();
  }
}, 120_000);

test("a worker that dies asks the host to flush, and that flush lays out here", async () => {
  const { scene, target } = sampleScene();
  const { layout, next, relayouts } = threaded(scene);
  try {
    const landed = next();
    layout.flush(scene, environment());
    await landed;
    scene.apply([{ type: "layout", id: target.id, changes: { width: { unit: "px", value: 81 } } }]);
    layout.flush(scene, environment()); // posted; no answer will come
    for (const worker of workers)
      worker.onerror?.(new ErrorEvent("error", { message: "worker lost" }));
    expect(relayouts.count).toBe(1);
    expect(layout.stats.failed).toBe("worker lost");
    layout.flush(scene, environment());
    expect(layout.get(target.id).rect.width).toBe(81);
    expect(layout.current).toBe(true);
  } finally {
    layout.dispose();
  }
}, 60_000);

test("a retained child moved out of a released owner into a hidden subtree lays out finite in a worker", async () => {
  // The kernel's batches, as they come (#2014): `a` leaves the tree with its
  // child, then the child moves into a hidden subtree, then back out.
  const child = new Box().w(40).h(20).child(new Text("abc"));
  const a = new Box().w(100).h(100).child(child);
  const b = new Box().w(100).h(100);
  const hidden = new Box().hidden(true).child(b);
  const root = new Box().w(400).h(400).flexRow().children([a, hidden]);
  const renderer = new RecordingRenderer();
  const mounted = root.mount(renderer, "test");
  const scene = new RetainedScene(root.snapshot());
  const { layout, next } = threaded(scene);
  const step = async () => {
    root.flush();
    for (const patches of renderer.batches.splice(0)) scene.apply(patches);
    const landed = next();
    layout.flush(scene, environment());
    await landed;
    const fresh = new SceneLayout();
    try {
      fresh.flush(scene, environment());
      expect(same(scene, layout, fresh)).toBe(0);
    } finally {
      fresh.dispose();
    }
  };
  try {
    await step();
    root.remove(a);
    await step();
    b.child(child);
    await step();
    expect(layout.get(child.id).rect).toMatchObject({ width: 0, height: 0 });
    root.child(child);
    await step();
    expect(layout.get(child.id).rect).toMatchObject({ width: 40, height: 20 });
    // Every layout was the worker's: none fell back to the main thread.
    expect(layout.stats.settles).toBe(0);
  } finally {
    layout.dispose();
    mounted.unmount();
  }
}, 60_000);
