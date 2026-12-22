import { required as requireFixture } from "../../std/testing/required.ts";
import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { awaitEditingGeometry } from "./skia-editing-proxy.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaEditorSurface } from "./skia-editor.ts";
import { TextEditingSession } from "../../gui/internal/text-editing.ts";
import { bindModuleWorkerFactory } from "../make-worker.ts";
import { singleFaceFontAssets } from "../font-assets.ts";
import type { RasterParagraphInput } from "./skia-text-raster.ts";
import { SkiaTextRaster } from "./skia-text-raster.ts";
import type { TextRasterRequest } from "./skia-text-raster-thread.ts";
import type { SkiaApi } from "./skia-api.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;

// A test that times out keeps running in the background; bun:test does not
// cancel it. Each test therefore registers one guarded cleanup that afterEach
// runs, so a timeout cannot leave the module worker factory bound for the next
// test (#2946). The test's own `finally` calls the same guarded function.
let pendingCleanup: (() => Promise<void>) | null = null;
const registerCleanup = (cleanup: () => Promise<void>): (() => Promise<void>) => {
  let running: Promise<void> | null = null;
  const once = () => (running ??= cleanup());
  pendingCleanup = once;
  return once;
};
afterEach(async () => {
  const cleanup = pendingCleanup;
  pendingCleanup = null;
  await cleanup?.();
});

