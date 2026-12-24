import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { loadCoreFontAssets } from "../font-assets.ts";
import { bindModuleWorkerFactory } from "../make-worker.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaTextRaster, type RasterParagraphInput } from "./skia-text-raster.ts";
import type { TextRasterRequest } from "./skia-text-raster-thread.ts";
import type { SkiaApi } from "./skia-api.ts";
import {
  awaitEditingGeometry,
  EditingCapacity,
  EditingSelectionOverflow,
} from "./skia-editing-proxy.ts";
import { prepareSkiaRichProfile } from "./skia-rich-profile.ts";
import { parseRichHtml } from "./rich-text-html.ts";
import { wordProcessorPolicy } from "./rich-text-policy.ts";
import { SkiaRichPresentation } from "./skia-rich-presentation.ts";
import { SkiaRichParagraph, SkiaRichParagraphCache } from "./skia-rich-paragraph.ts";
import { SkiaRichDocument } from "./skia-rich-document.ts";
import { SkiaRichSurface } from "./skia-rich-surface.ts";
import type { PrepareRichEditingHost, RichEditingHost } from "./rich-editing-host.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const fonts = await loadCoreFontAssets(
  (path) =>
    fixturePromise(
      () => new Uint8Array(readFileSync(new URL(`../../../${path}`, import.meta.url))).buffer,
    ),
  { documentFamilies: true },
);

test("repeated geometry reads stay constant-time across many rich blocks", () => {
  const paragraph = {
    onGeometryReplacement: () => () => {},
    offsets: { toDisplay: () => 0 },
    caret: () => ({ left: 1, top: 0, width: 1, height: 20 }),
    dispose: () => {},
  } as unknown as SkiaRichParagraph;
  const makeDocument = (size: number) =>
    Reflect.construct(SkiaRichDocument, [
      320,
      size * 20,
      Array.from({ length: size }, (_, i) => ({
        paragraph,
        left: 0,
        top: i * 20,
        width: 320,
        height: 20,
        end: 1,
        area: null,
      })),
    ]) as SkiaRichDocument;
  const measure = (document: SkiaRichDocument) => {
    for (let i = 0; i < 20; i++) document.caret({ block: 0, offset: 0 });
    let sum = 0;
    const start = performance.now();
    for (let i = 0; i < 250; i++) sum += document.caret({ block: 0, offset: 0 }).left;
    expect(sum).toBe(250);
    return performance.now() - start;
  };
  const short = makeDocument(200);
  const long = makeDocument(20_000);
  try {
    const control = measure(short);
    const manyBlocks = measure(long);
    expect(manyBlocks).toBeLessThan(control * 20 + 80);
  } finally {
    short.dispose();
    long.dispose();
  }
});

