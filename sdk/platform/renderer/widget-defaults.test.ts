import { describe, expect, test } from "bun:test";
import { focusRingOutline } from "./focus-ring.ts";
import { FRAME_DEFAULTS } from "./frame-defaults.ts";
import {
  BUTTON_DEFAULTS,
  DATA_TABLE_HEADER_DEFAULTS,
  DATA_TABLE_HEADER_SORTABLE_DEFAULTS,
  TAB_DEFAULTS,
  TABS_DEFAULTS,
  TOOL_BUTTON_DEFAULTS,
  drawsMenuCaret,
  phoneControlStyle,
  phoneTextControlStyle,
  resolveWidgetStyle,
  widgetPaintContext,
} from "./widget-defaults.ts";
import type { LinearGradientState, PaintState, WidgetState } from "./types.ts";

const accent = (opacity: number) => ({ token: "accent", opacity }) as const;
describe("shared widget defaults", () => {
  test("phone sizing grows editable fields while respecting authored styles", () => {
    const authored = {
      layout: { height: { unit: "px" as const, value: 26 } },
      paint: { recipe: "input" as const },
    };
    const field = phoneTextControlStyle(
      "text-field",
      resolveWidgetStyle(authored.layout, authored.paint, { kind: "text-field" }),
      authored,
    );
    expect(field.layout.height).toEqual({ unit: "px", value: 26 });
    expect(field.layout.minHeight).toEqual({ unit: "px", value: 44 });
    expect(field.layout.padding).toEqual({ top: 10, right: 12, bottom: 10, left: 12 });
    expect(field.paint.typography?.size).toBe(18);

    const area = phoneTextControlStyle(
      "text-area",
      resolveWidgetStyle({}, { recipe: "input" }, { kind: "text-area" }),
      { layout: {}, paint: {} },
    );
    expect(area.layout.minHeight).toEqual({ unit: "px", value: 88 });

    const custom = phoneTextControlStyle("text-field", field, {
      layout: { minHeight: { unit: "px", value: 60 } },
      paint: { typography: { size: 20 } },
    });
    expect(custom.layout.minHeight).toEqual({ unit: "px", value: 60 });
    expect(custom.paint.typography?.size).toBe(20);
  });
  test("phoneControlStyle enlarges standard interactive recipes while keeping authored overrides", () => {
    const btn = phoneControlStyle(
      "button",
      resolveWidgetStyle({}, { recipe: "button" }, { kind: "button" }),
      { layout: {}, paint: { recipe: "button" } },
    );
    expect(btn.layout.minHeight).toEqual({ unit: "px", value: 40 });
    expect(btn.layout.padding).toEqual({ top: 8, right: 16, bottom: 8, left: 16 });

    const fixedBtn = phoneControlStyle(
      "button",
      resolveWidgetStyle(
        { height: { unit: "px", value: 20 }, padding: { top: 0, right: 2, bottom: 0, left: 2 } },
        { recipe: "button" },
        { kind: "button" },
      ),
      {
        layout: {
          height: { unit: "px", value: 20 },
          padding: { top: 0, right: 2, bottom: 0, left: 2 },
        },
        paint: { recipe: "button" },
      },
    );
    expect(fixedBtn.layout.minHeight).toBeUndefined();
    expect(fixedBtn.layout.padding).toEqual({ top: 0, right: 2, bottom: 0, left: 2 });

    const tool = phoneControlStyle(
      "button",
      resolveWidgetStyle({}, { recipe: "tool-button" }, { kind: "button" }),
      { layout: {}, paint: { recipe: "tool-button" } },
    );
    expect(tool.layout.minWidth).toEqual({ unit: "px", value: 36 });
    expect(tool.layout.minHeight).toEqual({ unit: "px", value: 36 });

    const sel = phoneControlStyle(
      "box",
      resolveWidgetStyle({ paddingRight: 3 }, { recipe: "select" }, { kind: "box" }),
      { layout: { paddingRight: 3 }, paint: { recipe: "select" } },
    );
    expect(sel.layout.minHeight).toEqual({ unit: "px", value: 44 });
    expect(sel.paint.typography?.size).toBe(16);

    const tab = phoneControlStyle(
      "button",
      resolveWidgetStyle({}, { recipe: "tab-connected" }, { kind: "button" }),
      { layout: {}, paint: { recipe: "tab-connected" } },
    );
    expect(tab.layout.minHeight).toEqual({ unit: "px", value: 38 });

    const seg = phoneControlStyle(
      "button",
      resolveWidgetStyle({}, { recipe: "segmented-item" }, { kind: "button" }),
      { layout: {}, paint: { recipe: "segmented-item" } },
    );
    expect(seg.layout.minHeight).toEqual({ unit: "px", value: 38 });

    const check = phoneControlStyle(
      "checkbox",
      resolveWidgetStyle({ gap: 6 }, {}, { kind: "checkbox" }),
      { layout: { gap: 6 }, paint: {} },
      { compoundCheckControl: true },
    );
    expect(check.layout.minHeight).toEqual({ unit: "px", value: 44 });
    expect(check.layout.gap).toBe(10);
  });
  test("cleared frame paint and layout reveal the shared base", () => {
    const result = resolveWidgetStyle(
      { boxSizing: undefined },
      { shadow: undefined, background: undefined },
      {},
      FRAME_DEFAULTS,
    );
    expect(result.layout.boxSizing).toBe("border-box");
    expect(result.paint.shadow).toEqual(FRAME_DEFAULTS.paint.shadow);
    expect(result.paint.background).toEqual({ token: "window" });
  });
  test("plain buttons provide sizing and typography without CSS", () => {
    const result = resolveWidgetStyle({}, { recipe: "button" });
    expect(result.layout.minWidth).toEqual({ unit: "px", value: 72 });
    expect(result.layout.padding).toEqual({ top: 3, right: 16, bottom: 3, left: 16 });
    expect(result.paint.typography?.lineHeight).toEqual({ unit: "px", value: 18 });
  });
  test("cleared overrides reveal defaults while zero remains an override", () => {
    const result = resolveWidgetStyle(
      { minWidth: undefined, paddingLeft: 0 },
      {
        recipe: "button",
        radius: undefined,
        typography: { size: 18, letterSpacing: 0 },
      },
    );
    expect(result.layout.minWidth).toEqual(BUTTON_DEFAULTS.layout.minWidth);
    expect(result.layout.paddingLeft).toBe(0);
    expect(result.paint.radius).toBe(0);
    expect(result.paint.typography).toMatchObject({
      size: 18,
      letterSpacing: 0,
      lineHeight: { unit: "px", value: 18 },
    });
  });
  test("in-place authored changes are resolved on every call", () => {
    const layout = { paddingLeft: 1 };
    const paint = {
      recipe: "button" as const,
      background: accent(0.2) as ReturnType<typeof accent> | undefined,
      typography: { size: 12 },
    };
    const first = resolveWidgetStyle(layout, paint);
    expect(first.layout.paddingLeft).toBe(1);
    expect(first.paint.background).toEqual(accent(0.2));
    expect(first.paint.typography?.size).toBe(12);

    layout.paddingLeft = 3;
    paint.background = undefined;
    paint.typography.size = 18;
    const second = resolveWidgetStyle(layout, paint);
    expect(second.layout.paddingLeft).toBe(3);
    expect(second.paint.background).toEqual({ token: "button" });
    expect(second.paint.typography?.size).toBe(18);
    expect(first.paint.background).toEqual(accent(0.2));
  });
  test("authored base values outrank recipe states; authored states outrank base", () => {
    expect(
      resolveWidgetStyle({}, { recipe: "button" }, { hovered: true }).paint.background,
    ).toEqual(accent(0.12));
    const base: PaintState = { recipe: "button", background: accent(0.07) };
    expect(resolveWidgetStyle({}, base, { hovered: true }).paint.background).toEqual(accent(0.07));
    const authored = {
      ...base,
      states: {
        hover: { background: accent(0.16) },
        pressed: { background: accent(0.2) },
        selected: { background: accent(0.28) },
      },
    };
    expect(
      resolveWidgetStyle({}, authored, { hovered: true, pressed: true }).paint.background,
    ).toEqual(accent(0.2));
    expect(
      resolveWidgetStyle({}, authored, { hovered: true, pressed: true, selected: true }).paint
        .background,
    ).toEqual(accent(0.28));
  });
  test("disabled buttons suppress hover and pressed but retain selection", () => {
    const paint: PaintState = {
      recipe: "button",
      states: { hover: { background: accent(0.8) }, selected: { background: accent(0.3) } },
    };
    const context = { enabled: false, hovered: true, pressed: true };
    const disabled = resolveWidgetStyle({}, paint, context);
    expect(disabled.paint.background).toEqual({ token: "button" });
    expect(disabled.paint.opacity).toBe(0.4);
    expect(resolveWidgetStyle({}, paint, { ...context, selected: true }).paint.background).toEqual(
      accent(0.3),
    );
  });
  test("a disabled check box or radio button dims, label and all", () => {
    for (const kind of ["checkbox", "radio"] as const) {
      expect(resolveWidgetStyle({}, {}, { kind, enabled: false }).paint.opacity).toBe(0.45);
      expect(resolveWidgetStyle({}, {}, { kind, enabled: true }).paint.opacity).toBeUndefined();
    }
  });
  test("visible focus default and authored focus differ as in the DOM", () => {
    // Focus from a click hides the ring, and the browser's own with it.
    expect(resolveWidgetStyle({}, { recipe: "button" }, { focused: true }).paint.outline).toBe(
      "none",
    );
    expect(
      resolveWidgetStyle({}, { recipe: "button" }, { focusVisible: true }).paint.outline,
    ).toEqual(focusRingOutline("inside", BUTTON_DEFAULTS.paint));
    expect(
      resolveWidgetStyle(
        {},
        { recipe: "button", states: { focus: { weight: "bold" } } },
        { focused: true },
      ).paint.typography?.weight,
    ).toBe("bold");
  });
  test("a focus ring shows only when focus came by keyboard (keyboard cues)", () => {
    const ring = { states: { focus: { focusRing: "inside" as const } } };
    expect(resolveWidgetStyle({}, ring, { kind: "box", focused: true }).paint.outline).toBe("none");
    expect(
      resolveWidgetStyle({}, ring, { kind: "box", focused: true, focusVisible: true }).paint
        .outline,
    ).toEqual(focusRingOutline("inside"));
    const row = { states: { focusWithin: { focusRing: "inside" as const } } };
    expect(resolveWidgetStyle({}, row, { focusWithin: true }).paint.outline).toBe("none");
    expect(
      resolveWidgetStyle({}, row, { focusWithin: true, focusWithinVisible: true }).paint.outline,
    ).toEqual(focusRingOutline("inside"));
    // A focus mark (a tree's focus row) follows the focus stop around it.
    expect(resolveWidgetStyle({}, { focusMark: true }).paint.outline).toBeUndefined();
    const marked = resolveWidgetStyle({}, { focusMark: true }, { focusMarkVisible: true }).paint;
    expect(marked.outline).toEqual(focusRingOutline("inside"));
    expect(marked.focusMark).toBeUndefined();
    // A drop target's own outline wins over the mark.
    const drop = { width: 1, color: { token: "accent" as const, opacity: 1 }, offset: -1 };
    expect(
      resolveWidgetStyle({}, { focusMark: true, outline: drop }, { focusMarkVisible: true }).paint
        .outline,
    ).toEqual(drop);
  });
  test("specialized button recipes retain their distinct geometry and typography", () => {
    const tool = resolveWidgetStyle({}, { recipe: "tool-button" });
    expect(tool.layout).toMatchObject({
      mode: "row",
      inline: true,
      minWidth: { unit: "px", value: 0 },
      padding: { top: 3, right: 10, bottom: 3, left: 10 },
    });
    expect(tool.paint.typography).toMatchObject({
      family: "ui",
      lineHeight: { unit: "px", value: 14 },
    });

    const tint = resolveWidgetStyle({}, { recipe: "tint-button" });
    expect(tint.layout.padding).toEqual({ top: 4, right: 12, bottom: 4, left: 12 });
    expect(tint.paint.typography).toMatchObject({ size: 13, lineHeight: "normal" });
    expect(tint.paint.typography?.family).toBeUndefined();

    const ghost = resolveWidgetStyle({}, { recipe: "ghost-button" }, { enabled: false });
    expect(ghost.layout.padding).toEqual({ top: 3, right: 12, bottom: 3, left: 12 });
    expect(ghost.paint).toMatchObject({ opacity: 0.45, cursor: "pointer" });
    expect(ghost.paint.pointerEvents).toBeUndefined();
    expect(ghost.paint.typography?.family).toBeUndefined();
    expect(ghost.paint.outline).toBeUndefined();
  });
  test("semantic pressed state is distinct from authored selection", () => {
    expect(
      resolveWidgetStyle({}, { recipe: "tool-button" }, { selected: true }).paint.background,
    ).toEqual({ token: "button" });
    expect(
      resolveWidgetStyle({}, { recipe: "tool-button" }, { semanticPressed: true }).paint,
    ).toMatchObject({
      background: accent(0.22),
      border: { color: accent(0.7) },
    });
    expect(
      resolveWidgetStyle(
        {},
        {
          recipe: "tool-button",
          background: { rgb: [0, 0, 0], opacity: 0 },
          states: { selected: { background: accent(0.31) } },
        },
        { selected: true },
      ).paint,
    ).toMatchObject({
      background: accent(0.31),
      border: { color: accent(0.4) },
    });
    expect(
      resolveWidgetStyle({}, { recipe: "tint-button" }, { semanticPressed: true }).paint.background,
    ).toEqual(accent(0.08));
  });
  test("authored values and clears keep precedence over specialized recipe states", () => {
    const result = resolveWidgetStyle(
      { padding: undefined, paddingLeft: 0 },
      { recipe: "tool-button", background: accent(0.07), typography: { family: undefined } },
      { hovered: true, semanticPressed: true },
    );
    expect(result.layout.padding).toEqual(TOOL_BUTTON_DEFAULTS.layout.padding);
    expect(result.layout.paddingLeft).toBe(0);
    expect(result.paint.background).toEqual(accent(0.07));
    expect(result.paint.typography?.family).toBe("ui");
    expect(
      resolveWidgetStyle({}, { recipe: "tint-button" }).paint.typography?.family,
    ).toBeUndefined();
  });
  test("disabled direct-icon Tool background clears images before selected refinement", () => {
    const paint: PaintState = {
      recipe: "tool-button",
      background: { rgb: [1, 2, 3], opacity: 1 },
      linearGradient: {
        angleDegrees: 0,
        stops: [
          { color: accent(0.1), position: 0 },
          { color: accent(0.2), position: 1 },
        ],
      },
      border: { width: 1, pattern: "solid", color: accent(0.2) },
      states: { selected: { background: accent(0.3) } },
    };
    const disabledIcon = resolveWidgetStyle({}, paint, {
      enabled: false,
      directIconChild: true,
    });
    expect(disabledIcon.paint.background).toEqual({ rgb: [0, 0, 0], opacity: 0 });
    expect(disabledIcon.paint.linearGradient).toBeUndefined();
    expect(disabledIcon.paint.border).toEqual(paint.border);
    expect(disabledIcon.paint).toMatchObject({
      opacity: 0.4,
      cursor: "default",
      pointerEvents: "auto",
    });
    expect(
      resolveWidgetStyle({}, paint, {
        enabled: false,
        directIconChild: true,
        selected: true,
      }).paint.background,
    ).toEqual(accent(0.3));
  });
  test("a disabled direct-icon Tool stays fully clear even when semantically pressed", () => {
    const resolved = resolveWidgetStyle(
      {},
      { recipe: "tool-button", background: { rgb: [0, 0, 0], opacity: 0 } },
      { enabled: false, directIconChild: true, semanticPressed: true },
    );
    expect(resolved.paint.background).toEqual({ rgb: [0, 0, 0], opacity: 0 });
    expect(resolved.paint.overlay).toBeUndefined();
  });
  test("tabs keep semantic selection separate and disabled hover remains visible", () => {
    const plain = resolveWidgetStyle({}, { recipe: "tab" }, { semanticPressed: true });
    expect(plain.paint.background).toEqual(accent(0.04));
    const selected = resolveWidgetStyle({}, { recipe: "tab" }, { semanticSelected: true });
    expect(selected.paint).toMatchObject({
      background: accent(0.16),
      foreground: { token: "foreground", opacity: 0.95 },
    });
    expect(selected.paint.typography?.weight).toBe(600);
    expect(
      resolveWidgetStyle({}, { recipe: "tab" }, { enabled: false, hovered: true }).paint.foreground,
    ).toEqual({ token: "foreground", opacity: 0.9 });
    expect(resolveWidgetStyle({}, { recipe: "tab" }, { enabled: false }).paint.opacity).toBe(0.45);
    expect(resolveWidgetStyle({}, { recipe: "tabs" }).paint.scrollbar).toBe("thin");
    expect(TABS_DEFAULTS.paint.scrollbar).toBe("thin");
    expect(TAB_DEFAULTS.paint.outline).toBe("none");
  });
  test("pill group owns the outline and each inner seam is drawn once", () => {
    const group = resolveWidgetStyle({}, { recipe: "segmented-pill-bar" });
    expect(group.layout.gap).toBe(0);
    expect(group.paint.border?.width).toBe(1);
    const first = resolveWidgetStyle(
      {},
      { recipe: "segmented-pill-item" },
      { firstSibling: true, lastSibling: false },
    );
    expect(first.paint.border).toBeUndefined();
    expect(first.paint.borderRight?.width).toBe(1);
    const middle = resolveWidgetStyle(
      {},
      { recipe: "segmented-pill-item" },
      { firstSibling: false, lastSibling: false },
    );
    expect(middle.paint.border).toBeUndefined();
    expect(middle.paint.borderRight?.width).toBe(1);
    const single = resolveWidgetStyle(
      {},
      { recipe: "segmented-pill-item" },
      { firstSibling: true, lastSibling: true },
    );
    expect(single.paint.borderRight?.width).toBe(0);
    const authored = resolveWidgetStyle(
      {},
      { recipe: "segmented-pill-item", radius: 9 },
      { firstSibling: false, lastSibling: true },
    );
    expect(authored.paint.radius).toBe(9);
    expect(authored.paint.borderRight?.width).toBe(0);
    const selected = resolveWidgetStyle(
      {},
      { recipe: "segmented-pill-item" },
      { semanticPressed: true, lastSibling: false },
    );
    expect(selected.paint.borderRight?.width).toBe(1);
    expect(selected.paint.border).toBeUndefined();
    const disabledHover = resolveWidgetStyle(
      {},
      { recipe: "segmented-pill-item" },
      { enabled: false, hovered: true },
    );
    expect(disabledHover.paint).toMatchObject({
      opacity: 0.45,
      background: { token: "foreground", opacity: 0.1 },
    });
  });
  test("status and table header recipes preserve inherited and layered paint authority", () => {
    const status = resolveWidgetStyle({}, { recipe: "status-bar" });
    expect(status.layout).toMatchObject({
      mode: "row",
      align: "center",
      minHeight: { unit: "px", value: 26 },
      padding: { top: 4, right: 10, bottom: 4, left: 10 },
    });
    expect(status.paint).toMatchObject({
      borderTop: { color: accent(0.3) },
      background: accent(0.06),
      foreground: { token: "foreground", opacity: 0.5 },
      typography: { size: 14, nowrap: true },
    });
    expect(status.paint.typography?.family).toBeUndefined();
    expect(status.paint.typography?.lineHeight).toBeUndefined();

    const normal = resolveWidgetStyle({}, { recipe: "data-table-header" });
    expect(normal.paint.background).toEqual({ token: "window" });
    expect(normal.paint.linearGradient).toEqual(DATA_TABLE_HEADER_DEFAULTS.paint.linearGradient);
    expect(normal.layout).toEqual({});

    const hover = resolveWidgetStyle(
      {},
      { recipe: "data-table-header-sortable" },
      { hovered: true },
    );
    const disabledHover = resolveWidgetStyle(
      {},
      { recipe: "data-table-header-sortable" },
      { enabled: false, hovered: true },
    );
    expect(hover.paint.linearGradient).toEqual(
      DATA_TABLE_HEADER_SORTABLE_DEFAULTS.paint.states.hover.linearGradient,
    );
    expect(disabledHover.paint.linearGradient).toEqual(hover.paint.linearGradient);

    const authored = resolveWidgetStyle(
      {},
      { recipe: "data-table-header-sortable", background: accent(0.4) },
      { hovered: true },
    );
    expect(authored.paint.background).toEqual(accent(0.4));
    expect(authored.paint.linearGradient).toEqual(hover.paint.linearGradient);

    const authoredHover = {
      angleDegrees: 90,
      stops: [
        { color: accent(0.3), position: 0 },
        { color: accent(0.1), position: 100 },
      ],
    } as const satisfies LinearGradientState;
    const authoredSelected = {
      angleDegrees: 0,
      stops: [
        { color: accent(0.5), position: 0 },
        { color: accent(0.2), position: 100 },
      ],
    } as const satisfies LinearGradientState;
    const selected = resolveWidgetStyle(
      {},
      {
        recipe: "data-table-header-sortable",
        background: accent(0.4),
        states: {
          hover: { linearGradient: authoredHover },
          selected: { linearGradient: authoredSelected },
        },
      },
      { hovered: true, selected: true },
    );
    expect(selected.paint.background).toEqual(accent(0.4));
    expect(selected.paint.linearGradient).toEqual(authoredSelected);

    const cleared = resolveWidgetStyle(
      {},
      {
        recipe: "data-table-header-sortable",
        states: { hover: { linearGradient: undefined } },
      },
      { hovered: true },
    );
    expect(cleared.paint.linearGradient).toEqual(
      DATA_TABLE_HEADER_SORTABLE_DEFAULTS.paint.states.hover.linearGradient,
    );
  });
  test("resolution never mutates authored state or the shared recipe", () => {
    const paint: PaintState = { recipe: "button", typography: { size: 26 } };
    resolveWidgetStyle({}, paint, { pressed: true });
    expect(paint).toEqual({ recipe: "button", typography: { size: 26 } });
    expect(BUTTON_DEFAULTS.paint.typography.size).toBe(15);
  });
});

