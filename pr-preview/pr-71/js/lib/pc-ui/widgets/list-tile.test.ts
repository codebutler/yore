import { test, expect } from "bun:test";
import { ListTile } from "./list-tile.tsx";
import type { ElementSpec } from "../types.ts";

// Spec-output tests: ListTile is an emotion-styled <div> (role=option) carrying
// a [data-list-tile] hook, composing the listTileRecipe layout axis over a Box
// with a glyph box + Label child. Selection is a [data-selected] data-attr +
// accent-tint emotion — NOT the v1 `.is-selected` class. Assert tag/hooks, the
// recipe layout values, the selected tint, the v1 `.cb-glyph` glyph box (28/24
// grid, 18/18 list, accent-0.85 tint) with the inner Icon — a real SVG mask for
// resolvable names (px-folder) and a solid currentColor square for unmasked ones
// (px-file) — label/child forward, token-only colors, and no class. Visual
// rendering is the spec-page baseline.

function children(t: ElementSpec): ElementSpec[] {
  return (t.children as ElementSpec[]).filter((c) => c && (c as ElementSpec)._pcui === "el");
}

// The glyph child is the `.cb-glyph` wrapper; its single element child is the
// inner Icon span (`.cb-glyph > .px-icon` equivalent). A lone child is stored as
// the spec itself (not wrapped in an array), so normalize before reading.
function innerGlyph(wrap: ElementSpec): ElementSpec {
  const kids = Array.isArray(wrap.children) ? wrap.children : [wrap.children];
  return (kids as ElementSpec[]).filter((c) => c && (c as ElementSpec)._pcui === "el")[0];
}

test("ListTile → div, role=option, [data-list-tile], grid default", () => {
  const t = ListTile({ icon: "folder", label: "Documents" });
  expect(t.tag).toBe("div");
  expect(t.attrs).toMatchObject({ role: "option", "data-list-tile": "" });
  // grid layout = vertical column, centered, 80px cell (v1 .cb-folder-view-tile).
  expect(t.style).toMatchObject({
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    width: "80px",
    gap: "2px",
    padding: "6px 4px",
  });
});

test("list layout = horizontal row (icon left of label)", () => {
  const t = ListTile({ icon: "file", label: "readme.txt", layout: "list" });
  expect(t.style).toMatchObject({
    flexDirection: "row",
    alignItems: "center",
    gap: "6px",
    width: "100%",
  });
});

test("composes a `.cb-glyph` box + Label name; label text forwards", () => {
  const t = ListTile({ icon: "folder", label: "Pictures" });
  const kids = children(t);
  // [glyph wrapper div, Label span]
  expect(kids).toHaveLength(2);
  expect(kids[0].tag).toBe("div"); // glyph wrapper
  // v1 `.cb-glyph` tints the box with accent at 0.85, the glyph inherits it.
  expect(kids[0].style!.color).toBe("rgb(var(--c-accent) / 0.85)");
  expect(kids[1].tag).toBe("span"); // Label
  expect(kids[1].children).toBe("Pictures");
});

test("glyph box sizes per layout (28/24 grid, 18/18 list), matching v1 .cb-glyph", () => {
  const grid = children(ListTile({ icon: "folder", label: "x" }))[0];
  // Outer wrapper = v1 --cb-glyph-size (28px); inner Icon = --cb-glyph-icon (24px).
  expect(grid.style).toMatchObject({ width: "28px", height: "28px" });
  expect(innerGlyph(grid).style).toMatchObject({ width: "24px", height: "24px" });
  const list = children(ListTile({ icon: "folder", label: "x", layout: "list" }))[0];
  expect(list.style).toMatchObject({ width: "18px", height: "18px" });
  expect(innerGlyph(list).style).toMatchObject({ width: "18px", height: "18px" });
});

test("masked glyph: a resolvable name (px-folder) paints the SVG mask", () => {
  // The inner glyph is the Icon widget keyed on the entry's name. `px-folder`
  // resolves to a real SVG (recipes/icon.ts), so Icon emits a mask — v1's folder
  // outline, NOT a solid square. This is the fix that restored the folder tile.
  const inner = innerGlyph(children(ListTile({ icon: "px-folder", label: "Docs" }))[0]);
  expect(inner.style!.mask).toContain("folder.svg");
  expect(inner.style!.backgroundColor).toBe("currentColor");
});

