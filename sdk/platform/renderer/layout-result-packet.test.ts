import { expect, test } from "bun:test";
import { plainEqual } from "./plain-equal.ts";
import {
  packLayoutDelta,
  packedLayoutBytes,
  unpackLayoutDelta,
  unpackLayoutNode,
} from "./layout-result-packet.ts";
import type { LaidOutNode } from "./scene-layout.ts";
import type { LayoutDeltaMessage } from "./skia-layout-thread.ts";
import type { WidgetId } from "./types.ts";

const id = (value: number) => value as WidgetId;
const rect = (left: number) => ({
  left,
  top: 2,
  right: left + 10,
  bottom: 12,
  width: 10,
  height: 10,
});

function node(value: number): LaidOutNode {
  return {
    id: id(value),
    rect: rect(value),
    contentRect: rect(value + 1),
    checkRect: rect(value + 2),
    textRect: rect(value + 3),
    textClipRect: rect(value + 4),
    transform: [1, 0, 0, 1, 2, 3],
    layout: { mode: "row", hidden: false },
    paint: { foreground: { token: "accent" }, pointerEvents: "auto" },
    text: "é glyph",
    styledText: null,
    hovered: value === 1,
    focusVisible: false,
    frameCollapsed: false,
    frameTouchDialog: false,
    frameUnsaved: false,
    framePaper: false,
  } as LaidOutNode;
}

test("packed layout result retains geometry, state and equality after transfer", () => {
  const original: LayoutDeltaMessage = {
    type: "laid-out",
    window: id(4),
    seq: 9,
    base: 8,
    full: false,
    passes: 2,
    motionActive: false,
    layoutMs: 3,
    diffMs: 1,
    changed: [node(1), node(2)],
    removed: [id(3)],
    viewports: [[id(4), rect(20)]],
    removedViewports: [id(5)],
  };
  const { packet, transferables } = packLayoutDelta(original);
  expect(transferables).toHaveLength(8);
  expect(packedLayoutBytes(packet)).toBeGreaterThan(0);
  const transferred = structuredClone(packet, { transfer: transferables });
  const result = unpackLayoutDelta(transferred);
  expect(plainEqual(result, original)).toBe(true);
  expect(result.changed[0]!.rect.left).toBe(1);
  expect(result.changed[0]!.paint.pointerEvents).toBe("auto");
});

test("a packed result can decode one node without decoding its neighbours", () => {
  const original: LayoutDeltaMessage = {
    type: "laid-out",
    window: id(1),
    seq: 1,
    base: 0,
    full: true,
    passes: 1,
    motionActive: false,
    layoutMs: 1,
    diffMs: 1,
    changed: [node(1), node(2)],
    removed: [],
    viewports: [],
    removedViewports: [],
  };
  const { packet } = packLayoutDelta(original);
  const secondStart = packet.offsets[1]!;
  packet.state.fill(0, 0, secondStart);
  const second = unpackLayoutNode(packet, 1);
  expect(second.rect.left).toBe(2);
  expect(second.transform).toEqual([1, 0, 0, 1, 2, 3]);
  expect(() => unpackLayoutNode(packet, 0)).toThrow();
});
