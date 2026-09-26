import type { ButtonControlInput, WidgetEventResponse } from "../../platform/renderer/types.ts";

export interface ButtonBehaviorState {
  readonly pointerArm: { readonly operation: number; readonly pointerId: number } | null;
  readonly keyArm: { readonly operation: number } | null;
  readonly pendingNativeKeyOperation: number | null;
  readonly pendingNativeProgrammaticOperation: number | null;
  readonly pendingNativePointerOperation: number | null;
  readonly completedOperation: number;
}

export interface ButtonBehaviorContext {
  readonly eligible: boolean;
  readonly response: WidgetEventResponse;
  readonly shortcutConsumed: boolean;
  /** Selected by the control contract for this operation, not by adapter identity. */
  readonly executor: "shared" | "native-peer";
}

export interface ButtonBehaviorCancellation {
  readonly type: "button-cancel";
  readonly reason: "focus-loss" | "capture-loss" | "disabled" | "hidden" | "detached" | "disposed";
}

export type ButtonBehaviorEffect =
  | { readonly type: "none" }
  | { readonly type: "request-native-activation"; readonly operation: number }
  | {
      readonly type: "activate";
      readonly operation: number;
      readonly cause: "pointer" | "keyboard" | "programmatic" | "assistive";
    };

export interface ButtonBehaviorResult {
  readonly state: ButtonBehaviorState;
  readonly effect: ButtonBehaviorEffect;
  readonly handled: boolean;
  readonly nativeDefault: "allow" | "suppress";
  /** Whether the shared coordinator may request its normal pointer-down focus.
   * This is a disposition, not a host focus effect or target selection. */
  readonly focusDefault: "allow" | "suppress";
}

export const initialButtonBehaviorState = (): ButtonBehaviorState => ({
  pointerArm: null,
  keyArm: null,
  pendingNativeKeyOperation: null,
  pendingNativeProgrammaticOperation: null,
  pendingNativePointerOperation: null,
  completedOperation: -1,
});

const preventsDefault = (response: WidgetEventResponse): boolean =>
  response.type === "prevent-default" || response.type === "consume";

/** Native propagation remains represented by WidgetEventResponse itself. This
 * helper answers only whether the platform default may continue. */
export const buttonNativeDefault = (
  response: WidgetEventResponse,
): ButtonBehaviorResult["nativeDefault"] => (preventsDefault(response) ? "suppress" : "allow");

const result = (
  state: ButtonBehaviorState,
  effect: ButtonBehaviorEffect = { type: "none" },
  handled = false,
  nativeDefault: ButtonBehaviorResult["nativeDefault"] = "allow",
  focusDefault: ButtonBehaviorResult["focusDefault"] = "suppress",
): ButtonBehaviorResult => ({ state, effect, handled, nativeDefault, focusDefault });

const complete = (
  state: ButtonBehaviorState,
  operation: number,
  cause: Extract<ButtonBehaviorEffect, { type: "activate" }>["cause"],
  nativeDefault: ButtonBehaviorResult["nativeDefault"] = "suppress",
): ButtonBehaviorResult => {
  const isLive =
    state.pointerArm?.operation === operation ||
    state.keyArm?.operation === operation ||
    state.pendingNativeKeyOperation === operation ||
    state.pendingNativeProgrammaticOperation === operation;
  const live = isLive || state.pendingNativePointerOperation === operation;
  if (operation <= state.completedOperation && !live)
    return result(state, { type: "none" }, true, "suppress");
  return result(
    {
      ...state,
      pointerArm: state.pointerArm?.operation === operation ? null : state.pointerArm,
      keyArm:
        state.keyArm?.operation === operation || cause === "programmatic" ? null : state.keyArm,
      pendingNativeKeyOperation:
        state.pendingNativeKeyOperation === operation || cause === "programmatic"
          ? null
          : state.pendingNativeKeyOperation,
      pendingNativeProgrammaticOperation:
        state.pendingNativeProgrammaticOperation === operation
          ? null
          : state.pendingNativeProgrammaticOperation,
      pendingNativePointerOperation:
        state.pendingNativePointerOperation === operation
          ? null
          : state.pendingNativePointerOperation,
      completedOperation: Math.max(state.completedOperation, operation),
    },
    { type: "activate", operation, cause },
    true,
    nativeDefault,
  );
};

const retireOperation = (state: ButtonBehaviorState, operation: number): ButtonBehaviorState => ({
  ...state,
  pointerArm: state.pointerArm?.operation === operation ? null : state.pointerArm,
  keyArm: state.keyArm?.operation === operation ? null : state.keyArm,
  pendingNativeKeyOperation:
    state.pendingNativeKeyOperation === operation ? null : state.pendingNativeKeyOperation,
  pendingNativeProgrammaticOperation:
    state.pendingNativeProgrammaticOperation === operation
      ? null
      : state.pendingNativeProgrammaticOperation,
  pendingNativePointerOperation:
    state.pendingNativePointerOperation === operation ? null : state.pendingNativePointerOperation,
  completedOperation: Math.max(state.completedOperation, operation),
});

const cancelArms = (state: ButtonBehaviorState): ButtonBehaviorState => ({
  ...state,
  pointerArm: null,
  keyArm: null,
  pendingNativeKeyOperation: null,
  pendingNativeProgrammaticOperation: null,
  pendingNativePointerOperation: null,
  completedOperation: Math.max(
    state.completedOperation,
    state.pointerArm?.operation ?? -1,
    state.keyArm?.operation ?? -1,
    state.pendingNativeKeyOperation ?? -1,
    state.pendingNativeProgrammaticOperation ?? -1,
    state.pendingNativePointerOperation ?? -1,
  ),
});

