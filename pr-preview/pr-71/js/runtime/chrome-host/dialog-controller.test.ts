import { test, expect } from "bun:test";
import { createDialogSession, type DialogSurface } from "./dialog-controller.ts";

// A stub surface recording the teardown calls (in order) — proves the controller
// policy (settle-once, teardown order, key decision, sheet registry) with ZERO DOM.
function makeStub() {
  const order: string[] = [];
  const surface: DialogSurface = {
    offKeys: () => order.push("offKeys"),
    detachSheet: () => order.push("detachSheet"),
    closeWindow: () => order.push("closeWindow"),
    disposeMount: () => order.push("disposeMount"),
    removeHost: () => order.push("removeHost"),
  };
  return { surface, order };
}

test("settle resolves once + tears down in order; a second settle is a no-op", () => {
  const s = makeStub();
  const resolved: unknown[] = [];
  const session = createDialogSession(s.surface, { cancelValue: "cancel", acceptValue: "ok", parentKey: null, resolve: (v) => resolved.push(v) });
  session.settle("ok");
  expect(resolved).toEqual(["ok"]);
  expect(s.order).toEqual(["offKeys", "detachSheet", "closeWindow", "disposeMount", "removeHost"]);
  session.settle("again"); // settled guard
  expect(resolved).toEqual(["ok"]);
  expect(s.order.length).toBe(5); // no second teardown
});

test("onKey: Escape resolves cancelValue, Enter resolves acceptValue", () => {
  const esc = makeStub();
  let escVal: unknown;
  createDialogSession(esc.surface, { cancelValue: "C", acceptValue: "A", parentKey: null, resolve: (v) => { escVal = v; } }).onKey("Escape");
  expect(escVal).toBe("C");

  const ent = makeStub();
  let entVal: unknown;
  createDialogSession(ent.surface, { cancelValue: "C", acceptValue: "A", parentKey: null, resolve: (v) => { entVal = v; } }).onKey("Enter");
  expect(entVal).toBe("A");
});

test("one sheet per parent: opening a second dialog on the same parent cancels the prior", () => {
  const first = makeStub();
  let firstVal: unknown;
  createDialogSession(first.surface, { cancelValue: "cancel1", acceptValue: "ok1", parentKey: "win:7", resolve: (v) => { firstVal = v; } });
  expect(firstVal).toBeUndefined(); // still open

  // Second dialog on the SAME parent → the first is settled with its cancelValue.
  const second = makeStub();
  createDialogSession(second.surface, { cancelValue: "cancel2", acceptValue: "ok2", parentKey: "win:7", resolve: () => {} });
  expect(firstVal).toBe("cancel1");
  expect(first.order).toEqual(["offKeys", "detachSheet", "closeWindow", "disposeMount", "removeHost"]);

  // A different parent does NOT cancel an unrelated sheet.
  const other = makeStub();
  let otherVal: unknown;
  createDialogSession(other.surface, { cancelValue: "x", acceptValue: "y", parentKey: "win:9", resolve: (v) => { otherVal = v; } });
  expect(otherVal).toBeUndefined();
});
