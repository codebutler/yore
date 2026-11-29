import { required as requiredFixtureValue } from "../sdk/std/testing/required.ts";
// What per-window budget accounting (#1969) costs a frame.
//
//   bun scripts/bench-window-budget.ts [frames-per-block] [blocks]
//
// Mounts a small desktop's worth of Skia roots (one long Markdown article,
// seven light windows) on the CPU CanvasKit backend, then draws frames that
// change every root, so each frame lays out, dispatches updates and paints
// all eight. Blocks alternate the ledger off / on (a subscriber, as the Not
// Responding policy runs it) / detail (the debug flag, text measurement split
// out), so drift on a shared machine lands on every mode alike. Prints the
// median ms per frame for each mode, plus the bare cost of one begin/end pair.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import os from "node:os";
import init from "../vendor/canvaskit/canvaskit.cjs";
import { MarkdownView } from "../sdk/gui/internal/widgets/markdown-view.ts";
import { Box, Text } from "../sdk/gui/toolkit.ts";
import { markdownDocument } from "../sdk/gui/styled-document.ts";
import { SkiaWidgetRenderer } from "../sdk/platform/renderer/skia-renderer.ts";
import { SkiaText } from "../sdk/platform/renderer/skia-text.ts";
import { themePalette } from "../sdk/platform/theme-palette.ts";
import { CORE_FONT_ASSETS } from "../sdk/platform/font-assets.ts";
import { WindowBudgetLedger, windowBudget } from "../sdk/platform/window-budget.ts";
import type { WidgetId } from "../sdk/platform/renderer/types.ts";

const FRAMES = Number(process.argv[2] ?? 20);
const BLOCKS = Number(process.argv[3] ?? 8);

const kit = await init({
  locateFile: (name: string) =>
    fileURLToPath(new URL(`../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(
  readFileSync(new URL(`../${CORE_FONT_ASSETS.ui[0].path}`, import.meta.url)),
).buffer;
const surface = requiredFixtureValue(
  kit.MakeSurface(1280, 800),
  "Expected fixture value: kit.MakeSurface(1280, 800)",
);
const text = new SkiaText(kit, { ui: face, prose: face, workbench: face, mono: face, code: face });
const renderer = new SkiaWidgetRenderer();
const target = {
  kit,
  surface,
  text,
  scale: 1,
  palette: themePalette("light"),
  environment: {
    metrics: {
      viewportWidth: 1280,
      viewportHeight: 800,
      containingWidth: 1280,
      containingHeight: 800,
      fontSize: 14,
      characterWidth: 7,
      safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
    },
    typography: { family: "ui" as const, size: 14 },
  },
};

const sentence = "The quick brown fox jumps over the lazy dog, again and again. ";
const article = Array.from(
  { length: 12 },
  (_, i) => `## Section ${String(i)}\n\n${sentence.repeat(8)}\n\n- one\n- two **bold** \`code\``,
).join("\n\n");
const markdown = new MarkdownView(markdownDocument(article));
markdown.w(600).h(800);
const lights = Array.from({ length: 7 }, (_, w) => {
  const rows = Array.from(
    { length: 30 },
    (_, r) => new Text(`Window ${String(w)} row ${String(r)}`),
  );
  const box = new Box().flexCol();
  for (const row of rows) box.child(row);
  box.w(300).h(600);
  return { box, rows };
});
const roots = [markdown, ...lights.map((light) => light.box)];
const mounts = roots.map((root) => root.mount(renderer, target));

let frame = 0;
function drawFrame(): void {
  frame++;
  markdown.w(600 - (frame % 2) * 20);
  for (const light of lights)
    requiredFixtureValue(
      light.rows[frame % light.rows.length],
      "Expected fixture value: light.rows[frame % light.rows.length]",
    ).text(`changed ${String(frame)}`);
  for (const mount of mounts) mount.flush();
  for (const root of roots) {
    const tree = renderer.tree(root.id);
    tree.rect(root.id);
    renderer.draw(tree);
  }
  windowBudget().endFrame();
}

type Mode = "off" | "on" | "detail";
function setMode(mode: Mode): () => void {
  const ledger = windowBudget();
  ledger.setForced(mode === "detail");
  const stop = mode === "on" ? ledger.subscribe(() => {}) : () => {};
  return () => {
    stop();
    ledger.setForced(false);
  };
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return requiredFixtureValue(
    sorted[Math.floor(sorted.length / 2)],
    "Expected fixture value: sorted[Math.floor(sorted.length / 2)]",
  );
};

for (let i = 0; i < 10; i++) drawFrame(); // warm up caches and the JIT
const samples: Record<Mode, number[]> = { off: [], on: [], detail: [] };
for (let block = 0; block < BLOCKS; block++)
  for (const mode of ["off", "on", "detail"] as const) {
    const restore = setMode(mode);
    for (let i = 0; i < FRAMES; i++) {
      const start = performance.now();
      drawFrame();
      samples[mode].push(performance.now() - start);
    }
    restore();
  }

const slices = (() => {
  const ledger = windowBudget();
  ledger.setForced(true);
  ledger.reset();
  drawFrame();
  const count =
    ledger.readings().reduce((sum, reading) => sum + reading.slices, 0) +
    ledger.readDesktop().slices;
  ledger.setForced(false);
  return count;
})();

function pairCost(active: boolean): number {
  const ledger = new WindowBudgetLedger({ now: () => performance.now() });
  ledger.setForced(active);
  const id = 1 as WidgetId;
  const pairs = 1_000_000;
  const start = performance.now();
  for (let i = 0; i < pairs; i++) ledger.end(ledger.begin(id, "layout"));
  return ((performance.now() - start) / pairs) * 1e6;
}

const off = median(samples.off);
console.log(
  `environment: bun ${Bun.version}, CanvasKit CPU surface, ${String(os.cpus().length)} cores ` +
    `(${String(os.cpus()[0]?.model)}), ${String(roots.length)} roots, ${String(FRAMES * BLOCKS)} frames per mode`,
);
for (const mode of ["off", "on", "detail"] as const) {
  const ms = median(samples[mode]);
  const delta = mode === "off" ? "" : ` (${(((ms - off) / off) * 100).toFixed(1)}% vs off)`;
  console.log(`  ${mode.padEnd(6)} median ${ms.toFixed(3)} ms/frame${delta}`);
}
console.log(`  slices charged per frame (detail): ${String(slices)}`);
console.log(
  `  one begin/end pair: ${pairCost(false).toFixed(1)} ns off, ${pairCost(true).toFixed(1)} ns on`,
);

for (const mount of mounts) mount.dispose();
text.dispose();
surface.dispose();