test("a connected tab joins its panel when selected and sits on the rule when not", () => {
  const plain = resolveWidgetStyle({}, { recipe: "tab-connected" });
  expect(plain.layout.margin).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
  expect(plain.paint.borderBottom?.width).toBe(0);

  const selected = resolveWidgetStyle({}, { recipe: "tab-connected" }, { semanticSelected: true });
  // One pixel down over the strip's rule, painted in the panel's colour.
  expect(selected.layout.margin?.bottom).toBe(-1);
  expect(selected.paint.background).toEqual({ token: "window" });
  expect(selected.paint.borderBottom).toMatchObject({ width: 1, color: { token: "window" } });
  // Two pixels taller than its neighbours, label on the same baseline.
  const lift = (selected.layout.padding?.top ?? 0) - (plain.layout.padding?.top ?? 0);
  expect(lift).toBe(2);
  expect(selected.layout.padding?.bottom).toBe(plain.layout.padding?.bottom);
  // A hovered selected tab keeps the panel colour.
  expect(
    resolveWidgetStyle({}, { recipe: "tab-connected" }, { semanticSelected: true, hovered: true })
      .paint.background,
  ).toEqual({ token: "window" });
  // Authored geometry still wins over the selected lift.
  expect(
    resolveWidgetStyle(
      { margin: { top: 4, right: 0, bottom: 0, left: 0 } },
      { recipe: "tab-connected" },
      { semanticSelected: true },
    ).layout.margin?.top,
  ).toBe(4);

  const panel = resolveWidgetStyle({}, { recipe: "tab-panel" });
  expect(panel.paint.borderTop?.width).toBe(0);
  expect(panel.paint.background).toEqual({ token: "window" });
  const strip = resolveWidgetStyle({}, { recipe: "tabs-connected" });
  expect(strip.paint.borderBottom).toEqual(panel.paint.borderLeft);
  // No scroll container: it would clip the selected tab's overhang.
  expect(strip.layout.overflowX).toBeUndefined();
});

