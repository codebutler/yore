import { describe, expect, test } from "bun:test";
import {
  initialSliderBehaviorState,
  transitionSlider,
  type SliderBehaviorContext,
  type SliderBehaviorState,
} from "./slider-behavior.ts";

const context = (changes: Partial<SliderBehaviorContext> = {}): SliderBehaviorContext => ({
  eligible: true,
  response: { type: "ignored" },
  shortcutConsumed: false,
  authoredRevision: 0,
  ...changes,
});

const pointer = (
  state: SliderBehaviorState,
  operation = 1,
  executor: "shared" | "native-peer" = "shared",
) =>
  transitionSlider(state, { type: "pointer-start", operation, pointerId: 7, executor }, context())
    .state;

const confirmCapture = (state: SliderBehaviorState, operation = 1) =>
  transitionSlider(
    state,
    {
      type: "capture-result",
      operation,
      pointerId: 7,
      result: "confirmed",
      value: state.baseline,
    },
    context(),
  ).state;

describe("Slider commit ledger", () => {
  test("authored writes rebase only before the first user input", () => {
    let state = confirmCapture(pointer(initialSliderBehaviorState(50)));
    state = transitionSlider(state, { type: "authored", value: 75 }, context()).state;
    expect(state).toMatchObject({ baseline: 75, dirty: false });

    const input = transitionSlider(
      state,
      { type: "user-input", operation: 1, value: 50 },
      context({ authoredRevision: 1 }),
    );
    expect(input.state).toMatchObject({ baseline: 75, dirty: true });
    expect(input.effects.map((effect) => effect.type)).toEqual(["project", "publish-input"]);

    state = transitionSlider(input.state, { type: "authored", value: 60 }, context()).state;
    expect(state).toMatchObject({ baseline: 75, dirty: true });
    const end = transitionSlider(
      state,
      { type: "pointer-end", operation: 1, value: 60, executor: "shared", canceled: false },
      context({ authoredRevision: 2 }),
    );
    expect(end.state).toMatchObject({ baseline: 60, dirty: false, pointer: null });
    expect(end.effects.map((effect) => effect.type)).toContain("publish-change");
  });

  test("round trip to the commit baseline publishes no change", () => {
    let state = confirmCapture(pointer(initialSliderBehaviorState(50)));
    state = transitionSlider(
      state,
      { type: "user-input", operation: 1, value: 81 },
      context(),
    ).state;
    state = transitionSlider(
      state,
      { type: "user-input", operation: 1, value: 50 },
      context(),
    ).state;
    const end = transitionSlider(
      state,
      { type: "pointer-end", operation: 1, value: 50, executor: "shared", canceled: false },
      context(),
    );
    expect(end.effects.map((effect) => effect.type)).toEqual(["project-active"]);
    expect(end.state).toMatchObject({ baseline: 50, dirty: false });
  });

  test("a key change resets the ledger shared with a held pointer", () => {
    let state = pointer(initialSliderBehaviorState(50), 1, "native-peer");
    state = transitionSlider(state, { type: "key-start", operation: 2 }, context()).state;
    state = transitionSlider(
      state,
      { type: "user-input", operation: 2, value: 51 },
      context(),
    ).state;
    const changed = transitionSlider(
      state,
      { type: "commit", operation: 2, value: 51, notification: "change" },
      context(),
    );
    expect(changed.state).toMatchObject({ baseline: 51, dirty: false, key: null });
    expect(changed.state.pointer?.operation).toBe(1);
    expect(changed.effects.at(-1)?.type).toBe("publish-change");

    const up = transitionSlider(
      changed.state,
      { type: "pointer-end", operation: 1, value: 51, executor: "native-peer", canceled: false },
      context(),
    );
    expect(up.effects.map((effect) => effect.type)).not.toContain("publish-change");
  });

  test("cancel retains accepted value, rebases silently, and releases logical capture", () => {
    let state = pointer(initialSliderBehaviorState(50));
    state = transitionSlider(
      state,
      { type: "capture-result", operation: 1, pointerId: 7, result: "confirmed", value: 50 },
      context(),
    ).state;
    state = transitionSlider(
      state,
      { type: "user-input", operation: 1, value: 82 },
      context(),
    ).state;
    const canceled = transitionSlider(
      state,
      { type: "pointer-end", operation: 1, value: 82, executor: "shared", canceled: true },
      context(),
    );
    expect(canceled.state).toMatchObject({ baseline: 82, dirty: false, pointer: null });
    expect(canceled.effects.map((effect) => effect.type)).toEqual(["project-active"]);
    expect(canceled.controlEffects).toEqual([
      { type: "release-logical-capture", operation: 1, pointerId: 7 },
    ]);
  });
});

