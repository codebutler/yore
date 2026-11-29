import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Button } from "../../gui/internal/widgets/button.ts";
import { Text } from "../../gui/internal/widgets/text.ts";
import { Window } from "../../gui/internal/widgets/window.ts";
import { CORE_FONT_ASSETS } from "../font-assets.ts";
import { themePalette } from "../theme-palette.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { SkiaText } from "./skia-text.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const font = new Uint8Array(
  readFileSync(new URL(`../../../${CORE_FONT_ASSETS.ui[0].path}`, import.meta.url)),
).buffer;

const LONG = "Hello from a toast body that is fairly long so it wraps";

// The notification toast's shape (sdk/system/notify/internal/toast.ts): boxes
// that hug their text inside a right-aligned column, between a minimum and a
// maximum width.
const card = (...children: (Text | Box)[]) =>
  new Box().minW(180).maxW(320).padY(8).padX(12).size(14).lineHeight(1.35).children(children);
const body = (value: string) => new Text(value).style("inline").preWrap();

function layOut(container: Box) {
  const surface = requireFixture(
    kit.MakeSurface(800, 600),
    "skia-hug-text-layout.test.ts:32: expected kit.MakeSurface(800, 600)",
  );
  const text = new SkiaText(kit, { ui: font, mono: font });
  const renderer = new SkiaWidgetRenderer();
  const root = new Window({ frame: { name: "toasts", noTitlebar: true, width: 800, height: 600 } });
  root.child(container);
  root.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    reducedMotion: true,
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 800,
        viewportHeight: 600,
        containingWidth: 800,
        containingHeight: 600,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  root.reveal(false);
  return renderer.tree(root.frameId()).layout;
}

test("boxes that hug a lone text or a block title and inline body grow to fit their text", () => {
  const titleText = new Text("Test Title").style("bold").display("block").mB(2);
  const titledBody = body(LONG);
  const titled = card(titleText, titledBody);
  const bareBody = body(LONG);
  const bare = card(bareBody);
  const shortBody = body("Short");
  const short = card(shortBody, new Box().flexRow().child(new Button().text("OK")));
  const layout = layOut(
    new Box()
      .fixed()
      .right(12)
      .bottom(44)
      .flexCol()
      .gap(8)
      .items("end")
      .children([titled, bare, short]),
  );

  for (const [box, text] of [
    [titled, titledBody],
    [bare, bareBody],
  ] as const) {
    const laid = layout.get(box.id);
    expect(laid.inlineParagraph).toBeUndefined();
    // Yoga hugs the wrapped lines (CSS would take the whole 320), but the
    // box must grow past its minimum and keep its text inside its padding.
    expect(laid.rect.width).toBeGreaterThan(280);
    expect(laid.rect.width).toBeLessThanOrEqual(320);
    const content = laid.contentRect;
    const textRect = layout.get(text.id).rect;
    expect(textRect.left).toBeGreaterThanOrEqual(content.left);
    expect(textRect.right).toBeLessThanOrEqual(content.right + 0.5);
    expect(textRect.top).toBeGreaterThanOrEqual(content.top);
    expect(textRect.bottom).toBeLessThanOrEqual(content.bottom + 0.5);
  }
  // The title stays a line of its own above the body.
  expect(layout.get(titledBody.id).rect.top).toBeGreaterThanOrEqual(
    layout.get(titleText.id).rect.bottom,
  );
  // A short body still respects the minimum.
  expect(layout.get(short.id).rect.width).toBe(180);
});
