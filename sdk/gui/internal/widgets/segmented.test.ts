// Segmented's look is a setting a designer changes after the control exists
// (Wrench builds it with no arguments, then applies its Properties rows).

import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { signal } from "../../../std/signal.ts";
import { Badge } from "./badge.ts";
import type { Icon } from "./icon.ts";
import { Segmented } from "./segmented.ts";
import type { Widget } from "./widget.ts";

const roles = (w: Widget) =>
  w.childNodes.map((c) => widgetKernel(c as Widget).state.semantics.role ?? "");
const twin = (variant: "tabs" | "strip" | "icons") =>
  new Segmented(
    [
      { value: "list", label: "List", icon: "bulletlist" },
      { value: "icons", label: "Icons", icon: "grid-2x2" },
    ],
    { variant },
  );

test("variant() rebuilds the look over the same segments and value", () => {
  const seg = twin("tabs");
  seg.value("icons");
  seg.variant("strip");
  expect(seg.getVariant()).toBe("strip");
  expect(widgetKernel(seg).state.semantics.role).toBe("tablist");
  expect(roles(seg).filter((r) => r === "tab")).toHaveLength(2);
  expect(seg.getValue()).toBe("icons");
  seg.variant("pill");
  expect(widgetKernel(seg).state.semantics.role).toBeUndefined();
  expect(roles(seg)).not.toContain("tab");
  expect(seg.childNodes).toHaveLength(2);
  expect(widgetKernel(seg).state.paint.recipe).toBe("segmented-pill-bar");
});

test("pill-xs keeps the pill outline with smaller item typography", () => {
  const seg = twin("tabs").variant("pill-xs");
  expect(widgetKernel(seg).state.paint.recipe).toBe("segmented-pill-bar");
  expect(seg.childNodes).toHaveLength(2);
  for (const child of seg.childNodes) {
    const item = child as Widget;
    expect(widgetKernel(item).state.paint.recipe).toBe("segmented-pill-item");
    expect(widgetKernel(item).state.paint.typography).toMatchObject({ size: 11, lineHeight: 1 });
  }
});

test("each look switched to matches the same look made directly", () => {
  for (const variant of ["tabs", "strip", "icons"] as const) {
    for (const from of ["tabs", "strip", "icons"] as const) {
      const switched = twin(from).variant(variant);
      const made = twin(variant);
      expect(widgetKernel(switched).state.layout).toEqual(widgetKernel(made).state.layout);
      expect(widgetKernel(switched).state.paint).toEqual(widgetKernel(made).state.paint);
      expect(switched.childNodes.length).toBe(made.childNodes.length);
    }
  }
});

test("an icons control with no segments gets List and Icons", () => {
  const seg = new Segmented().variant("icons");
  expect(seg.getValue()).toBe("list");
  expect(seg.childNodes.filter((c) => !(c as Widget).isHidden())).toHaveLength(2);
});

test("a disabled control disables its segments, now and when rebuilt", () => {
  const seg = twin("tabs").enabled(false);
  const enabled = () => seg.childNodes.map((c) => (c as Widget).state.control.enabled);
  expect(enabled()).toEqual([false, false]);
  seg.segmentLabels(["A", "B", "C"]);
  expect(enabled()).toEqual([false, false, false]);
  seg.enabled(true);
  expect(enabled()).toEqual([true, true, true]);
});

test("a disabled strip disables its tabs, and they dim", () => {
  const seg = twin("strip").enabled(false);
  const tabs = () => seg.childNodes.filter((c) => (c as Widget).state.semantics.role === "tab");
  expect(tabs().map((c) => (c as Widget).state.control.enabled)).toEqual([false, false]);
  seg.variant("subtle");
  expect(tabs().map((c) => (c as Widget).state.control.enabled)).toEqual([false, false]);
  seg.enabled(true);
  expect(tabs().map((c) => (c as Widget).state.control.enabled)).toEqual([true, true]);
});

test("segmentIcons gives labelled segments their glyphs, whichever is set first", () => {
  const glyphs = (seg: Segmented) =>
    seg.childNodes
      .filter((c) => !(c as Widget).isHidden())
      .map((c) => ((c as Widget).childNodes[0] as Icon).getIconName());
  const labels = ["List", "Icons", "Columns"];
  const icons = ["bulletlist", "grid-2x2", "view-columns"];
  const labelsFirst = new Segmented().variant("icons").segmentLabels(labels).segmentIcons(icons);
  const iconsFirst = new Segmented().segmentIcons(icons).segmentLabels(labels).variant("icons");
  expect(glyphs(iconsFirst)).toEqual(glyphs(labelsFirst));
  expect(glyphs(labelsFirst)).toEqual(icons);
  expect(labelsFirst.getSegmentIcons()).toEqual(icons);
  // A segment's own glyph wins.
  expect(glyphs(twin("icons").segmentIcons(["file", "file"]))).toEqual(glyphs(twin("icons")));
});

test("badges follow their texts, and the last segments sit at the end as glyphs", () => {
  const badges = signal<readonly string[]>(["", ""]);
  const seg = twin("strip").bindSegmentBadges(badges).endIcons(1);
  const tabs = () =>
    seg.childNodes
      .map((c) => c as Widget)
      .filter((w) => widgetKernel(w).state.semantics.role === "tab");
  const badge = (at: number) =>
    tabs()
      [at]?.childNodes.map((c) => c as Widget)
      .find((w) => w instanceof Badge);
  expect(tabs().map((t) => t.childNodes.length)).toEqual([2, 1]);
  expect(widgetKernel(tabs()[1] as Widget).state.semantics.label).toBe("Icons");
  expect(tabs().map((t) => widgetKernel(t).state.layout.marginLeft?.unit)).toEqual([
    undefined,
    "auto",
  ]);
  badges.set(["3", ""]);
  expect(badge(0)?.getText()).toBe("3");
  expect(badge(0)?.isHidden()).toBe(false);
  expect(badge(1)?.isHidden()).toBe(true);
  // A new text changes the badge, not the tabs.
  const kept = tabs();
  badges.set(["4", ""]);
  expect(tabs()).toEqual(kept);
  expect(badge(0)?.getText()).toBe("4");
  // Nor do the tabs built by the first badge stop following the value.
  const selected = () => tabs().map((t) => widgetKernel(t).state.semantics.selected);
  expect(selected()).toEqual([true, false]);
  seg.value("icons");
  expect(selected()).toEqual([false, true]);
});

test("compact() draws narrower tabs over the same value and badges", () => {
  const seg = twin("strip").segmentBadges(["3", ""]);
  seg.value("icons");
  const looks = () =>
    seg.childNodes
      .map((c) => widgetKernel(c as Widget).state)
      .filter((state) => state.semantics.role === "tab")
      .map((state) => state.layout.paddingLeft);
  const wide = looks();
  seg.compact();
  expect(seg.isCompact()).toBe(true);
  expect(looks()).toHaveLength(2);
  expect(looks()).not.toEqual(wide);
  expect(seg.getValue()).toBe("icons");
  expect(seg.getSegmentBadges()).toEqual(["3", ""]);
  seg.compact(false);
  expect(looks()).toEqual(wide);
});
