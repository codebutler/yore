import { describe, expect, test } from "bun:test";
import { Y } from "../../../../vendor/yjs/yjs.mjs";
import { createYHistory } from "./y-history.ts";

const LOCAL = "local";

function setup() {
  const doc = new Y.Doc();
  const map = doc.getMap<number>("m");
  const um = new Y.UndoManager(map, { trackedOrigins: new Set([LOCAL]), captureTimeout: 0 });
  const history = createYHistory(um);
  const edit = (key: string, value: number, label?: string) => {
    history.record(label);
    doc.transact(() => map.set(key, value), LOCAL);
  };
  return { doc, map, um, history, edit };
}

describe("createYHistory", () => {
  test("names steps and keeps the name and id across undo and redo", () => {
    const { history, edit, map } = setup();
    edit("x", 1, "Move");
    edit("y", 2, "Caption");
    const before = history.timeline();
    expect(before.steps.map((s) => s.label)).toEqual(["Move", "Caption"]);
    expect(before.position).toBe(2);
    expect(history.undo()).toBe(true);
    expect(map.get("y")).toBeUndefined();
    const after = history.timeline();
    expect(after.steps.map((s) => [s.id, s.label])).toEqual(
      before.steps.map((s) => [s.id, s.label]),
    );
    expect(after.position).toBe(1);
    expect(history.redo()).toBe(true);
    expect(history.timeline().steps.map((s) => s.label)).toEqual(["Move", "Caption"]);
    expect(map.get("y")).toBe(2);
  });

  test("an unnamed step shows as Edit", () => {
    const { history, edit } = setup();
    edit("x", 1);
    expect(history.timeline().steps[0]!.label).toBe("Edit");
  });

  test("jumpTo applies exactly that many steps", () => {
    const { history, edit, map } = setup();
    edit("a", 1, "A");
    edit("b", 2, "B");
    edit("c", 3, "C");
    history.jumpTo(1);
    expect([map.get("a"), map.get("b"), map.get("c")]).toEqual([1, undefined, undefined]);
    history.jumpTo(3);
    expect(map.get("c")).toBe(3);
  });

  test("another peer's transaction is not a step and survives this peer's undo", () => {
    const { doc, map, history, edit } = setup();
    edit("x", 1, "Mine");
    doc.transact(() => map.set("y", 9), "someone-else");
    expect(history.timeline().steps.length).toBe(1);
    history.undo();
    expect(map.get("x")).toBeUndefined();
    expect(map.get("y")).toBe(9);
  });

  test("clear records why the steps start over and notifies", () => {
    const { history, edit } = setup();
    let calls = 0;
    history.subscribe(() => calls++);
    edit("x", 1, "A");
    history.clear("Sharing started");
    const t = history.timeline();
    expect(t.steps).toEqual([]);
    expect(t.reset?.label).toBe("Sharing started");
    expect(calls).toBeGreaterThan(1);
  });
});
