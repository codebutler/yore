import { requiredValue } from "./invariant.ts";
import { requiredItem } from "../../std/array.ts";
import { sliderState } from "./slider-model.ts";
import { scaleValue } from "../../platform/renderer/slider-scale.ts";
import type {
  SliderControlEffect,
  SliderProjectionValue,
} from "../../platform/renderer/slider-control-contract.ts";
import type {
  ControlState,
  SliderCause,
  WidgetEventResponse,
  WidgetId,
} from "../../platform/renderer/types.ts";
import {
  initialSliderBehaviorState,
  transitionSlider,
  type SliderBehaviorContext,
  type SliderBehaviorEffect,
  type SliderBehaviorInput,
  type SliderBehaviorState,
} from "./slider-behavior.ts";

export interface MountedSliderSnapshot extends SliderProjectionValue {
  readonly authoredRevision: number;
}

export interface MountedSliderHooks {
  current(): boolean;
  eligible(): boolean;
  capture(): () => boolean;
  snapshot(): MountedSliderSnapshot;
  control(): Readonly<ControlState>;
  /** Projection preparation, semantic commit, host commit, and both rollback
   * hooks are callback-free. Only publish and public event dispatch may
   * reenter application code. */
  commitSemantic(value: SliderProjectionValue, expectedAuthoredRevision: number): void;
  rollbackSemantic(value: MountedSliderSnapshot): void;
  prepareProjection(
    revision: number,
    value: SliderProjectionValue,
  ): {
    commit(): void;
    rollback(): void;
    publish(): void;
  };
  dispatchInput(value: SliderProjectionValue, cause: SliderCause): WidgetEventResponse;
  dispatchChange(value: SliderProjectionValue, cause: SliderCause): WidgetEventResponse;
  projectActive(active: boolean): void;
  /** Exceptional/lifecycle cleanup only. Normal ingress returns the same
   * mechanical release through SliderControlResult for adapter execution. */
  releaseLogicalCapture(operation: number, pointerId: number): void;
  projectionIssued?(revision: number): void;
  retire(error: unknown): void;
}

export interface MountedSliderResult {
  readonly response: WidgetEventResponse;
  readonly handled: boolean;
  readonly nativeDefault: "allow" | "suppress";
  readonly controlEffects: readonly SliderControlEffect[];
}

/** One mounted Slider's behavior, projection, and callback driver. Route
 * tokens and attachment lifetime stay here rather than in the pure reducer. */
export class MountedSliderController {
  #state: SliderBehaviorState;
  #projectionRevision = 0;
  #acceptedProjectionRevision = 0;
  #accepted: MountedSliderSnapshot;
  #admittedThrough = -1;
  readonly #routes = new Map<number, () => boolean>();
  /** What started each operation (its publishes report it). */
  readonly #causes = new Map<number, SliderCause>();

  constructor(
    readonly id: WidgetId,
    readonly hooks: MountedSliderHooks,
    admittedThrough = -1,
    projectionRevision = 0,
  ) {
    const snapshot = hooks.snapshot();
    this.#state = initialSliderBehaviorState(numeric(snapshot.value));
    this.#accepted = snapshot;
    this.#admittedThrough = admittedThrough;
    this.#projectionRevision = projectionRevision;
  }

  /** Authoritative authored changes are already normalized by Slider. */
  authored(): void {
    const snapshot = this.hooks.snapshot();
    const previousState = this.#state;
    const previousAccepted = this.#accepted;
    this.#state = transitionSlider(
      this.#state,
      { type: "authored", value: numeric(snapshot.value) },
      this.#context(snapshot.authoredRevision),
    ).state;
    try {
      this.#project(numeric(snapshot.value), snapshot.authoredRevision);
    } catch (error) {
      // Prepublication rollback leaves accepted authority unchanged. Publish
      // failure retires the lifetime and must not overwrite reentrant state.
      if (this.#accepted === previousAccepted) this.#state = previousState;
      throw error;
    }
  }

  normalizeObserved(value: string): number {
    return sliderState({ ...this.hooks.control(), value }).value;
  }

  /** The value at a track fraction (a position along the thumb's travel),
   *  through the slider's scale, snapped to its step. */
  valueForFraction(fraction: number): number {
    const control = this.hooks.control();
    const range = sliderState(control);
    const candidate = scaleValue(fraction, range.min, range.max, control.scale ?? []);
    return sliderState({ ...control, value: String(candidate) }).value;
  }

