// @ts-nocheck
import { test, expect } from "bun:test";
import { createHistory, editorHistory, historyKeydown } from "./history.ts";

// A trivial string-valued model so the tests exercise the manager, not a
// particular document shape.
function model(initial = "") {
  const box = { v: initial };
  const h = createHistory({
    snapshot: () => box.v,
    restore: (s) => {
      box.v = s;
    },
  });
  return { box, h };
}

test("record() before a mutation, then undo/redo round-trips", () => {
  const { box, h } = model("a");
  h.record();
  box.v = "ab";
  h.record();
  box.v = "abc";

  expect(h.canUndo()).toBe(true);
  expect(h.canRedo()).toBe(false);

  expect(h.undo()).toBe(true);
  expect(box.v).toBe("ab");
  expect(h.undo()).toBe(true);
  expect(box.v).toBe("a");
  expect(h.undo()).toBe(false); // empty
  expect(box.v).toBe("a");

  expect(h.redo()).toBe(true);
  expect(box.v).toBe("ab");
  expect(h.redo()).toBe(true);
  expect(box.v).toBe("abc");
  expect(h.canRedo()).toBe(false);
});

test("a new record() clears the redo stack", () => {
  const { box, h } = model("a");
  h.record();
  box.v = "ab";
  h.undo();
  expect(box.v).toBe("a");
  expect(h.canRedo()).toBe(true);

  h.record();
  box.v = "aX"; // diverge
  expect(h.canRedo()).toBe(false);
  expect(h.undo()).toBe(true);
  expect(box.v).toBe("a");
});

test("depth is capped at max (oldest dropped)", () => {
  const box = { v: 0 };
  const h = createHistory({
    snapshot: () => box.v,
    restore: (s) => {
      box.v = s;
    },
    max: 3,
  });
  for (let i = 1; i <= 5; i++) {
    h.record();
    box.v = i;
  } // record 0,1,2,3,4
  // Only the last 3 pre-states (2,3,4) survive.
  expect(h.undo()).toBe(true);
  expect(box.v).toBe(4);
  expect(h.undo()).toBe(true);
  expect(box.v).toBe(3);
  expect(h.undo()).toBe(true);
  expect(box.v).toBe(2);
  expect(h.undo()).toBe(false); // 0 and 1 were dropped
  expect(box.v).toBe(2);
});

test("commit() records the prior state from the save funnel", () => {
  const { box, h } = model("");
  h.sync(); // baseline = ''
  box.v = "hello";
  h.commit();
  box.v = "hello world";
  h.commit();

  expect(h.undo()).toBe(true);
  expect(box.v).toBe("hello");
  expect(h.undo()).toBe(true);
  expect(box.v).toBe("");
  expect(h.undo()).toBe(false);
});

test("commit() is a no-op when nothing changed", () => {
  const { box, h } = model("x");
  h.sync();
  h.commit(); // no change
  box.v = "x";
  h.commit(); // same value
  expect(h.canUndo()).toBe(false);
});

test("commit() coalesces rapid edits within coalesceMs into one step", () => {
  const box = { v: "a" };
  const h = createHistory({
    snapshot: () => box.v,
    restore: (s) => {
      box.v = s;
    },
    coalesceMs: 10_000, // effectively "all back-to-back edits are one burst"
  });
  h.sync();
  box.v = "ab";
  h.commit();
  box.v = "abc";
  h.commit();
  box.v = "abcd";
  h.commit();
  // Only the first commit of the burst recorded a step (prior = 'a').
  expect(h.undo()).toBe(true);
  expect(box.v).toBe("a");
  expect(h.undo()).toBe(false);
});

