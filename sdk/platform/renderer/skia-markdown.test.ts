import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { MarkdownView } from "../../gui/internal/widgets/markdown-view.ts";
import { markdownDocument } from "../../gui/styled-document.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { SkiaText } from "./skia-text.ts";
import { themePalette } from "../theme-palette.ts";
import { CORE_FONT_ASSETS } from "../font-assets.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(
  readFileSync(new URL(`../../../${CORE_FONT_ASSETS.ui[0].path}`, import.meta.url)),
).buffer;

test("Markdown previews paint headings, prose, lists, code and tables with Skia", async () => {
  const view = new MarkdownView(
    markdownDocument(
      "# Preview\n\nSome **bold** and [linked](https://example.test) text.\n\n- first\n- second\n\n```js\nconst value = 42;\n```\n\n> A quote\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\nBefore [![inline](image.png)](https://example.test) after.\n\n| Picture |\n|---|\n| ![cell](image.png) |",
    ),
  );
  view.w(600).h(800);
  const surface = requireFixture(
    kit.MakeSurface(600, 800),
    "skia-markdown.test.ts:27: expected kit.MakeSurface(600, 800)",
  );
  const text = new SkiaText(kit, {
    ui: face,
    prose: face,
    workbench: face,
    mono: face,
    code: face,
  });
  const imageSurface = requireFixture(
    kit.MakeSurface(24, 16),
    "skia-markdown.test.ts:35: expected kit.MakeSurface(24, 16)",
  );
  imageSurface.getCanvas().clear(kit.Color(255, 0, 0, 1));
  const bitmap = imageSurface.makeImageSnapshot();
  const imageBytes = requireFixture(
    bitmap.encodeToBytes(),
    "skia-markdown.test.ts:38: expected bitmap.encodeToBytes()",
  );
  bitmap.delete();
  imageSurface.dispose();
  const renderer = new SkiaWidgetRenderer();
  const mounted = view.mount(renderer, {
    kit,
    surface,
    assets: { read: () => fixturePromise(() => imageBytes) },
    text,
    scale: 1,
    palette: themePalette("light"),
    environment: {
      metrics: {
        viewportWidth: 600,
        viewportHeight: 800,
        containingWidth: 600,
        containingHeight: 800,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui", size: 14 },
    },
  });
  try {
    const tree = renderer.tree(view.id);
    await Promise.all(tree.imageJobs.values());
    renderer.draw(tree);
    expect(tree.images.nativeImages).toBe(2);
    for (const id of tree.imageJobs.keys()) {
      expect(tree.rect(id).width).toBeGreaterThan(0);
      expect(tree.rect(id).height).toBeGreaterThan(0);
    }
    for (const block of view.childNodes) {
      expect(tree.rect(block.id).width).toBeGreaterThan(0);
      expect(tree.rect(block.id).height).toBeGreaterThan(0);
    }
    // A nonzero table rectangle alone also passed when cells were a vertical
    // stack. Check the actual header/body grid from the Markdown composition.
    const table = requireFixture(
      view.childNodes.find((node) => node.state.semantics.role === "table"),
      'skia-markdown.test.ts:77: expected view.childNodes.find((node) => node.state.semantics.role === "table")',
    );
    const header = table.childNodes[0].childNodes[0].childNodes;
    const body = table.childNodes[1].childNodes[0].childNodes;
    expect(tree.rect(header[1].id).left).toBeGreaterThan(tree.rect(header[0].id).left);
    expect(tree.rect(header[1].id).top).toBe(tree.rect(header[0].id).top);
    for (let i = 0; i < header.length; i++) {
      expect(tree.rect(body[i].id).left).toBe(tree.rect(header[i].id).left);
      expect(tree.rect(body[i].id).width).toBe(tree.rect(header[i].id).width);
      expect(tree.rect(body[i].id).top).toBeGreaterThan(tree.rect(header[i].id).top);
    }
    const snapshot = surface.makeImageSnapshot();
    try {
      expect(
        requireFixture(
          snapshot.encodeToBytes(),
          "skia-markdown.test.ts:89: expected snapshot.encodeToBytes()",
        ).length,
      ).toBeGreaterThan(2000);
    } finally {
      snapshot.delete();
    }
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});
