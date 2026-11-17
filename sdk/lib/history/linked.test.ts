import { required as requireFixture } from "../../std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { createLinkedSteps, lastStepId } from "./linked.ts";
import { createHistory } from "../history.ts";

/** A text with its own snapshot history, like a form's model. */
function doc(initial: string) {
  let text = initial;
  const history = createHistory<string>({
    snapshot: () => text,
    restore: (s) => {
      text = s;
    },
  });
  return {
    history,
    get: () => text,
    edit(next: string, label?: string) {
      history.record(label);
      text = next;
    },
  };
}

describe("linked steps", () => {
  test("undo in any member restores every member; redo re-applies them", () => {
    const linked = createLinkedSteps();
    const a = doc("a1");
    const b = doc("b1");
    let module = "m1";
    const value = { get: () => module, set: (t: string) => void (module = t) };
    a.edit("a2", "Rename x → y");
    b.edit("b2", "Rename x → y");
    module = "m2";
    linked.link("Rename x → y", [
      {
        history: a.history,
        stepId: requireFixture(
          lastStepId(a.history),
          "linked.test.ts:35: expected lastStepId(a.history)",
        ),
      },
      {
        history: b.history,
        stepId: requireFixture(
          lastStepId(b.history),
          "linked.test.ts:36: expected lastStepId(b.history)",
        ),
      },
      { value, before: "m1", after: "m2", label: "Module" },
    ]);
    const wa = linked.wrap(a.history);
    const wb = linked.wrap(b.history);
    expect(linked.wrap(a.history)).toBe(wa);

    wb.undo();
    expect([a.get(), b.get(), module]).toEqual(["a1", "b1", "m1"]);
    // One step: nothing is left to undo in either file.
    expect(a.history.canUndo()).toBe(false);
    wa.redo();
    expect([a.get(), b.get(), module]).toEqual(["a2", "b2", "m2"]);
    // The panel's jump crosses the linked step as one move.
    wa.jumpTo(0);
    expect([a.get(), b.get(), module]).toEqual(["a1", "b1", "m1"]);
    expect(linked.lastSkipped()).toEqual([]);
  });

  test("a later edit in the invoking file undoes first; a member edited since stays", () => {
    const told: string[] = [];
    const linked = createLinkedSteps({
      onSkipped: (skipped, label, undo) =>
        told.push(`${undo ? "undo" : "redo"} ${label}: ${skipped.join()}`),
    });
    const a = doc("a1");
    let module = "m1";
    const value = { get: () => module, set: (t: string) => void (module = t) };
    a.edit("a2", "Rename");
    module = "m2";
    linked.link("Rename", [
      {
        history: a.history,
        stepId: requireFixture(
          lastStepId(a.history),
          "linked.test.ts:67: expected lastStepId(a.history)",
        ),
      },
      { value, before: "m1", after: "m2", label: "Module" },
    ]);
    a.edit("a3", "Typing");
    const wa = linked.wrap(a.history);
    wa.undo();
    expect([a.get(), module]).toEqual(["a2", "m2"]);
    module = "m2 edited";
    wa.undo();
    expect(a.get()).toBe("a1");
    expect(module).toBe("m2 edited");
    expect(linked.lastSkipped()).toEqual(["Module"]);
    // The app is told, so it can say so (Wrench's notice).
    expect(told).toEqual(["undo Rename: Module"]);
  });

  test("a member undone behind the registry's back brings the others along", async () => {
    const linked = createLinkedSteps();
    const a = doc("a1");
    const b = doc("b1");
    a.edit("a2", "Rename");
    b.edit("b2", "Rename");
    linked.link("Rename", [
      {
        history: a.history,
        stepId: requireFixture(
          lastStepId(a.history),
          "linked.test.ts:90: expected lastStepId(a.history)",
        ),
      },
      {
        history: b.history,
        stepId: requireFixture(
          lastStepId(b.history),
          "linked.test.ts:91: expected lastStepId(b.history)",
        ),
      },
    ]);
    // A code editor's own ⌘Z: the raw history, not the wrapper.
    a.history.undo();
    expect(b.get()).toBe("b2");
    await Promise.resolve();
    expect([a.get(), b.get()]).toEqual(["a1", "b1"]);
    expect(linked.lastSkipped()).toEqual([]);
    b.history.redo();
    await Promise.resolve();
    expect([a.get(), b.get()]).toEqual(["a2", "b2"]);
  });

  test("a member whose step is gone (its editor closed) restores by value", () => {
    const linked = createLinkedSteps();
    const a = doc("a1");
    let text = "b2";
    // An editor that was closed: its history no longer holds the step.
    const closed = {
      ...doc("x").history,
      timeline: () => ({ steps: [], position: 0, enabled: true, reset: null, dropped: 0 }),
    };
    a.edit("a2", "Rename");
    linked.link("Rename", [
      {
        history: a.history,
        stepId: requireFixture(
          lastStepId(a.history),
          "linked.test.ts:115: expected lastStepId(a.history)",
        ),
      },
      {
        history: closed,
        stepId: 12345,
        fallback: {
          value: { get: () => text, set: (t) => void (text = t) },
          before: "b1",
          after: "b2",
          label: "B",
        },
      },
    ]);
    linked.wrap(a.history).undo();
    expect([a.get(), text]).toEqual(["a1", "b1"]);
    expect(linked.lastSkipped()).toEqual([]);
  });

  test("members move in order, both ways", () => {
    const linked = createLinkedSteps();
    const seen: string[] = [];
    const tracked = (name: string) => {
      const d = doc(`${name}1`);
      const h = d.history;
      return {
        d,
        history: {
          ...h,
          undo: () => (seen.push(`undo ${name}`), h.undo()),
          redo: () => (seen.push(`redo ${name}`), h.redo()),
        },
      };
    };
    const model = tracked("model");
    const code = tracked("code");
    model.d.edit("model2");
    code.d.edit("code2");
    linked.link("Rename", [
      {
        history: model.history,
        stepId: requireFixture(
          lastStepId(model.history),
          "linked.test.ts:152: expected lastStepId(model.history)",
        ),
        order: 1,
      },
      {
        history: code.history,
        stepId: requireFixture(
          lastStepId(code.history),
          "linked.test.ts:153: expected lastStepId(code.history)",
        ),
        order: 0,
      },
    ]);
    linked.wrap(model.history).undo();
    linked.wrap(model.history).redo();
    expect(seen).toEqual(["undo code", "undo model", "redo code", "redo model"]);
  });
});
