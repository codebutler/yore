import type { WidgetEventResponse } from "../../platform/renderer/types.ts";
import type {
  CheckActivationCause,
  CheckControlKind,
  CheckObservation,
} from "../../platform/renderer/check-control-contract.ts";

export type CheckExecutor = "shared" | "native-peer";

export interface CheckBehaviorState {
  readonly completed: number;
  readonly pointer: number | null;
  readonly space: number | null;
  readonly nativeKey: number | null;
  readonly nativePointer: { readonly operation: number; readonly pointerId: number } | null;
  readonly nativeProgrammatic: number | null;
  readonly pendingPress: {
    readonly operation: number;
    readonly cause: CheckActivationCause;
    readonly capturedDefaultChecked: boolean;
    readonly authoredRevision: number;
    readonly native: boolean;
    readonly observed?: readonly CheckObservation[];
  } | null;
  readonly pendingSettlement: {
    readonly operation: number;
    readonly cause: CheckActivationCause;
    readonly capturedDefaultChecked: boolean;
    readonly authoredRevision: number;
    readonly canceled: boolean;
  } | null;
}

export interface CheckBehaviorContext {
  readonly kind: CheckControlKind;
  readonly eligible: boolean;
  readonly response: WidgetEventResponse;
  readonly shortcutConsumed: boolean;
  readonly executor: CheckExecutor;
  readonly currentChecked: boolean;
  readonly authoredRevision: number;
}

export type CheckBehaviorInput =
  | {
      readonly type: "pointer";
      readonly operation: number;
      readonly phase: "down" | "up" | "cancel";
      readonly inside: boolean;
    }
  | {
      readonly type: "key";
      readonly operation: number;
      readonly phase: "down" | "up" | "cancel";
      readonly key: string;
      readonly repeat: boolean;
      readonly composing: boolean;
    }
  | { readonly type: "programmatic"; readonly operation: number }
  | {
      readonly type: "native-pointer";
      readonly operation: number;
      readonly phase: "down" | "cancel";
      readonly pointerId: number;
    }
  | {
      readonly type: "native-provisional";
      readonly operation: number;
      readonly cause: CheckActivationCause;
      readonly observed: readonly CheckObservation[];
    }
  | { readonly type: "press-resolved"; readonly operation: number }
  | {
      readonly type: "native-settlement";
      readonly operation: number;
      readonly observed: readonly CheckObservation[];
      readonly notification: "change" | "none";
    }
  | { readonly type: "cancel"; readonly operation: number };

export type CheckBehaviorEffect =
  | {
      readonly type: "publish-press";
      readonly operation: number;
      readonly capturedDefaultChecked: boolean;
      readonly authoredRevision: number;
    }
  | {
      readonly type: "transact";
      readonly operation: number;
      readonly proposal: "captured-default" | "authored-final" | "native-final";
      readonly capturedDefaultChecked: boolean;
      readonly capturedAuthoredRevision: number;
      readonly observed?: readonly CheckObservation[];
      readonly notification: "change" | "none";
    }
  | { readonly type: "request-native-activation"; readonly operation: number }
  | { readonly type: "project-pressed"; readonly pressed: boolean };

export interface CheckBehaviorResult {
  readonly state: CheckBehaviorState;
  readonly effects: readonly CheckBehaviorEffect[];
  readonly handled: boolean;
  readonly nativeDefault: "allow" | "suppress";
}

export const initialCheckBehaviorState = (): CheckBehaviorState => ({
  completed: -1,
  pointer: null,
  space: null,
  nativeKey: null,
  nativePointer: null,
  nativeProgrammatic: null,
  pendingPress: null,
  pendingSettlement: null,
});

const preventsDefault = (response: WidgetEventResponse): boolean =>
  response.type === "prevent-default" || response.type === "consume";

const output = (
  state: CheckBehaviorState,
  effects: readonly CheckBehaviorEffect[] = [],
  handled = false,
  nativeDefault: CheckBehaviorResult["nativeDefault"] = "suppress",
): CheckBehaviorResult => ({ state, effects, handled, nativeDefault });

const retire = (state: CheckBehaviorState, operation: number): CheckBehaviorState => ({
  ...state,
  completed: Math.max(state.completed, operation),
  pointer: state.pointer === operation ? null : state.pointer,
  space: state.space === operation ? null : state.space,
  nativeKey: state.nativeKey === operation ? null : state.nativeKey,
  nativePointer: state.nativePointer?.operation === operation ? null : state.nativePointer,
  nativeProgrammatic: state.nativeProgrammatic === operation ? null : state.nativeProgrammatic,
  pendingPress: state.pendingPress?.operation === operation ? null : state.pendingPress,
  pendingSettlement:
    state.pendingSettlement?.operation === operation ? null : state.pendingSettlement,
});