describe("Slider bounded operation policy", () => {
  test("native peers do not request logical capture and stale replay is suppressed", () => {
    const started = transitionSlider(
      initialSliderBehaviorState(50),
      { type: "pointer-start", operation: 4, pointerId: 9, executor: "native-peer" },
      context(),
    );
    expect(started.controlEffects).toEqual([]);
    expect(started.nativeDefault).toBe("allow");
    const canceled = transitionSlider(
      started.state,
      { type: "cancel", operation: 4, value: 50 },
      context(),
    );
    const replay = transitionSlider(
      canceled.state,
      { type: "assistive-start", operation: 4 },
      context(),
    );
    expect(replay.state.assistive).toBeNull();
    expect(replay.nativeDefault).toBe("suppress");
  });

  test("state is dirty before input publication and clean before change publication", () => {
    let state = transitionSlider(
      initialSliderBehaviorState(10),
      { type: "key-start", operation: 1 },
      context(),
    ).state;
    const input = transitionSlider(
      state,
      { type: "user-input", operation: 1, value: 11 },
      context(),
    );
    expect(input.state.dirty).toBeTrue();
    expect(input.effects.at(-1)?.type).toBe("publish-input");
    const change = transitionSlider(
      input.state,
      { type: "commit", operation: 1, value: 11, notification: "change" },
      context(),
    );
    expect(change.state).toMatchObject({ baseline: 11, dirty: false });
    expect(change.effects.at(-1)?.type).toBe("publish-change");
  });

  test("unknown cancellation cannot clear a live pointer commit", () => {
    let state = confirmCapture(pointer(initialSliderBehaviorState(50)));
    state = transitionSlider(
      state,
      { type: "user-input", operation: 1, value: 100 },
      context(),
    ).state;
    const unknown = transitionSlider(
      state,
      { type: "cancel", operation: 2, value: 100 },
      context(),
    );
    expect(unknown.state).toMatchObject({ baseline: 50, dirty: true, dirtyOperation: 1 });
    expect(unknown.state.pointer?.operation).toBe(1);
  });

  test("a no-op key completion during a dirty drag preserves the pointer commit", () => {
    let state = confirmCapture(pointer(initialSliderBehaviorState(50)));
    state = transitionSlider(
      state,
      { type: "user-input", operation: 1, value: 100 },
      context(),
    ).state;
    state = transitionSlider(state, { type: "key-start", operation: 2 }, context()).state;
    const noKeyChange = transitionSlider(
      state,
      { type: "commit", operation: 2, value: 100, notification: "none" },
      context(),
    );
    expect(noKeyChange.state).toMatchObject({ baseline: 50, dirty: true, dirtyOperation: 1 });
    expect(noKeyChange.state.key).toBeNull();

    const pointerUp = transitionSlider(
      noKeyChange.state,
      { type: "pointer-end", operation: 1, value: 100, executor: "shared", canceled: false },
      context(),
    );
    expect(pointerUp.effects.map((effect) => effect.type)).toContain("publish-change");
    expect(pointerUp.state).toMatchObject({ baseline: 100, dirty: false });
  });

  test("pointer termination cannot commit input owned by an overlapping key", () => {
    let state = confirmCapture(pointer(initialSliderBehaviorState(50)));
    state = transitionSlider(state, { type: "key-start", operation: 2 }, context()).state;
    state = transitionSlider(
      state,
      { type: "user-input", operation: 2, value: 51 },
      context(),
    ).state;
    const pointerUp = transitionSlider(
      state,
      { type: "pointer-end", operation: 1, value: 51, executor: "shared", canceled: false },
      context(),
    );
    expect(pointerUp.state).toMatchObject({ baseline: 50, dirty: true, dirtyOperation: 2 });
    expect(pointerUp.effects.map((effect) => effect.type)).not.toContain("publish-change");
    const keyChange = transitionSlider(
      pointerUp.state,
      { type: "commit", operation: 2, value: 51, notification: "change" },
      context(),
    );
    expect(keyChange.effects.map((effect) => effect.type)).toContain("publish-change");
    expect(keyChange.state).toMatchObject({ baseline: 51, dirty: false });
  });

  test("an actual native change is adopted once without a preceding input observation", () => {
    let state = transitionSlider(
      initialSliderBehaviorState(50),
      { type: "assistive-start", operation: 1 },
      context(),
    ).state;
    const changed = transitionSlider(
      state,
      { type: "commit", operation: 1, value: 75, notification: "change" },
      context(),
    );
    expect(changed.state).toMatchObject({ baseline: 75, dirty: false, assistive: null });
    expect(changed.effects.map((effect) => effect.type)).toEqual(["project", "publish-change"]);
    let followup = transitionSlider(
      changed.state,
      { type: "key-start", operation: 2 },
      context(),
    ).state;
    followup = transitionSlider(
      followup,
      { type: "user-input", operation: 2, value: 50 },
      context(),
    ).state;
    const followupChange = transitionSlider(
      followup,
      { type: "commit", operation: 2, value: 50, notification: "change" },
      context(),
    );
    expect(followupChange.effects.map((effect) => effect.type)).toContain("publish-change");
    const replay = transitionSlider(
      changed.state,
      { type: "commit", operation: 1, value: 75, notification: "change" },
      context(),
    );
    expect(replay.effects).toEqual([]);
  });

  test("shared pointer input waits for confirmed logical capture", () => {
    const pending = pointer(initialSliderBehaviorState(50));
    const input = transitionSlider(
      pending,
      { type: "user-input", operation: 1, value: 75 },
      context(),
    );
    expect(input.state).toEqual(pending);
    expect(input.handled).toBeFalse();
    expect(input.effects).toEqual([]);
  });
});