test("a bottom connected tab joins the page above it", () => {
  const panel = resolveWidgetStyle({}, { recipe: "tab-panel-bottom" });
  const strip = resolveWidgetStyle({}, { recipe: "tabs-connected-bottom" });
  const plain = resolveWidgetStyle({}, { recipe: "tab-connected-bottom" });
  const selected = resolveWidgetStyle(
    {},
    { recipe: "tab-connected-bottom" },
    { semanticSelected: true },
  );
  expect(panel.paint.borderTop?.width).toBe(1);
  expect(panel.paint.borderBottom?.width).toBe(0);
  expect(strip.paint.borderTop).toEqual(panel.paint.borderTop);
  expect(plain.paint.borderTop?.width).toBe(0);
  expect(selected.layout.margin?.top).toBe(-1);
  expect(selected.paint.borderTop).toMatchObject({ width: 1, color: { token: "window" } });
  expect(selected.paint.borderBottom).toEqual(panel.paint.borderTop);
});

test("an icon menu button draws the corner caret unless it opts out", () => {
  expect(drawsMenuCaret("tool-button", "menu", true)).toBe(true);
  expect(drawsMenuCaret("tool-button", "menu", true, "none")).toBe(false);
  expect(drawsMenuCaret("tool-button", "menu", false)).toBe(false);
  expect(drawsMenuCaret("tool-button", undefined, true)).toBe(false);
});

