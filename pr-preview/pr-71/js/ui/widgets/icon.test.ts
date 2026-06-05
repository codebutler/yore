import { test, expect } from "bun:test";
import type { StyleObject } from "../types.ts";
import { Icon } from "./icon.tsx";

// Spec-output tests: Icon is a masked <span> — emotion-only, NO px-* class. The
// glyph is the SVG resolved by recipes/icon.ts applied as a CSS mask, tinted by
// background-color (SVG mask only — never text/emoji). Assert tag, the mask URL
// (incl. alias resolution), size, the currentColor-default tint, and no class.

// Narrow the style out of an Icon spec: Icon always emits a fully-resolved
// StyleObject (never undefined — see icon.tsx), but ElementSpec.style is typed
// optional. Guard once here so every test gets a narrowed StyleObject reference
// without non-null-assertion abuse.
function iconStyle(name: string, extra?: Omit<Parameters<typeof Icon>[0], "name">): StyleObject {
  const spec = Icon({ name, ...extra });
  const { style } = spec;
  if (style === undefined) throw new Error(`Icon("${name}") emitted no style — implementation changed`);
  return style;
}

test("Icon → span with a mask-image, no class", () => {
  const t = Icon({ name: "close" });
  expect(t.kind).toBe("span");
  expect(t.class).toBeUndefined();
  // Non-aliased name resolves under the default pixelarticons set.
  const style = iconStyle("close");
  expect(style.WebkitMask).toBe(
    'url("img/icons/pixelarticons/close.svg") center / contain no-repeat',
  );
  expect(style.mask).toBe(style.WebkitMask);
  // No text children — a glyph is an SVG mask, never a character.
  expect(t.children).toBeUndefined();
});

test("aliased name resolves to its non-default set", () => {
  // ALIASES maps "trash" → hackernoon/regular/trash.
  const style = iconStyle("trash");
  expect(String(style.mask)).toContain("img/icons/hackernoon/regular/trash.svg");
});

test("size applies to width/height (px); default 16", () => {
  expect(iconStyle("check", { size: 24 })).toMatchObject({ width: "24px", height: "24px" });
  expect(iconStyle("close").width).toBe("16px");
});

test("tint defaults to currentColor (follows surrounding text color, as v1)", () => {
  expect(iconStyle("copy").backgroundColor).toBe("currentColor");
});

test("explicit color tints the mask, token-only (no hex literal)", () => {
  const style = iconStyle("bug", { color: "rgb(var(--c-accent))" });
  expect(style.backgroundColor).toBe("rgb(var(--c-accent))");
  expect(String(style.backgroundColor)).not.toMatch(/#[0-9a-f]/i);
});

test("vertical-align matches v1 .px-icon", () => {
  expect(iconStyle("play").verticalAlign).toBe("-0.125em");
});

test("call-site style merges over the base", () => {
  const style = iconStyle("play", { size: 12, style: { opacity: 0.5, width: "8px" } });
  expect(style.opacity).toBe(0.5);
  expect(style.width).toBe("8px"); // call-site wins
});

test("title passes through", () => {
  expect(Icon({ name: "trash", title: "Delete" }).attrs).toMatchObject({ title: "Delete" });
});
