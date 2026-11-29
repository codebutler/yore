import type { WidgetEventResponse, WidgetId } from "../../platform/renderer/types.ts";
import type { KeyInput } from "../../platform/keyboard.ts";
import type {
  SliderControlInput,
  SliderControlResult,
} from "../../platform/renderer/slider-control-contract.ts";
import type { MountedSliderController } from "./mounted-slider-controller.ts";

export interface MountedSliderInputHooks {
  target(id: WidgetId): {
    readonly controller: MountedSliderController;
    current(): boolean;
    value(): string;
  } | null;
  dispatchPointer(
    input: Extract<
      SliderControlInput,
      { readonly type: "slider-pointer" | "slider-native-pointer" }
    >,
  ): WidgetEventResponse;
  requestFocus(id: WidgetId): void;
  keyExecutor(): "shared" | "native-peer";
  prepareKey(id: WidgetId, operation: number, key: string, phase: "down" | "up" | "cancel"): void;
}

/** Bounded operation/correlation ledger shared by mounted Slider ingress and
 * keyboard default routing. Semantic transitions remain in
 * MountedSliderController; this class owns only per-root delivery channels. */
export class MountedSliderInputCoordinator {
  #operations = 0;
  readonly #pointerFractions = new Map<number, { id: WidgetId; fraction: number; owner: object }>();
  readonly #keys = new Map<string, number>();
  /** A held key's auto-repeat: one operation for every repeat, moving the
   *  value live, settled once (one change) when the key is released. */
  readonly #held = new Map<string, { operation: number; moved: boolean }>();

  begin(): number {
    return ++this.#operations;
  }

  get issuedThrough(): number {
    return this.#operations;
  }

  rememberPointer(operation: number, id: WidgetId, fraction: number, owner: object): void {
    this.#pointerFractions.set(operation, { id, fraction, owner });
  }

  pointerFraction(operation: number, id: WidgetId): number | undefined {
    const pending = this.#pointerFractions.get(operation);
    return pending?.id === id ? pending.fraction : undefined;
  }

  retirePointer(operation: number): void {
    this.#pointerFractions.delete(operation);
  }

  beginKey(id: WidgetId, key: string): number {
    const operation = this.begin();
    this.#keys.set(keyId(id, key), operation);
    return operation;
  }

  endKey(id: WidgetId, key: string): number | undefined {
    const route = keyId(id, key);
    const operation = this.#keys.get(route);
    this.#keys.delete(route);
    return operation;
  }

