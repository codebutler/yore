import { required as requirePresent } from "../../sdk/std/testing/required.ts";
// Headless Skia Sheet scroll benchmark (#1557): the real Sheet widget on real
// CanvasKit, scrolled one row per step. Each step is `scrollTo` + flush + draw,
// the same work a wheel step costs the Skia desktop minus the browser.
//
//   bun scripts/renderer/sheet-scroll-benchmark.ts [steps] [width] [height]
//   bun --cpu-prof --cpu-prof-dir=$TMPDIR/prof scripts/renderer/sheet-scroll-benchmark.ts
//
// Prints per-step milliseconds (median and mean of the warmed steps), the time
// spent in `SceneLayout.flush`, and the retained node count, so two revisions
// can be compared on the same machine.
import { scrollStep } from "./performance-stats.ts";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../vendor/canvaskit/canvaskit.cjs";
import { Sheet } from "../../sdk/gui/internal/widgets/sheet.ts";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { CORE_FONT_ASSETS } from "../../sdk/platform/font-assets.ts";
import { themePalette } from "../../sdk/platform/theme-palette.ts";
import { SceneLayout } from "../../sdk/platform/renderer/scene-layout.ts";
import { SkiaText } from "../../sdk/platform/renderer/skia-text.ts";
import { SkiaWidgetRenderer } from "../../sdk/platform/renderer/skia-renderer.ts";

const [steps = 60, W = 720, H = 450] = process.argv.slice(2).map(Number);
const WARMUP = 10;
if (![steps, W, H].every((n) => Number.isInteger(n) && n > 0))
  throw new Error("steps, width and height must be positive integers");

const kit = await init({
  locateFile: (name) => fileURLToPath(new URL(`../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(
  readFileSync(new URL(`../../${CORE_FONT_ASSETS.ui[0].path}`, import.meta.url)),
).buffer;

const cells: Record<string, { v: string | number; bold?: boolean }> = {};
for (let row = 1; row <= 100; row++)
  for (let col = 0; col < 10; col++)
    cells[`${String.fromCharCode(65 + col)}${String(row)}`] = {
      v: col === 0 ? `Row ${String(row)}` : row * col,
    };
const sheet = new Sheet({ version: 1, cells, cols: {}, rows: {}, images: [] })
  .editable(true)
  .w(W)
  .h(H);

// YORE_BENCH_COUNT=1: count paragraph builds and measure/draw calls per step.
const counting = process.env.YORE_BENCH_COUNT === "1";
const counters = { builds: 0, measures: 0, draws: 0 };
if (counting) {
  const { SkiaParagraphText } = await import("../../sdk/platform/renderer/skia-paragraph.ts");
  const proto = SkiaParagraphText.prototype;
  // Preserve each original receiver with apply; hooks live for this benchmark process.
  // oxlint-disable-next-line typescript/unbound-method
  const measure = proto.measure;
  // oxlint-disable-next-line typescript/unbound-method
  const draw = proto.draw;
  proto.measure = function (...a) {
    counters.measures++;
    return measure.apply(this, a);
  };
  proto.draw = function (...a) {
    counters.draws++;
    return draw.apply(this, a);
  };
  // Forward original.apply(this, a); instrumentation lives for this benchmark process.
  // oxlint-disable-next-line typescript/unbound-method
  const make = kit.ParagraphBuilder.MakeFromFontCollection;
  kit.ParagraphBuilder.MakeFromFontCollection = function (...a) {
    counters.builds++;
    return make.apply(this, a);
  };
}
let flushMs = 0,
  flushCalls = 0;
// Forward original.apply(this, args); instrumentation lives for this benchmark process.
// oxlint-disable-next-line typescript/unbound-method
const flush = SceneLayout.prototype.flush;
SceneLayout.prototype.flush = function (...args) {
  const start = performance.now();
  try {
    flush.apply(this, args);
    return;
  } finally {
    flushMs += performance.now() - start;
    flushCalls++;
  }
};

const renderer = new SkiaWidgetRenderer();
const surface = requirePresent(kit.MakeSurface(W, H), "kit.MakeSurface(W, H)");
const text = new SkiaText(kit, { ui: face });
const mounted = sheet.mount(renderer, {
  kit,
  surface,
  text,
  scale: 1,
  palette: themePalette("light"),
  environment: {
    metrics: {
      viewportWidth: W,
      viewportHeight: H,
      containingWidth: W,
      containingHeight: H,
      fontSize: 14,
      characterWidth: 7,
      safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
    },
    typography: { family: "ui", size: 14 },
  },
});
const tree = renderer.tree(sheet.id);
const descendants = (node: WidgetNode): WidgetNode[] => [
  node,
  ...node.childNodes.flatMap(descendants),
];

mounted.flush();
renderer.draw(tree);
await Promise.resolve();
mounted.flush();
renderer.draw(tree);
const scroller = descendants(sheet).find(
  (node) => node.state.layout.overflowY === "auto" || node.state.layout.overflowY === "scroll",
);
if (!scroller) throw new Error("No Sheet scroller found");

const times: number[] = [];
const flushes: number[] = [];
const phases = { scroll: [] as number[], flush: [] as number[], draw: [] as number[] };
let previousTop = 0;
for (let step = 1; step <= steps + WARMUP; step++) {
  flushMs = 0;
  flushCalls = 0;
  counters.builds = counters.measures = counters.draws = 0;
  const start = performance.now();
  tree.scrollTo(scroller.id, 0, scrollStep(step));
  const top = tree.scrollOffsets.get(scroller.id)?.top ?? 0;
  if (top === previousTop)
    throw new Error(`Scroll did not move at step ${String(step)}; reduce viewport height`);
  previousTop = top;
  const scrolled = performance.now();
  mounted.flush();
  const flushed = performance.now();
  renderer.draw(tree);
  const drawn = performance.now();
  if (step > WARMUP) {
    times.push(drawn - start);
    flushes.push(flushMs);
    phases.scroll.push(scrolled - start);
    phases.flush.push(flushed - scrolled);
    phases.draw.push(drawn - flushed);
    if (counting && step === WARMUP + 5) console.log("step counters", JSON.stringify(counters));
  }
}
const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1];
const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
const nodes = descendants(sheet).length;
console.log(
  JSON.stringify({
    steps,
    viewport: `${String(W)}x${String(H)}`,
    nodes,
    finalTop: tree.scrollOffsets.get(scroller.id)?.top ?? 0,
    stepMedianMs: +median(times).toFixed(2),
    stepMeanMs: +mean(times).toFixed(2),
    layoutFlushMedianMs: +median(flushes).toFixed(2),
    layoutFlushesPerStep: flushCalls,
    phaseMedianMs: Object.fromEntries(
      Object.entries(phases).map(([name, values]) => [name, +median(values).toFixed(2)]),
    ),
  }),
);
mounted.dispose();
text.dispose();
surface.dispose();