function harness() {
  const raster = new SkiaTextRaster(kit, fonts);
  let measures = 0,
    queries = 0,
    maxBatch = 0,
    fail = false,
    failQuery = false,
    failRanges = false,
    delay = 0,
    mainUnits = 0;
  const shaped: string[] = [];
  const unbind = bindModuleWorkerFactory(() => {
    const inputs = new Map<number, RasterParagraphInput>();
    const worker = {
      onmessage: null as ((event: unknown) => void) | null,
      terminate() {},
      postMessage(data: TextRasterRequest | { type: "init" }) {
        if (data.type === "init") return;
        setTimeout(() => {
          const requestId = "id" in data ? data.id : undefined;
          try {
            if (data.type === "drop") {
              raster.drop(data.input);
              return;
            }
            if (data.type === "measure") {
              measures++;
              if (fail) throw new Error("paragraph failed");
            }
            if (data.type === "editing-query") {
              queries++;
              maxBatch = Math.max(maxBatch, data.calls.length);
              if (data.input) inputs.set(data.layoutId, data.input);
              if (failQuery || (failRanges && data.calls.some((call) => call.method === "ranges")))
                throw new Error("geometry failed");
            }
            const result =
              data.type === "measure"
                ? raster.measure(data.request, data.input)
                : data.type === "editing-query"
                  ? raster.queryBatch(
                      requireFixture(
                        inputs.get(data.layoutId),
                        "skia-rich-worker.test.ts:115: expected inputs.get(data.layoutId)",
                      ),
                      data.calls,
                    )
                  : raster.raster(data.input, data.tile, data.selection);
            worker.onmessage?.({
              data: structuredClone({ id: requestId, result }),
            });
          } catch (error) {
            worker.onmessage?.({
              data: {
                id: requestId,
                error: String(error),
                capacity: error instanceof EditingCapacity,
                selection: error instanceof EditingSelectionOverflow,
              },
            });
          }
        }, delay);
      },
    };
    return worker as unknown as Worker;
  });
  const tracked: SkiaApi = {
    ...kit,
    ParagraphBuilder: {
      ...kit.ParagraphBuilder,
      MakeFromFontCollection(style, collection) {
        const builder = kit.ParagraphBuilder.MakeFromFontCollection(style, collection);
        const add = builder.addText.bind(builder);
        builder.addText = (value) => {
          mainUnits = Math.max(mainUnits, value.length);
          if (value.length > 32768) throw new Error("unbounded rich main-thread shaping");
          shaped.push(value);
          add(value);
        };
        return builder;
      },
    },
  };
  const text = new SkiaText(tracked, fonts);
  const service = {
    editingLayoutAsync: (request: Parameters<SkiaText["editingLayoutAsync"]>[0]) =>
      text.richEditingLayout(() => {}, request),
    resolveFontFamily: (name: string) => text.resolveFontFamily(name),
    fontFamilies: (role: Parameters<SkiaText["fontFamilies"]>[0]) => text.fontFamilies(role),
    fontMetrics: (...args: Parameters<SkiaText["fontMetrics"]>) => text.fontMetrics(...args),
  };
  const root = (html: string) =>
    parseRichHtml(
      html,
      wordProcessorPolicy(() => false),
    ).root;
  const prepare = (html: string, signal = new AbortController().signal) =>
    prepareSkiaRichProfile(
      service,
      root(html),
      320,
      { color: () => kit.BLACK, icon: () => {} },
      signal,
    );
  return {
    text,
    prepare,
    root,
    service,
    shaped,
    get counts() {
      return { measures, queries, maxBatch, mainUnits };
    },
    set fail(value: boolean) {
      fail = value;
    },
    set delay(value: number) {
      delay = value;
    },
    set failRanges(value: boolean) {
      failRanges = value;
    },
    set failQuery(value: boolean) {
      failQuery = value;
    },
    async dispose() {
      text.dispose();
      raster.dispose();
      await unbind();
    },
  };
}

test("rich paragraphs shape in the shared worker, batch metadata and retain exact styled geometry", async () => {
  const h = harness();
  const html = `<p>${"abcd ".repeat(20000)}<b>אבג é</b></p><p>Other paragraph</p>`;
  const native = new SkiaText(kit, fonts);
  const root = h.root(html);
  const reference = await prepareSkiaRichProfile(
    native,
    root,
    320,
    { color: () => kit.BLACK, icon: () => {} },
    new AbortController().signal,
  );
  const layout = await h.prepare(html);
  try {
    expect(h.counts.measures).toBe(1);
    expect(h.counts.maxBatch).toBe(3);
    expect(h.counts.mainUnits).toBeLessThan(32768);
    expect(layout.height).toBeCloseTo(reference.height, 3);
    for (const offset of [0, 1, 99999, 100000]) {
      const point = { path: [0, 0], offset };
      const caret = await awaitEditingGeometry(() => layout.treeCaret(point));
      expect(caret).toEqual(reference.treeCaret(point));
      expect(await awaitEditingGeometry(() => layout.treeHit(caret.left, caret.top))).toEqual(
        reference.treeHit(caret.left, caret.top),
      );
    }
    const selection = {
      anchor: { path: [0, 0], offset: 99995 },
      focus: { path: [0, 1, 0], offset: 5 },
    };
    expect(await awaitEditingGeometry(() => layout.treeRanges(selection))).toEqual(
      reference.treeRanges(selection),
    );
    expect(layout.unbreakable()).toEqual(reference.unbreakable());
    const surface = requireFixture(
      kit.MakeSurface(320, 200),
      "skia-rich-worker.test.ts:237: expected kit.MakeSurface(320, 200)",
    );
    try {
      for (let i = 0; i < 80 && !layout.paintReady({ top: 0, bottom: 200 }); i++) {
        h.text.beginFrame();
        layout.draw(surface.getCanvas(), 0, 0, { top: 0, bottom: 200 }, kit);
        await Bun.sleep(2);
      }
      expect(layout.paintReady({ top: 0, bottom: 200 })).toBe(true);
    } finally {
      surface.dispose();
    }
  } finally {
    layout.dispose();
    reference.dispose();
    native.dispose();
    await h.dispose();
  }
});