  cancelKey(id: WidgetId, key: string, operation: number): void {
    const route = keyId(id, key);
    if (this.#keys.get(route) === operation) this.#keys.delete(route);
  }

  ownsKey(id: WidgetId, key: string, operation: number): boolean {
    return this.#keys.get(keyId(id, key)) === operation;
  }

  cancelControl(id: WidgetId): void {
    for (const [operation, pending] of this.#pointerFractions)
      if (pending.id === id) this.#pointerFractions.delete(operation);
    for (const route of this.#keys.keys())
      if (route.startsWith(`${String(id)}:`)) this.#keys.delete(route);
    for (const route of this.#held.keys())
      if (route.startsWith(`${String(id)}:`)) this.#held.delete(route);
  }

  cancelOperation(id: WidgetId, operation: number): void {
    const pointer = this.#pointerFractions.get(operation);
    if (pointer?.id === id) this.#pointerFractions.delete(operation);
    for (const [route, pending] of this.#keys)
      if (pending === operation && route.startsWith(`${String(id)}:`)) this.#keys.delete(route);
  }

  get pendingPointerCount(): number {
    return this.#pointerFractions.size;
  }

  get pendingKeyCount(): number {
    return this.#keys.size;
  }

  /** Held keys whose repeats wait to be settled on release. */
  get heldKeyCount(): number {
    return this.#held.size;
  }

  receive(
    input: SliderControlInput,
    priorResponse: WidgetEventResponse = { type: "ignored" },
    shortcutConsumed = false,
    hooks: MountedSliderInputHooks,
    operationAccepted?: (operation: number) => void,
  ): SliderControlResult {
    const entry = hooks.target(input.id);
    if (!entry || !entry.current()) return sliderResult(priorResponse, false, "suppress");
    const controller = entry.controller;
    let response = priorResponse;
    const receive = (behavior: Parameters<MountedSliderController["receive"]>[0]) =>
      controller.receive(behavior, response, shortcutConsumed, operationAccepted);
    const finish = (
      result: ReturnType<MountedSliderController["receive"]>,
    ): SliderControlResult => ({
      handled: result.handled,
      response: result.response,
      nativeDefault: result.nativeDefault,
      effects: result.controlEffects,
    });
    try {
      if (input.type === "slider-pointer" || input.type === "slider-native-pointer") {
        response = strongerEventResponse(response, hooks.dispatchPointer(input));
        if (!entry.current()) return sliderResult(response, true, "suppress");
        if (input.type === "slider-native-pointer" && input.operation === null)
          return sliderResult(response, response.type !== "ignored", "allow");
        if (
          input.type === "slider-native-pointer" &&
          (input.phase === "move" || input.phase === "enter" || input.phase === "leave")
        )
          return sliderResult(
            response,
            response.type !== "ignored",
            response.type === "prevent-default" || response.type === "consume"
              ? "suppress"
              : "allow",
          );
        const pointerOperation = input.operation;
        if (pointerOperation === null)
          return sliderResult(response, response.type !== "ignored", "allow");
        const primary = input.sample.primary && input.sample.button === 0;
        const executor = input.type === "slider-pointer" ? "shared" : "native-peer";
        if (input.phase === "down") {
          if (!primary) return sliderResult(response, response.type !== "ignored", "allow");
          const result = receive({
            type: "pointer-start",
            operation: pointerOperation,
            pointerId: input.sample.pointerId,
            executor,
          });
          if (
            input.type === "slider-pointer" &&
            !input.onThumb &&
            input.fraction !== null &&
            controller.hasOperation(pointerOperation)
          )
            this.rememberPointer(pointerOperation, input.id, input.fraction, controller);
          if (
            response.type !== "prevent-default" &&
            response.type !== "consume" &&
            executor === "shared" &&
            controller.hasOperation(pointerOperation)
          )
            hooks.requestFocus(input.id);
          return finish(result);
        }
        if (input.phase === "cancel") {
          this.retirePointer(pointerOperation);
          return finish(
            receive({
              type: "pointer-end",
              operation: pointerOperation,
              value: controller.normalizeObserved(entry.value()),
              executor,
              canceled: true,
            }),
          );
        }
        if (input.phase === "move" && input.type === "slider-pointer") {
          if (input.fraction === null)
            return sliderResult(response, response.type !== "ignored", "suppress");
          if (!controller.hasOperation(pointerOperation)) {
            this.retirePointer(pointerOperation);
            return sliderResult(response, true, "suppress");
          }
          this.rememberPointer(pointerOperation, input.id, input.fraction, controller);
          const candidate = controller.valueForFraction(input.fraction);
          if (candidate === controller.normalizeObserved(entry.value()))
            return sliderResult(response, true, "suppress");
          return finish(
            receive({
              type: "user-input",
              operation: pointerOperation,
              value: candidate,
            }),
          );
        }
        if (input.phase === "up") {
          this.retirePointer(pointerOperation);
          return finish(
            receive({
              type: "pointer-end",
              operation: pointerOperation,
              value: controller.normalizeObserved(entry.value()),
              executor,
              canceled: false,
            }),
          );
        }
      }
      if (input.type === "slider-key") {
        return finish(receive({ type: "key-start", operation: input.operation }));
      }
      if (input.type === "slider-native-input") {
        if (!controller.hasOperation(input.operation)) {
          receive({ type: "assistive-start", operation: input.operation });
          if (!controller.hasOperation(input.operation))
            return {
              ...sliderResult(response, true, "suppress"),
              effects: [
                {
                  type: "restore-native-value",
                  revision: controller.acceptedProjectionRevision,
                  value: controller.acceptedValue,
                },
              ],
            };
        }
        return finish(
          receive({
            type: "user-input",
            operation: input.operation,
            value: controller.normalizeObserved(input.observedValue),
          }),
        );
      }
      if (input.type === "slider-native-change") {
        if (!controller.hasOperation(input.operation)) {
          receive({ type: "assistive-start", operation: input.operation });
          if (!controller.hasOperation(input.operation))
            return {
              ...sliderResult(response, true, "suppress"),
              effects: [
                {
                  type: "restore-native-value",
                  revision: controller.acceptedProjectionRevision,
                  value: controller.acceptedValue,
                },
              ],
            };
        }
        return finish(
          receive({
            type: "commit",
            operation: input.operation,
            value: controller.normalizeObserved(input.observedValue),
            notification: input.notification,
          }),
        );
      }
      if (input.type === "slider-capture-result") {
        const result = receive({
          type: "capture-result",
          operation: input.operation,
          pointerId: input.pointerId,
          result: input.result,
          value: controller.normalizeObserved(entry.value()),
        });
        if (input.result === "confirmed") {
          const fraction = this.pointerFraction(input.operation, input.id);
          if (fraction !== undefined && controller.hasOperation(input.operation))
            return finish(
              controller.receive(
                {
                  type: "user-input",
                  operation: input.operation,
                  value: controller.valueForFraction(fraction),
                },
                result.response,
                shortcutConsumed,
              ),
            );
        } else this.retirePointer(input.operation);
        return finish(result);
      }
      if (input.type !== "slider-operation-cancel")
        return sliderResult(response, false, "suppress");
      this.retirePointer(input.operation);
      return finish(
        receive({
          type: "cancel",
          operation: input.operation,
          value: controller.normalizeObserved(entry.value()),
        }),
      );
    } catch (error) {
      if (input.operation !== null) this.retirePointer(input.operation);
      try {
        if (input.operation !== null) controller.cancelOperation(input.operation);
      } catch {
        // Preserve the callback or host failure that aborted delivery.
      }
      throw error;
    } finally {
      for (const [operation, pending] of this.#pointerFractions)
        if (pending.owner === controller && !controller.hasOperation(operation))
          this.#pointerFractions.delete(operation);
    }
    return sliderResult(response, false, "allow");
  }

  key(
    id: WidgetId,
    input: KeyInput,
    response: WidgetEventResponse,
    shortcutConsumed: boolean,
    hooks: MountedSliderInputHooks,
    operationAccepted?: (operation: number) => void,
  ): SliderControlResult | null {
    const owned = [
      "ArrowLeft",
      "ArrowRight",
      "ArrowUp",
      "ArrowDown",
      "PageUp",
      "PageDown",
      "Home",
      "End",
    ].includes(input.key);
    if (!owned || input.composing) return null;
    // A native peer executes keys itself, except where the shared policy
    // means something the range element cannot: Page keys under a declared
    // page step or page-stop marks (it has no page-size setting), and every
    // key under a declared scale (it steps in positions, not values). Those
    // run through the shared policy and the native default is suppressed.
    //
    // A held key's auto-repeat also runs through the shared policy, on every
    // executor: each repeat moves the value live (input), and the hold is
    // settled once, with one change, when the key is released — not one
    // change per repeat (a held arrow on a year slider was ~33 undo steps).
    // The first press settles on its own, as a tap does.
    const controller = hooks.target(id)?.controller;
    const route = keyId(id, input.key);
    const repeating = input.kind === "down" && input.repeat;
    const keyPolicy =
      controller?.ownsKeys() === true ||
      ((input.key === "PageUp" || input.key === "PageDown") &&
        controller?.pagesThroughPolicy() === true);
    const policy = repeating || keyPolicy;
    const native = hooks.keyExecutor() === "native-peer" && !policy;
    if (input.kind === "up") {
      const held = this.#held.get(route);
      if (held !== undefined) {
        this.#held.delete(route);
        // A live hold settles here. A hold whose operation already ended (a
        // focus loss settled it) leaves this key-up to the ordinary path.
        if (controller?.hasOperation(held.operation) === true) {
          this.endKey(id, input.key);
          return this.#settleHeld(id, held, response, shortcutConsumed, hooks);
        }
      }
      const operation = this.endKey(id, input.key);
      if (operation !== undefined && native) {
        try {
          hooks.prepareKey(id, operation, input.key, "up");
        } catch (error) {
          try {
            hooks.target(id)?.controller.cancelOperation(operation);
          } catch {
            // Preserve the host key-correlation failure.
          }
          throw error;
        }
      }
      return sliderResult(response, true, native ? "allow" : "suppress");
    }
    const held = this.#held.get(route);
    if (held !== undefined) {
      if (repeating && controller?.hasOperation(held.operation) === true)
        return this.#repeatHeld(id, input.key, held, response, shortcutConsumed, hooks);
      // A fresh press (or a repeat after its hold ended) while a hold is
      // still recorded: its key-up was lost (a window blur). Settle it
      // first, so its value is reported before the new operation starts.
      this.#held.delete(route);
      this.#settleHeld(id, held, response, shortcutConsumed, hooks);
    }
    if (repeating && hooks.keyExecutor() === "native-peer" && !keyPolicy) {
      // The hold takes over from the native peer's first press: end that
      // press's native correlation, as its key-up would have.
      const first = this.#keys.get(route);
      if (first !== undefined)
        try {
          hooks.prepareKey(id, first, input.key, "up");
        } catch (error) {
          this.cancelKey(id, input.key, first);
          try {
            hooks.target(id)?.controller.cancelOperation(first);
          } catch {
            // Preserve the host key-correlation failure.
          }
          throw error;
        }
    }
    const operation = this.beginKey(id, input.key);
    try {
      const started = this.receive(
        { type: "slider-key", id, operation, sample: keySample(input) },
        response,
        shortcutConsumed,
        hooks,
        operationAccepted,
      );
      const target = hooks.target(id);
      if (native) {
        try {
          hooks.prepareKey(
            id,
            operation,
            input.key,
            started.nativeDefault === "suppress" ? "cancel" : "down",
          );
        } catch (error) {
          this.cancelKey(id, input.key, operation);
          try {
            target?.controller.cancelOperation(operation);
          } catch {}
          throw error;
        }
        return started;
      }
      const candidate = target?.controller.valueForKey(input.key) ?? null;
      if (candidate === null || !target) return started;
      const current = target.controller.normalizeObserved(target.value());
      let delivered = started;
      if (candidate !== current) {
        const next = target.controller.receive(
          { type: "user-input", operation, value: candidate },
          delivered.response,
          shortcutConsumed,
        );
        delivered = mountedResult(next);
      }
      if (repeating) {
        // The first repeat of a hold: the operation stays open, settled on
        // release (#settleHeld).
        if (target.controller.hasOperation(operation))
          this.#held.set(route, { operation, moved: candidate !== current });
        return { ...delivered, nativeDefault: "suppress" };
      }
      const committed = target.controller.normalizeObserved(target.value());
      const result = mountedResult(
        target.controller.receive(
          {
            type: "commit",
            operation,
            value: committed,
            notification: candidate === current ? "none" : "change",
          },
          delivered.response,
          shortcutConsumed,
        ),
      );
      return policy ? { ...result, nativeDefault: "suppress" } : result;
    } catch (error) {
      this.cancelKey(id, input.key, operation);
      try {
        hooks.target(id)?.controller.cancelOperation(operation);
      } catch {
        // Preserve the public or mechanical key failure.
      }
      throw error;
    }
  }

  /** Settles every hold on a control before it is cut off (focus lost,
   *  disabled, hidden or suspended): its moved value is reported once, as
   *  the key's release would have. */
  settleHeldKeys(
    id: WidgetId,
    hooks: MountedSliderInputHooks,
    response: WidgetEventResponse = { type: "ignored" },
  ): void {
    const prefix = `${String(id)}:`;
    for (const [route, held] of this.#held)
      if (route.startsWith(prefix)) {
        this.#held.delete(route);
        this.#settleHeld(id, held, response, false, hooks);
      }
  }

  /** A later repeat of a held key: moves the value on the hold's operation. */
  #repeatHeld(
    id: WidgetId,
    key: string,
    held: { operation: number; moved: boolean },
    response: WidgetEventResponse,
    shortcutConsumed: boolean,
    hooks: MountedSliderInputHooks,
  ): SliderControlResult {
    const target = hooks.target(id);
    if (!target) return sliderResult(response, true, "suppress");
    try {
      const candidate = target.controller.valueForKey(key);
      const current = target.controller.normalizeObserved(target.value());
      if (candidate === null || candidate === current)
        return sliderResult(response, true, "suppress");
      held.moved = true;
      const next = mountedResult(
        target.controller.receive(
          { type: "user-input", operation: held.operation, value: candidate },
          response,
          shortcutConsumed,
        ),
      );
      return { ...next, nativeDefault: "suppress" };
    } catch (error) {
      this.#held.delete(keyId(id, key));
      this.cancelKey(id, key, held.operation);
      try {
        target.controller.cancelOperation(held.operation);
      } catch {
        // Preserve the public or mechanical key failure.
      }
      throw error;
    }
  }

  /** The held key was released: one change for the whole hold (none when
   *  the repeats moved nothing). */
  #settleHeld(
    id: WidgetId,
    held: { operation: number; moved: boolean },
    response: WidgetEventResponse,
    shortcutConsumed: boolean,
    hooks: MountedSliderInputHooks,
  ): SliderControlResult {
    const target = hooks.target(id);
    if (!target || !target.controller.hasOperation(held.operation))
      return sliderResult(response, true, "suppress");
    const result = mountedResult(
      target.controller.receive(
        {
          type: "commit",
          operation: held.operation,
          value: target.controller.normalizeObserved(target.value()),
          notification: held.moved ? "change" : "none",
        },
        response,
        shortcutConsumed,
      ),
    );
    return { ...result, nativeDefault: "suppress" };
  }

  clear(): void {
    this.#pointerFractions.clear();
    this.#keys.clear();
    this.#held.clear();
  }
}

const keyId = (id: WidgetId, key: string): string => `${String(id)}:${key}`;

const sliderResult = (
  response: WidgetEventResponse,
  handled: boolean,
  nativeDefault: "allow" | "suppress",
): SliderControlResult => ({ response, handled, nativeDefault, effects: [] });

const mountedResult = (
  result: ReturnType<MountedSliderController["receive"]>,
): SliderControlResult => ({
  handled: result.handled,
  response: result.response,
  nativeDefault: result.nativeDefault,
  effects: result.controlEffects,
});

const keySample = (
  input: KeyInput,
): Extract<SliderControlInput, { type: "slider-key" }>["sample"] => ({
  kind: input.kind,
  key: input.key,
  code: input.code,
  keyCode: input.keyCode,
  location: input.location,
  inText: input.inText,
  repeat: input.repeat,
  composing: input.composing,
  modifiers: { shift: input.shift, alt: input.alt, ctrl: input.ctrl, meta: input.meta },
});

const strongerEventResponse = (
  current: WidgetEventResponse,
  next: WidgetEventResponse,
): WidgetEventResponse => {
  if (next.type === "ignored") return current;
  if (current.type === "ignored" || current.type === next.type) return next;
  if (current.type === "consume" || next.type === "consume") return { type: "consume" };
  return { type: "consume" };
};