test("commit() with equals ignores changes the app considers non-undoable", () => {
  // Model carries a "content" and a "cursor"; only content is undoable.
  const box = { content: "a", cursor: 0 };
  const h = createHistory({
    snapshot: () => ({ ...box }),
    restore: (s) => {
      box.content = s.content;
      box.cursor = s.cursor;
    },
    equals: (x, y) => x.content === y.content,
  });
  h.sync();

  box.cursor = 5;
  h.commit(); // navigation only → not recorded
  expect(h.canUndo()).toBe(false);

  box.content = "ab";
  h.commit(); // real edit → recorded
  expect(h.canUndo()).toBe(true);
  expect(h.undo()).toBe(true);
  expect(box.content).toBe("a");
});

test("enabled() gate disables recording and undo/redo", () => {
  let on = true;
  const box = { v: "a" };
  const h = createHistory({
    snapshot: () => box.v,
    restore: (s) => {
      box.v = s;
    },
    enabled: () => on,
  });
  on = false;
  h.record();
  box.v = "ab"; // ignored while disabled
  expect(h.canUndo()).toBe(false);
  expect(h.undo()).toBe(false);

  on = true;
  h.record();
  box.v = "abc";
  expect(h.canUndo()).toBe(true);
  expect(h.undo()).toBe(true);
  expect(box.v).toBe("ab");
});

test("restore() running through the save funnel does not re-enter", () => {
  // Simulate an app whose restore() calls commit() (via scheduleSave).
  const box = { v: "" };
  /** @type {ReturnType<typeof createHistory>} */ let h: ReturnType<typeof createHistory>;
  h = createHistory({
    snapshot: () => box.v,
    restore: (s) => {
      box.v = s;
      h.commit(); /* re-entrant, must be a no-op */
    },
  });
  h.sync();
  box.v = "a";
  h.commit();
  box.v = "b";
  h.commit();
  expect(h.undo()).toBe(true);
  expect(box.v).toBe("a");
  // redo stack must survive the re-entrant commit inside restore()
  expect(h.canRedo()).toBe(true);
  expect(h.redo()).toBe(true);
  expect(box.v).toBe("b");
});

test("the restore guard stays up across an ASYNC restore tail", async () => {
  // Mirrors Slide: restore() applies the model synchronously, then on a
  // LATER microtask loops back into the history (Slide re-renders via a
  // dynamic import, then re-saves → commit()). The old boolean guard was
  // cleared synchronously in a finally, so this deferred re-entry ran
  // UNGUARDED. We probe it with record() (which, unlike commit(), has no
  // equality check) so the guard's effect is directly observable: an
  // unguarded record() would push a bogus step and nuke the redo stack.
  const box = { v: "" };
  /** @type {ReturnType<typeof createHistory>} */ let h: ReturnType<typeof createHistory>;
  let tail;
  h = createHistory({
    snapshot: () => box.v,
    restore: (s) => {
      box.v = s; // authoritative state: sync
      tail = Promise.resolve().then(() => h.record()); // deferred re-entry → must be a no-op
      return tail;
    },
  });
  h.sync();
  box.v = "a";
  h.commit();
  box.v = "b";
  h.commit();

  expect(h.undo()).toBe(true);
  expect(box.v).toBe("a");
  await tail; // let the deferred record() run

  // The deferred record() must have been suppressed: no bogus step, redo intact.
  expect(h.canRedo()).toBe(true);
  expect(h.redo()).toBe(true);
  expect(box.v).toBe("b");
});

test("the restore guard releases once an async restore settles", async () => {
  // The flip side of the above: the guard must not get stuck "on" — genuine
  // edits after the async restore finishes must record again.
  const box = { v: "" };
  /** @type {ReturnType<typeof createHistory>} */ let h: ReturnType<typeof createHistory>;
  let tail;
  h = createHistory({
    snapshot: () => box.v,
    restore: (s) => {
      box.v = s;
      tail = Promise.resolve();
      return tail;
    },
  });
  h.sync();
  box.v = "a";
  h.commit(); // undoStack: ['']
  expect(h.undo()).toBe(true); // box.v -> '', async restore pending
  await tail;
  await Promise.resolve(); // settle + run the guard release

  box.v = "z";
  h.commit(); // a real edit lands after the guard releases
  expect(h.canUndo()).toBe(true);
  expect(h.undo()).toBe(true);
  expect(box.v).toBe("");
});

