import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Button } from "../../gui/internal/widgets/button.ts";
import { Image } from "../../gui/internal/widgets/image.ts";
import { Text } from "../../gui/internal/widgets/text.ts";
import { Link } from "../../gui/internal/widgets/link.ts";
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

test("a plain block shares one wrapping paragraph across nested inline text and widgets", () => {
  const surface = requireFixture(
    kit.MakeSurface(320, 240),
    "skia-inline-paragraph-layout.test.ts:24: expected kit.MakeSurface(320, 240)",
  );
  const text = new SkiaText(kit, { ui: font, mono: font });
  const renderer = new SkiaWidgetRenderer();
  const avatar = new Image().w(16).h(16).inlineFlex().mR(4);
  const sender = new Text("Sender:").style("inline").mR(6);
  const bodyText = new Text(
    "A long message that begins beside the sender and continues on the next line with its own style.",
  )
    .style("inline")
    .weight(700);
  const body = new Text().style("inline").child(bodyText);
  const time = new Text("10:30").style("inline").size(11).mL(6);
  const badge = new Button().look("tool").icon("lock").mL(5);
  const row = new Box().w(220).wrapAnywhere().children([avatar, sender, body, time, badge]);
  const next = new Text("Next message");
  const root = new Window({ frame: { name: "inline", noTitlebar: true, width: 320, height: 240 } });
  root.flexCol().items("stretch").justify("start").children([row, next]);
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
        viewportWidth: 320,
        viewportHeight: 240,
        containingWidth: 320,
        containingHeight: 240,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  try {
    root.reveal(false);
    root.setActive(true);
    const tree = renderer.tree(root.frameId());
    const laid = tree.layout.get(row.id);
    const paragraph = laid.inlineParagraph;
    expect(paragraph).toBeDefined();
    expect(laid.rect.height).toBeGreaterThan(40);
    expect(tree.layout.get(next.id).rect.top).toBeGreaterThanOrEqual(laid.rect.bottom);
    expect(tree.layout.get(avatar.id).rect.left).toBeCloseTo(laid.contentRect.left, 1);
    expect(tree.layout.get(sender.id).rect.left).toBeGreaterThan(
      tree.layout.get(avatar.id).rect.right,
    );
    expect(tree.layout.get(body.id).inlineParagraph).toBeUndefined();
    expect(tree.layout.get(bodyText.id).inlineTextPainted).toBe(true);
    expect(
      requireFixture(
        paragraph,
        "skia-inline-paragraph-layout.test.ts:76: expected paragraph",
      ).styled.state.ranges.some((range) => range.format.weight === 700),
    ).toBe(true);

    const shaped = text.editingLayout(
      requireFixture(paragraph, "skia-inline-paragraph-layout.test.ts:79: expected paragraph").text,
      requireFixture(
        laid.paint.typography,
        "skia-inline-paragraph-layout.test.ts:80: expected laid.paint.typography",
      ),
      laid.contentRect.width,
      undefined,
      requireFixture(paragraph, "skia-inline-paragraph-layout.test.ts:83: expected paragraph")
        .styled,
    );
    try {
      const start = requireFixture(
        paragraph,
        "skia-inline-paragraph-layout.test.ts:86: expected paragraph",
      ).text.indexOf("A long message");
      const lines = shaped.ranges(start, start + bodyText.getText().length);
      expect(lines.length).toBeGreaterThan(1);
      expect(lines[0].left).toBeGreaterThan(
        tree.layout.get(sender.id).rect.left - laid.contentRect.left,
      );
      expect(
        requireFixture(
          lines.at(-1),
          "skia-inline-paragraph-layout.test.ts:92: expected lines.at(-1)",
        ).left,
      ).toBeCloseTo(0, 1);
    } finally {
      shaped.dispose();
    }
    row.w(160);
    root.flush();
    const narrowHeight = tree.layout.get(row.id).rect.height;
    expect(narrowHeight).toBeGreaterThan(laid.rect.height);
    bodyText.text("Short.");
    root.flush();
    expect(tree.layout.get(row.id).rect.height).toBeCloseTo(25, 0);
    expect(tree.layout.get(row.id).rect.height).toBeLessThan(narrowHeight);
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("an empty Text groups its styled children in one Skia paragraph", () => {
  const surface = requireFixture(
    kit.MakeSurface(320, 100),
    "skia-inline-paragraph-layout.test.ts:112: expected kit.MakeSurface(320, 100)",
  );
  const text = new SkiaText(kit, { ui: font, mono: font });
  const renderer = new SkiaWidgetRenderer();
  const plain = new Text("Add ").style("inline");
  const bold = new Text("Form").style("inline").weight("bold");
  const label = new Text().style("inline").text("").w(200).children([plain, bold]);
  const root = new Window({ frame: { name: "runs", noTitlebar: true, width: 320, height: 100 } });
  root.child(label);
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
        viewportWidth: 320,
        viewportHeight: 100,
        containingWidth: 320,
        containingHeight: 100,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  try {
    root.reveal(false);
    const layout = renderer.tree(root.frameId()).layout;
    expect(layout.get(label.id).inlineParagraph?.text).toBe("Add Form");
    expect(layout.get(bold.id).rect.left).toBeGreaterThan(layout.get(plain.id).rect.left);
    expect(layout.get(bold.id).rect.top).toBe(layout.get(plain.id).rect.top);
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

// Butler's reply pane: a `pre-wrap` block scroller whose inline runs wrap as
// one paragraph. A pre-wrap run used to be one unbreakable box as wide as its
// unwrapped text, and a line's hanging space counted as overflow, so the pane
// grew a horizontal bar it had nothing to scroll with.
for (const width of [200, 230]) {
  test(`a pre-wrap paragraph wraps inside a ${String(width)}px scroller and shows no bar`, () => {
    const surface = requireFixture(
      kit.MakeSurface(320, 240),
      "skia-inline-paragraph-layout.test.ts:159: expected kit.MakeSurface(320, 240)",
    );
    const text = new SkiaText(kit, { ui: font, mono: font });
    const renderer = new SkiaWidgetRenderer();
    const first = new Text("Why did the computer go to the doctor? ").style("inline");
    const pane = new Box()
      .w(width)
      .h(100)
      .scrollY()
      .preWrap()
      .wrapAnywhere()
      .padX(8)
      .children([
        first,
        new Text("dial-up sound").style("inline").italic(),
        new Text(" It had a virus!").style("inline"),
      ]);
    const root = new Window({
      frame: { name: "reply", noTitlebar: true, width: 320, height: 240 },
    });
    root.flexCol().items("start").justify("start").child(pane);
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
          viewportWidth: 320,
          viewportHeight: 240,
          containingWidth: 320,
          containingHeight: 240,
          fontSize: 14,
          characterWidth: 7,
          safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
        },
      },
    });
    try {
      root.reveal(false);
      const tree = renderer.tree(root.frameId());
      const laid = tree.layout.get(pane.id);
      expect(laid.inlineParagraph).toBeDefined();
      expect(tree.layout.get(first.id).inlineTextPainted).toBe(true);
      expect(tree.layout.get(first.id).rect.right).toBeLessThanOrEqual(laid.contentRect.right);
      expect(laid.scrollbarGutter).toBeUndefined();
    } finally {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    }
  });
}

// Butler types its reply out from empty runs. An empty pre-wrap paragraph
// made Skia report its longest line as -FLT_MAX, and the layout threw.
test("a pre-wrap paragraph whose runs have no text yet lays out", () => {
  const surface = requireFixture(
    kit.MakeSurface(320, 240),
    "skia-inline-paragraph-layout.test.ts:218: expected kit.MakeSurface(320, 240)",
  );
  const text = new SkiaText(kit, { ui: font, mono: font });
  const renderer = new SkiaWidgetRenderer();
  const runs = [new Text("").style("inline"), new Text("").style("inline").italic()];
  const pane = new Box().w(200).h(100).scrollY().preWrap().children(runs);
  const root = new Window({ frame: { name: "typing", noTitlebar: true, width: 320, height: 240 } });
  root.flexCol().items("start").justify("start").child(pane);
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
        viewportWidth: 320,
        viewportHeight: 240,
        containingWidth: 320,
        containingHeight: 240,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  try {
    root.reveal(false);
    runs[0].text("Why did the computer go to the doctor? ");
    mounted.flush();
    expect(renderer.tree(root.frameId()).layout.get(pane.id).inlineParagraph).toBeDefined();
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("a nested inline group in a content-sized row retains intrinsic size and one visible baseline", async () => {
  const surface = requireFixture(kit.MakeSurface(320, 80), "expected inline paragraph surface");
  const text = new SkiaText(kit, { ui: font, mono: font });
  const renderer = new SkiaWidgetRenderer();
  const first = new Text("Ready").style("inline");
  const separator = new Text(" · ").style("inline");
  const source = new Link("https://example.com/", "Details");
  const last = new Text("12 items").style("inline");
  const group = new Text().style("inline").children([first, source, separator, last]);
  const slot = new Box().child(group);
  const row = new Box().flexRow().items("center").h(26).padX(10).clip().child(slot);
  const root = new Window({
    frame: { name: "inline intrinsic", noTitlebar: true, width: 320, height: 80 },
  });
  root.child(row);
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
        viewportWidth: 320,
        viewportHeight: 80,
        containingWidth: 320,
        containingHeight: 80,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  try {
    root.reveal(false);
    const tree = renderer.tree(root.frameId());
    const assertVisibleLine = () => {
      tree.flush();
      const outer = tree.layout.get(row.id).contentRect;
      const container = tree.layout.get(slot.id).rect;
      const a = tree.layout.get(first.id).rect;
      const b = tree.layout.get(separator.id).rect;
      const c = tree.layout.get(last.id).rect;
      const link = tree.layout.get(source.id).rect;
      expect(container.width).toBeGreaterThan(0);
      expect(container.height).toBeGreaterThan(0);
      expect(container.height).toBeLessThanOrEqual(outer.height);
      expect(b.top).toBeCloseTo(a.top, 2);
      expect(c.top).toBeCloseTo(a.top, 2);
      expect(link.top).toBeCloseTo(a.top, 2);
      expect(link.left).toBeGreaterThanOrEqual(a.right - 0.01);
      expect(b.left).toBeGreaterThanOrEqual(link.right - 0.01);
      expect(c.left).toBeGreaterThanOrEqual(b.right - 0.01);
      expect(c.right).toBeLessThanOrEqual(outer.right);
      expect(a.top).toBeGreaterThanOrEqual(outer.top);
      expect(c.bottom).toBeLessThanOrEqual(outer.bottom);
      expect(container.width).toBeCloseTo(a.width + link.width + b.width + c.width, 1);
      return container.width;
    };
    const before = assertVisibleLine();
    first.text("Synchronizing");
    await Promise.resolve();
    expect(assertVisibleLine()).toBeGreaterThan(before);
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});