test("toolbar defaults share row layout while preserving authored alignment and visibility", () => {
  const normal = resolveWidgetStyle({}, { recipe: "toolbar" });
  expect(normal.layout).toMatchObject({
    mode: "row",
    align: "center",
    gap: 4,
    minHeight: { unit: "px", value: 30 },
  });
  expect(
    resolveWidgetStyle({ align: "stretch", hidden: true }, { recipe: "toolbar" }).layout,
  ).toMatchObject({ mode: "row", align: "stretch", hidden: true });
});

test("ellipsis clips composed content while retaining explicit overflow policy", () => {
  expect(resolveWidgetStyle({}, { typography: { ellipsis: true } }).layout).toMatchObject({
    overflowX: "hidden",
    overflowY: "hidden",
  });
  expect(
    resolveWidgetStyle({ overflowX: "scroll" }, { typography: { ellipsis: true } }).layout
      .overflowX,
  ).toBe("scroll");
  expect(
    resolveWidgetStyle({}, { typography: { ellipsis: false } }).layout.overflowX,
  ).toBeUndefined();
});

test("a bare text field takes the base sheet's frame, a bare box does not", () => {
  const field = resolveWidgetStyle({}, { recipe: "bare-input" }, { kind: "text-field" });
  expect(field.layout.padding).toEqual({ top: 4, right: 6, bottom: 4, left: 6 });
  expect(field.paint.border?.color).toEqual({ token: "accent", opacity: 0.4 });
  expect(field.paint.typography?.size).toBe(14);
  const focused = resolveWidgetStyle(
    {},
    { recipe: "bare-input" },
    { kind: "text-area", focused: true, focusVisible: true },
  );
  expect(focused.paint.outline).toEqual(focusRingOutline("inside", field.paint));
  expect(resolveWidgetStyle({}, { recipe: "bare-input" }).paint.border).toBeUndefined();
});