test("historyKeydown routes the standard shortcuts", () => {
  const { box, h } = model("a");
  h.record();
  box.v = "ab";

  const ev = (init) => ({
    ...init,
    preventDefault() {
      this.defaulted = true;
    },
  });

  const z = ev({ ctrl: true, meta: false, shift: false, key: "z" });
  expect(historyKeydown(h, z)).toBe(true);
  expect(z.defaulted).toBe(true);
  expect(box.v).toBe("a");

  const shiftZ = ev({ ctrl: true, meta: false, shift: true, key: "Z" });
  expect(historyKeydown(h, shiftZ)).toBe(true);
  expect(box.v).toBe("ab");

  h.undo(); // back to 'a'
  const y = ev({ ctrl: false, meta: true, shift: false, key: "y" });
  expect(historyKeydown(h, y)).toBe(true);
  expect(box.v).toBe("ab");

  // Non-undo combos and bare keys are ignored.
  expect(historyKeydown(h, ev({ ctrl: false, meta: false, shift: false, key: "z" }))).toBe(false);
  expect(historyKeydown(h, ev({ ctrl: true, meta: false, shift: false, key: "s" }))).toBe(false);
});

test("historyKeydown defers to native undo when disabled", () => {
  let on = true;
  const box = { v: "a" };
  const h = createHistory({
    snapshot: () => box.v,
    restore: (s) => {
      box.v = s;
    },
    enabled: () => on,
  });
  h.record();
  box.v = "ab";
  on = false;
  const z = {
    ctrl: true,
    meta: false,
    shift: false,
    key: "z",
    preventDefault() {
      this.defaulted = true;
    },
  };
  expect(historyKeydown(h, z)).toBe(false);
  expect(z.defaulted).toBeUndefined(); // did not swallow the event
});

// ── Named steps + the History panel's timeline ──────────────────────────

const labels = (h) => h.timeline().steps.map((s) => s.label);

test("record(label) names the step; unlabeled steps read as Edit", () => {
  const { box, h } = model("a");
  h.record("Fill");
  box.v = "b";
  h.record();
  box.v = "c";
  h.record({ label: "Move Rectangle", icon: "move" });
  box.v = "d";
  const t = h.timeline();
  expect(t.steps.map((s) => s.label)).toEqual(["Fill", "Edit", "Move Rectangle"]);
  expect(t.steps[2].icon).toBe("move");
  expect(t.steps[0].icon).toBeUndefined();
  expect(t.position).toBe(3);
  expect(t.enabled).toBe(true);
  expect(t.reset).toBeNull();
});

test("a label travels with its step across undo and redo", () => {
  const { box, h } = model("a");
  h.record("One");
  box.v = "b";
  h.record("Two");
  box.v = "c";
  const ids = h.timeline().steps.map((s) => s.id);
  h.undo();
  let t = h.timeline();
  expect(t.position).toBe(1);
  expect(t.steps.map((s) => s.label)).toEqual(["One", "Two"]);
  expect(t.steps.map((s) => s.id)).toEqual(ids);
  h.undo();
  h.redo();
  t = h.timeline();
  expect(t.position).toBe(1);
  expect(labels(h)).toEqual(["One", "Two"]);
  expect(box.v).toBe("b");
});

