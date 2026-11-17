import { requiredValue } from "./invariant.ts";
import {
  initialCheckBehaviorState,
  transitionCheck,
  type CheckBehaviorContext,
  type CheckBehaviorEffect,
  type CheckBehaviorInput,
  type CheckBehaviorState,
} from "./check-behavior.ts";
import type {
  CheckControlEffect,
  CheckControlInput,
  CheckControlResult,
} from "../../platform/renderer/check-control-contract.ts";
import type { WidgetEventResponse, WidgetId } from "../../platform/renderer/types.ts";

export interface MountedCheckInputHooks {
  current(id: WidgetId): boolean;
  capture(input: CheckControlInput): () => boolean;
  context(
    id: WidgetId,
    input: CheckControlInput,
    response: WidgetEventResponse,
    shortcutConsumed: boolean,
  ): CheckBehaviorContext;
  dispatchInput(input: CheckControlInput): WidgetEventResponse;
  publishPress(input: CheckControlInput): WidgetEventResponse;
  requestFocus(id: WidgetId): void;
  applyEffect:
    | ((id: WidgetId, effect: CheckBehaviorEffect) => WidgetEventResponse)
    | ((id: WidgetId, effect: CheckBehaviorEffect) => void);
  restoreEffect(input: CheckControlInput): CheckControlEffect;
}

/** Per-control operation/correlation driver. Group/value transactions are
 * delegated through applyEffect and remain owned by MountedCheckController. */
export class MountedCheckInputCoordinator {
  readonly #states = new Map<WidgetId, CheckBehaviorState>();
  readonly #routes = new Map<number, { id: WidgetId; current: () => boolean }>();
  #retiredThrough = -1;

  constructor(readonly hooks: MountedCheckInputHooks) {}

  receive(
    input: CheckControlInput,
    priorResponse?: WidgetEventResponse,
    shortcutConsumed = false,
    journalKeyOperation?: (operation: number) => void,
  ): CheckControlResult {
    if (input.type === "check-pointer" && (input.sample.button !== 0 || !input.sample.primary)) {
      const current = this.hooks.capture(input);
      const response = priorResponse ?? this.hooks.dispatchInput(input);
      return {
        handled: response.type !== "ignored",
        response,
        nativeDefault: current() && !suppresses(response) ? "allow" : "suppress",
        effect: { type: "none" },
      };
    }
    const state = this.#states.get(input.id) ?? initialCheckBehaviorState();
    if (input.type === "check-programmatic-activation" && state.pendingPress)
      return {
        handled: true,
        response: { type: "ignored" },
        nativeDefault: "suppress",
        effect: { type: "none" },
      };
    if (
      input.operation <= Math.max(state.completed, this.#retiredThrough) &&
      !operationLive(state, input.operation)
    )
      return {
        handled: false,
        response: priorResponse ?? { type: "ignored" },
        nativeDefault: "suppress",
        effect: { type: "none" },
      };
    const routeRecord = this.#routes.get(input.operation) ?? {
      id: input.id,
      current: this.hooks.capture(input),
    };
    this.#routes.set(input.operation, routeRecord);
    const route = routeRecord.current;
    if (routeRecord.id !== input.id || !route() || !this.hooks.current(input.id)) {
      this.#routes.delete(input.operation);
      return {
        handled: true,
        response: priorResponse ?? { type: "ignored" },
        nativeDefault: "suppress",
        effect: { type: "none" },
      };
    }
    let response = priorResponse ?? this.hooks.dispatchInput(input);
    if (!route() || !this.hooks.current(input.id)) {
      if (input.type === "check-native-settlement" || input.type === "check-operation-cancel")
        this.#routes.delete(input.operation);
      return { handled: true, response, nativeDefault: "suppress", effect: { type: "none" } };
    }
    const stateBeforeTransition = this.#states.get(input.id) ?? initialCheckBehaviorState();
    let result = transitionCheck(
      stateBeforeTransition,
      behaviorInput(input),
      this.hooks.context(input.id, input, response, shortcutConsumed),
    );
    this.#states.set(input.id, result.state);
    if (
      input.type === "check-key" &&
      !operationLive(stateBeforeTransition, input.operation) &&
      operationLive(result.state, input.operation)
    )
      journalKeyOperation?.(input.operation);
    const effects = [...result.effects];
    while (effects.length) {
      if (!route() || !this.hooks.current(input.id)) {
        this.retireControl(input.id);
        this.hooks.applyEffect(input.id, { type: "project-pressed", pressed: false });
        return {
          handled: true,
          response,
          nativeDefault: "suppress",
          effect: { type: "none" },
        };
      }
      const effect = requiredValue(
        effects.shift(),
        "mounted-check-input.ts: expected effects.shift()",
      );
      if (effect.type !== "publish-press") {
        response = stronger(
          response,
          this.hooks.applyEffect(input.id, effect) ?? { type: "ignored" },
        );
        continue;
      }
      response = stronger(response, this.hooks.publishPress(input));
      if (!route() || !this.hooks.current(input.id)) {
        this.#routes.delete(input.operation);
        return {
          handled: true,
          response,
          nativeDefault: "suppress",
          effect: { type: "none" },
        };
      }
      result = transitionCheck(
        this.#states.get(input.id) ?? initialCheckBehaviorState(),
        { type: "press-resolved", operation: effect.operation },
        this.hooks.context(input.id, input, response, shortcutConsumed),
      );
      this.#states.set(input.id, result.state);
      effects.unshift(...result.effects);
    }
    if (!route() || !this.hooks.current(input.id)) {
      this.retireControl(input.id);
      this.hooks.applyEffect(input.id, { type: "project-pressed", pressed: false });
      return {
        handled: true,
        response,
        nativeDefault: "suppress",
        effect: { type: "none" },
      };
    }
    if (
      input.type === "check-pointer" &&
      input.phase === "down" &&
      this.#states.get(input.id)?.pointer === input.operation &&
      route() &&
      !suppresses(response)
    )
      this.hooks.requestFocus(input.id);
    const output: CheckControlResult = {
      handled: result.handled,
      response,
      nativeDefault:
        result.nativeDefault === "suppress" || suppresses(response) ? "suppress" : "allow",
      effect:
        input.type === "check-native-provisional" &&
        (result.nativeDefault === "suppress" || suppresses(response))
          ? this.hooks.restoreEffect(input)
          : { type: "none" },
    };
    if (input.type === "check-native-settlement" || input.type === "check-operation-cancel")
      this.#routes.delete(input.operation);
    else if (!operationLive(result.state, input.operation)) this.#routes.delete(input.operation);
    this.#pruneRoutes(input.id, result.state);
    return output;
  }

