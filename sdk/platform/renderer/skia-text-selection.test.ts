import { required as requireFixture } from "../../std/testing/required.ts";
// Selectable text on the Skia renderer, with real CanvasKit and a real face:
// a drag selects across paragraphs (skipping text that is not selectable),
// the selection is drawn behind the glyphs, a copy chord with nothing
// focused copies it, two clicks take a word, and a press elsewhere clears it.

import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Color } from "../../std/color.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Text } from "../../gui/internal/widgets/text.ts";
import { run } from "../../gui/styled-text.ts";
import { themePalette } from "../theme-palette.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { promiseFrom } from "../../std/promise.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const font = await Bun.file(
  fileURLToPath(new URL("../../../fonts/gf-22.woff2", import.meta.url)),
).arrayBuffer();

function fixture() {
  return promiseFrom(() => {
    const first = new Text("alpha beta gamma").selectable();
    const plain = new Text("not selectable");
    const last = new Text(run("delta").bold(), " epsilon").selectable();
    const root = new Box()
      .flow("column")
      .w(300)
      .h(120)
      .items("start")
      .background(Color.rgb(255, 255, 255))
      .child(first)
      .child(plain)
      .child(last);
    return { ...mount(root, 300, 120), first, plain, last };
  });
}

function mount(root: Box, width: number, height: number) {
  const surface = requireFixture(
    kit.MakeSurface(width, height),
    "skia-text-selection.test.ts:42: expected kit.MakeSurface(width, height)",
  );
  const text = new SkiaText(kit, { ui: font });
  const renderer = new SkiaWidgetRenderer();
  const clipboard: string[] = [];
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    palette: themePalette("light"),
    colorScheme: "light",
    scale: 1,
    editingHost: {
      readClipboard: () => null,
      writeClipboard: (value) => {
        clipboard.push(value);
        return true;
      },
      textInput: () => {},
    },
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: width,
        viewportHeight: height,
        containingWidth: width,
        containingHeight: height,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  const tree = renderer.tree(root.id);
  mounted.flush();
  const rect = (widget: Text) => {
    tree.flush();
    return tree.layout.get(widget.id).rect;
  };
  let time = 0;
  const press = (x: number, y: number, type: "down" | "up" | "move" = "down") =>
    renderer.pointer(tree, {
      type,
      x,
      y,
      pointerId: 1,
      button: 0,
      buttons: type === "up" ? 0 : 1,
    });
  const drag = (from: [number, number], to: [number, number]) => {
    press(...from);
    press(...to, "move");
    press(...to, "up");
  };
  /** The average colour of a widget's box (or a part of it). */
  const shade = (widget: Text, part?: { top: number; height: number }) => {
    renderer.draw(tree);
    const whole = rect(widget);
    const box = part ? { ...whole, top: whole.top + part.top, height: part.height } : whole;
    const shot = surface.makeImageSnapshot();
    try {
      const w = Math.floor(box.width),
        h = Math.floor(box.height);
      const pixels = shot.readPixels(Math.floor(box.left), Math.floor(box.top), {
        width: w,
        height: h,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      }) as Uint8Array;
      const sum = [0, 0, 0];
      for (let i = 0; i < pixels.length; i += 4)
        for (let c = 0; c < 3; c++)
          sum[c] =
            requireFixture(sum[c], "expected channel sum") +
            requireFixture(pixels[i + c], "expected image channel");
      return sum.map((value) => value / (pixels.length / 4));
    } finally {
      shot.delete();
    }
  };
  return {
    tree,
    renderer,
    clipboard,
    rect,
    press,
    drag,
    shade,
    tick: () => (time += 1000),
    dispose() {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}

test("a drag selects across paragraphs, skips unselectable text, and copies", async () => {
  const host = await fixture();
  try {
    const a = host.rect(host.first),
      c = host.rect(host.last);
    const before = host.shade(host.first);
    host.drag([a.left + 1, a.top + a.height / 2], [c.right + 40, c.top + c.height / 2]);
    expect(host.tree.textSelection.selectedText()).toBe("alpha beta gamma\ndelta epsilon");
    expect(host.tree.textSelection.rangeFor(host.plain.id)).toBeNull();
    // Drawn behind the glyphs, in the accent: the line is no longer as it was.
    const after = host.shade(host.first);
    expect(after).not.toEqual(before);
    expect(after[2] - after[0]).toBeGreaterThan(before[2] - before[0]);
    // Nothing is focused: the copy chord still copies.
    expect(host.tree.focus).toBeNull();
    expect(
      host.renderer.key(host.tree, "c", { ctrl: true, shift: false, alt: false, meta: false }),
    ).toBe(true);
    expect(host.clipboard).toEqual(["alpha beta gamma\ndelta epsilon"]);
    // A press on text that is not selectable clears it.
    const b = host.rect(host.plain);
    host.press(b.left + 2, b.top + b.height / 2);
    host.press(b.left + 2, b.top + b.height / 2, "up");
    expect(host.tree.textSelection.selectedText()).toBe("");
  } finally {
    host.dispose();
  }
});

test("a drag inside one paragraph selects part of it; two clicks take a word", async () => {
  const host = await fixture();
  try {
    const a = host.rect(host.first);
    const y = a.top + a.height / 2;
    host.drag([a.left + 1, y], [a.left + a.width / 2, y]);
    const part = host.tree.textSelection.selectedText();
    expect(part.length).toBeGreaterThan(0);
    expect("alpha beta gamma".startsWith(part)).toBe(true);
    expect(part.length).toBeLessThan("alpha beta gamma".length);
    // Two presses on the last word select it.
    const x = a.right - 4;
    host.press(x, y);
    host.press(x, y, "up");
    host.press(x, y);
    host.press(x, y, "up");
    expect(host.tree.textSelection.selectedText()).toBe("gamma");
  } finally {
    host.dispose();
  }
});

test("a paragraph wrapped around a float selects across its bands", () => {
  // 280px of room: lines beside the 100×50 float are 180px wide, the ones
  // below it the full width (float-wrap.ts).
  const words = "lorem ipsum dolor sit amet consectetur adipiscing elit sed do ".repeat(4).trim();
  const float = new Box()
    .w(100)
    .h(50)
    .mL(10)
    .floatSide("right")
    .background(Color.rgb(0, 160, 0));
  const paragraph = new Text(words).selectable();
  const root = new Box()
    .textFlow()
    .w(280)
    .h(200)
    .background(Color.rgb(255, 255, 255))
    .children([float, paragraph]);
  const host = mount(root, 280, 200);
  try {
    const p = host.rect(paragraph);
    expect(host.tree.layout.get(paragraph.id).textWrap?.length).toBeGreaterThan(0);
    expect(p.height).toBeGreaterThan(60);
    const beside = { top: 2, height: 14 },
      below = { top: p.height - 16, height: 14 };
    const before = [host.shade(paragraph, beside), host.shade(paragraph, below)];
    // From the first character, beside the float, to the last line's middle.
    host.drag([p.left + 1, p.top + 8], [p.left + 100, p.bottom - 8]);
    const selected = host.tree.textSelection.selectedText();
    expect(words.startsWith(selected)).toBe(true);
    expect(selected.length).toBeGreaterThan(words.length / 2);
    expect(selected.length).toBeLessThan(words.length);
    // Both bands are filled.
    const after = [host.shade(paragraph, beside), host.shade(paragraph, below)];
    expect(after[0]).not.toEqual(before[0]);
    expect(after[1]).not.toEqual(before[1]);
    // A drag that ends beside the float stops there.
    host.drag([p.left + 1, p.top + 8], [p.left + 60, p.top + 8]);
    const short = host.tree.textSelection.selectedText();
    expect(words.startsWith(short)).toBe(true);
    expect(short.length).toBeLessThan(20);
  } finally {
    host.dispose();
  }
});