const operationIsLive = (state: CheckBehaviorState, operation: number): boolean =>
  state.pointer === operation ||
  state.space === operation ||
  state.nativeKey === operation ||
  state.nativePointer?.operation === operation ||
  state.nativeProgrammatic === operation ||
  state.pendingPress?.operation === operation ||
  state.pendingSettlement?.operation === operation;

const retireKeyboardArm = (state: CheckBehaviorState): CheckBehaviorState => ({
  ...state,
  space: null,
  nativeKey: null,
});

const beginPress = (
  state: CheckBehaviorState,
  operation: number,
  cause: CheckActivationCause,
  context: CheckBehaviorContext,
  native: boolean,
  observed?: readonly CheckObservation[],
  correlated = false,
): CheckBehaviorResult => {
  if (operation <= state.completed && !correlated) return output(state);
  if (!context.eligible) return output(retire(state, operation));
  const pendingPress = {
    operation,
    cause,
    capturedDefaultChecked: context.currentChecked,
    authoredRevision: context.authoredRevision,
    native,
    ...(observed ? { observed } : {}),
  };
  return output(
    { ...state, pendingPress },
    [
      {
        type: "publish-press",
        operation,
        capturedDefaultChecked: context.currentChecked,
        authoredRevision: context.authoredRevision,
      },
    ],
    true,
    native ? "allow" : "suppress",
  );
};

/** Pure per-control operation policy. Group membership, checked-value choice,
 * semantic mutation, projection, and public change dispatch stay outside. */
