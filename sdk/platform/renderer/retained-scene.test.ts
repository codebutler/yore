import { expect, test } from "bun:test";
import { WidgetNode } from "../../gui/widget-kernel.ts";
import { RetainedScene } from "./retained-scene.ts";

test("scene applies real kernel batches and preserves identities during reorder", () => {
  const root = new WidgetNode("column");
  const a = new WidgetNode("label").content({ text: "A" });
  const b = new WidgetNode("label").content({ text: "B" });
  root.append(a);
  root.append(b);
  const scene = new RetainedScene(root.snapshot());
  const original = scene.get(a.id);
  scene.apply([
    { type: "children", id: root.id, children: [b.snapshot(), a.snapshot()] },
    { type: "content", id: a.id, changes: { text: "updated" } },
  ]);
  expect(scene.get(root.id).children).toEqual([b.id, a.id]);
  expect(scene.get(a.id)).toBe(original);
  expect(scene.get(a.id).state.content.text).toBe("updated");
  expect(a.state.content.text).toBe("A");
  const visited: string[] = [];
  scene.walk((node) => visited.push(String(node.id)));
  expect(visited).toEqual([root.id, b.id, a.id].map(String));
  scene.dispose();
});

test("moving between parents survives disposal of the old owner", () => {
  const root = new WidgetNode("column"),
    a = new WidgetNode("row"),
    b = new WidgetNode("row"),
    leaf = new WidgetNode("label");
  a.append(leaf);
  root.append(a);
  root.append(b);
  const scene = new RetainedScene(root.snapshot());
  const original = scene.get(leaf.id);
  scene.apply([
    { type: "children", id: b.id, children: [leaf.snapshot()] },
    { type: "children", id: a.id, children: [] },
    { type: "dispose", id: a.id },
  ]);
  expect(scene.get(leaf.id)).toBe(original);
  expect(scene.get(leaf.id).parent).toBe(b.id);
  expect(scene.get(root.id).children).toEqual([b.id]);
  scene.dispose();
});

test("detached nodes remain reusable but leave traversal until reattached", () => {
  const root = new WidgetNode("column"),
    leaf = new WidgetNode("label");
  root.append(leaf);
  const scene = new RetainedScene(root.snapshot());
  const original = scene.get(leaf.id);
  scene.apply([{ type: "release", id: leaf.id, preserve: true }]);
  expect(scene.get(root.id).children).toEqual([]);
  expect(scene.has(leaf.id)).toBe(true);
  scene.apply([{ type: "children", id: root.id, children: [leaf.snapshot()] }]);
  expect(scene.get(leaf.id)).toBe(original);
  scene.apply([
    { type: "dispose", id: leaf.id },
    { type: "dispose", id: root.id },
  ]);
  expect(scene.size).toBe(0);
  scene.dispose();
  scene.dispose();
  expect(() => scene.apply([])).toThrow("disposed");
});

test("invalid child graphs fail before modifying parentage", () => {
  const root = new WidgetNode("column"),
    leaf = new WidgetNode("label");
  root.append(leaf);
  const scene = new RetainedScene(root.snapshot());
  expect(() =>
    scene.apply([{ type: "children", id: root.id, children: [leaf.snapshot(), leaf.snapshot()] }]),
  ).toThrow("Duplicate");
  expect(() =>
    scene.apply([{ type: "children", id: leaf.id, children: [root.snapshot()] }]),
  ).toThrow("cyclic");
  expect(scene.get(root.id).children).toEqual([leaf.id]);
  scene.dispose();
});

test("the revision advances only when a patch changes the scene", () => {
  const root = new WidgetNode("column");
  const handle = new WidgetNode("row").paint({ opacity: 0, pointerEvents: "none" });
  const label = new WidgetNode("label").content({ text: "A" });
  root.append(handle);
  root.append(label);
  const scene = new RetainedScene(root.snapshot());
  const revision = scene.revision;
  // A widget re-sending its current paint on every pointer move (the
  // artboard's resize handles) must not invalidate cached layout.
  scene.apply([{ type: "paint", id: handle.id, changes: { opacity: 0, pointerEvents: "none" } }]);
  scene.apply([{ type: "content", id: label.id, changes: { text: "A" } }]);
  expect(scene.revision).toBe(revision);
  scene.apply([{ type: "paint", id: handle.id, changes: { opacity: 1 } }]);
  expect(scene.revision).toBe(revision + 1);
  scene.apply([{ type: "content", id: label.id, changes: { text: "B" } }]);
  expect(scene.revision).toBe(revision + 2);
  scene.apply([{ type: "paint", id: handle.id, changes: { opacity: undefined } }]);
  expect(scene.revision).toBe(revision + 3);
  scene.dispose();
});

test("a re-sent unchanged child keeps its state and children objects; a changed one does not", () => {
  const root = new WidgetNode("column"),
    a = new WidgetNode("row"),
    leaf = new WidgetNode("label").content({ text: "A" }),
    b = new WidgetNode("label").content({ text: "B" });
  a.append(leaf);
  root.append(a);
  root.append(b);
  const scene = new RetainedScene(root.snapshot());
  const aState = scene.get(a.id).state,
    aChildren = scene.get(a.id).children,
    leafState = scene.get(leaf.id).state,
    bState = scene.get(b.id).state;
  // A children patch re-sends every child it keeps: a layout remembers
  // styles by state identity, so an unchanged child must keep its objects.
  const sentB = b.snapshot();
  const changedB = {
    ...sentB,
    state: { ...sentB.state, content: { ...sentB.state.content, text: "B2" } },
  };
  scene.apply([{ type: "children", id: root.id, children: [changedB, a.snapshot()] }]);
  expect(scene.get(root.id).children).toEqual([b.id, a.id]);
  expect(scene.get(a.id).state).toBe(aState);
  expect(scene.get(a.id).children).toBe(aChildren);
  expect(scene.get(leaf.id).state).toBe(leafState);
  expect(scene.get(b.id).state).not.toBe(bState);
  expect(scene.get(b.id).state.content.text).toBe("B2");
  // An undefined content value is as absent as a missing one.
  const sentA = a.snapshot();
  scene.apply([
    {
      type: "children",
      id: root.id,
      children: [
        b.snapshot(),
        {
          ...sentA,
          state: { ...sentA.state, content: { ...sentA.state.content, icon: undefined } },
        },
      ],
    },
  ]);
  expect(scene.get(a.id).state).toBe(aState);
  scene.dispose();
});