describe("overlay washes", () => {
  test("an untinted button's hover is unchanged", () => {
    const r = resolveWidgetStyle({}, { recipe: "button" }, { kind: "button", hovered: true });
    expect(r.paint.background).toEqual(accent(0.12));
    expect(r.paint.overlay).toBeUndefined();
  });
  test("a tinted button keeps its tint and gains the hover wash", () => {
    const r = resolveWidgetStyle(
      {},
      { recipe: "button", background: accent(0.07) },
      { kind: "button", hovered: true },
    );
    expect(r.paint.background).toEqual(accent(0.07));
    expect(r.paint.overlay).toEqual(accent(0.12));
  });
  test("pressed replaces the hover wash", () => {
    const r = resolveWidgetStyle(
      {},
      { recipe: "button", background: accent(0.07) },
      { kind: "button", hovered: true, pressed: true },
    );
    expect(r.paint.overlay).toEqual(accent(0.12));
  });
  test("a tinted button at rest has no overlay", () => {
    const r = resolveWidgetStyle(
      {},
      { recipe: "button", background: accent(0.07) },
      { kind: "button" },
    );
    expect(r.paint.overlay).toBeUndefined();
  });
  test("an authored hover background is final", () => {
    const r = resolveWidgetStyle(
      {},
      {
        recipe: "button",
        background: accent(0.07),
        states: { hover: { background: accent(0.16) } },
      },
      { kind: "button", hovered: true },
    );
    expect(r.paint.background).toEqual(accent(0.16));
    expect(r.paint.overlay).toBeUndefined();
  });
  test("an authored hover that sets only a border keeps the wash", () => {
    const r = resolveWidgetStyle(
      {},
      {
        recipe: "button",
        background: accent(0.07),
        states: { hover: { border: { width: 1, pattern: "solid", color: accent(1) } } },
      },
      { kind: "button", hovered: true },
    );
    expect(r.paint.overlay).toEqual(accent(0.12));
  });
  test("tool and tint buttons wash too", () => {
    for (const recipe of ["tool-button", "tint-button"] as const) {
      const r = resolveWidgetStyle(
        {},
        { recipe, background: { token: "success", opacity: 0.2 } },
        { kind: "button", hovered: true },
      );
      expect(r.paint.background).toEqual({ token: "success", opacity: 0.2 });
      expect(r.paint.overlay).toBeDefined();
    }
  });
  test("a recipe that does not opt in is unchanged", () => {
    // The select's hover sets a background, as a button's does.
    const r = resolveWidgetStyle(
      {},
      { recipe: "select", background: accent(0.07) },
      { kind: "box", hovered: true },
    );
    expect(r.paint.background).toEqual(accent(0.07));
    expect(r.paint.overlay).toBeUndefined();
  });
  test("a disabled tinted button gets no wash", () => {
    const r = resolveWidgetStyle(
      {},
      { recipe: "button", background: accent(0.07) },
      { kind: "button", hovered: true, enabled: false },
    );
    expect(r.paint.overlay).toBeUndefined();
  });
});