export function transitionCheck(
  state: CheckBehaviorState,
  input: CheckBehaviorInput,
  context: CheckBehaviorContext,
): CheckBehaviorResult {
  if (input.operation <= state.completed && !operationIsLive(state, input.operation))
    return output(state);
  if (input.type === "cancel") {
    const pressed = state.pointer === input.operation || state.space === input.operation;
    return output(
      retire(state, input.operation),
      pressed ? [{ type: "project-pressed", pressed: false }] : [],
    );
  }
  if (input.type === "native-pointer") {
    if (context.executor !== "native-peer")
      throw new Error("Native check pointer correlation requires the native executor");
    if (input.phase === "cancel") return output(retire(state, input.operation));
    return output(
      { ...state, nativePointer: { operation: input.operation, pointerId: input.pointerId } },
      [],
      true,
      "allow",
    );
  }
  if (input.type === "pointer") {
    if (context.executor !== "shared")
      throw new Error("Check pointer facts require the shared executor");
    if (input.phase === "down") {
      if (!context.eligible) return output(state);
      return output(
        { ...state, pointer: input.operation },
        [{ type: "project-pressed", pressed: true }],
        true,
      );
    }
    if (state.pointer !== input.operation) return output(state);
    const cleared = { ...state, pointer: null };
    if (input.phase === "up" && input.inside)
      return merge(
        beginPress(cleared, input.operation, "pointer", context, false, undefined, true),
        {
          type: "project-pressed",
          pressed: false,
        },
      );
    return output(
      retire(cleared, input.operation),
      [{ type: "project-pressed", pressed: false }],
      true,
    );
  }
  if (input.type === "key") {
    if (input.key !== " " || input.composing) {
      const pressed = state.space === input.operation;
      return output(
        retire(state, input.operation),
        pressed ? [{ type: "project-pressed", pressed: false }] : [],
        false,
        context.shortcutConsumed || preventsDefault(context.response) ? "suppress" : "allow",
      );
    }
    const blocked =
      !context.eligible || context.shortcutConsumed || preventsDefault(context.response);
    if (input.phase === "down") {
      if (blocked) {
        const projected = state.space === input.operation && context.executor === "shared";
        return output(
          retire(state, input.operation),
          projected ? [{ type: "project-pressed", pressed: false }] : [],
          true,
        );
      }
      if (input.repeat || state.space !== null)
        return output(state, [], true, context.executor === "native-peer" ? "allow" : "suppress");
      return output(
        {
          ...state,
          space: input.operation,
          nativeKey: context.executor === "native-peer" ? input.operation : state.nativeKey,
        },
        context.executor === "shared" ? [{ type: "project-pressed", pressed: true }] : [],
        true,
        context.executor === "native-peer" ? "allow" : "suppress",
      );
    }
    if (state.space !== input.operation) return output(state);
    const cleared = { ...state, space: null };
    if (input.phase === "up" && !blocked) {
      if (context.executor === "native-peer") return output(cleared, [], true, "allow");
      return merge(
        beginPress(cleared, input.operation, "keyboard", context, false, undefined, true),
        {
          type: "project-pressed",
          pressed: false,
        },
      );
    }
    return output(
      retire(cleared, input.operation),
      context.executor === "shared" ? [{ type: "project-pressed", pressed: false }] : [],
      true,
    );
  }
  if (input.type === "programmatic") {
    if (!context.eligible) return output(retire(state, input.operation));
    if (context.executor === "native-peer") {
      if (state.nativeProgrammatic === input.operation) return output(state, [], true);
      return output(
        { ...state, nativeProgrammatic: input.operation },
        [{ type: "request-native-activation", operation: input.operation }],
        true,
      );
    }
    return beginPress(state, input.operation, "programmatic", context, false);
  }
  if (input.type === "native-provisional") {
    if (context.executor !== "native-peer")
      throw new Error("Native check observation requires the native executor");
    if (
      state.pendingPress?.operation === input.operation ||
      state.pendingSettlement?.operation === input.operation
    )
      return output(
        state,
        [],
        true,
        state.pendingSettlement?.operation === input.operation && state.pendingSettlement.canceled
          ? "suppress"
          : "allow",
      );
    const correlated =
      input.cause === "programmatic"
        ? state.nativeProgrammatic === input.operation
        : input.cause === "keyboard"
          ? state.nativeKey === input.operation
          : input.cause === "pointer"
            ? state.nativePointer?.operation === input.operation
            : true;
    if (!correlated) return output(state);
    return beginPress(
      state,
      input.operation,
      input.cause,
      context,
      true,
      input.observed,
      correlated,
    );
  }
  if (input.type === "press-resolved") {
    const pending = state.pendingPress;
    if (!pending || pending.operation !== input.operation) return output(state);
    if (!context.eligible || preventsDefault(context.response)) {
      if (!pending.native) return output(retire(state, input.operation), [], true);
      return output(
        {
          ...state,
          pendingPress: null,
          pendingSettlement: {
            operation: input.operation,
            cause: pending.cause,
            capturedDefaultChecked: pending.capturedDefaultChecked,
            authoredRevision: pending.authoredRevision,
            canceled: true,
          },
        },
        [],
        true,
      );
    }
    if (pending.native)
      return output(
        {
          ...state,
          pendingPress: null,
          pendingSettlement: {
            operation: input.operation,
            cause: pending.cause,
            capturedDefaultChecked: pending.capturedDefaultChecked,
            authoredRevision: pending.authoredRevision,
            canceled: false,
          },
        },
        [],
        true,
        "allow",
      );
    const completedState = pending.cause === "programmatic" ? retireKeyboardArm(state) : state;
    const projection =
      pending.cause === "programmatic" && state.space !== null && context.executor === "shared"
        ? [{ type: "project-pressed" as const, pressed: false }]
        : [];
    if (context.authoredRevision !== pending.authoredRevision) {
      if (context.kind === "radio" && (pending.capturedDefaultChecked || !context.currentChecked))
        return output(retire(completedState, input.operation), projection, true);
      return output(
        retire(completedState, input.operation),
        [
          ...projection,
          {
            type: "transact",
            operation: input.operation,
            proposal: "authored-final",
            capturedDefaultChecked: pending.capturedDefaultChecked,
            capturedAuthoredRevision: pending.authoredRevision,
            notification: "change",
          },
        ],
        true,
      );
    }
    if (context.kind === "radio" && pending.capturedDefaultChecked)
      return output(retire(completedState, input.operation), projection, true);
    return output(
      retire(completedState, input.operation),
      [
        ...projection,
        {
          type: "transact",
          operation: input.operation,
          proposal: "captured-default",
          capturedDefaultChecked: pending.capturedDefaultChecked,
          capturedAuthoredRevision: pending.authoredRevision,
          notification: "change",
        },
      ],
      true,
    );
  }
  const pending = state.pendingSettlement;
  if (!pending || pending.operation !== input.operation) return output(state);
  const completedState = pending.cause === "programmatic" ? retireKeyboardArm(state) : state;
  if (pending.canceled)
    return output(
      retire(completedState, input.operation),
      [
        {
          type: "transact",
          operation: input.operation,
          proposal: "authored-final",
          capturedDefaultChecked: pending.capturedDefaultChecked,
          capturedAuthoredRevision: pending.authoredRevision,
          notification: "none",
        },
      ],
      true,
    );
  return output(
    retire(completedState, input.operation),
    [
      {
        type: "transact",
        operation: input.operation,
        proposal: "native-final",
        capturedDefaultChecked: pending.capturedDefaultChecked,
        capturedAuthoredRevision: pending.authoredRevision,
        observed: input.observed,
        notification: input.notification,
      },
    ],
    true,
    "allow",
  );
}

function merge(result: CheckBehaviorResult, effect: CheckBehaviorEffect): CheckBehaviorResult {
  return { ...result, effects: [effect, ...result.effects] };
}
