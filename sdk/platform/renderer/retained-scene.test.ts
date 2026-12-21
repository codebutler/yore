import { TestWidgetNode } from "../../gui/internal/test-widget-node.ts";
import { expect, test } from "bun:test";
import { RetainedScene } from "./retained-scene.ts";
import type { WidgetId } from "./types.ts";

test("scene applies real kernel batches and preserves identities during reorder", () => {
  const root = new TestWidgetNode("column");
  const a = new TestWidgetNode("text").content({ text: "A" });
  const b = new TestWidgetNode("text").content({ text: "B" });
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
  const root = new TestWidgetNode("column"),
    a = new TestWidgetNode("row"),
    b = new TestWidgetNode("row"),
    leaf = new TestWidgetNode("text");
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

test("subtree structure revisions ignore sibling edits and follow moved children", () => {
  const root = new TestWidgetNode("column");
  const left = new TestWidgetNode("row");
  const right = new TestWidgetNode("row");
  const leaf = new TestWidgetNode("text");
  left.append(leaf);
  root.append(left);
  root.append(right);
  const scene = new RetainedScene(root.snapshot());
  const beforeLeft = scene.structureRevisionFor(left.id);
  scene.apply([
    { type: "children", id: right.id, children: [new TestWidgetNode("text").snapshot()] },
  ]);
  expect(scene.structureRevisionFor(left.id)).toBe(beforeLeft);
  const beforeRight = scene.structureRevisionFor(right.id);
  scene.apply([{ type: "children", id: right.id, children: [leaf.snapshot()] }]);
  expect(scene.structureRevisionFor(left.id)).toBeGreaterThan(beforeLeft);
  expect(scene.structureRevisionFor(right.id)).toBeGreaterThan(beforeRight);
  scene.dispose();
});

test("detached nodes remain reusable but leave traversal until reattached", () => {
  const root = new TestWidgetNode("column"),
    leaf = new TestWidgetNode("text");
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
  expect(() => {
    scene.apply([]);
  }).toThrow("disposed");
});

test("invalid child graphs fail before modifying parentage", () => {
  const root = new TestWidgetNode("column"),
    leaf = new TestWidgetNode("text");
  root.append(leaf);
  const scene = new RetainedScene(root.snapshot());
  expect(() => {
    scene.apply([{ type: "children", id: root.id, children: [leaf.snapshot(), leaf.snapshot()] }]);
  }).toThrow("Duplicate");
  expect(() => {
    scene.apply([{ type: "children", id: leaf.id, children: [root.snapshot()] }]);
  }).toThrow("cyclic");
  expect(scene.get(root.id).children).toEqual([leaf.id]);
  scene.dispose();
});

test("the revision advances only when a patch changes the scene", () => {
  const root = new TestWidgetNode("column");
  const handle = new TestWidgetNode("row").paint({ opacity: 0, pointerEvents: "none" });
  const label = new TestWidgetNode("text").content({ text: "A" });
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
  const root = new TestWidgetNode("column"),
    a = new TestWidgetNode("row"),
    leaf = new TestWidgetNode("text").content({ text: "A" }),
    b = new TestWidgetNode("text").content({ text: "B" });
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

test("the change log names what each batch touched, and admits when it no longer reaches", () => {
  const root = new TestWidgetNode("column"),
    a = new TestWidgetNode("text").content({ text: "A" }),
    b = new TestWidgetNode("text").content({ text: "B" }),
    c = new TestWidgetNode("text").content({ text: "C" });
  root.append(a);
  root.append(b);
  const scene = new RetainedScene(root.snapshot());
  const compareIds = (a: WidgetId, b: WidgetId) =>
    String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
  const ids = (revision: number) => [...(scene.changesSince(revision) ?? [])].sort(compareIds);
  const sorted = (...list: WidgetId[]) => [...list].sort(compareIds);
  expect(ids(scene.revision)).toEqual([]);
  expect(scene.changesSince(scene.revision + 1)).toBeNull();
  // A state patch touches its node.
  let from = scene.revision;
  scene.apply([{ type: "content", id: a.id, changes: { text: "A2" } }]);
  expect(ids(from)).toEqual([a.id]);
  // Repeating current values changes nothing: no revision, no entry, and
  // the node keeps its state object.
  const state = scene.get(a.id).state;
  from = scene.revision;
  scene.apply([{ type: "content", id: a.id, changes: { text: "A2" } }]);
  expect(scene.revision).toBe(from);
  expect(scene.get(a.id).state).toBe(state);
  expect(ids(from)).toEqual([]);
  // A children patch touches the parent and what came or went, not what
  // only kept its place.
  from = scene.revision;
  scene.apply([{ type: "children", id: root.id, children: [b.snapshot(), c.snapshot()] }]);
  expect(ids(from)).toEqual(sorted(root.id, a.id, c.id));
  // Release and dispose touch the node and its old parent.
  from = scene.revision;
  scene.apply([{ type: "release", id: c.id, preserve: true }]);
  expect(ids(from)).toEqual(sorted(root.id, c.id));
  scene.apply([{ type: "children", id: root.id, children: [b.snapshot(), c.snapshot()] }]);
  from = scene.revision;
  scene.apply([{ type: "dispose", id: b.id }]);
  expect(ids(from)).toEqual(sorted(root.id, b.id));
  // Batches accumulate.
  expect(ids(from - 1)).toEqual(sorted(root.id, b.id, c.id));
  // Past the log's reach a reader is told to look at everything.
  const early = scene.revision;
  for (let i = 0; i < 300; i++)
    scene.apply([{ type: "content", id: c.id, changes: { text: `C${String(i)}` } }]);
  expect(scene.changesSince(early)).toBeNull();
  expect(ids(scene.revision - 1)).toEqual([c.id]);
  scene.dispose();
});

test("a subtree sent again as the object it was realized from is left alone", () => {
  const state = () => ({
    layout: {},
    paint: {},
    content: {},
    control: {},
    semantics: {},
    interactions: {},
  });
  const leaf = { id: 3 as WidgetId, kind: "box" as const, state: state(), children: [] };
  const kept = { id: 2 as WidgetId, kind: "box" as const, state: state(), children: [leaf] };
  const scene = new RetainedScene({
    id: 1 as WidgetId,
    kind: "box",
    state: state(),
    children: [kept],
  });
  expect(scene.holds(kept)).toBe(true);
  // A structurally equal copy is not the object.
  expect(scene.holds({ ...kept })).toBe(false);
  const leafState = scene.get(3 as WidgetId).state;
  const revision = scene.revision;
  const added = { id: 4 as WidgetId, kind: "box" as const, state: state(), children: [] };
  scene.apply([{ type: "children", id: 1 as WidgetId, children: [kept, added] }]);
  expect([...(scene.changesSince(revision) ?? [])].sort((a, b) => a - b)).toEqual([1, 4]);
  expect(scene.get(2 as WidgetId).parent).toBe(1);
  expect(scene.get(3 as WidgetId).state).toBe(leafState);
  expect(scene.holds(kept)).toBe(true);
  // A patch that reaches into the subtree: the object no longer describes it,
  // and sending it again puts its state back.
  scene.apply([{ type: "paint", id: 3 as WidgetId, changes: { opacity: 0.5 } }]);
  expect(scene.holds(kept)).toBe(false);
  expect(scene.holds(leaf)).toBe(false);
  scene.apply([{ type: "children", id: 1 as WidgetId, children: [kept, added] }]);
  expect(scene.get(3 as WidgetId).state.paint.opacity).toBeUndefined();
  expect(scene.holds(kept)).toBe(true);
});