describe("latched standard button", () => {
  const latched = {
    background: accent(0.22),
    border: { width: 1, pattern: "solid", color: accent(0.7) },
  };
  for (const flag of ["semanticSelected", "semanticPressed"] as const) {
    test(`a ${flag} standard button is latched`, () => {
      const r = resolveWidgetStyle({}, { recipe: "button" }, { kind: "button", [flag]: true });
      expect(r.paint.background).toEqual(latched.background);
      expect(r.paint.border).toEqual(latched.border);
    });
    test(`a ${flag} tinted button keeps its tint and gains the latch wash`, () => {
      const r = resolveWidgetStyle(
        {},
        { recipe: "button", background: accent(0.07) },
        { kind: "button", [flag]: true },
      );
      expect(r.paint.background).toEqual(accent(0.07));
      expect(r.paint.overlay).toEqual(accent(0.22));
    });
  }
});

describe("preview state", () => {
  const RELATIONS = { firstSibling: true, lastSibling: true, iconChild: false };
  /** A button's resolved look as `previewState` forces it, with no real pointer. */
  function previewed(paint: PaintState, interaction = {}) {
    const state = {
      paint,
      control: { enabled: true },
      semantics: {},
      interactions: {},
    } as unknown as Pick<WidgetState, "paint" | "control" | "semantics" | "interactions">;
    return resolveWidgetStyle(
      {},
      paint,
      widgetPaintContext("button", state, RELATIONS, interaction),
    );
  }
  const tinted: PaintState = { recipe: "button", background: accent(0.07) };

  test("hover forces the hover wash", () => {
    const r = previewed({ ...tinted, previewState: "hover" });
    expect(r.paint.background).toEqual(accent(0.07));
    expect(r.paint.overlay).toEqual(accent(0.12));
  });
  test("pressed forces the pressed wash", () => {
    const r = previewed({ ...tinted, previewState: "pressed" });
    expect(r.paint.overlay).toEqual(accent(0.12));
  });
  test("no preview state leaves the rest look", () => {
    expect(previewed(tinted).paint.overlay).toBeUndefined();
  });
  test("selected applies the authored selected look, final", () => {
    const r = previewed({
      ...tinted,
      states: { selected: { background: accent(0.28) } },
      previewState: "selected",
    });
    expect(r.paint.background).toEqual(accent(0.28));
    expect(r.paint.overlay).toBeUndefined();
  });
  test("focus applies the authored focus look", () => {
    const r = previewed({
      ...tinted,
      states: { focus: { background: accent(0.3) } },
      previewState: "focus",
    });
    expect(r.paint.background).toEqual(accent(0.3));
  });
  test("real interaction still applies on top", () => {
    const r = previewed(
      { ...tinted, states: { selected: { background: accent(0.28) } }, previewState: "selected" },
      { hovered: true },
    );
    expect(r.paint.background).toEqual(accent(0.28));
  });
});