  /** Whether PageUp/PageDown run through this policy rather than a native
   *  peer: a page step the app declared (`Slider.pageStep`; a native range
   *  has no such setting), or marks to page between. */
  pagesThroughPolicy(): boolean {
    const control = this.hooks.control();
    const step = control.pageStep;
    return (
      (step !== undefined && Number.isFinite(step) && step > 0) || pageStops(control).length > 0
    );
  }

  /** Whether every slider key runs through this policy: a declared scale
   *  makes a native peer's own stepping (which moves in positions, not
   *  values) wrong. */
  ownsKeys(): boolean {
    return (this.hooks.control().scale?.length ?? 0) > 0;
  }

  valueForKey(key: string): number | null {
    const control = this.hooks.control();
    const range = sliderState(control);
    const snap = (value: number) =>
      sliderState({ ...control, value: String(Math.max(range.min, Math.min(range.max, value))) })
        .value;
    if ((key === "PageUp" || key === "PageDown") && pageStops(control).length > 0) {
      // Step to the next page-stop mark strictly beyond the value, compared
      // as the step-snapped value the mark would land on; none: no change.
      const up = key === "PageUp";
      const targets = pageStops(control)
        .map(snap)
        .filter((value) => (up ? value > range.value : value < range.value));
      if (targets.length === 0) return range.value;
      return up ? Math.min(...targets) : Math.max(...targets);
    }
    const declared = control.pageStep;
    const page =
      declared !== undefined && Number.isFinite(declared) && declared > 0
        ? declared
        : Math.max(range.step, (range.max - range.min) / 10);
    const candidate =
      key === "ArrowRight" || key === "ArrowUp"
        ? range.value + range.step
        : key === "ArrowLeft" || key === "ArrowDown"
          ? range.value - range.step
          : key === "PageUp"
            ? range.value + page
            : key === "PageDown"
              ? range.value - page
              : key === "Home"
                ? range.min
                : key === "End"
                  ? range.max
                  : null;
    if (candidate === null) return null;
    return snap(candidate);
  }

