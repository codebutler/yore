import { describe, expect, test } from "bun:test";
import {
  initialCheckBehaviorState,
  transitionCheck,
  type CheckBehaviorContext,
  type CheckBehaviorState,
} from "./check-behavior.ts";

const context = (changes: Partial<CheckBehaviorContext> = {}): CheckBehaviorContext => ({
  kind: "checkbox",
  eligible: true,
  response: { type: "ignored" },
  shortcutConsumed: false,
  executor: "shared",
  currentChecked: false,
  authoredRevision: 1,
  ...changes,
});
const run = (
  state: CheckBehaviorState,
  input: Parameters<typeof transitionCheck>[1],
  changes: Partial<CheckBehaviorContext> = {},
) => transitionCheck(state, input, context(changes));
const key = (operation: number, phase: "down" | "up" = "down", repeat = false) =>
  ({ type: "key", operation, phase, key: " ", repeat, composing: false }) as const;

describe("shared check behavior", () => {
  test("pointer projects press and publishes once only on inside release", () => {
    let state = run(initialCheckBehaviorState(), {
      type: "pointer",
      operation: 1,
      phase: "down",
      inside: true,
    }).state;
    const up = run(state, { type: "pointer", operation: 1, phase: "up", inside: true });
    expect(up.effects.map((effect) => effect.type)).toEqual(["project-pressed", "publish-press"]);
    expect(
      run(up.state, { type: "pointer", operation: 1, phase: "up", inside: true }).effects,
    ).toEqual([]);
  });

  test("pointer outside, cancel, ineligibility, and stale operations cannot publish", () => {
    let state = run(initialCheckBehaviorState(), {
      type: "pointer",
      operation: 2,
      phase: "down",
      inside: true,
    }).state;
    expect(
      run(state, { type: "pointer", operation: 2, phase: "up", inside: false }).effects.map(
        (e) => e.type,
      ),
    ).toEqual(["project-pressed"]);
    state = run(initialCheckBehaviorState(), {
      type: "pointer",
      operation: 3,
      phase: "down",
      inside: true,
    }).state;
    expect(run(state, { type: "cancel", operation: 3 }).state.pointer).toBeNull();
    expect(
      run(
        initialCheckBehaviorState(),
        { type: "pointer", operation: 4, phase: "down", inside: true },
        { eligible: false },
      ).state.pointer,
    ).toBeNull();
  });

  test("Space down-repeat-up has one arm and one press; Enter never toggles", () => {
    let state = run(initialCheckBehaviorState(), key(5)).state;
    expect(run(state, key(5, "down", true)).state).toBe(state);
    const up = run(state, key(5, "up"));
    expect(up.effects.map((effect) => effect.type)).toEqual(["project-pressed", "publish-press"]);
    const enter = run(up.state, { ...key(6), key: "Enter" });
    expect(enter.effects).toEqual([]);
    expect(enter).toMatchObject({ handled: false, nativeDefault: "allow" });
    expect(
      run(up.state, { ...key(7), key: "Enter" }, { response: { type: "prevent-default" } }),
    ).toMatchObject({ nativeDefault: "suppress" });
  });

  test("consumed, composed, shortcut, and cancelled Space retire without press", () => {
    for (const changes of [
      { response: { type: "consume" } as const },
      { shortcutConsumed: true },
    ]) {
      const state = run(initialCheckBehaviorState(), key(7)).state;
      expect(
        run(state, key(7, "up"), changes).effects.every((e) => e.type !== "publish-press"),
      ).toBe(true);
    }
    const state = run(initialCheckBehaviorState(), key(8)).state;
    expect(run(state, { ...key(8, "up"), composing: true }).state.space).toBeNull();
  });

  test("press resolves to captured-default transaction while state is still pre-action", () => {
    const proposed = run(
      initialCheckBehaviorState(),
      { type: "programmatic", operation: 9 },
      { currentChecked: false, authoredRevision: 4 },
    );
    expect(proposed.effects[0]).toMatchObject({
      type: "publish-press",
      capturedDefaultChecked: false,
      authoredRevision: 4,
    });
    const resumed = run(
      proposed.state,
      { type: "press-resolved", operation: 9 },
      { currentChecked: false, authoredRevision: 4 },
    );
    expect(resumed.effects).toEqual([
      {
        type: "transact",
        operation: 9,
        proposal: "captured-default",
        capturedDefaultChecked: false,
        capturedAuthoredRevision: 4,
        notification: "change",
      },
    ]);
  });

  test("authored checkbox writes during press win and still notify once", () => {
    const proposed = run(
      initialCheckBehaviorState(),
      { type: "programmatic", operation: 10 },
      { authoredRevision: 4 },
    );
    expect(
      run(proposed.state, { type: "press-resolved", operation: 10 }, { authoredRevision: 5 })
        .effects,
    ).toEqual([
      {
        type: "transact",
        operation: 10,
        proposal: "authored-final",
        capturedDefaultChecked: false,
        capturedAuthoredRevision: 4,
        notification: "change",
      },
    ]);
    expect(
      run(
        proposed.state,
        { type: "press-resolved", operation: 10 },
        { authoredRevision: 4, response: { type: "prevent-default" } },
      ).effects,
    ).toEqual([]);
  });

  test("authored radio self setter notifies while peer setter and selected source do not", () => {
    const proposed = run(
      initialCheckBehaviorState(),
      { type: "programmatic", operation: 101 },
      { kind: "radio", currentChecked: false, authoredRevision: 4 },
    );
    expect(
      run(
        proposed.state,
        { type: "press-resolved", operation: 101 },
        {
          kind: "radio",
          currentChecked: true,
          authoredRevision: 5,
        },
      ).effects[0],
    ).toMatchObject({ proposal: "authored-final", notification: "change" });
    expect(
      run(
        proposed.state,
        { type: "press-resolved", operation: 101 },
        {
          kind: "radio",
          currentChecked: false,
          authoredRevision: 5,
        },
      ).effects,
    ).toEqual([]);
  });

  test("selected radio publishes press but requests no state/change transaction", () => {
    const proposed = run(
      initialCheckBehaviorState(),
      { type: "programmatic", operation: 11 },
      { kind: "radio", currentChecked: true },
    );
    expect(proposed.effects[0]?.type).toBe("publish-press");
    expect(
      run(
        proposed.state,
        { type: "press-resolved", operation: 11 },
        { kind: "radio", currentChecked: true },
      ).effects,
    ).toEqual([]);
  });

  test("checkbox change notification remains explicit even when native final equals captured", () => {
    let state = run(
      initialCheckBehaviorState(),
      { type: "native-pointer", operation: 12, phase: "down", pointerId: 7 },
      { executor: "native-peer" },
    ).state;
    state = run(
      state,
      {
        type: "native-provisional",
        operation: 12,
        cause: "pointer",
        observed: [{ id: 1, checked: false }],
      },
      { executor: "native-peer" },
    ).state;
    state = run(
      state,
      { type: "press-resolved", operation: 12 },
      { executor: "native-peer" },
    ).state;
    const settled = run(
      state,
      {
        type: "native-settlement",
        operation: 12,
        observed: [{ id: 1, checked: false }],
        notification: "change",
      },
      { executor: "native-peer" },
    );
    expect(settled.effects[0]).toMatchObject({
      type: "transact",
      proposal: "native-final",
      notification: "change",
    });
  });

  test("native none settlement reconciles without fabricating change", () => {
    let state = run(
      initialCheckBehaviorState(),
      { type: "native-pointer", operation: 13, phase: "down", pointerId: 8 },
      { executor: "native-peer", kind: "radio", currentChecked: true },
    ).state;
    state = run(
      state,
      { type: "native-provisional", operation: 13, cause: "pointer", observed: [] },
      { executor: "native-peer", kind: "radio", currentChecked: true },
    ).state;
    state = run(
      state,
      { type: "press-resolved", operation: 13 },
      { executor: "native-peer", kind: "radio", currentChecked: true },
    ).state;
    expect(
      run(
        state,
        {
          type: "native-settlement",
          operation: 13,
          observed: [{ id: 2, checked: true }],
          notification: "none",
        },
        { executor: "native-peer", kind: "radio" },
      ).effects[0],
    ).toMatchObject({ notification: "none" });
  });

  test("native programmatic channel is bounded and correlated", () => {
    const requested = run(
      initialCheckBehaviorState(),
      { type: "programmatic", operation: 14 },
      { executor: "native-peer" },
    );
    expect(requested.effects).toEqual([{ type: "request-native-activation", operation: 14 }]);
    expect(
      run(requested.state, { type: "programmatic", operation: 14 }, { executor: "native-peer" })
        .effects,
    ).toEqual([]);
    expect(
      run(
        requested.state,
        { type: "native-provisional", operation: 15, cause: "programmatic", observed: [] },
        { executor: "native-peer" },
      ).effects,
    ).toEqual([]);
  });

  test("native pointer provisional is correlated and duplicate phases publish once", () => {
    let state = run(
      initialCheckBehaviorState(),
      { type: "native-pointer", operation: 18, phase: "down", pointerId: 4 },
      { executor: "native-peer" },
    ).state;
    expect(
      run(
        state,
        { type: "native-provisional", operation: 19, cause: "pointer", observed: [] },
        {
          executor: "native-peer",
        },
      ).effects,
    ).toEqual([]);
    const provisional = run(
      state,
      { type: "native-provisional", operation: 18, cause: "pointer", observed: [] },
      { executor: "native-peer" },
    );
    expect(provisional.effects.map((effect) => effect.type)).toEqual(["publish-press"]);
    expect(
      run(
        provisional.state,
        { type: "native-provisional", operation: 18, cause: "pointer", observed: [] },
        { executor: "native-peer" },
      ).effects,
    ).toEqual([]);
    state = run(
      state,
      { type: "native-pointer", operation: 18, phase: "cancel", pointerId: 4 },
      { executor: "native-peer" },
    ).state;
    expect(
      run(
        state,
        { type: "native-provisional", operation: 18, cause: "pointer", observed: [] },
        {
          executor: "native-peer",
        },
      ).effects,
    ).toEqual([]);
  });

  test("a live older pointer completes after a newer programmatic operation", () => {
    let state = run(initialCheckBehaviorState(), {
      type: "pointer",
      operation: 20,
      phase: "down",
      inside: true,
    }).state;
    const newer = run(state, { type: "programmatic", operation: 21 });
    state = run(newer.state, { type: "press-resolved", operation: 21 }).state;
    expect(state.completed).toBe(21);
    expect(
      run(state, { type: "pointer", operation: 20, phase: "up", inside: true }).effects.map(
        (effect) => effect.type,
      ),
    ).toEqual(["project-pressed", "publish-press"]);
  });

  test("shared programmatic completion retires held Space but preserves held pointer", () => {
    let state = run(initialCheckBehaviorState(), key(201)).state;
    state = run(state, { type: "pointer", operation: 202, phase: "down", inside: true }).state;
    state = run(state, { type: "programmatic", operation: 203 }).state;
    const completed = run(state, { type: "press-resolved", operation: 203 });
    expect(completed.state).toMatchObject({ space: null, pointer: 202 });
    expect(completed.effects.map((effect) => effect.type)).toEqual(["project-pressed", "transact"]);
    expect(run(completed.state, key(201, "up")).effects).toEqual([]);
    expect(
      run(completed.state, {
        type: "pointer",
        operation: 202,
        phase: "up",
        inside: true,
      }).effects.map((effect) => effect.type),
    ).toEqual(["project-pressed", "publish-press"]);
  });

  test("native programmatic settlement retires held native Space", () => {
    let state = run(initialCheckBehaviorState(), key(204), { executor: "native-peer" }).state;
    state = run(state, { type: "programmatic", operation: 205 }, { executor: "native-peer" }).state;
    state = run(
      state,
      { type: "native-provisional", operation: 205, cause: "programmatic", observed: [] },
      { executor: "native-peer" },
    ).state;
    state = run(
      state,
      { type: "press-resolved", operation: 205 },
      { executor: "native-peer" },
    ).state;
    const settled = run(
      state,
      { type: "native-settlement", operation: 205, observed: [], notification: "change" },
      { executor: "native-peer" },
    );
    expect(settled.state).toMatchObject({ space: null, nativeKey: null });
    expect(run(settled.state, key(204, "up"), { executor: "native-peer" }).effects).toEqual([]);
  });

  test("completed programmatic and assistive operations cannot replay", () => {
    let state = run(initialCheckBehaviorState(), { type: "programmatic", operation: 22 }).state;
    state = run(state, { type: "press-resolved", operation: 22 }).state;
    expect(run(state, { type: "programmatic", operation: 22 }).effects).toEqual([]);

    state = run(
      state,
      { type: "native-provisional", operation: 23, cause: "assistive", observed: [] },
      { executor: "native-peer" },
    ).state;
    state = run(
      state,
      { type: "press-resolved", operation: 23 },
      { executor: "native-peer" },
    ).state;
    state = run(
      state,
      { type: "native-settlement", operation: 23, observed: [], notification: "none" },
      { executor: "native-peer" },
    ).state;
    expect(
      run(
        state,
        { type: "native-provisional", operation: 23, cause: "assistive", observed: [] },
        { executor: "native-peer" },
      ).effects,
    ).toEqual([]);
  });

  test("blocked Space repeat clears a shared pressed projection", () => {
    const armed = run(initialCheckBehaviorState(), key(24));
    const blocked = run(armed.state, key(24, "down", true), {
      response: { type: "consume" },
    });
    expect(blocked.state.space).toBeNull();
    expect(blocked.effects).toEqual([{ type: "project-pressed", pressed: false }]);
  });

  test("native accepted press keeps settlement across an authored write", () => {
    let state = run(
      initialCheckBehaviorState(),
      { type: "native-provisional", operation: 25, cause: "assistive", observed: [] },
      { executor: "native-peer", authoredRevision: 3 },
    ).state;
    state = run(
      state,
      { type: "press-resolved", operation: 25 },
      {
        executor: "native-peer",
        authoredRevision: 4,
        currentChecked: true,
      },
    ).state;
    expect(state.pendingSettlement?.operation).toBe(25);
    expect(
      run(
        state,
        {
          type: "native-settlement",
          operation: 25,
          observed: [{ id: 3, checked: true }],
          notification: "change",
        },
        { executor: "native-peer", authoredRevision: 4, currentChecked: true },
      ).effects[0],
    ).toMatchObject({ proposal: "native-final", notification: "change" });
  });

  test("cancelled native press waits for restoration settlement without reaccepting", () => {
    let state = run(
      initialCheckBehaviorState(),
      {
        type: "native-provisional",
        operation: 26,
        cause: "assistive",
        observed: [{ id: 4, checked: true }],
      },
      { executor: "native-peer" },
    ).state;
    const canceled = run(
      state,
      { type: "press-resolved", operation: 26 },
      {
        executor: "native-peer",
        response: { type: "prevent-default" },
      },
    );
    expect(canceled).toMatchObject({
      nativeDefault: "suppress",
      state: { pendingSettlement: { operation: 26, canceled: true } },
    });
    expect(
      run(
        canceled.state,
        { type: "native-provisional", operation: 26, cause: "assistive", observed: [] },
        { executor: "native-peer" },
      ),
    ).toMatchObject({ effects: [], nativeDefault: "suppress" });
    const settled = run(
      canceled.state,
      {
        type: "native-settlement",
        operation: 26,
        observed: [{ id: 4, checked: false }],
        notification: "change",
      },
      { executor: "native-peer", currentChecked: false },
    );
    expect(settled.effects).toEqual([
      {
        type: "transact",
        operation: 26,
        proposal: "authored-final",
        capturedDefaultChecked: false,
        capturedAuthoredRevision: 1,
        notification: "none",
      },
    ]);
    expect(settled.state.pendingSettlement).toBeNull();
  });

  test("native Space retains one correlation through repeat, up, and provisional click", () => {
    let state = run(initialCheckBehaviorState(), key(16), { executor: "native-peer" }).state;
    state = run(state, key(16, "down", true), { executor: "native-peer" }).state;
    state = run(state, key(16, "up"), { executor: "native-peer" }).state;
    expect(state).toMatchObject({ space: null, nativeKey: 16 });
    expect(
      run(
        state,
        {
          type: "native-provisional",
          operation: 17,
          cause: "keyboard",
          observed: [],
        },
        { executor: "native-peer" },
      ).effects,
    ).toEqual([]);
    expect(
      run(
        state,
        {
          type: "native-provisional",
          operation: 16,
          cause: "keyboard",
          observed: [],
        },
        { executor: "native-peer" },
      ).effects[0]?.type,
    ).toBe("publish-press");
  });

  test("executor identity is immutable at the route boundary", () => {
    expect(() =>
      run(
        initialCheckBehaviorState(),
        { type: "pointer", operation: 15, phase: "down", inside: true },
        { executor: "native-peer" },
      ),
    ).toThrow("shared executor");
    expect(() =>
      run(initialCheckBehaviorState(), {
        type: "native-provisional",
        operation: 15,
        cause: "assistive",
        observed: [],
      }),
    ).toThrow("native executor");
  });
});
