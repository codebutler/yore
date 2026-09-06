// @ts-nocheck
import { test, expect } from "bun:test";
import { createHistory, historyKeydown } from "./undo-history.ts";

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
