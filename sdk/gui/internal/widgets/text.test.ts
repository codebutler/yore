import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { HEADING_SIZES } from "../type-scale.ts";
import { Text } from "./text.ts";
import { Input } from "./input.ts";
import { Color } from "../../../std/color.ts";
import { colorPaint } from "./widget.ts";

test("a heading style sets its size and weight from the type scale, and its role", () => {
  for (const level of [1, 2, 3, 4, 5, 6] as const) {
    const heading = new Text("Title").style(`heading${String(level)}`);
    expect(heading.getStyle()).toBe(`heading${String(level)}`);
    expect(widgetKernel(heading).state.content.headingLevel).toBe(level);
    expect(widgetKernel(heading).state.semantics.role).toBe("heading");
    expect(widgetKernel(heading).state.paint.typography?.size).toBe(HEADING_SIZES[level - 1]);
    expect(widgetKernel(heading).state.paint.typography?.weight).toBe("bold");
  }
  expect(new Text().getStyle()).toBe("body");
  expect(widgetKernel(new Text()).state.content.textStyle).toBe("body");
});

test("changing the style follows the scale unless size or weight were chosen", () => {
  const scaled = new Text().style("heading1").style("heading4");
  expect(widgetKernel(scaled).state.paint.typography?.size).toBe(16);
  expect(widgetKernel(scaled).state.content.headingLevel).toBe(4);

  const sized = new Text().style("heading1").size(40).weight("normal").style("heading3");
  expect(widgetKernel(sized).state.paint.typography?.size).toBe(40);
  expect(widgetKernel(sized).state.paint.typography?.weight).toBe("normal");
  expect(sized.getStyle()).toBe("heading3");

  const back = new Text().style("heading1").style("body");
  expect(widgetKernel(back).state.paint.typography?.size).toBeUndefined();
  expect(widgetKernel(back).state.paint.typography?.weight).toBeUndefined();
  expect(widgetKernel(back).state.content.headingLevel).toBeUndefined();
  expect(widgetKernel(back).state.semantics.role).toBeUndefined();
});

test("each style wears its look", () => {
  expect(widgetKernel(new Text("x").style("bold")).state.paint.typography?.weight).toBe("bold");
  expect(widgetKernel(new Text("x").style("code")).state.paint.typography?.family).toBe("mono");
  expect(widgetKernel(new Text("x").style("codeBlock")).state.paint.typography?.family).toBe(
    "mono",
  );
  const section = new Text("x").style("section");
  expect(widgetKernel(section).state.paint.typography).toMatchObject({
    size: 12,
    uppercase: true,
    letterSpacing: 0.06,
  });
  expect(widgetKernel(section).state.paint.foreground).toBeDefined();
  expect(widgetKernel(section.style("body")).state.paint.foreground).toBeUndefined();
  expect(
    widgetKernel(new Text("x").style("section").foreground(null)).state.paint.foreground,
  ).toBeDefined();
  const chosen = new Text("x").foreground(Color.accent).style("section");
  expect(chosen.getForeground()).toEqual(Color.accent);
  expect(widgetKernel(chosen).state.paint.foreground).toEqual(colorPaint(Color.accent));
});

test("the text is kept as written, an access key included", () => {
  const plain = new Text("&Name:");
  expect(plain.getText()).toBe("&Name:");
  expect(widgetKernel(plain).state.semantics.accessKey).toBeUndefined();
  const caption = new Text("&Name:").labelFor(new Text());
  expect(caption.getText()).toBe("&Name:");
  expect(widgetKernel(caption).state.semantics.accessKey).toBe("n");
});

test("useMnemonic off shows a labelling & as written; Markdown has no access key", () => {
  const field = new Input();
  const caption = new Text("&Name:").labelFor(field);
  expect(widgetKernel(caption).state.semantics.accessKey).toBe("n");
  caption.useMnemonic(false);
  expect(caption.isUseMnemonic()).toBe(false);
  expect(widgetKernel(caption).state.semantics.accessKey).toBeUndefined();
  expect(widgetKernel(caption).state.content.text).toBe("&Name:");
  expect(caption.getText()).toBe("&Name:");
  caption.useMnemonic(true).format("markdown");
  expect(caption.getFormat()).toBe("markdown");
  expect(widgetKernel(caption).state.semantics.accessKey).toBeUndefined();
  caption.text("**Bold** name");
  expect(widgetKernel(caption).state.content.text).toBe("Bold name");
  expect(caption.getText()).toBe("**Bold** name");
  caption.format("plain");
  expect(widgetKernel(caption).state.content.text).toBe("**Bold** name");
});