test("long editor frames defer shaping, publish tiles, and replay selection, composition and pointer input", async () => {
  const fonts = singleFaceFontAssets({ ui: face, mono: face });
  const raster = new SkiaTextRaster(kit, fonts);
  let workers = 0,
    changed = 0,
    maxShaped = 0,
    loadingPaints = 0,
    failQuery = false,
    failMeasure = false;
  const stop = new AbortController();
  // The fake worker answers on the test's own thread, so every wait below is
  // on a real signal: the replies it still owes (`workerIdle`), and `events`,
  // which counts posts, replies and editor invalidations. A wall-clock sleep
  // under a loaded runner either wastes time or races the shaping it waits on.
  let inFlight = 0,
    events = 0,
    holdReplies = false;
  let idleWaiters: (() => void)[] = [];
  let eventWaiters: (() => void)[] = [];
  const held: (() => void)[] = [];
  const event = () => {
    events++;
    const waiters = eventWaiters;
    eventWaiters = [];
    for (const resolve of waiters) resolve();
  };
  const answered = () => {
    inFlight--;
    event();
    if (inFlight > 0) return;
    const waiters = idleWaiters;
    idleWaiters = [];
    for (const resolve of waiters) resolve();
  };
  const workerIdle = () =>
    inFlight === 0
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          idleWaiters.push(resolve);
        });
  const nextEvent = () =>
    new Promise<void>((resolve) => {
      eventWaiters.push(resolve);
    });
  const releaseReplies = () => {
    holdReplies = false;
    for (const deliver of held.splice(0)) deliver();
  };
  const unbind = bindModuleWorkerFactory(() => {
    workers++;
    const layouts = new Map<number, RasterParagraphInput>();
    const deliveries = new Set<ReturnType<typeof setTimeout>>();
    let terminated = false;
    const worker = {
      onmessage: null as ((event: unknown) => void) | null,
      terminate() {
        terminated = true;
        for (const timer of deliveries) {
          clearTimeout(timer);
          answered();
        }
        deliveries.clear();
      },
      postMessage(data: TextRasterRequest | { type: "init" }) {
        if (data.type === "init") return;
        inFlight++;
        event();
        const reply = () => {
          const requestId = "id" in data ? data.id : undefined;
          try {
            if (terminated) return;
            if (data.type === "editing-query" && failQuery) {
              failQuery = false;
              throw new Error("query failed");
            }
            if (data.type === "measure" && failMeasure) {
              failMeasure = false;
              throw new Error("worker failed");
            }
            if (data.type === "drop") {
              raster.drop(data.input);
              return;
            }
            if (data.type === "editing-query" && data.input) layouts.set(data.layoutId, data.input);
            const result =
              data.type === "measure"
                ? raster.measure(data.request, data.input)
                : data.type === "editing-query"
                  ? raster.queryBatch(
                      requireFixture(
                        layouts.get(data.layoutId),
                        "skia-editor-worker.test.ts: expected layouts.get(data.layoutId)",
                      ),
                      data.calls,
                    )
                  : raster.raster(data.input, data.tile, data.selection);
            // Exercise the real transport's clone boundary, including bidi enums.
            worker.onmessage?.({ data: structuredClone({ id: requestId, result }) });
          } catch (error) {
            worker.onmessage?.({ data: { id: requestId, error: String(error) } });
          } finally {
            answered();
          }
        };
        // A worker always answers in a later task, never inside postMessage.
        const deliver = () => {
          const timer = setTimeout(() => {
            deliveries.delete(timer);
            reply();
          }, 0);
          deliveries.add(timer);
        };
        if (holdReplies) held.push(deliver);
        else deliver();
      },
    };
    return worker as unknown as Worker;
  });
  const tracked: SkiaApi = {
    ...kit,
    ParagraphBuilder: {
      ...kit.ParagraphBuilder,
      MakeFromFontCollection(style, fonts) {
        const builder = kit.ParagraphBuilder.MakeFromFontCollection(style, fonts),
          add = builder.addText.bind(builder);
        builder.addText = (value) => {
          if (value === "Preparing text…") loadingPaints++;
          maxShaped = Math.max(maxShaped, value.length);
          if (value.length > 32768) throw new Error("unbounded main-thread shape");
          add(value);
        };
        return builder;
      },
    },
  };
  const text = new SkiaText(tracked, fonts),
    // One 40,000-character line: over EDITOR_LINE_LIMIT, so it is shaped off
    // the main thread, and over the 32,768-character bound `addText` enforces,
    // so an unbounded main-thread shape still throws. The fake worker shapes on
    // this thread; a longer line only costs CPU a loaded runner does not have.
    session = new TextEditingSession("abcdefghij".repeat(4000));
  const editor = new SkiaEditorSurface(
    tracked,
    text,
    (r) => session.apply(r),
    () => {
      changed++;
      event();
    },
  );
  editor.reducedMotion = true;
  const surface = requireFixture(
      kit.MakeSurface(320, 200),
      "skia-editor-worker.test.ts: expected kit.MakeSurface(320, 200)",
    ),
    canvas = surface.getCanvas();
  const cleanup = registerCleanup(async () => {
    stop.abort();
    releaseReplies();
    try {
      editor.dispose();
      await editor.layoutsSettled();
      session.dispose();
      text.dispose();
      surface.dispose();
    } finally {
      // Terminates the fake workers, which cancels every reply still queued,
      // so nothing touches the raster after it is disposed.
      await unbind();
      raster.dispose();
    }
  });
  const draw = () => {
    // A timed-out body still running after cleanup unwinds here.
    if (stop.signal.aborted) throw new Error("test cleaned up");
    text.beginFrame();
    canvas.clear(kit.WHITE);
    editor.draw(
      canvas,
      { left: 0, top: 0, width: 320, height: 200, right: 320, bottom: 200 },
      kit.BLACK,
      kit.BLUE,
      true,
    );
  };
  // Waits until the worker has answered everything, then for something new to
  // happen unless something already did since `seen`.
  const quiesce = async (seen: number) => {
    await workerIdle();
    if (events === seen) await nextEvent();
  };
  const settle = async () => {
    for (let i = 0; i < 100; i++) {
      const seen = events;
      draw();
      await editor.layoutsSettled();
      await workerIdle();
      if (editor.caret && text.resourceCount > 1) return;
      await quiesce(seen);
    }
    throw new Error("no rendered editor");
  };
  const inkInTopRows = () => {
    const pixels = requireFixture(
      canvas.readPixels(0, 0, {
        width: 320,
        height: 30,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      }),
      "skia-editor-worker.test.ts: expected canvas.readPixels(0, 0, 320, 30)",
    );
    let ink = 0;
    for (let i = 0; i < pixels.length; i += 4)
      if (pixels[i] < 40 && pixels[i + 1] < 40 && pixels[i + 2] < 40) ink++;
    return ink;
  };
  try {
    draw();
    expect(editor.layoutPending).toBe(true);
    expect(maxShaped).toBeLessThan(32768);
    await settle();
    expect(workers).toBe(1);
    expect(changed).toBeGreaterThan(0);
    // A reduced-motion editor has no blink timer to rescue missing tile invalidation.
    let ink = 0;
    for (let frame = 0; frame < 100; frame++) {
      const seen = events;
      draw();
      ink = inkInTopRows();
      if (ink > 50) break;
      await quiesce(seen);
    }
    expect(ink).toBeGreaterThan(50);
    editor.apply({ type: "select", anchor: 39990, focus: 40000 });
    await settle();
    expect(editor.apply({ type: "read" }).state.selection).toMatchObject({
      anchor: 39990,
      focus: 40000,
    });
    editor.apply({ type: "preedit", text: "日本", start: 2, length: 0 });
    await settle();
    expect(editor.apply({ type: "read" }).state.composing).not.toBeNull();
    editor.apply({ type: "cancel-composition" });
    await settle();
    editor.apply({ type: "text", text: "END" });
    await settle();
    expect(editor.apply({ type: "read" }).document.endsWith("END")).toBe(true);
    editor.apply({ type: "select", anchor: 0, focus: 0 });
    editor.apply({ type: "search", input: { action: "update", query: { text: "END" } } });
    editor.apply({ type: "search", input: { action: "next" } });
    await settle();
    expect(editor.apply({ type: "read" }).state.selection.focus).toBe(39993);
    editor.apply({ type: "search", input: { action: "close" } });
    editor.scrollTo(120000, 0);
    await settle();
    // A real queued hit requires worker geometry before applying the pointer.
    editor.pointer("down", 100, 10, false);
    editor.pointer("up", 100, 10, false);
    await editor.layoutsSettled();
    await settle();
    expect(maxShaped).toBeLessThan(32768);
    // Once text is painted, neither continuous edits nor a failed query may
    // replace it with loading copy or throw out of the shared draw loop.
    editor.apply({ type: "select", anchor: 39993, focus: 39993 });
    await settle();
    for (let i = 0; i < 8; i++) {
      draw();
      await workerIdle();
    }
    const loadingBefore = loadingPaints;
    failQuery = true;
    editor.apply({ type: "select", anchor: 39950, focus: 39950 });
    await settle();
    // Each keystroke's frames are drawn while the worker still owes its
    // replies, so the caret they show is provisional; then the replies land.
    let provisionalCarets = 0;
    for (let key = 0; key < 8; key++) {
      holdReplies = true;
      editor.apply({ type: "text", text: "q" });
      for (let frame = 0; frame < 4; frame++) {
        draw();
        if (editor.caret) provisionalCarets++;
        await Promise.resolve();
      }
      releaseReplies();
      await workerIdle();
    }
    await settle();
    expect(provisionalCarets).toBeGreaterThan(0);
    expect(loadingPaints).toBe(loadingBefore);
    failMeasure = true;
    editor.apply({ type: "text", text: "z" });
    await settle();
    expect(loadingPaints).toBe(loadingBefore);
    const generation = new AbortController();
    const request = Object.freeze({
      value: "x".repeat(20000),
      style: { family: "ui", size: 14, nowrap: true } as const,
      width: 320,
      color: kit.BLACK,
      styled: null,
      paint: null,
      signal: generation.signal,
    });
    const retained = await text.deferredEditingLayout(() => {}, request);
    expect(request.signal).toBe(generation.signal);
    // Unchanged blocks survive update(), which aborts their build generation.
    generation.abort(new Error("new paragraph generation"));
    expect((await awaitEditingGeometry(() => retained.caret(19000))).left).toBeGreaterThan(1000);
    retained.dispose();
  } catch (error) {
    // After a timeout, afterEach has already cleaned up and failed the test;
    // the orphaned body must not report a second, unrelated error.
    if (!stop.signal.aborted) throw error;
  } finally {
    await cleanup();
  }
}, 10000);

