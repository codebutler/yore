import { required as requirePresent } from "../../sdk/std/testing/required.ts";
import { Color } from "../../sdk/std/color.ts";
// Real CanvasKit CPU workloads. See docs/skia-performance.md for interpretation.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import os from "node:os";
import { parseArgs } from "node:util";
import init from "../../vendor/canvaskit/canvaskit.cjs";
import { Window, windowSystem } from "../../sdk/gui/internal/widgets/window.ts";
import { skiaFrameProfiler } from "../../sdk/platform/renderer/skia-performance.ts";
import { Box, Text } from "../../sdk/gui/toolkit.ts";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { Sheet } from "../../sdk/gui/internal/widgets/sheet.ts";
import { CORE_FONT_ASSETS } from "../../sdk/platform/font-assets.ts";
import { themePalette } from "../../sdk/platform/theme-palette.ts";
import { SkiaText } from "../../sdk/platform/renderer/skia-text.ts";
import { SkiaWidgetRenderer } from "../../sdk/platform/renderer/skia-renderer.ts";
import { hasModuleWorkerFactory } from "../../sdk/platform/make-worker.ts";
import { layoutThreadsAvailable } from "../../sdk/platform/renderer/skia-layout-thread.ts";
import { maskPictures, windowPictures } from "../../sdk/platform/renderer/skia-picture-budget.ts";
import { scrollStep, summarize } from "./performance-stats.ts";

const { values } = parseArgs({
  options: {
    samples: { type: "string", default: "60" },
    warmup: { type: "string", default: "12" },
    scenario: { type: "string" },
    output: { type: "string" },
    compare: { type: "string" },
    scale: { type: "string", default: "1" },
    inactive: { type: "boolean", default: false },
    help: { type: "boolean" },
  },
});
if (values.help) {
  console.log(
    "bun run bench:skia [--samples 60] [--warmup 12] [--scale 1|2] [--inactive] [--scenario NAME] [--output FILE] [--compare FILE]",
  );
  process.exit(0);
}
const samples = Number(values.samples),
  warmup = Number(values.warmup),
  scale = Number(values.scale);
if (![samples, warmup].every((n) => Number.isInteger(n) && n > 0) || ![1, 2].includes(scale))
  throw new Error("samples/warmup must be positive integers; scale must be 1 or 2");
if (layoutThreadsAvailable() || hasModuleWorkerFactory())
  throw new Error("CPU benchmark requires synchronous layout and text");
const W = 960,
  H = 640;
const names = [
  "idle",
  "paint",
  "text",
  "resize",
  "scroll",
  "sheet",
  "many-windows",
  "bulk",
  "drag",
  "drag-fractional",
] as const;
type Name = (typeof names)[number];
if (values.scenario && !names.includes(values.scenario as Name))
  throw new Error(`Unknown scenario; choose ${names.join(", ")}`);
