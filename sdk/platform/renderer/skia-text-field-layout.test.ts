import { required as requireFixture } from "../../std/testing/required.ts";
// A one-line text field's intrinsic height on the Skia renderer. A native
// <input> is one line of its own type tall plus its padding and border, so a
// field with no height of its own (a bare field, or `h(auto)`) is a real box
// in the DOM. Skia's scene layout had no measure for a field — its value is
// the editing session's, not content text — so such a field collapsed to its
// padding, and its value or placeholder was clipped away (the Run dialog,
// Settings ▸ Sync's "Join with link"). Heights below are the DOM's, measured
// in Chromium for VT323 at 14px (a 14px normal line).
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Input } from "../../gui/internal/widgets/input.ts";
import { Text } from "../../gui/internal/widgets/text.ts";
import { TextArea } from "../../gui/internal/widgets/text-area.ts";
import { Window } from "../../gui/internal/widgets/window.ts";
import { autoLength, type Widget } from "../../gui/internal/widgets/widget.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { textFieldLineStyle } from "./scene-layout.ts";
import { themePalette } from "../theme-palette.ts";
import { CORE_FONT_ASSETS } from "../font-assets.ts";
import { Color } from "../../std/color.ts";
import type { SkiaDegradation } from "./skia-capability-admission.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const uiFont = new Uint8Array(
  readFileSync(new URL(`../../../${CORE_FONT_ASSETS.ui[0].path}`, import.meta.url)),
).buffer;

const WIDTH = 320;
const HEIGHT = 200;