test("ordinary rich paragraphs stay native; a 10 MB paragraph shows a bounded refusal beside editable text", async () => {
  const h = harness();
  let yielded = false;
  const timer = setTimeout(() => {
    yielded = true;
  }, 0);
  const ordinary = await h.prepare(("<p>" + "abc ".repeat(250) + "</p>").repeat(20));
  clearTimeout(timer);
  expect(yielded).toBe(true);
  ordinary.dispose();
  expect(h.counts.measures).toBe(0);
  const layout = await h.prepare(`<p>${"x".repeat(10485760)}</p><p>Edit here</p>`);
  try {
    expect(h.counts.measures).toBe(0);
    expect(h.counts.mainUnits).toBeLessThan(1024);
    expect(h.shaped.some((value) => value.includes("Paragraph too large to display"))).toBe(true);
    expect(layout.treeCaret({ path: [1, 0], offset: 4 }).height).toBeGreaterThan(0);
    expect(layout.treeCaret({ path: [0, 0], offset: 10485760 }).height).toBeGreaterThan(0);
    expect(layout.height).toBeLessThan(500);
  } finally {
    layout.dispose();
    await h.dispose();
  }
});

test("rich tile replacement keeps painted text and disposal releases both leases", async () => {
  const h = harness();
  let prepare!: PrepareRichEditingHost;
  const surface = new SkiaRichSurface(
    kit,
    { left: 0, top: 0, width: 320, height: 200, right: 320, bottom: 200 },
    (attach) => {
      prepare = attach;
      return {} as RichEditingHost;
    },
    (value, width, signal) =>
      prepareSkiaRichProfile(
        h.service,
        value.root,
        width,
        { color: () => kit.BLACK, icon: () => {} },
        signal,
      ),
    () => {},
  );
  const raster = requireFixture(
    kit.MakeSurface(320, 200),
    "skia-rich-worker.test.ts:301: expected kit.MakeSurface(320, 200)",
  );
  const canvas = raster.getCanvas();
  const draw = () => {
    h.text.beginFrame();
    canvas.clear(kit.WHITE);
    surface.draw(canvas, kit.BLACK, kit.BLUE, false);
    return Array.from(
      requireFixture(
        canvas.readPixels(0, 0, {
          width: 320,
          height: 200,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "skia-rich-worker.test.ts:308: expected canvas.readPixels(0, 0, { width: 320, height: 200, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.S",
      ),
    );
  };
  const value = (revision: number, letter: string) => ({
    revision,
    root: h.root(`<p>${letter.repeat(100000)}</p>`),
    selection: {
      anchor: { path: [0, 0], offset: 0 },
      focus: { path: [0, 0], offset: 0 },
    },
  });
  const old = new AbortController(),
    next = new AbortController();
  try {
    (await prepare(value(1, "a"), old.signal))();
    let before: number[] = [];
    for (let i = 0; i < 20; i++) {
      before = draw();
      await Bun.sleep(2);
    }
    expect(before.some((byte, index) => index % 4 !== 3 && byte < 40)).toBe(true);
    h.delay = 20;
    const pending = prepare(value(2, "b"), next.signal);
    expect(draw()).toEqual(before);
    (await pending)();
    old.abort(new Error("superseded"));
    expect(draw()).toEqual(before);
    for (let i = 0; i < 20; i++) {
      draw();
      await Bun.sleep(5);
    }
    expect(draw()).not.toEqual(before);
  } finally {
    await surface.dispose();
    raster.dispose();
    await h.dispose();
  }
});

test("persistent rich metadata failures give a bounded excerpt without holding the font barrier", async () => {
  const h = harness();
  h.failQuery = true;
  const layout = await h.prepare(`<p>${"x".repeat(100000)}</p><p>Other</p>`);
  try {
    expect(h.counts.queries).toBeLessThanOrEqual(4);
    expect(h.shaped.some((value) => value.includes("temporarily unavailable"))).toBe(true);
    await h.text.layoutsSettled();
    expect(layout.treeCaret({ path: [1, 0], offset: 3 }).height).toBeGreaterThan(0);
  } finally {
    layout.dispose();
    await h.dispose();
  }
});

test("rich geometry responses are bounded and unexpected host failures are not converted to excerpts", async () => {
  const h = harness();
  const layout = await h.prepare(`<p style="font-size:300px">${"x ".repeat(20000)}</p>`);
  try {
    expect(h.shaped.some((value) => value.includes("exceeds display capacity"))).toBe(true);
    expect(h.counts.mainUnits).toBeLessThan(1024);
  } finally {
    layout.dispose();
    await h.dispose();
  }
  const failure = new Error("unexpected host failure");
  {
    expect(
      SkiaRichParagraph.prepare(
        {
          editingLayoutAsync: () => {
            return fixturePromise(() => {
              throw failure;
            });
          },
        },
        "x".repeat(100000),
        { family: "ui", size: 14 },
        300,
        kit.BLACK,
        [],
        null,
        new AbortController().signal,
      ),
    ).rejects.toBe(failure);
    await Promise.resolve();
  }
});

test("failed rich shaping retries three times then shows an excerpt; cancellation releases pending presentation", async () => {
  const h = harness();
  h.fail = true;
  const html = `<p>${"x".repeat(100000)}</p><p>Still editable</p>`;
  const layout = await h.prepare(html);
  try {
    expect(h.counts.measures).toBe(3);
    expect(h.shaped.some((value) => value.includes("temporarily unavailable"))).toBe(true);
    await h.text.layoutsSettled();
    expect(layout.treeCaret({ path: [1, 0], offset: 5 }).height).toBeGreaterThan(0);
  } finally {
    layout.dispose();
  }
  h.fail = false;
  h.delay = 20;
  const host = new SkiaRichPresentation((value, signal) =>
    prepareSkiaRichProfile(
      h.service,
      value.root,
      320,
      { color: () => kit.BLACK, icon: () => {} },
      signal,
    ),
  );
  const controller = new AbortController();
  const pending = host.prepare(
    {
      root: h.root(html),
      revision: 1,
      selection: {
        anchor: { path: [0, 0], offset: 0 },
        focus: { path: [0, 0], offset: 100000 },
      },
    },
    controller.signal,
  );
  await Bun.sleep(1);
  const reason = new Error("closed");
  controller.abort(reason);
  {
    expect(pending).rejects.toBe(reason);
    await Promise.resolve();
  }
  await host.dispose();
  await h.text.layoutsSettled();
  await Bun.sleep(30);
  await h.dispose();
});

test("capacity selection settles with an excerpt, navigation escapes, and export refuses missing content", async () => {
  const h = harness();
  const layout = await h.prepare(`<p>${"abc אבג ".repeat(5000)}</p><p>Other</p>`);
  const presentation = new SkiaRichPresentation(() => fixturePromise(() => layout));
  try {
    const started = performance.now();
    const install = await presentation.prepare(
      {
        revision: 1,
        root: h.root("<p>unused</p>"),
        selection: {
          anchor: { path: [0, 0], offset: 0 },
          focus: { path: [1, 0], offset: 3 },
        },
      },
      new AbortController().signal,
    );
    install();
    expect(performance.now() - started).toBeLessThan(2000);
    expect(h.shaped.some((value) => value.includes("Selection too complex to display"))).toBe(true);
    const queries = h.counts.queries;
    await Bun.sleep(60);
    expect(h.counts.queries).toBe(queries);
    expect(layout.height).toBeLessThan(500);
    expect(layout.treeCaret({ path: [1, 0], offset: 4 }).top).toBeLessThan(500);
    expect(() => {
      layout.assertExportable();
    }).toThrow("paragraph 1");
    let point = { path: [0, 0], offset: 0 },
      affinity: -1 | 1 = 1;
    for (let i = 0; i < 20 && point.path[0] === 0; i++) {
      const next = layout.treeVertical(point, 1, undefined, affinity);
      point = { path: [...next.point.path], offset: next.point.offset };
      affinity = next.affinity;
    }
    expect(point.path[0]).toBe(1);
    expect(layout.treeCaret({ path: [1, 0], offset: 4 }).height).toBeGreaterThan(0);
  } finally {
    await presentation.dispose();
    await h.dispose();
  }
});

test("permanent line/run capacity failures do not retry and use capacity wording", async () => {
  const h = harness();
  try {
    for (const html of [
      `<p>${"abcd ".repeat(80000)}</p>`,
      `<p>${"<b>ab</b> cd ".repeat(15000)}</p>`,
    ]) {
      const measures = h.counts.measures;
      const layout = await h.prepare(html);
      expect(h.counts.measures - measures).toBe(1);
      expect(() => {
        layout.assertExportable();
      }).toThrow("excerpt");
      layout.dispose();
    }
    expect(h.shaped.filter((value) => value.includes("exceeds display capacity")).length).toBe(2);
    expect(h.shaped.some((value) => value.includes("temporarily unavailable"))).toBe(false);
  } finally {
    await h.dispose();
  }
});

test("persistent selection failure settles and the next presentation still installs", async () => {
  const h = harness();
  const layout = await h.prepare(`<p>${"abcd ".repeat(20000)}</p><p>Other</p>`);
  h.failRanges = true;
  const layouts = [layout, await h.prepare("<p>Next input</p>")];
  const presentation = new SkiaRichPresentation(() =>
    fixturePromise(() =>
      requireFixture(layouts.shift(), "skia-rich-worker.test.ts:509: expected layouts.shift()"),
    ),
  );
  try {
    const install = await presentation.prepare(
      {
        revision: 1,
        root: h.root("<p>unused</p>"),
        selection: {
          anchor: { path: [0, 0], offset: 0 },
          focus: { path: [1, 0], offset: 3 },
        },
      },
      new AbortController().signal,
    );
    install();
    expect(h.shaped.some((value) => value.includes("temporarily unavailable"))).toBe(true);
    expect(presentation.view?.revision).toBe(1);
    const next = await presentation.prepare(
      {
        revision: 2,
        root: h.root("<p>Next input</p>"),
        selection: {
          anchor: { path: [0, 0], offset: 1 },
          focus: { path: [0, 0], offset: 1 },
        },
      },
      new AbortController().signal,
    );
    next();
    expect(presentation.view?.revision).toBe(2);
  } finally {
    await presentation.dispose();
    await h.dispose();
  }
});

test("background geometry is ready on the first paint and unchanged paragraphs share owned layouts", async () => {
  const h = harness();
  const cache = new SkiaRichParagraphCache();
  const prepare = (html: string) =>
    prepareSkiaRichProfile(
      h.service,
      h.root(html),
      320,
      { color: () => kit.BLACK, icon: () => {} },
      new AbortController().signal,
      undefined,
      undefined,
      cache,
    );
  const html = `<p><span style="background-color:#ff0">${"abcd ".repeat(20000)}</span></p><p>Other</p>`;
  const first = await prepare(html);
  const count = h.counts.measures;
  const second = await prepare(html.replace("Other", "Changed"));
  first.dispose();
  const surface = requireFixture(
    kit.MakeSurface(320, 200),
    "skia-rich-worker.test.ts:563: expected kit.MakeSurface(320, 200)",
  );
  try {
    expect(h.counts.measures).toBe(count);
    expect(() => {
      second.drawBackground(kit, surface.getCanvas(), 0, 0, {
        top: 0,
        bottom: 200,
      });
    }).not.toThrow();
    expect(
      await awaitEditingGeometry(() => second.treeCaret({ path: [0, 0, 0], offset: 99999 })),
    ).toBeDefined();
    cache.dispose();
    expect(second.treeCaret({ path: [1, 0], offset: 4 }).height).toBeGreaterThan(0);
  } finally {
    surface.dispose();
    second.dispose();
    cache.dispose();
    await h.dispose();
  }
});

test("a document of more paragraphs than are kept beside it is not shaped again", async () => {
  const h = harness();
  const cache = new SkiaRichParagraphCache();
  let shaped = 0;
  const service: typeof h.service = {
    ...h.service,
    editingLayoutAsync: (request) => {
      shaped++;
      return h.service.editingLayoutAsync(request);
    },
  };
  const lines = Array.from({ length: 700 }, (_, index) => `<p>Line ${String(index)}</p>`);
  const prepare = (html: string) => {
    cache.beginLayout();
    return prepareSkiaRichProfile(
      service,
      h.root(html),
      320,
      { color: () => kit.BLACK, icon: () => {} },
      new AbortController().signal,
      undefined,
      undefined,
      cache,
    );
  };
  const first = await prepare(lines.join(""));
  const whole = shaped;
  lines[3] = "<p>Another line</p>";
  const second = await prepare(lines.join(""));
  first.dispose();
  try {
    expect(whole).toBeGreaterThanOrEqual(700);
    expect(shaped - whole).toBe(whole / 700);
  } finally {
    second.dispose();
    cache.dispose();
    await h.dispose();
  }
});

for (const spans of [520, 1000, 1500])
  test(`rich background batch retains all ${String(spans)} answers through first paint`, async () => {
    const h = harness();
    const html = `<p>${"abcd ".repeat(3500)}${'<span style="background-color:#ff0">ab</span> cd '.repeat(spans)}</p><p>Other</p>`;
    const layout = await h.prepare(html);
    const surface = requireFixture(
      kit.MakeSurface(320, 200),
      "skia-rich-worker.test.ts:590: expected kit.MakeSurface(320, 200)",
    );
    try {
      expect(h.counts.measures).toBe(1);
      expect(h.counts.maxBatch).toBe(spans);
      expect(() => {
        layout.assertExportable();
      }).not.toThrow();
      expect(() => {
        layout.drawBackground(kit, surface.getCanvas(), 0, 0, {
          top: 0,
          bottom: 200,
        });
      }).not.toThrow();
      expect(h.shaped.some((value) => value.includes("unavailable"))).toBe(false);
    } finally {
      surface.dispose();
      layout.dispose();
      await h.dispose();
    }
  });

test("1500 find matches prefetch in bounded batches and a failed prefetch never rejects the layout", async () => {
  const h = harness();
  const selections = Array.from({ length: 1500 }, (_, i) => ({
    anchor: { path: [0, 0], offset: i * 20 },
    focus: { path: [0, 0], offset: i * 20 + 3 },
  }));
  try {
    for (const fail of [false, true]) {
      const layout = await h.prepare(`<p>${"the quick brown fox ".repeat(5000)}</p><p>Other</p>`);
      h.failRanges = fail;
      try {
        const rects = await layout.prepareRanges(selections, new AbortController().signal);
        expect(rects).toHaveLength(1500);
        if (!fail) {
          expect(rects.every((boxes) => boxes.length > 0)).toBe(true);
          expect(h.counts.maxBatch).toBe(256);
          expect(() => {
            layout.assertExportable();
          }).not.toThrow();
        }
        expect(
          await awaitEditingGeometry(() => layout.treeCaret({ path: [1, 0], offset: 3 })),
        ).toBeDefined();
      } finally {
        layout.dispose();
      }
    }
  } finally {
    await h.dispose();
  }
});

test("late selection fallback recomposes a numbered list and its following paragraph", async () => {
  const h = harness();
  const layout = await h.prepare(`<ol><li>${"abc אבג ".repeat(5000)}</li></ol><p>Other</p>`);
  try {
    expect(layout.height).toBeGreaterThan(10000);
    await awaitEditingGeometry(() =>
      layout.treeRanges({
        anchor: { path: [0, 0, 0], offset: 0 },
        focus: { path: [1, 0], offset: 3 },
      }),
    );
    const caret = await awaitEditingGeometry(() => layout.treeCaret({ path: [1, 0], offset: 3 }));
    expect(caret.top).toBeLessThan(500);
    expect(layout.height).toBeLessThan(500);
  } finally {
    layout.dispose();
    await h.dispose();
  }
});

test("failed background geometry degrades without rejecting the document", async () => {
  const h = harness();
  h.failRanges = true;
  const layout = await h.prepare(
    `<p><span style="background-color:#ff0">${"abcd ".repeat(4000)}</span></p><p>Other</p>`,
  );
  try {
    expect(h.shaped.some((value) => value.includes("temporarily unavailable"))).toBe(true);
    expect(layout.treeCaret({ path: [1, 0], offset: 3 }).height).toBeGreaterThan(0);
  } finally {
    layout.dispose();
    await h.dispose();
  }
});

test("a late find fallback clamps a scrolled viewport to the recomposed document", async () => {
  const h = harness();
  let prepare!: PrepareRichEditingHost;
  const surface = new SkiaRichSurface(
    kit,
    { left: 0, top: 0, width: 320, height: 200, right: 320, bottom: 200 },
    (attach) => {
      prepare = attach;
      return {} as RichEditingHost;
    },
    (value, width, signal) =>
      prepareSkiaRichProfile(
        h.service,
        value.root,
        width,
        { color: () => kit.BLACK, icon: () => {} },
        signal,
      ),
    () => {},
  );
  try {
    const point = { path: [1, 0], offset: 3 };
    (
      await prepare(
        {
          revision: 1,
          root: h.root(`<p>${"abcd ".repeat(20000)}</p><p>Other</p>`),
          selection: { anchor: point, focus: point },
        },
        new AbortController().signal,
      )
    )();
    expect(surface.documentPoint(0, 0).y).toBeGreaterThan(10000);
    h.failRanges = true;
    await surface.prepareRanges([
      { anchor: { path: [0, 0], offset: 0 }, focus: { path: [0, 0], offset: 3 } },
    ]);
    expect(surface.documentPoint(0, 0).y).toBeLessThan(500);
  } finally {
    await surface.dispose();
    await h.dispose();
  }
});