test("jumpTo applies exactly n steps with ONE restore", () => {
  const box = { v: "0" };
  let restores = 0;
  const h = createHistory({
    snapshot: () => box.v,
    restore: (s) => {
      restores++;
      box.v = s;
    },
  });
  for (const next of ["1", "2", "3", "4"]) {
    h.record(`to ${next}`);
    box.v = next;
  }
  expect(h.jumpTo(1)).toBe(true);
  expect(box.v).toBe("1");
  expect(restores).toBe(1);
  expect(h.timeline().position).toBe(1);
  expect(h.jumpTo(3)).toBe(true);
  expect(box.v).toBe("3");
  expect(restores).toBe(2);
  // Same stacks a run of undo()/redo() would leave.
  expect(h.undo()).toBe(true);
  expect(box.v).toBe("2");
  expect(h.redo() && h.redo()).toBe(true);
  expect(box.v).toBe("4");
  expect(h.jumpTo(0)).toBe(true);
  expect(box.v).toBe("0");
  expect(h.jumpTo(0)).toBe(false); // already there
  expect(h.jumpTo(99)).toBe(true); // clamped to the end
  expect(box.v).toBe("4");
});

test("a new edit from the past truncates the undone steps", () => {
  const { box, h } = model("a");
  h.record("One");
  box.v = "b";
  h.record("Two");
  box.v = "c";
  h.record("Three");
  box.v = "d";
  h.jumpTo(1);
  expect(labels(h)).toEqual(["One", "Two", "Three"]);
  h.record("Branch");
  box.v = "x";
  expect(labels(h)).toEqual(["One", "Branch"]);
  expect(h.timeline().position).toBe(2);
  expect(h.canRedo()).toBe(false);
});

test("commit(label) names its step; a label change ends the burst", () => {
  const box = { v: "" };
  const h = createHistory({
    snapshot: () => box.v,
    restore: (s) => {
      box.v = s;
    },
    coalesceMs: 60_000,
  });
  h.sync();
  box.v = "a";
  h.commit("Typing");
  box.v = "ab";
  h.commit("Typing");
  box.v = "ab!";
  h.commit(); // unlabeled joins the burst
  box.v = "AB!";
  h.commit("Bold");
  expect(labels(h)).toEqual(["Typing", "Bold"]);
  h.undo();
  expect(box.v).toBe("ab!");
  h.undo();
  expect(box.v).toBe("");
});

test("labelNext names the next recorded commit only", () => {
  const { box, h } = model("a");
  h.sync();
  h.labelNext("New Card");
  h.commit(); // nothing changed yet — the label waits
  box.v = "b";
  h.commit();
  box.v = "c";
  h.commit();
  expect(labels(h)).toEqual(["New Card", "Edit"]);
});

test("record() before a commit()-funnel mutation records one step", () => {
  const { box, h } = model("a");
  h.sync();
  h.record("Restore version");
  box.v = "restored";
  h.commit(); // the app's save funnel runs for the same mutation
  expect(labels(h)).toEqual(["Restore version"]);
  box.v = "later";
  h.commit("Typing");
  expect(labels(h)).toEqual(["Restore version", "Typing"]);
  h.undo();
  h.undo();
  expect(box.v).toBe("a");
});

test("clear(reason) reports why the history starts over", () => {
  const { box, h } = model("a");
  h.record("Pencil stroke");
  box.v = "b";
  h.clear({ label: "Resize canvas", icon: "resize" });
  const t = h.timeline();
  expect(t.steps).toEqual([]);
  expect(t.position).toBe(0);
  expect(t.reset?.label).toBe("Resize canvas");
  expect(t.reset?.icon).toBe("resize");
});

test("the length limit reports how many steps it dropped", () => {
  const { box, h } = model("0");
  const small = createHistory({
    snapshot: () => box.v,
    restore: (s) => {
      box.v = s;
    },
    max: 2,
  });
  for (const v of ["1", "2", "3"]) {
    small.record(`to ${v}`);
    box.v = v;
  }
  expect(labels(small)).toEqual(["to 2", "to 3"]);
  expect(small.timeline().dropped).toBe(1);
  expect(h.timeline().dropped).toBe(0);
});