function fixture(children: Widget[], degradations: SkiaDegradation[] = []) {
  const surface = requireFixture(
    kit.MakeSurface(WIDTH, HEIGHT),
    "skia-text-field-layout.test.ts:39: expected kit.MakeSurface(WIDTH, HEIGHT)",
  );
  const text = new SkiaText(kit, { ui: uiFont, mono: uiFont });
  const renderer = new SkiaWidgetRenderer("direct", undefined, (value) => degradations.push(value));
  const root = new Window({
    frame: { name: "fields", noTitlebar: true, width: WIDTH, height: HEIGHT },
  });
  root.flexCol().items("stretch").justify("start").children(children);
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    reducedMotion: true,
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: WIDTH,
        viewportHeight: HEIGHT,
        containingWidth: WIDTH,
        containingHeight: HEIGHT,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  root.reveal(false);
  root.setActive(true);
  const tree = renderer.tree(root.frameId());
  return {
    tree,
    /** How many pixels inside `widget`'s content box are clearly darker
     *  than the field's light face: the drawn glyphs. */
    inkIn(widget: Widget): number {
      renderer.draw(tree);
      const rect = tree.layout.get(widget.id).contentRect;
      const left = Math.round(rect.left),
        top = Math.round(rect.top);
      const width = Math.max(1, Math.round(rect.width)),
        height = Math.max(1, Math.round(rect.height));
      const image = surface.makeImageSnapshot();
      try {
        const pixels = requireFixture(
          image.readPixels(left, top, {
            width,
            height,
            colorType: kit.ColorType.RGBA_8888,
            alphaType: kit.AlphaType.Unpremul,
            colorSpace: kit.ColorSpace.SRGB,
          }),
          "skia-text-field-layout.test.ts:82: expected image.readPixels(left, top, { width, height, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB, }",
        );
        let ink = 0;
        for (let i = 0; i < pixels.length; i += 4)
          if (
            requireFixture(pixels[i], "expected red pixel") +
              requireFixture(pixels[i + 1], "expected green pixel") +
              requireFixture(pixels[i + 2], "expected blue pixel") <
            600
          )
            ink++;
        return ink;
      } finally {
        image.delete();
      }
    },
    redIn(widget: Widget): number {
      renderer.draw(tree);
      const rect = tree.layout.get(widget.id).contentRect;
      const image = surface.makeImageSnapshot();
      try {
        const pixels = requireFixture(
          image.readPixels(Math.round(rect.left), Math.round(rect.top), {
            width: Math.max(1, Math.round(rect.width)),
            height: Math.max(1, Math.round(rect.height)),
            colorType: kit.ColorType.RGBA_8888,
            alphaType: kit.AlphaType.Unpremul,
            colorSpace: kit.ColorSpace.SRGB,
          }),
          "skia-text-field-layout.test.ts:102: expected image.readPixels(Math.round(rect.left), Math.round(rect.top), { width: Math.max(1, Math.round(rect.width)), height: Math.max(1, Math.round(rect.height",
        );
        let red = 0;
        for (let i = 0; i < pixels.length; i += 4)
          if (
            requireFixture(pixels[i], "expected red pixel") >
              requireFixture(pixels[i + 1], "expected green pixel") + 60 &&
            requireFixture(pixels[i], "expected red pixel") >
              requireFixture(pixels[i + 2], "expected blue pixel") + 60
          )
            red++;
        return red;
      } finally {
        image.delete();
      }
    },
    dispose() {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}

test("a bare field is one line of its type tall, and draws its value", () => {
  // The Run dialog's field: bare, full width, no height of its own.
  const field = new Input({ bare: true }).w("100%");
  field.value("https://example.com");
  const host = fixture([new Box().padX(12).child(field)]);
  try {
    // 14px line + 4/4 padding + 1/1 border, as Chromium lays out the <input>.
    expect(host.tree.rect(field.id).height).toBe(24);
    expect(host.tree.layout.get(field.id).contentRect.height).toBe(14);
    expect(host.inkIn(field)).toBeGreaterThan(20);
  } finally {
    host.dispose();
  }
});

test("a field inherits a text shadow for both placeholder and value", () => {
  const hint = new Input().placeholder("Name");
  const value = new Input().value("Ada");
  const host = fixture([new Box().textShadow(Color.red, 1, 1, 0).child(hint).child(value)]);
  try {
    expect(host.redIn(hint)).toBeGreaterThan(0);
    expect(host.redIn(value)).toBeGreaterThan(0);
  } finally {
    host.dispose();
  }
});

test("an invalid textShadow reports once and leaves the rest of the window drawn", () => {
  const degradations: SkiaDegradation[] = [];
  const bad = new Input().placeholder("Name").textShadow(Color.red, NaN, 1, 0);
  const good = new Text("Still here").style("inline");
  const host = fixture([bad, good], degradations);
  try {
    expect(host.inkIn(bad)).toBe(0);
    expect(host.inkIn(good)).toBeGreaterThan(0);
    expect(degradations).toMatchObject([{ missing: "text-shadow", widget: { id: bad.id } }]);
  } finally {
    host.dispose();
  }
});

test("a field that clears its height is a line tall and shows its placeholder", () => {
  // Settings ▸ Sync's "Join with link" field.
  const field = new Input()
    .size(14)
    .h(autoLength())
    .padY(4)
    .padX(6)
    .placeholder("sync:join?s=…&k=…");
  const empty = new Input().size(14).h(autoLength()).padY(4).padX(6);
  const host = fixture([new Box().flexRow().gap(8).child(field), new Box().flexRow().child(empty)]);
  try {
    expect(host.tree.rect(field.id).height).toBe(24);
    expect(host.inkIn(field)).toBeGreaterThan(20);
    // No placeholder, no value: the same box, and nothing drawn in it.
    expect(host.tree.rect(empty.id).height).toBe(24);
    expect(host.inkIn(empty)).toBe(0);
  } finally {
    host.dispose();
  }
});

test("a field keeps a height it sets, and leads only with its own line height", () => {
  const sized = new Input(); // the recipe's 26px
  const loose = new Input({ bare: true });
  const led = new Input({ bare: true }).lineHeight("30px");
  const host = fixture([
    new Box().flexRow().child(sized),
    // A loosely led container does not reach the field, as in the DOM.
    new Box().lineHeight("30px").child(loose),
    led,
  ]);
  try {
    expect(host.tree.rect(sized.id).height).toBe(26);
    expect(host.tree.rect(loose.id).height).toBe(24);
    expect(host.tree.rect(led.id).height).toBe(40);
  } finally {
    host.dispose();
  }
});

test("a one-line field keeps its line box when a flex column is compressed", () => {
  for (const type of ["text", "url", "date", "time", "number", "password"] as const) {
    const field = new Input().type(type).value("2003-10-30").w("100%");
    const host = fixture([new Box().flexCol().h(12).child(field)]);
    try {
      expect(host.tree.rect(field.id).height).toBeGreaterThanOrEqual(26);
    } finally {
      host.dispose();
    }
  }
  const bare = new Input({ bare: true });
  const host = fixture([new Box().flexCol().h(12).child(bare)]);
  try {
    expect(host.tree.rect(bare.id).height).toBeGreaterThanOrEqual(24);
  } finally {
    host.dispose();
  }
});

test("date and time fields paint a format hint when empty", () => {
  const date = new Input().type("date");
  const time = new Input().type("time");
  const host = fixture([date, time]);
  try {
    expect(host.inkIn(date)).toBeGreaterThan(0);
    expect(host.inkIn(time)).toBeGreaterThan(0);
  } finally {
    host.dispose();
  }
});

test("a field's line style drops inherited leading and keeps its own", () => {
  expect(textFieldLineStyle({ family: "ui", size: 14, lineHeight: 2 }, undefined)).toEqual({
    family: "ui",
    size: 14,
  });
  expect(
    textFieldLineStyle({ family: "ui", size: 14, lineHeight: 2 }, { lineHeight: "normal" }),
  ).toEqual({ family: "ui", size: 14 });
  expect(
    textFieldLineStyle({ family: "ui", size: 14 }, { lineHeight: { unit: "px", value: 30 } }),
  ).toEqual({ family: "ui", size: 14, lineHeight: { unit: "px", value: 30 } });
});

test("a growing text area keeps its rows' intrinsic height in a flex row", () => {
  const area = new TextArea().rows(3).grow().size(13).lineHeight(1.4).padX(6).padY(4);
  const row = new Box().flexRow().padY(4).child(area);
  const host = fixture([row]);
  try {
    expect(host.tree.rect(area.id).height).toBeCloseTo(3 * 13 * 1.4 + 10, 1);
    expect(host.tree.rect(row.id).height).toBeCloseTo(3 * 13 * 1.4 + 18, 1);
  } finally {
    host.dispose();
  }
});

test("a text area passes its authored typography to the editor surface", () => {
  const area = new TextArea().value("Away").weight(700).italic().underline();
  const host = fixture([area]);
  try {
    host.inkIn(area);
    expect(host.tree.editor(area.id).style).toMatchObject({
      weight: 700,
      italic: true,
      underline: true,
    });
  } finally {
    host.dispose();
  }
});
