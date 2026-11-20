import { expect, test } from "bun:test";
import { RecordingRenderer, type StatePatch, type WidgetNode } from "../widget-kernel.ts";
import { TestWidgetNode } from "./test-widget-node.ts";

type Accepts<P> = [P] extends [StatePatch] ? true : false;
const valid: [
  Accepts<{ type: "layout"; changes: { hidden: true } }>,
  Accepts<{ type: "paint"; changes: { opacity: number } }>,
  Accepts<{ type: "content"; changes: { text: string } }>,
  Accepts<{ type: "control"; changes: { checked: true } }>,
  Accepts<{ type: "semantics"; changes: { selected: true } }>,
  Accepts<{ type: "interactions"; changes: { focus: true } }>,
] = [true, true, true, true, true, true];
const invalid: [
  Accepts<{ type: "layout"; changes: { checked: true } }>,
  Accepts<{ type: "paint"; changes: { text: string } }>,
  Accepts<{ type: "layout" | "control"; changes: { checked: true } }>,
  Accepts<{ type: "layout" | "paint"; changes: { hidden: true } | { opacity: number } }>,
] = [false, false, false, false];

test("the state-patch type accepts exactly correlated state arms", () => {
  expect(valid).toEqual([true, true, true, true, true, true]);
  expect(invalid).toEqual([false, false, false, false]);
});

test("all six setters retain their area, changes, id and renderer patch key order", () => {
  const node = new TestWidgetNode("box"),
    renderer = new RecordingRenderer();
  const mounted = node.mount(renderer, "state-patches");
  try {
    node.layout({ hidden: true });
    node.paint({ opacity: 0.4 });
    node.content({ text: "content" });
    node.control({ value: "control" });
    node.semantics({ selected: true });
    node.interactions({ focus: true });
    mounted.flush();
    const patches = renderer.batches.flat();
    expect(patches).toEqual([
      { type: "layout", id: node.id, changes: { hidden: true } },
      { type: "paint", id: node.id, changes: { opacity: 0.4 } },
      { type: "content", id: node.id, changes: { text: "content" } },
      { type: "control", id: node.id, changes: { value: "control" } },
      { type: "semantics", id: node.id, changes: { selected: true } },
      { type: "interactions", id: node.id, changes: { focus: true } },
    ]);
    for (const patch of patches) expect(Object.keys(patch)).toEqual(["type", "id", "changes"]);
  } finally {
    mounted.dispose();
  }
});

test("generation disposal restores six areas and removes added properties", () => {
  const node = new TestWidgetNode("box")
    .layout({ width: { unit: "px", value: 10 } })
    .content({ text: "base" })
    .control({ value: "base" });
  const renderer = new RecordingRenderer(),
    mounted = node.mount(renderer, "restore-state");
  try {
    const baseline = node.snapshot(),
      end = node.beginContentGeneration();
    node.layout({ width: { unit: "px", value: 20 }, hidden: true });
    node.paint({ opacity: 0.4 });
    node.content({ text: "temporary" });
    node.control({ value: "temporary" });
    node.semantics({ selected: true });
    node.interactions({ focus: true });
    end();
    mounted.flush();
    expect(node.snapshot()).toEqual(baseline);
    expect("hidden" in node.state.layout).toBe(false);
    expect("opacity" in node.state.paint).toBe(false);
    expect("selected" in node.state.semantics).toBe(false);
    expect("focus" in node.state.interactions).toBe(false);
  } finally {
    mounted.dispose();
  }
});

class RestoreObserver extends TestWidgetNode {
  restoring = false;
  override descendantChanged(
    node: WidgetNode,
    area: "layout" | "paint" | "content" | "children",
  ): void {
    super.descendantChanged(node, area);
    if (this.restoring && node === this && area === "layout") {
      this.restoring = false;
      this.paint({ opacity: 0.9 });
    }
  }
}
test("restoration diffs each area after earlier area callbacks finish", () => {
  const node = new RestoreObserver("box")
    .layout({ width: { unit: "px", value: 10 } })
    .paint({ opacity: 0.2 });
  const renderer = new RecordingRenderer(),
    mounted = node.mount(renderer, "sequential-restore");
  try {
    const end = node.beginContentGeneration();
    node.layout({ width: { unit: "px", value: 20 } });
    node.restoring = true;
    end();
    expect(node.state.layout.width).toEqual({ unit: "px", value: 10 });
    expect(node.state.paint.opacity).toBe(0.2);
  } finally {
    mounted.dispose();
  }
});

test("specialized controls consume authoritative semantics and queue only ordinary fields", () => {
  const slider = new TestWidgetNode("slider").control({ value: "2", min: 0, max: 10, step: 1 });
  const check = new TestWidgetNode("checkbox").control({ checked: false });
  const root = new TestWidgetNode("box").append(slider).append(check),
    renderer = new RecordingRenderer();
  const mounted = root.mount(renderer, "controlled-state");
  try {
    mounted.flush();
    renderer.batches.length = 0;
    const originalNow = slider.state.semantics.valueNow;
    slider.semantics({ valueNow: 99, valueMin: 99, valueMax: 99, label: "slider" });
    check.semantics({ checked: true, label: "check" });
    mounted.flush();
    expect(slider.state.control.value).toBe("2");
    expect(slider.state.semantics.valueNow).toBe(originalNow);
    expect(check.state.control.checked).toBe(false);
    expect(check.state.semantics.checked).toBe(false);
    const patches = renderer.batches.flat().filter((patch) => patch.type === "semantics");
    expect(patches.map((patch) => patch.changes)).toEqual([
      { label: "slider" },
      { label: "check" },
    ]);
  } finally {
    mounted.dispose();
  }
});
