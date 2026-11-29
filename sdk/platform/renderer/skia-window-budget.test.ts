import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { MarkdownView } from "../../gui/internal/widgets/markdown-view.ts";
import { Text } from "../../gui/toolkit.ts";
import { markdownDocument } from "../../gui/styled-document.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { SkiaText } from "./skia-text.ts";
import { themePalette } from "../theme-palette.ts";
import { CORE_FONT_ASSETS } from "../font-assets.ts";
import { windowBudget } from "../window-budget.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(
  readFileSync(new URL(`../../../${CORE_FONT_ASSETS.ui[0].path}`, import.meta.url)),
).buffer;

/** A long Markdown article: the shape of #1965's heavy preview. */
function heavyMarkdown(paragraphs: number): string {
  const sentence = "The quick brown fox jumps over the lazy dog, again and again. ";
  return Array.from(
    { length: paragraphs },
    (_, i) => `## Section ${String(i)}\n\n${sentence.repeat(20)}\n\n- one\n- two **bold** \`code\``,
  ).join("\n\n");
}

test("each Skia root's layout and painting is charged to that root, not its neighbours", () => {
  const surface = requireFixture(
    kit.MakeSurface(640, 480),
    "skia-window-budget.test.ts:32: expected kit.MakeSurface(640, 480)",
  );
  const text = new SkiaText(kit, {
    ui: face,
    prose: face,
    workbench: face,
    mono: face,
    code: face,
  });
  const renderer = new SkiaWidgetRenderer();
  const target = {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    environment: {
      metrics: {
        viewportWidth: 640,
        viewportHeight: 480,
        containingWidth: 640,
        containingHeight: 480,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui" as const, size: 14 },
    },
  };
  const heavy = new MarkdownView(markdownDocument(heavyMarkdown(40)));
  heavy.w(600).h(480);
  const light = new Text("Status: idle");
  light.w(200).h(20);
  const heavyMount = heavy.mount(renderer, target);
  const lightMount = light.mount(renderer, target);
  const frames: number[] = [];
  const stop = windowBudget().subscribe((frame) => frames.push(frame.chargedMs + frame.desktopMs));
  try {
    windowBudget().reset();
    for (let i = 0; i < 6; i++) {
      // A new width relays the whole article out: the heavy window's cost.
      heavy.w(600 - (i % 2) * 40);
      light.text(`Status: frame ${String(i)}`);
      heavyMount.flush();
      lightMount.flush();
      for (const root of [heavy, light]) {
        const tree = renderer.tree(root.id);
        tree.rect(root.id);
        renderer.draw(tree);
      }
      windowBudget().endFrame();
    }
    const heavyBudget = requireFixture(
      windowBudget().read(heavy.id),
      "skia-window-budget.test.ts:83: expected windowBudget().read(heavy.id)",
    );
    const lightBudget = requireFixture(
      windowBudget().read(light.id),
      "skia-window-budget.test.ts:84: expected windowBudget().read(light.id)",
    );
    expect(frames).toHaveLength(6);
    expect(heavyBudget.recentMs).toHaveLength(6);
    expect(heavyBudget.byKind.layout).toBeGreaterThan(0);
    expect(heavyBudget.byKind.paint).toBeGreaterThan(0);
    expect(heavyBudget.byKind.update).toBeGreaterThan(0);
    expect(lightBudget.totalMs).toBeGreaterThan(0);
    // Composing onto the surface and the GPU flush are the desktop's.
    const desktop = windowBudget().readDesktop();
    expect(desktop.byKind.paint).toBeGreaterThan(0);
    // Self time: no instant is charged twice, so the windows and the desktop
    // add up to the frames' total.
    expect(
      heavyBudget.recentTotalMs + lightBudget.recentTotalMs + desktop.recentTotalMs,
    ).toBeCloseTo(
      frames.reduce((sum, ms) => sum + ms, 0),
      6,
    );
    expect(heavyBudget.recentTotalMs).toBeGreaterThan(lightBudget.recentTotalMs * 5);
  } finally {
    stop();
    heavyMount.dispose();
    lightMount.dispose();
    text.dispose();
    surface.dispose();
  }
  // Unmounted roots leave the ledger.
  expect(windowBudget().read(heavy.id)).toBeNull();
});