test("subscribe() hears steps, moves, clears and enabled flips", () => {
  const box = { v: "a" };
  let on = true;
  const h = createHistory({
    snapshot: () => box.v,
    restore: (s) => {
      box.v = s;
    },
    enabled: () => on,
  });
  let heard = 0;
  const stop = h.subscribe(() => heard++);
  h.record("One");
  box.v = "b";
  expect(heard).toBe(1);
  h.undo();
  expect(heard).toBe(2);
  h.redo();
  expect(heard).toBe(3);
  on = false;
  h.commit(); // an edit during a share session notices the flip
  expect(heard).toBe(4);
  expect(h.timeline().enabled).toBe(false);
  expect(h.jumpTo(0)).toBe(false);
  on = true;
  h.clear();
  expect(heard).toBe(5);
  stop();
  h.record();
  expect(heard).toBe(5);
});

test("refresh() tells subscribers about an enabled flip, once", () => {
  let on = true;
  const h = createHistory({ snapshot: () => "a", restore: () => {}, enabled: () => on });
  let heard = 0;
  h.subscribe(() => heard++);
  h.refresh(); // nothing flipped yet
  on = false;
  h.refresh();
  expect(heard).toBe(1);
  h.refresh();
  expect(heard).toBe(1);
  on = true;
  h.refresh();
  expect(heard).toBe(2);
});

test("editorHistory adapts an editor's own named stack", () => {
  // A fake editor: two applied events, one undone.
  let undoSide = [
    { id: 1, label: "Typing" },
    { id: 2, label: "Paste" },
  ];
  let redoSide = [{ id: 3, label: "Delete" }];
  const calls = [];
  const editor = {
    history: () => ({ undo: undoSide, redo: redoSide }),
    canUndo: () => undoSide.length > 0,
    canRedo: () => redoSide.length > 0,
    undo() {
      calls.push("undo");
      redoSide = [undoSide.at(-1), ...redoSide];
      undoSide = undoSide.slice(0, -1);
    },
    redo() {
      calls.push("redo");
      undoSide = [...undoSide, redoSide[0]];
      redoSide = redoSide.slice(1);
    },
    labelNextEdit: (label) => calls.push(`label:${label}`),
  };
  let sharing = false;
  const h = editorHistory(editor, () => !sharing);
  let heard = 0;
  h.subscribe(() => heard++);
  const t = h.timeline();
  expect(t.steps.map((s) => s.label)).toEqual(["Typing", "Paste", "Delete"]);
  expect(t.position).toBe(2);
  h.jumpTo(0);
  expect(calls).toEqual(["undo", "undo"]);
  expect(h.timeline().position).toBe(0);
  h.jumpTo(3);
  expect(h.timeline().position).toBe(3);
  expect(heard).toBe(2);
  h.record({ label: "Restore version" });
  expect(calls.at(-1)).toBe("label:Restore version");
  sharing = true;
  expect(h.timeline().enabled).toBe(false);
  expect(h.canUndo()).toBe(false);
  h.jumpTo(0);
  expect(h.timeline().position).toBe(3);
});

test("a no-op commit between record() and the mutation keeps the pending step", () => {
  const { box, h } = model("a");
  h.sync();
  h.record("Restore");
  h.commit(); // e.g. an editor flush that changed nothing
  box.v = "restored";
  h.commit(); // the real mutation's save funnel
  expect(labels(h)).toEqual(["Restore"]);
});

test("a bare clear() of real steps still reports a reset; a reason replaces it", () => {
  const { box, h } = model("a");
  h.clear(); // nothing to clear — no reset
  expect(h.timeline().reset).toBeNull();
  h.record("One");
  box.v = "b";
  h.clear("Resize canvas");
  expect(h.timeline().reset?.label).toBe("Resize canvas");
  h.record("Two");
  box.v = "c";
  h.clear();
  expect(h.timeline().reset?.label).toBe("Open");
});