test("unmasked glyph (px-file) → solid currentColor square, no mask (v1 fallback)", () => {
  // v1's file-tile sample uses `px-file`, which css/icons.css never defines, so
  // the masked .px-icon falls back to a solid currentColor fill. resolveIconUrl
  // returns null for it → Icon emits the box with `backgroundColor: currentColor`
  // and no mask = the same solid square.
  const inner = innerGlyph(children(ListTile({ icon: "px-file", label: "report.txt" }))[0]);
  expect(inner.style!.backgroundColor).toBe("currentColor");
  expect(inner.style!.mask).toBeUndefined();
});

test("icon is optional — label-only tile renders just the Label", () => {
  const t = ListTile({ label: "Untitled", layout: "list" });
  const kids = children(t);
  expect(kids).toHaveLength(1);
  expect(kids[0].children).toBe("Untitled");
});

test("selected stamps [data-selected] + accent-tint emotion (NOT .is-selected)", () => {
  const t = ListTile({ icon: "folder", label: "x", selected: true });
  expect(t.attrs).toMatchObject({ "data-selected": "" });
  // The selected look keys off the SAME data attr we stamp (sidebar idiom).
  const sel = t.style!["&[data-selected]"] as Record<string, unknown>;
  // v1 folder-tile selected (`.cb-folder-view-tile.is-selected`) = accent wash
  // AND a 1px dashed accent marquee outline around the cell — the folder/list
  // cell rule itself draws both (the outline was earlier mis-attributed to the
  // separate cb-desktop-icon component, which lost the grid tile its marquee).
  expect(sel.background).toBe("rgb(var(--c-accent) / 0.18)");
  expect(sel.outline).toBe("1px dashed rgb(var(--c-accent) / 0.55)");
  // The class hook is forbidden — selection is a data-attr, never a classname.
  expect(t.class).toBeUndefined();
});

test("unselected omits the [data-selected] attr (style branch is inert)", () => {
  const t = ListTile({ icon: "folder", label: "x" });
  expect(t.attrs!["data-selected"]).toBeUndefined();
  // The base box carries no resting fill/outline (only the dormant branch does).
  expect(t.style!.background).toBeUndefined();
  expect(t.style!.outline).toBeUndefined();
});

test("no hover wash + default cursor (v1 file tiles have neither pointer nor hover fill)", () => {
  const t = ListTile({ icon: "folder", label: "x" });
  expect(t.style!["&:hover"]).toBeUndefined();
  expect(t.style!.cursor).toBe("var(--cursor-default)");
});

test("interaction handlers project onto the spec's `on` map", () => {
  const onClick = () => {};
  const onDoubleClick = () => {};
  const onContextMenu = () => {};
  const t = ListTile({ icon: "folder", label: "x", onClick, onDoubleClick, onContextMenu });
  expect(t.on!.click).toBe(onClick);
  expect(t.on!.dblclick).toBe(onDoubleClick);
  expect(t.on!.contextmenu).toBe(onContextMenu);
});

test("trailing children forward after the label (e.g. list-view size column)", () => {
  const extra = { _pcui: "el", tag: "span", children: "4 KB" } as ElementSpec;
  const t = ListTile({ icon: "file", label: "a.txt", layout: "list", children: extra });
  const kids = children(t);
  // [Icon, Label, extra]
  expect(kids).toHaveLength(3);
  expect(kids[2]).toBe(extra);
});

test("call-site style wins over the recipe/selected base", () => {
  const t = ListTile({ icon: "folder", label: "x", selected: true, style: { width: "120px", background: "transparent" } });
  expect(t.style!.width).toBe("120px");
  expect(t.style!.background).toBe("transparent");
});

test("colors are token-only (no hex literals) and no class hook", () => {
  for (const layout of ["grid", "list"] as const) {
    for (const selected of [false, true]) {
      const t = ListTile({ icon: "folder", label: "x", layout, selected });
      expect(t.class).toBeUndefined();
      const json = JSON.stringify(t.style);
      expect(json).not.toMatch(/#[0-9a-f]{3,}/i);
    }
  }
});