const kit = await init({
  locateFile: (name: string) =>
    fileURLToPath(new URL(`../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(
  readFileSync(new URL(`../../${CORE_FONT_ASSETS.ui[0].path}`, import.meta.url)),
).buffer;
const descendants = (node: WidgetNode): WidgetNode[] => [
  node,
  ...node.childNodes.flatMap(descendants),
];

async function run(name: Name) {
  const surface = requirePresent(
    kit.MakeSurface(W * scale, H * scale),
    "CanvasKit surface allocation failed",
  );
  const text = new SkiaText(kit, { ui: face, mono: face, code: face, prose: face });
  const renderer = new SkiaWidgetRenderer();
  const target = {
    kit,
    surface,
    text,
    scale,
    palette: themePalette("light"),
    reducedMotion: true,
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
      typography: { family: "ui" as const, size: 14 },
    },
  };
  const labels = Array.from(
    { length: name === "scroll" || name.startsWith("drag") ? 240 : 40 },
    (_, i) => new Text(`Row ${String(i)}: retained text and layout`).h(22).flexNone(),
  );
  const box = new Box().flexCol().w(600).h(450).scrollY();
  for (const label of labels) box.child(label);
  const cells: Record<string, { v: string | number }> = {};
  if (name === "sheet")
    for (let row = 1; row <= 100; row++)
      for (let col = 0; col < 10; col++)
        cells[`${String.fromCharCode(65 + col)}${String(row)}`] = {
          v: col === 0 ? `Row ${String(row)}` : row * col,
        };
  const tiles = new Box().flexRow().wrap().w(720).h(450);
  const makeTiles = (frame: number) =>
    Array.from({ length: 2000 }, (_, i) =>
      new Box()
        .w(12)
        .h(12)
        .flexNone()
        .background(Color.rgb(20 + (frame % 100), i % 200, 110)),
    );
  if (name === "bulk") tiles.replaceChildren(makeTiles(0));
  const contents: WidgetNode[] =
    name === "bulk"
      ? [tiles]
      : name === "sheet"
        ? [
            new Sheet({ version: 1, cells, cols: {}, rows: {}, images: [] })
              .editable(true)
              .w(720)
              .h(450),
          ]
        : name === "many-windows"
          ? Array.from({ length: 8 }, (_, i) =>
              new Box()
                .w(220)
                .h(140)
                .child(new Text(`Window ${String(i)}`)),
            )
          : [box];
  const roots = contents.map((content, i) =>
    new Window({
      frame: {
        name: `Benchmark ${name} ${String(i)}`,
        width: name === "many-windows" ? 230 : 760,
        height: name === "many-windows" ? 180 : 520,
      },
    }).child(content),
  );
  const mounts = roots.map((root, i) =>
    root.mount(renderer, {
      ...target,
      left: name === "many-windows" ? (i % 4) * 230 : 0,
      top: name === "many-windows" ? Math.floor(i / 4) * 160 : 0,
    }),
  );
  const trees = roots.map((root) => renderer.tree(windowSystem(root).frameId()));
  for (const root of roots) windowSystem(root).reveal(false);
  for (const [i, root] of roots.entries())
    root.setActive(!values.inactive && i === roots.length - 1);
  skiaFrameProfiler.enabled = true;
  const counts = { layouts: 0, paints: 0, paragraphs: 0, submits: 0 };
  let layoutMs = 0;
  for (const tree of trees) {
    const flush = tree.layout.flush.bind(tree.layout);
    tree.layout.flush = (...args) => {
      const start = performance.now();
      counts.layouts++;
      try {
        flush(...args);
        return;
      } finally {
        layoutMs += performance.now() - start;
      }
    };
    const paint = tree.painter.paint.bind(tree.painter);
    tree.painter.paint = (...args) => {
      counts.paints++;
      paint(...args);
    };
  }
  // This standalone factory is forwarded unchanged and restored in finally.
  // oxlint-disable-next-line typescript/unbound-method
  const make = kit.ParagraphBuilder.MakeFromFontCollection;
  kit.ParagraphBuilder.MakeFromFontCollection = (...args) => {
    counts.paragraphs++;
    return make(...args);
  };
  const flush = surface.flush.bind(surface);
  surface.flush = () => {
    counts.submits++;
    flush();
  };
  const reset = () => {
    counts.layouts = counts.paints = counts.paragraphs = counts.submits = 0;
    layoutMs = 0;
  };
  const draw = () => {
    for (const mount of mounts) mount.flush();
    for (const tree of trees) tree.flush();
    if (!renderer.drawSurface(target, trees).drawn)
      throw new Error("Benchmark composition was retired");
  };
  const rows: Array<{
    update: number;
    draw: number;
    total: number;
    layout: number;
    layouts: number;
    paints: number;
    paragraphs: number;
    submits: number;
    recorded: number;
    reused: number;
    damaged: number;
    direct: number;
  }> = [];
  try {
    draw();
    await Bun.sleep(0);
    draw();
    const scroller = descendants(contents[0]).find((node) =>
      ["auto", "scroll"].includes(node.state.layout.overflowY ?? ""),
    );
    let previousTop = 0;
    let previousWidth = trees[0].layout.get(trees[0].scene.rootId).rect.width;
    for (let frame = 1; frame <= warmup + samples; frame++) {
      reset();
      skiaFrameProfiler.reset();
      const start = performance.now();
      if (name === "bulk") tiles.replaceChildren(makeTiles(frame));
      if (name === "paint") labels[4].opacity(frame % 2 ? 0.6 : 1);
      if (name === "text") labels[4].text(`Edited ${String(frame)}: retained text and layout`);
      if (name === "resize") roots[0].setGeometry({ width: frame % 2 ? 740 : 760 });
      if (name.startsWith("drag")) {
        const step = name === "drag" ? 2 : 1.5;
        roots[0].setGeometry({ left: 10 + (frame % 40) * step, top: 10 + (frame % 20) * step });
      }
      if (name === "scroll" || name === "sheet") {
        if (!scroller) throw new Error("Missing scroller");
        trees[0].scrollTo(scroller.id, 0, scrollStep(frame));
        const top = trees[0].scrollOffsets.get(scroller.id)?.top ?? 0;
        if (top === previousTop)
          throw new Error(`Scroll clamped at frame ${String(frame)}: ${String(top)}`);
        previousTop = top;
      }
      const updated = performance.now();
      draw();
      const end = performance.now();
      if (name.startsWith("drag")) {
        const step = name === "drag" ? 2 : 1.5;
        if (trees[0].left !== 10 + (frame % 40) * step || trees[0].top !== 10 + (frame % 20) * step)
          throw new Error("Drag did not move the window");
      }
      if (name === "resize") {
        const width = trees[0].layout.get(trees[0].scene.rootId).rect.width;
        if (width === previousWidth) throw new Error("Resize did not change frame width");
        previousWidth = width;
      }
      const pictures: Partial<Record<string, number>> =
        skiaFrameProfiler.frames().at(-1)?.pictures ?? {};
      if (frame > warmup)
        rows.push({
          update: updated - start,
          draw: end - updated,
          total: end - start,
          layout: layoutMs,
          ...counts,
          recorded: pictures.recorded ?? 0,
          reused: pictures.reused ?? 0,
          damaged: pictures.damaged ?? 0,
          direct: pictures.direct ?? 0,
        });
      // Production indexes completed pictures on the next task. Yield outside
      // timing so the benchmark actually exercises retained damage/reuse.
      await Bun.sleep(0);
    }
    if (
      (name === "idle" || name === "many-windows") &&
      rows.some((row) => row.layouts || row.paints || row.paragraphs || row.reused !== roots.length)
    )
      throw new Error(`${name}: clean frames unexpectedly rebuilt layout, paint or text`);
    if (
      (name === "paint" || name === "text") &&
      rows.some((row) => row.damaged !== 1 || row.recorded || row.direct)
    )
      throw new Error(`${name}: a small edit stopped using partial raster damage`);
    if (
      (name === "scroll" || name === "sheet") &&
      rows.some((row) => row.recorded || row.direct !== 1)
    )
      throw new Error(
        `${name}: sustained scroll changed the current direct-paint policy; review the workload guard`,
      );
    const metrics = Object.fromEntries(
      Object.keys(rows[0]).map((key) => [
        key,
        summarize(rows.map((row) => row[key as keyof typeof row])),
      ]),
    );
    return {
      name,
      nodes: trees.reduce((sum, tree) => sum + tree.scene.size, 0),
      metrics,
      resources: {
        text: text.resourceCount,
        pictures: windowPictures.size,
        pictureBytes: windowPictures.bytes,
        maskBytes: maskPictures.bytes,
      },
      rows,
    };
  } finally {
    skiaFrameProfiler.enabled = false;
    skiaFrameProfiler.reset();
    kit.ParagraphBuilder.MakeFromFontCollection = make;
    for (const mount of mounts) mount.dispose();
    text.dispose();
    surface.dispose();
  }
}
const results = [];
for (const name of names)
  if (!values.scenario || values.scenario === name) {
    const result = await run(name);
    results.push(result);
    console.error(
      `${name.padEnd(14)} ${result.metrics.total.median.toFixed(3)} ms median, ${result.metrics.total.p95.toFixed(3)} p95; layout ${result.metrics.layouts.mean.toFixed(1)}, paint ${result.metrics.paints.mean.toFixed(1)}, paragraphs ${result.metrics.paragraphs.mean.toFixed(1)}/frame`,
    );
  }
const report = {
  schema: 1,
  workload: "skia-window-cpu-v5",
  createdAt: new Date().toISOString(),
  environment: {
    backend: "CanvasKit CPU",
    bun: Bun.version,
    platform: process.platform,
    arch: process.arch,
    cpu: os.cpus()[0]?.model,
    cores: os.cpus().length,
    loadAverage: os.loadavg(),
    layoutWorkers: layoutThreadsAvailable(),
    textRasterWorkers: hasModuleWorkerFactory(),
    frameProfiling: true,
    revision: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    dirty: !!execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim(),
    width: W,
    height: H,
    scale,
    inactive: values.inactive,
  },
  samples,
  warmup,
  results,
};
if (values.compare) {
  const previous = JSON.parse(readFileSync(values.compare, "utf8")) as typeof report;
  const keys = [
    "backend",
    "bun",
    "platform",
    "arch",
    "cpu",
    "width",
    "height",
    "scale",
    "inactive",
  ] as const;
  if (
    previous.schema !== report.schema ||
    previous.workload !== report.workload ||
    previous.warmup !== warmup ||
    previous.samples !== samples ||
    keys.some((key) => previous.environment[key] !== report.environment[key])
  )
    throw new Error(
      "Incompatible baseline: match workload, environment, scale, warmup and samples",
    );
  for (const result of results) {
    const before = previous.results.find((item) => item.name === result.name);
    if (!before) throw new Error(`Baseline lacks ${result.name}`);
    const delta = (result.metrics.total.median / before.metrics.total.median - 1) * 100;
    console.error(
      `${result.name}: ${delta.toFixed(1)}% median change (negative is faster); ` +
        ["min", "median", "p95"]
          .map(
            (key) =>
              `${key} ${before.metrics.total[key as "min"].toFixed(3)} -> ${result.metrics.total[key as "min"].toFixed(3)} ms`,
          )
          .join(", "),
    );
  }
}
const json = JSON.stringify(report, null, 2) + "\n";
if (values.output) writeFileSync(values.output, json);
else console.log(json);
