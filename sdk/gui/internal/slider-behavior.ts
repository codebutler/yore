import type { WidgetEventResponse } from "../../platform/renderer/types.ts";
import type {
  SliderControlEffect,
  SliderExecutor,
} from "../../platform/renderer/slider-control-contract.ts";

export interface SliderBehaviorState {
  readonly baseline: number;
  readonly dirty: boolean;
  /** Most recent operation that produced accepted user input. */
  readonly dirtyOperation: number | null;
  readonly completed: number;
  readonly pointer: {
    readonly operation: number;
    readonly pointerId: number;
    readonly executor: SliderExecutor;
    readonly capture: "none" | "pending" | "confirmed";
  } | null;
  readonly key: number | null;
  readonly assistive: number | null;
}

export interface SliderBehaviorContext {
  readonly eligible: boolean;
  readonly response: WidgetEventResponse;
  readonly shortcutConsumed: boolean;
  readonly authoredRevision: number;
}

export type SliderBehaviorInput =
  | { readonly type: "authored"; readonly value: number }
  | {
      readonly type: "pointer-start";
      readonly operation: number;
      readonly pointerId: number;
      readonly executor: SliderExecutor;
    }
  | { readonly type: "key-start"; readonly operation: number }
  | { readonly type: "assistive-start"; readonly operation: number }
  | {
      /** The caller has already normalized the candidate using the sole
       * current Slider numeric authority. */
      readonly type: "user-input";
      readonly operation: number;
      readonly value: number;
    }
  | {
      readonly type: "commit";
      readonly operation: number;
      readonly value: number;
      readonly notification: "change" | "none";
    }
  | {
      readonly type: "pointer-end";
      readonly operation: number;
      readonly value: number;
      readonly executor: SliderExecutor;
      readonly canceled: boolean;
    }
  | {
      readonly type: "capture-result";
      readonly operation: number;
      readonly pointerId: number;
      readonly result: "confirmed" | "refused" | "lost";
      readonly value: number;
    }
  | { readonly type: "cancel"; readonly operation: number; readonly value: number };

/** GUI-owned effects. They are executed by the mounted coordinator and are
 * never returned through the renderer-neutral SliderControlResult. */
export type SliderBehaviorEffect =
  | {
      readonly type: "project";
      readonly operation: number;
      readonly value: number;
      readonly expectedAuthoredRevision: number;
    }
  | {
      readonly type: "publish-input";
      readonly operation: number;
      readonly expectedAuthoredRevision: number;
    }
  | {
      readonly type: "publish-change";
      readonly operation: number;
      readonly expectedAuthoredRevision: number;
    }
  | { readonly type: "project-active"; readonly active: boolean };

export interface SliderBehaviorResult {
  readonly state: SliderBehaviorState;
  readonly effects: readonly SliderBehaviorEffect[];
  readonly controlEffects: readonly SliderControlEffect[];
  readonly handled: boolean;
  readonly nativeDefault: "allow" | "suppress";
}

export const initialSliderBehaviorState = (value: number): SliderBehaviorState => ({
  baseline: value,
  dirty: false,
  dirtyOperation: null,
  completed: -1,
  pointer: null,
  key: null,
  assistive: null,
});

const preventsDefault = (response: WidgetEventResponse): boolean =>
  response.type === "prevent-default" || response.type === "consume";

const result = (
  state: SliderBehaviorState,
  effects: readonly SliderBehaviorEffect[] = [],
  controlEffects: readonly SliderControlEffect[] = [],
  handled = false,
  nativeDefault: SliderBehaviorResult["nativeDefault"] = "allow",
): SliderBehaviorResult => ({ state, effects, controlEffects, handled, nativeDefault });

const live = (state: SliderBehaviorState, operation: number): boolean =>
  state.pointer?.operation === operation ||
  state.key === operation ||
  state.assistive === operation;

const retire = (state: SliderBehaviorState, operation: number): SliderBehaviorState => ({
  ...state,
  completed: Math.max(state.completed, operation),
  pointer: state.pointer?.operation === operation ? null : state.pointer,
  key: state.key === operation ? null : state.key,
  assistive: state.assistive === operation ? null : state.assistive,
});

const clean = (state: SliderBehaviorState, value: number): SliderBehaviorState => ({
  ...state,
  baseline: value,
  dirty: false,
  dirtyOperation: null,
});

/** Pure per-control Slider operation and commit policy. Numeric normalization,
 * route/lifetime validation, semantic writes, projection, and event dispatch
 * are owned by the mounted GUI coordinator. The coordinator must store the
 * returned state before executing any effect. */
