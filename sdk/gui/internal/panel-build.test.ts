import { describe, expect, test } from "bun:test";
import type { WidgetId } from "../widget-kernel.ts";
import type { Rect, WidgetKind } from "../../platform/renderer/types.ts";
import { collectPanelUnits, panelBuildSteps, type PanelBuildNode } from "./panel-build.ts";
import { FLICKER_STEP_MS } from "../../platform/renderer/flicker-schedule.ts";

let next = 0;
function node(
  kind: WidgetKind,
  children: PanelBuildNode[] = [],
  extra: Partial<Pick<PanelBuildNode, "role" | "hidden">> = {},
): PanelBuildNode {
  return {
    id: `w${next++}` as WidgetId,
    kind,
    role: extra.role,
    hidden: extra.hidden ?? false,
    children,
  };
}

function rect(left: number, top: number, width = 10, height = 10): Rect {
  return { left, top, width, height, right: left + width, bottom: top + height };
}

describe("collectPanelUnits", () => {
  test("leaf kinds are units; containers are looked inside", () => {
    const text = node("text");
    const field = node("text-field");
    const button = node("button", [node("icon"), node("text")]);
    const root = node("window-body", [node("column", [node("row", [text, field]), button])]);
    expect(collectPanelUnits(root)).toEqual([text.id, field.id, button.id]);
  });

  test("a container with a control's role is one unit", () => {
    const row = node("box", [node("icon"), node("text")], { role: "option" });
    const root = node("window-body", [node("list", [row])]);
    expect(collectPanelUnits(root)).toEqual([row.id]);
  });

  test("an empty container is a unit (a painted box)", () => {
    const empty = node("box");
    expect(collectPanelUnits(node("window-body", [empty]))).toEqual([empty.id]);
  });

  test("hidden subtrees, chrome and floaters are left out", () => {
    const shown = node("text");
    const root = node("window-body", [
      node("column", [node("text")], { hidden: true }),
      node("popover", [node("text")]),
      node("window-titlebar", [node("window-title-label")]),
      shown,
    ]);
    expect(collectPanelUnits(root)).toEqual([shown.id]);
  });

  test("stops at the limit", () => {
    const root = node(
      "window-body",
      Array.from({ length: 10 }, () => node("text")),
    );
    expect(collectPanelUnits(root, 4)).toHaveLength(4);
  });
});

describe("panelBuildSteps", () => {
  const bounds = rect(0, 0, 200, 200);
  test("reading order, top then left", () => {
    const rects = new Map<string, Rect>([
      ["a", rect(100, 50)],
      ["b", rect(0, 50)],
      ["c", rect(50, 0)],
    ]);
    const steps = panelBuildSteps(["a", "b", "c"] as WidgetId[], bounds, (id) => rects.get(id)!);
    expect(steps.map((step) => step.id)).toEqual(["c", "b", "a"] as WidgetId[]);
    expect(steps.map((step) => step.delay)).toEqual([0, FLICKER_STEP_MS, 2 * FLICKER_STEP_MS]);
  });

  test("unmeasured, empty and out-of-view units are left to appear", () => {
    const rects = new Map<string, Rect | null>([
      ["shown", rect(10, 10)],
      ["zero", rect(10, 10, 0, 0)],
      ["below", rect(10, 400)],
      ["gone", null],
    ]);
    const steps = panelBuildSteps(
      ["shown", "zero", "below", "gone"] as WidgetId[],
      bounds,
      (id) => rects.get(id) ?? null,
    );
    expect(steps.map((step) => step.id)).toEqual(["shown"] as WidgetId[]);
  });
});