  receive(
    input: SliderBehaviorInput,
    response: WidgetEventResponse = { type: "ignored" },
    shortcutConsumed = false,
    operationAccepted?: (operation: number) => void,
  ): MountedSliderResult {
    const operation = "operation" in input ? input.operation : null;
    if (operation !== null && isStart(input)) {
      if (
        operation <= this.#admittedThrough ||
        operation <= this.#state.completed ||
        operationLive(this.#state, operation)
      )
        return { response, handled: true, nativeDefault: "suppress", controlEffects: [] };
      this.#admittedThrough = operation;
      this.#supersede(input, operation);
    }
    if (operation !== null && isStart(input)) {
      this.#routes.set(operation, this.hooks.capture());
      this.#causes.set(operation, input.type === "pointer-start" ? "pointer" : "key");
    }
    const route = operation === null ? undefined : this.#routes.get(operation);
    if (route && (!route() || !this.hooks.current())) {
      this.#retireOperation(
        requiredValue(operation, "mounted-slider-controller.ts: expected operation"),
      );
      return { response, handled: true, nativeDefault: "suppress", controlEffects: [] };
    }
    const before = this.hooks.snapshot();
    const stateBeforeTransition = this.#state;
    const acceptedBeforeEffects = this.#accepted;
    let transitioned = transitionSlider(
      this.#state,
      input,
      this.#context(before.authoredRevision, response, shortcutConsumed),
    );
    // State precedes every projection and user callback.
    this.#state = transitioned.state;
    if (
      operation !== null &&
      isStart(input) &&
      !operationLive(stateBeforeTransition, operation) &&
      operationLive(this.#state, operation)
    )
      operationAccepted?.(operation);
    let finalResponse = response;
    let nextEffectIndex = 0;
    try {
      for (; nextEffectIndex < transitioned.effects.length; nextEffectIndex++) {
        const effect = requiredItem(transitioned.effects, nextEffectIndex);
        if (route && (!route() || !this.hooks.current())) throw new StaleSliderRoute();
        finalResponse = combine(finalResponse, this.#applyEffect(effect));
      }
    } catch (error) {
      if (
        transitioned.effects[nextEffectIndex]?.type === "project" &&
        this.#accepted === acceptedBeforeEffects
      )
        this.#state = stateBeforeTransition;
      if (operation !== null)
        try {
          this.#cleanupFailedTransition(
            operation,
            transitioned.effects.slice(nextEffectIndex),
            transitioned.controlEffects,
          );
        } catch (cleanupError) {
          let retirementError: unknown;
          try {
            this.hooks.retire(cleanupError);
          } catch (retireError) {
            retirementError = retireError;
          }
          throw new AggregateError(
            retirementError === undefined
              ? [error, cleanupError]
              : [error, cleanupError, retirementError],
            "Slider operation cleanup failed",
          );
        }
      if (error instanceof StaleSliderRoute)
        return {
          response: finalResponse,
          handled: true,
          nativeDefault: "suppress",
          controlEffects: [],
        };
      throw error;
    } finally {
      if (operation !== null && !operationLive(this.#state, operation)) {
        this.#routes.delete(operation);
        this.#causes.delete(operation);
      }
    }
    const nativeDefault =
      transitioned.nativeDefault === "suppress" || suppresses(finalResponse) ? "suppress" : "allow";
    return {
      response: finalResponse,
      handled: transitioned.handled,
      nativeDefault,
      controlEffects: transitioned.controlEffects,
    };
  }

  retire(error: unknown): void {
    const failures: unknown[] = [];
    try {
      for (const operation of this.#routes.keys())
        try {
          this.#retireOperation(operation);
        } catch (failure) {
          failures.push(failure);
        }
    } finally {
      this.#routes.clear();
      this.#causes.clear();
      try {
        this.hooks.retire(error);
      } catch (failure) {
        failures.push(failure);
      }
    }
    if (failures.length) throw new AggregateError(failures, "Slider lifetime retirement failed");
  }

  /** Ordinary detach/disable/disposal cleanup. It retires only this control's
   * operations and never invokes the fatal projection-retirement hook. */
  cancel(): void {
    const failures: unknown[] = [];
    try {
      for (const operation of this.#routes.keys())
        try {
          this.#retireOperation(operation);
        } catch (failure) {
          failures.push(failure);
        }
    } finally {
      this.#routes.clear();
      this.#causes.clear();
    }
    if (failures.length) throw new AggregateError(failures, "Slider cancellation failed");
  }

  /** Cancel only operations live at entry. A callback may start a newer
   * operation, which must survive this temporary availability suspension. */
  suspend(): void {
    const operations = [...this.#routes.keys()];
    const failures: unknown[] = [];
    for (const operation of operations)
      try {
        this.#retireOperation(operation);
      } catch (failure) {
        failures.push(failure);
      }
    if (failures.length) throw new AggregateError(failures, "Slider suspension failed");
  }

  liveOperations(): readonly number[] {
    return [...this.#routes.keys()];
  }

  get pendingRouteCount(): number {
    return this.#routes.size;
  }

  hasOperation(operation: number): boolean {
    return operationLive(this.#state, operation);
  }

  /** Pure coordinator-owned receipt for the currently held keyboard route. */
  heldKeyOperation(): number | null {
    return this.#state.key;
  }

  cancelKeyboard(): void {
    if (this.#state.key !== null) this.#retireOperation(this.#state.key);
  }

  cancelOperation(operation: number): void {
    this.#retireOperation(operation);
  }

  get acceptedProjectionRevision(): number {
    return this.#acceptedProjectionRevision;
  }

  get acceptedValue(): string {
    return this.#accepted.value;
  }

  #applyEffect(effect: SliderBehaviorEffect): WidgetEventResponse {
    if (effect.type === "project-active") {
      this.hooks.projectActive(effect.active);
      return { type: "ignored" };
    }
    const current = this.hooks.snapshot();
    if (current.authoredRevision !== effect.expectedAuthoredRevision) return { type: "ignored" };
    if (effect.type === "project") {
      this.#project(effect.value, effect.expectedAuthoredRevision);
      return { type: "ignored" };
    }
    const cause = this.#causes.get(effect.operation) ?? "program";
    return effect.type === "publish-input"
      ? this.hooks.dispatchInput(this.hooks.snapshot(), cause)
      : this.hooks.dispatchChange(this.hooks.snapshot(), cause);
  }

  #project(value: number, expectedAuthoredRevision: number): void {
    const old = this.#accepted;
    const normalized = sliderState({ ...this.hooks.control(), value: String(value) });
    const next: SliderProjectionValue = {
      id: this.id,
      value: String(normalized.value),
      min: normalized.min,
      max: normalized.max,
      step: normalized.step,
    };
    const revision = ++this.#projectionRevision;
    this.hooks.projectionIssued?.(revision);
    const prepared = this.hooks.prepareProjection(revision, next);
    let semanticAttempted = false;
    try {
      semanticAttempted = true;
      this.hooks.commitSemantic(next, expectedAuthoredRevision);
      if (!this.hooks.current()) throw new StaleSliderRoute();
      prepared.commit();
      // Accepted authority is visible before publish can reenter application code.
      this.#accepted = { ...next, authoredRevision: expectedAuthoredRevision };
      this.#acceptedProjectionRevision = this.#projectionRevision;
    } catch (error) {
      const failures: unknown[] = [];
      if (semanticAttempted)
        try {
          this.hooks.rollbackSemantic(old);
        } catch (failure) {
          failures.push(failure);
        }
      try {
        prepared.rollback();
      } catch (failure) {
        failures.push(failure);
      }
      if (failures.length) {
        this.hooks.retire(error);
        throw new AggregateError([error, ...failures], "Slider projection rollback failed");
      }
      this.#accepted = old;
      throw error;
    }
    try {
      prepared.publish();
    } catch (error) {
      this.hooks.retire(error);
      throw error;
    }
  }

  #retireOperation(operation: number): void {
    const value = numeric(this.#accepted.value);
    const result = transitionSlider(
      this.#state,
      { type: "cancel", operation, value },
      this.#context(this.#accepted.authoredRevision),
    );
    this.#state = result.state;
    const failures: unknown[] = [];
    try {
      for (const effect of result.effects)
        if (effect.type === "project-active")
          try {
            this.hooks.projectActive(effect.active);
          } catch (error) {
            failures.push(error);
          }
      for (const effect of result.controlEffects)
        if (effect.type === "release-logical-capture")
          try {
            this.hooks.releaseLogicalCapture(effect.operation, effect.pointerId);
          } catch (error) {
            failures.push(error);
          }
    } finally {
      this.#routes.delete(operation);
      this.#causes.delete(operation);
    }
    if (failures.length) throw new AggregateError(failures, "Slider retirement cleanup failed");
  }

  #cleanupFailedTransition(
    operation: number,
    remainingEffects: readonly SliderBehaviorEffect[],
    controlEffects: readonly SliderControlEffect[],
  ): void {
    // A terminal transition can retire its pointer before a later change
    // callback throws. Consume its still-pending correlated cleanup first.
    const failures: unknown[] = [];
    const stateStillOwnsOperation = operationLive(this.#state, operation);
    if (
      !stateStillOwnsOperation &&
      remainingEffects.some((effect) => effect.type === "project-active" && !effect.active)
    )
      try {
        this.hooks.projectActive(false);
      } catch (error) {
        failures.push(error);
      }
    for (const effect of controlEffects)
      if (!stateStillOwnsOperation && effect.type === "release-logical-capture")
        try {
          this.hooks.releaseLogicalCapture(effect.operation, effect.pointerId);
        } catch (error) {
          failures.push(error);
        }
    try {
      this.#retireOperation(operation);
    } catch (error) {
      failures.push(error);
    }
    if (failures.length)
      throw new AggregateError(failures, "Slider failed-transition cleanup failed");
  }

  #supersede(input: SliderBehaviorInput, operation: number): void {
    const previous =
      input.type === "pointer-start"
        ? this.#state.pointer?.operation
        : input.type === "key-start"
          ? this.#state.key
          : input.type === "assistive-start"
            ? this.#state.assistive
            : null;
    if (previous !== null && previous !== undefined && previous !== operation)
      this.#retireOperation(previous);
  }

  #context(
    authoredRevision: number,
    response: WidgetEventResponse = { type: "ignored" },
    shortcutConsumed = false,
  ): SliderBehaviorContext {
    return {
      eligible: this.hooks.eligible(),
      response,
      shortcutConsumed,
      authoredRevision,
    };
  }
}

const numeric = (value: string): number => Number(value);

/** The values of the marks PageUp/PageDown stop at: page-stop marks inside
 *  [min, max] (one outside is not drawn, so it is no stop either). */
const pageStops = (control: Readonly<ControlState>): number[] => {
  const { min, max } = sliderState(control);
  return (control.marks ?? [])
    .filter(
      (mark) =>
        mark.pageStop !== false &&
        Number.isFinite(mark.value) &&
        mark.value >= min &&
        mark.value <= max,
    )
    .map((mark) => mark.value);
};

const isStart = (input: SliderBehaviorInput): boolean =>
  input.type === "pointer-start" || input.type === "key-start" || input.type === "assistive-start";

const operationLive = (state: SliderBehaviorState, operation: number): boolean =>
  state.pointer?.operation === operation ||
  state.key === operation ||
  state.assistive === operation;

const suppresses = (response: WidgetEventResponse): boolean =>
  response.type === "prevent-default" || response.type === "consume";

const combine = (left: WidgetEventResponse, right: WidgetEventResponse): WidgetEventResponse => {
  if (right.type === "ignored") return left;
  if (left.type === "ignored" || left.type === right.type) return right;
  return { type: "consume" };
};

class StaleSliderRoute extends Error {}