export function transitionSlider(
  state: SliderBehaviorState,
  input: SliderBehaviorInput,
  context: SliderBehaviorContext,
): SliderBehaviorResult {
  if (input.type === "authored")
    return result(state.dirty ? state : { ...state, baseline: input.value });

  if ("operation" in input && input.operation <= state.completed && !live(state, input.operation))
    return result(state, [], [], true, "suppress");

  if (input.type === "pointer-start") {
    if (!context.eligible || preventsDefault(context.response))
      return result(retire(state, input.operation), [], [], false, "suppress");
    const pointer = {
      operation: input.operation,
      pointerId: input.pointerId,
      executor: input.executor,
      capture: input.executor === "shared" ? ("pending" as const) : ("none" as const),
    };
    return result(
      { ...state, pointer },
      [{ type: "project-active", active: true }],
      input.executor === "shared"
        ? [
            {
              type: "request-logical-capture",
              operation: input.operation,
              pointerId: input.pointerId,
            },
          ]
        : [],
      true,
      input.executor === "shared" ? "suppress" : "allow",
    );
  }

  if (input.type === "key-start") {
    if (!context.eligible || context.shortcutConsumed || preventsDefault(context.response))
      return result(retire(state, input.operation), [], [], false, "suppress");
    return result({ ...state, key: input.operation }, [], [], true, "allow");
  }

  if (input.type === "assistive-start")
    return context.eligible
      ? result({ ...state, assistive: input.operation }, [], [], true)
      : result(retire(state, input.operation), [], [], false, "suppress");

  if (input.type === "user-input") {
    if (!live(state, input.operation) || !context.eligible)
      return result(retire(state, input.operation), [], [], false, "suppress");
    if (
      state.pointer?.operation === input.operation &&
      state.pointer.executor === "shared" &&
      state.pointer.capture !== "confirmed"
    )
      return result(state, [], [], false, "suppress");
    // Dirty is committed before publish-input can call application code.
    const next = { ...state, dirty: true, dirtyOperation: input.operation };
    return result(
      next,
      [
        {
          type: "project",
          operation: input.operation,
          value: input.value,
          expectedAuthoredRevision: context.authoredRevision,
        },
        {
          type: "publish-input",
          operation: input.operation,
          expectedAuthoredRevision: context.authoredRevision,
        },
      ],
      [],
      true,
      "allow",
    );
  }

  if (input.type === "commit") {
    if (!live(state, input.operation)) return result(state, [], [], false, "suppress");
    if (input.notification === "none" && state.dirtyOperation !== input.operation)
      return result(retire(state, input.operation), [], [], true, "allow");
    // The ledger is clean before publish-change can start a new operation.
    const next = retire(clean(state, input.value), input.operation);
    const effects: SliderBehaviorEffect[] = [
      {
        type: "project",
        operation: input.operation,
        value: input.value,
        expectedAuthoredRevision: context.authoredRevision,
      },
    ];
    if (input.notification === "change")
      effects.push({
        type: "publish-change",
        operation: input.operation,
        expectedAuthoredRevision: context.authoredRevision,
      });
    return result(next, effects, [], true, "allow");
  }

  if (input.type === "capture-result") {
    const pointer = state.pointer;
    if (
      !pointer ||
      pointer.operation !== input.operation ||
      pointer.pointerId !== input.pointerId ||
      pointer.executor !== "shared"
    )
      return result(state, [], [], false, "suppress");
    if (input.result === "confirmed")
      return result({ ...state, pointer: { ...pointer, capture: "confirmed" } }, [], [], true);
    const next = retire(
      state.dirtyOperation === input.operation ? clean(state, input.value) : state,
      input.operation,
    );
    return result(
      next,
      [{ type: "project-active", active: false }],
      pointer.capture === "confirmed"
        ? [
            {
              type: "release-logical-capture",
              operation: input.operation,
              pointerId: input.pointerId,
            },
          ]
        : [],
      true,
      "suppress",
    );
  }

  if (input.type === "pointer-end") {
    const pointer = state.pointer;
    if (!pointer || pointer.operation !== input.operation || pointer.executor !== input.executor)
      return result(state, [], [], false, "suppress");
    if (input.executor === "native-peer" && !input.canceled)
      return result(state, [{ type: "project-active", active: false }], [], true, "allow");
    const ownsDirtyLedger = state.dirtyOperation === input.operation;
    let next = retire(ownsDirtyLedger ? clean(state, input.value) : state, input.operation);
    const effects: SliderBehaviorEffect[] = [{ type: "project-active", active: false }];
    if (!input.canceled && ownsDirtyLedger && input.value !== state.baseline)
      effects.push({
        type: "publish-change",
        operation: input.operation,
        expectedAuthoredRevision: context.authoredRevision,
      });
    const controlEffects: SliderControlEffect[] =
      pointer.capture === "confirmed"
        ? [
            {
              type: "release-logical-capture",
              operation: input.operation,
              pointerId: pointer.pointerId,
            },
          ]
        : [];
    return result(next, effects, controlEffects, true, "suppress");
  }

  const pointer = state.pointer?.operation === input.operation ? state.pointer : null;
  const next = retire(
    state.dirtyOperation === input.operation ? clean(state, input.value) : state,
    input.operation,
  );
  return result(
    next,
    pointer ? [{ type: "project-active", active: false }] : [],
    pointer?.capture === "confirmed"
      ? [
          {
            type: "release-logical-capture",
            operation: input.operation,
            pointerId: pointer.pointerId,
          },
        ]
      : [],
    true,
    "suppress",
  );
}