  retire(id: WidgetId, operation: number): void {
    const state = this.#states.get(id);
    if (!state) return;
    const result = transitionCheck(
      state,
      { type: "cancel", operation },
      this.hooks.context(
        id,
        { type: "check-operation-cancel", id, operation, reason: "detached" },
        { type: "ignored" },
        false,
      ),
    );
    this.#states.set(id, result.state);
    try {
      for (const effect of result.effects) this.hooks.applyEffect(id, effect);
    } finally {
      this.#routes.delete(operation);
      this.#pruneRoutes(id, result.state);
    }
  }

  retireControl(id: WidgetId): void {
    const state = this.#states.get(id);
    if (state) {
      this.#retiredThrough = Math.max(
        this.#retiredThrough,
        state.completed,
        ...liveOperations(state),
      );
    }
    this.#states.delete(id);
    for (const [operation, route] of this.#routes)
      if (route.id === id) this.#routes.delete(operation);
  }

  /** Cancel the operations live at entry while retaining this mounted
   * control's behavior state and replay watermark. Reentrant newer operations
   * are not part of the captured set. */
  suspendControl(id: WidgetId, operations = this.liveOperations(id)): void {
    const state = this.#states.get(id);
    if (!state) return;
    for (const operation of new Set(operations)) this.retire(id, operation);
  }

  /** Whether any check operation (a press, a key) is still in flight. */
  get busy(): boolean {
    return this.#routes.size > 0;
  }

  liveOperations(id: WidgetId): readonly number[] {
    const state = this.#states.get(id);
    return state ? [...new Set(liveOperations(state))] : [];
  }

  cancelKeyboard(id: WidgetId): readonly number[] {
    let state = this.#states.get(id);
    if (!state) return [];
    const operations = [state.space, state.nativeKey].filter(
      (operation): operation is number => operation !== null,
    );
    for (const operation of new Set(operations)) {
      const result = transitionCheck(
        state,
        { type: "cancel", operation },
        this.hooks.context(
          id,
          { type: "check-operation-cancel", id, operation, reason: "focus-loss" },
          { type: "ignored" },
          false,
        ),
      );
      state = result.state;
      for (const effect of result.effects) this.hooks.applyEffect(id, effect);
    }
    this.#states.set(id, state);
    this.#pruneRoutes(id, state);
    return operations;
  }

  #pruneRoutes(id: WidgetId, state: CheckBehaviorState): void {
    for (const [operation, route] of this.#routes)
      if (route.id === id && !operationLive(state, operation)) this.#routes.delete(operation);
  }
}

const operationLive = (state: CheckBehaviorState, operation: number): boolean =>
  state.pointer === operation ||
  state.space === operation ||
  state.nativeKey === operation ||
  state.nativePointer?.operation === operation ||
  state.nativeProgrammatic === operation ||
  state.pendingPress?.operation === operation ||
  state.pendingSettlement?.operation === operation;

const liveOperations = (state: CheckBehaviorState): number[] =>
  [
    state.pointer,
    state.space,
    state.nativeKey,
    state.nativePointer?.operation,
    state.nativeProgrammatic,
    state.pendingPress?.operation,
    state.pendingSettlement?.operation,
  ].filter((operation): operation is number => operation !== null && operation !== undefined);

function behaviorInput(input: CheckControlInput): CheckBehaviorInput {
  if (input.type === "check-pointer")
    return {
      type: "pointer",
      operation: input.operation,
      phase: input.phase,
      inside: input.inside,
    };
  if (input.type === "check-native-pointer")
    return {
      type: "native-pointer",
      operation: input.operation,
      phase: input.phase,
      pointerId: input.pointerId,
    };
  if (input.type === "check-key")
    return {
      type: "key",
      operation: input.operation,
      phase: input.sample.kind,
      key: input.sample.key,
      repeat: input.sample.repeat,
      composing: input.sample.composing,
    };
  if (input.type === "check-programmatic-activation")
    return { type: "programmatic", operation: input.operation };
  if (input.type === "check-native-provisional")
    return {
      type: "native-provisional",
      operation: input.operation,
      cause: input.cause,
      observed: input.observed,
    };
  if (input.type === "check-native-settlement")
    return {
      type: "native-settlement",
      operation: input.operation,
      observed: input.observed,
      notification: input.notification,
    };
  return { type: "cancel", operation: input.operation };
}

const suppresses = (response: WidgetEventResponse): boolean =>
  response.type === "prevent-default" || response.type === "consume";

const stronger = (left: WidgetEventResponse, right: WidgetEventResponse): WidgetEventResponse => {
  if (right.type === "ignored") return left;
  if (left.type === "ignored") return right;
  if (left.type === right.type) return left;
  return { type: "consume" };
};
