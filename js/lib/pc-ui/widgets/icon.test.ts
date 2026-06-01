import { test, expect } from "bun:test";
import { Icon } from "./icon.ts";

// Spec-output tests: Icon is a masked <span> carrying the px-<name> class from
// css/icons.css (SVG mask only — never text/emoji). Assert tag, the class map,
// size application, and token-default tint.

test("Icon → span with px-icon + px-<name> class", () => {
  const t = Icon({ name: "trash" });
  expect(t.tag).toBe("span");
  expect(t.class).toBe("px-icon px-trash");
  // No text children — a glyph is an SVG mask, never a character.
  expect(t.children).toBeUndefined();
});

test("size applies to width/height/font-size (px)", () => {
  const t = Icon({ name: "check", size: 24 });
  expect(t.style).toMatchObject({ width: "24px", height: "24px", fontSize: "24px" });
});

test("default size is 16px", () => {
  const t = Icon({ name: "close" });
  expect(t.style!.width).toBe("16px");
});

test("color defaults to the fg token (the mask's currentColor source)", () => {
  expect(Icon({ name: "copy" }).style!.color).toBe("rgb(var(--c-fg))");
});

test("explicit color tints the mask, token-only (no hex literal)", () => {
  const t = Icon({ name: "bug", color: "rgb(var(--c-accent))" });
  expect(t.style!.color).toBe("rgb(var(--c-accent))");
  expect(String(t.style!.color)).not.toMatch(/#[0-9a-f]/i);
});

test("extra class is appended after the glyph classes", () => {
  expect(Icon({ name: "play", class: "spin" }).class).toBe("px-icon px-play spin");
});

test("call-site style merges over the base", () => {
  const t = Icon({ name: "play", size: 12, style: { opacity: 0.5, width: "8px" } });
  expect(t.style!.opacity).toBe(0.5);
  expect(t.style!.width).toBe("8px"); // call-site wins
});

test("title passes through", () => {
  expect(Icon({ name: "trash", title: "Delete" }).attrs).toMatchObject({ title: "Delete" });
});