test("persistent editor failure cannot hold font changes or repeatedly restart the worker", async () => {
  let constructions = 0,
    attempts = 0,
    terminations = 0;
  const unbind = bindModuleWorkerFactory(() => {
    constructions++;
    const worker = {
      onmessage: null as ((event: unknown) => void) | null,
      terminate() {
        terminations++;
      },
      postMessage(data: TextRasterRequest | { type: "init" }) {
        if (data.type !== "measure") return;
        attempts++;
        queueMicrotask(() =>
          worker.onmessage?.({ data: { id: data.id, error: "persistent paragraph failure" } }),
        );
      },
    };
    return worker as unknown as Worker;
  });
  const fonts = singleFaceFontAssets({ ui: face, mono: face });
  const text = new SkiaText(kit, fonts),
    session = new TextEditingSession("x".repeat(100000));
  const editor = new SkiaEditorSurface(
    kit,
    text,
    (r) => session.apply(r),
    () => {},
  );
  const surface = requireFixture(
      kit.MakeSurface(320, 200),
      "skia-editor-worker.test.ts:263: expected kit.MakeSurface(320, 200)",
    ),
    canvas = surface.getCanvas();
  const cleanup = registerCleanup(async () => {
    try {
      editor.dispose();
      await editor.layoutsSettled();
      text.dispose();
      session.dispose();
      surface.dispose();
    } finally {
      await unbind();
    }
  });
  const deadline = async <T>(operation: Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout>;
    try {
      return await Promise.race([
        operation,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error("font barrier did not settle"));
          }, 300);
        }),
      ]);
    } finally {
      clearTimeout(requireFixture(timer, "skia-editor-worker.test.ts:275: expected timer"));
    }
  };
  try {
    editor.draw(
      canvas,
      { left: 0, top: 0, right: 320, bottom: 200, width: 320, height: 200 },
      kit.BLACK,
      kit.BLUE,
      true,
    );
    await deadline(
      (async () => {
        while (attempts < 3) await Bun.sleep(5);
      })(),
    );
    expect(attempts).toBe(3);
    expect(constructions).toBe(1);
    expect(terminations).toBe(0);
    expect(editor.layoutPending).toBe(true);
    await deadline(text.layoutsSettled());
    await Bun.sleep(150);
    expect(attempts).toBe(3);
    const revision = text.fontRevision;
    await deadline(text.registerFallbackFont("recovery-font", face.slice(0)));
    await deadline(text.replaceFontStacks({ mono: fonts.stacks.mono }));
    expect(text.fontRevision).toBe(revision + 2);
    editor.dispose();
    await deadline(editor.layoutsSettled());
    // The renderer also releases parked builds whose caller supplied no signal.
    const direct = text
      .deferredEditingLayout(() => {}, {
        value: "y".repeat(100000),
        style: { family: "ui", size: 14 },
        width: 320,
      })
      .catch((error: unknown) => error);
    await Bun.sleep(250);
    text.dispose();
    expect(await deadline(direct)).toBeInstanceOf(Error);
  } finally {
    await cleanup();
  }
});
