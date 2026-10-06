import { expect, test } from "bun:test";
import { signal } from "../../../std/signal.ts";
import { RecordingRenderer, type WidgetNode } from "../../widget-kernel.ts";
import type {
  Rect,
  RenderResult,
  WidgetEvent,
  WidgetId,
} from "../../../platform/renderer/types.ts";
import { Box } from "./box.ts";
import { DocumentGroupFrame, type DocumentGroupGrip } from "./document-group-frame.ts";
import type { DocumentTab } from "./document-tabs.ts";

const modifiers = { shift: false, alt: false, ctrl: false, meta: false };

function rect(left: number, top: number, width: number, height: number): RenderResult {
  const value: Rect = { left, top, width, height, right: left + width, bottom: top + height };
  return { type: "rect", rect: value };
}

function pointer(
  id: WidgetId,
  phase: "down" | "move" | "up" | "cancel",
  x: number,
  y: number,
  button = 0,
): Extract<WidgetEvent, { type: "pointer" }> {
  return {
    type: "pointer",
    id,
    phase,
    pointerId: 7,
    pointerType: "mouse",
    primary: true,
    button,
    buttons: phase === "up" ? 0 : button === 1 ? 4 : 1,
    clientX: x,
    clientY: y,
    movementX: 0,
    movementY: 0,
    pressure: 0.5,
    bounds: { left: 0, top: 0, right: 80, bottom: 24, width: 80, height: 24 },
    modifiers,
  } as Extract<WidgetEvent, { type: "pointer" }>;
}

function findAll(root: WidgetNode, match: (node: WidgetNode) => boolean): WidgetNode[] {
  const out: WidgetNode[] = [];
  const walk = (node: WidgetNode) => {
    if (match(node)) out.push(node);
    node.childNodes.forEach(walk);
  };
  walk(root);
  return out;
}

const tabRows = (root: WidgetNode) => findAll(root, (n) => n.state.semantics.role === "tab");

test("a group frame renders a tab row per tab and reports activation and close requests", () => {
  const tabs = signal<readonly DocumentTab[]>([
    { id: "a", title: "A" },
    { id: "b", title: "B" },
  ]);
  const active = signal<string | null>("a");
  const events: string[] = [];
  const frame = new DocumentGroupFrame("g1")
    .bindTabs(tabs)
    .bindActive(active)
    .onActivate((id) => events.push(`activate:${id}`))
    .onClose((id) => events.push(`close:${id}`));
  const renderer = new RecordingRenderer();
  frame.mount(renderer, "root");
  const rows = tabRows(frame);
  expect(rows.length).toBe(2);
  expect(rows[0]!.state.semantics.selected).toBe(true);
  renderer.emit(pointer(rows[1]!.id, "down", 100, 10, 1)); // middle-click closes
  expect(events).toEqual(["close:b"]);
});

test("a frame reports grip samples from a tab and none from its close button", () => {
  const tabs = signal<readonly DocumentTab[]>([{ id: "a", title: "A" }]);
  const grips: DocumentGroupGrip[] = [];
  const frame = new DocumentGroupFrame("g1")
    .bindTabs(tabs)
    .bindActive(signal("a"))
    .onGrip((sample) => grips.push(sample));
  const renderer = new RecordingRenderer();
  frame.mount(renderer, "root");
  const row = tabRows(frame)[0]!;
  renderer.emit(pointer(row.id, "down", 10, 10));
  renderer.emit(pointer(row.id, "move", 40, 12));
  renderer.emit(pointer(row.id, "up", 40, 12));
  expect(grips.map((g) => `${g.phase}:${g.tab}:${g.x}`)).toEqual([
    "down:a:10",
    "move:a:40",
    "up:a:40",
  ]);
  const close = findAll(row, (n) => n.state.semantics.label === "Close tab")[0]!;
  grips.length = 0;
  renderer.emit(pointer(close.id, "down", 70, 10));
  expect(grips).toEqual([]);
});

test("a frame measures its strip, pane and tabs", () => {
  const frame = new DocumentGroupFrame("g1")
    .bindTabs(signal<readonly DocumentTab[]>([{ id: "a", title: "A" }]))
    .bindActive(signal("a"));
  const renderer = new RecordingRenderer();
  frame.mount(renderer, "root");
  renderer.commandResults.push(rect(0, 0, 400, 24), rect(0, 24, 400, 276), rect(0, 0, 80, 24));
  expect(frame.stripRect()).toEqual({ left: 0, top: 0, width: 400, height: 24 });
  expect(frame.paneRect()).toEqual({ left: 0, top: 24, width: 400, height: 276 });
  expect(frame.tabRects()).toEqual([{ id: "a", rect: { left: 0, top: 0, width: 80, height: 24 } }]);
});

test("the trailing slot sits after the strip and can move to another frame", () => {
  const plus = new Box();
  const one = new DocumentGroupFrame("g1")
    .bindTabs(signal([]))
    .bindActive(signal(null))
    .trailing(plus);
  expect(one.contains(plus)).toBe(true);
  const two = new DocumentGroupFrame("g2").bindTabs(signal([])).bindActive(signal(null));
  one.trailing(null);
  two.trailing(plus);
  expect(one.contains(plus)).toBe(false);
  expect(two.contains(plus)).toBe(true);
});
