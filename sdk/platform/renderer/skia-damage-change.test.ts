import { expect, test } from "bun:test";
import { unpaintedLayoutMetadataOnly } from "./skia-damage-change.ts";
import type { LaidOutNode } from "./scene-layout.ts";
import type { WidgetKind } from "./types.ts";

const base = {
  id: 1,
  hovered: false,
  paint: { opacity: 1 },
  rect: { left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 },
} as LaidOutNode;

test("ancestor hover and root opacity are ignored only where painting does not read them", () => {
  const cases: Array<{
    kind: WidgetKind;
    root: boolean;
    change: Partial<LaidOutNode>;
    unchanged: boolean;
  }> = [
    { kind: "window-body", root: false, change: { hovered: true }, unchanged: true },
    { kind: "application-window", root: true, change: { hovered: true }, unchanged: true },
    {
      kind: "application-window",
      root: true,
      change: { paint: { opacity: 0.65 } },
      unchanged: true,
    },
    { kind: "box", root: false, change: { hovered: true }, unchanged: true },
    { kind: "slider", root: false, change: { hovered: true }, unchanged: false },
    { kind: "window-close", root: false, change: { hovered: true }, unchanged: false },
    { kind: "window-maximize", root: false, change: { hovered: true }, unchanged: false },
    { kind: "window-minimize", root: false, change: { hovered: true }, unchanged: false },
    { kind: "window-collapse", root: false, change: { hovered: true }, unchanged: false },
    {
      kind: "window-body",
      root: false,
      change: { paint: { opacity: 0.65 } },
      unchanged: false,
    },
    {
      kind: "application-window",
      root: true,
      change: { rect: { ...base.rect, right: 110, width: 110 } },
      unchanged: false,
    },
  ];
  for (const { kind, root, change, unchanged } of cases)
    expect(unpaintedLayoutMetadataOnly(kind, root, base, { ...base, ...change })).toBe(unchanged);
});
