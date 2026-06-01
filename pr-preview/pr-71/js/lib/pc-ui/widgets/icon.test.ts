import { test, expect } from "bun:test";
import { Icon } from "./icon.tsx";

// Spec-output tests: Icon is a masked <span> — emotion-only, NO px-* class. The
// glyph is the SVG resolved by recipes/icon.ts applied as a CSS mask, tinted by
// background-color (SVG mask only — never text/emoji). Assert tag, the mask URL
// (incl. alias resolution), size, the currentColor-default tint, and no class.

test("Icon → span with a mask-image, no class", () => {
  const t = Icon({ name: "close" });
  expect(t.tag).toBe("span");
  expect(t.class).toBeUndefined();
  // Non-aliased name resolves under the default pixelarticons set.
  expect(t.style!.WebkitMask).toBe(
    'url("img/icons/pixelarticons/close.svg") center / contain no-repeat',
  );
  expect(t.style!.mask).toBe(t.style!.WebkitMask);
  // No text children — a glyph is an SVG mask, never a character.
  expect(t.children).toBeUndefined();
});

test("aliased name resolves to its non-default set", () => {
  // ALIASES maps "trash" → hackernoon/regular/trash.
  const t = Icon({ name: "trash" });
  expect(String(t.style!.mask)).toContain("img/icons/hackernoon/regular/trash.svg");
});

test("size applies to width/height (px); default 16", () => {
  expect(Icon({ name: "check", size: 24 }).style).toMatchObject({ width: "24px", height: "24px" });
  expect(Icon({ name: "close" }).style!.width).toBe("16px");
});

test("tint defaults to currentColor (follows surrounding text color, as v1)", () => {
  expect(Icon({ name: "copy" }).style!.backgroundColor).toBe("currentColor");
});

test("explicit color tints the mask, token-only (no hex literal)", () => {
  const t = Icon({ name: "bug", color: "rgb(var(--c-accent))" });
  expect(t.style!.backgroundColor).toBe("rgb(var(--c-accent))");
  expect(String(t.style!.backgroundColor)).not.toMatch(/#[0-9a-f]/i);
});

test("vertical-align matches v1 .px-icon", () => {
  expect(Icon({ name: "play" }).style!.verticalAlign).toBe("-0.125em");
});

test("call-site style merges over the base", () => {
  const t = Icon({ name: "play", size: 12, style: { opacity: 0.5, width: "8px" } });
  expect(t.style!.opacity).toBe(0.5);
  expect(t.style!.width).toBe("8px"); // call-site wins
});

test("title passes through", () => {
  expect(Icon({ name: "trash", title: "Delete" }).attrs).toMatchObject({ title: "Delete" });
});
