import { describe, expect, test } from "bun:test";
import { listOp, listStateOf } from "./list-ops.ts";

describe("listOp (M1.10)", () => {
  const state = { items: ["apple", "pear"], selectedIndex: 1, sorted: true };
  const plain = { items: ["a", "c"], selectedIndex: 1, sorted: false };
  test("count, get, all, indexOf; a bad index or item is refused", () => {
    expect(listOp("L", state, "items.count", []).result).toBe(2);
    expect(listOp("L", state, "items.get", [0]).result).toBe("apple");
    expect(listOp("L", state, "items.all", []).result).toEqual(["apple", "pear"]);
    expect(listOp("L", state, "items.indexOf", ["pear"]).result).toBe(1);
    expect(listOp("L", state, "items.indexOf", ["fig"]).result).toBe(-1);
    expect(() => listOp("L", state, "items.get", [5])).toThrow(
      "L.items[]: 5 is not an index of the list (0 to 1).",
    );
    expect(() => listOp("L", state, "items.get", [0.5])).toThrow("not an index");
    expect(() => listOp("L", state, "items.add", ["a\nb"])).toThrow("an item is one line");
    expect(() => listOp("L", state, "items.add", [3])).toThrow("an item is text");
    expect(() => listOp("L", state, "nope", [])).toThrow("L has no nope.");
  });
  test("a sorted list keeps its order and the selection stays on its item", () => {
    const added = listOp("L", state, "items.add", ["banana"]).state;
    expect(added.items).toEqual(["apple", "banana", "pear"]);
    expect(added.selectedIndex).toBe(2);
    const removed = listOp("L", state, "items.removeAt", [0]);
    expect(removed.result).toBe("apple");
    expect(removed.state).toEqual({ items: ["pear"], selectedIndex: 0, sorted: true });
    expect(listOp("L", state, "items.removeAt", [1]).state.selectedIndex).toBeNull();
  });
  test("insert, set, replace, clear in an unsorted list", () => {
    const inserted = listOp("L", plain, "items.insert", [1, "b"]).state;
    expect(inserted.items).toEqual(["a", "b", "c"]);
    // The selection follows its item down.
    expect(inserted.selectedIndex).toBe(2);
    expect(listOp("L", plain, "items.insert", [2, "d"]).state.items).toEqual(["a", "c", "d"]);
    expect(() => listOp("L", plain, "items.insert", [3, "x"])).toThrow("(0 to 2)");
    expect(listOp("L", plain, "items.set", [0, "z"]).state.items).toEqual(["z", "c"]);
    const replaced = listOp("L", plain, "items.replace", [["x", "y", "z"]]).state;
    expect(replaced).toEqual({ items: ["x", "y", "z"], selectedIndex: null, sorted: false });
    expect(listOp("L", plain, "items.clear", []).state).toEqual({
      items: [],
      selectedIndex: null,
      sorted: false,
    });
  });
  test("selectedIndex and selected are null for none", () => {
    expect(listOp("L", plain, "selected", []).result).toBe("c");
    const none = listOp("L", plain, "selectedIndex=", [null]).state;
    expect([none.selectedIndex, listOp("L", none, "selected", []).result]).toEqual([null, null]);
    expect(listOp("L", plain, "selected=", ["a"]).state.selectedIndex).toBe(0);
    expect(() => listOp("L", plain, "selected=", ["q"])).toThrow('"q" is not in the list');
    expect(() => listOp("L", plain, "selectedIndex=", [2])).toThrow("not an index");
  });
  test("a control's live values read as a list state", () => {
    const values: Record<string, unknown> = { items: "b\na", sorted: true, selectedIndex: 7 };
    expect(listStateOf({ get: (key) => values[key] ?? null })).toEqual({
      items: ["a", "b"],
      selectedIndex: null,
      sorted: true,
    });
  });
});