const cancelKeyArm = (state: ButtonBehaviorState): ButtonBehaviorState => ({
  ...state,
  keyArm: null,
  pendingNativeKeyOperation: null,
  completedOperation: Math.max(
    state.completedOperation,
    state.keyArm?.operation ?? -1,
    state.pendingNativeKeyOperation ?? -1,
  ),
});

/** Retire one exact accepted keyboard operation without touching a newer key
 * acquisition or an unrelated pointer arm. */
export const retireButtonKeyOperation = (
  state: ButtonBehaviorState,
  operation: number,
): ButtonBehaviorState => {
  const owned =
    state.keyArm?.operation === operation || state.pendingNativeKeyOperation === operation;
  if (!owned) return state;
  return {
    ...state,
    keyArm: state.keyArm?.operation === operation ? null : state.keyArm,
    pendingNativeKeyOperation:
      state.pendingNativeKeyOperation === operation ? null : state.pendingNativeKeyOperation,
    completedOperation: Math.max(state.completedOperation, operation),
  };
};

/** Pure Button transition policy. The caller dispatches public key/press events,
 * performs focus, and rechecks mounted lifetime around the returned effect. */
export function transitionButton(
  state: ButtonBehaviorState,
  input: ButtonControlInput | ButtonBehaviorCancellation,
  context: ButtonBehaviorContext,
): ButtonBehaviorResult {
  if (input.type === "button-cancel") {
    return result(cancelArms(state));
  }

  if (input.type === "button-programmatic-activation") {
    if (!context.eligible) return result(state, { type: "none" }, false, "suppress");
    if (context.executor === "native-peer") {
      if (state.pendingNativeProgrammaticOperation === input.operation)
        return result(state, { type: "none" }, true, "suppress");
      if (input.operation <= state.completedOperation)
        return result(state, { type: "none" }, true, "suppress");
      return result(
        { ...state, pendingNativeProgrammaticOperation: input.operation },
        { type: "request-native-activation", operation: input.operation },
        true,
        "suppress",
      );
    }
    return complete(state, input.operation, "programmatic");
  }

  if (input.type === "button-native-pointer") {
    if (context.executor !== "native-peer")
      throw new Error("Native Button pointer correlation requires the native executor");
    if (input.phase === "cancel" || !context.eligible)
      return result(retireOperation(state, input.operation));
    return result(
      { ...state, pendingNativePointerOperation: input.operation },
      { type: "none" },
      true,
    );
  }

  if (input.type === "button-native-activation") {
    if (!context.eligible)
      return result(retireOperation(state, input.operation), { type: "none" }, false, "suppress");
    if (
      (input.cause === "keyboard" || input.cause === "programmatic") &&
      (input.cause === "keyboard"
        ? state.pendingNativeKeyOperation
        : state.pendingNativeProgrammaticOperation) !== input.operation
    )
      return result(state, { type: "none" }, false, "suppress");
    if (input.cause === "pointer" && state.pendingNativePointerOperation !== input.operation)
      return result(state, { type: "none" }, false, "suppress");
    return complete(state, input.operation, input.cause, "allow");
  }

  if (input.type === "button-pointer") {
    if (context.executor !== "shared")
      throw new Error("Button pointer input requires the shared executor");
    const { operation, phase, sample } = input;
    if (phase === "down") {
      if (!context.eligible || !sample.primary || sample.button !== 0)
        return result(state, { type: "none" }, false, "suppress");
      return result(
        { ...state, pointerArm: { operation, pointerId: sample.pointerId } },
        { type: "none" },
        true,
        "suppress",
        buttonNativeDefault(context.response),
      );
    }
    const armed = state.pointerArm;
    if (armed?.operation !== operation || armed.pointerId !== sample.pointerId)
      return result(state);
    if (phase === "up" && input.inside && context.eligible)
      return complete(state, operation, "pointer");
    return result(retireOperation(state, operation), { type: "none" }, true, "suppress");
  }

  const { operation, sample } = input;
  const blocked =
    !context.eligible || context.shortcutConsumed || preventsDefault(context.response);
  if (sample.composing) return result(cancelKeyArm(state));

  if (context.executor === "native-peer") {
    if (blocked) {
      return result(retireOperation(state, operation), { type: "none" }, true, "suppress");
    }
    if (
      (sample.key !== " " && sample.key !== "Enter") ||
      (sample.key === "Enter" && sample.kind !== "down") ||
      operation <= state.completedOperation
    )
      return result(state);
    return result(
      { ...state, pendingNativeKeyOperation: operation },
      { type: "none" },
      true,
      "allow",
    );
  }

  if (sample.key === " ") {
    if (sample.kind === "down") {
      if (blocked)
        return result(retireOperation(state, operation), { type: "none" }, true, "suppress");
      if (sample.repeat || state.keyArm) return result(state, { type: "none" }, true, "suppress");
      return result({ ...state, keyArm: { operation } }, { type: "none" }, true, "suppress");
    }
    const armed = state.keyArm;
    if (!blocked && armed?.operation === operation) return complete(state, operation, "keyboard");
    return result(retireOperation(state, operation), { type: "none" }, armed !== null, "suppress");
  }

  if (sample.key === "Enter" && sample.kind === "down") {
    if (blocked)
      return result(retireOperation(state, operation), { type: "none" }, true, "suppress");
    return complete(state, operation, "keyboard");
  }
  return result(state);
}
