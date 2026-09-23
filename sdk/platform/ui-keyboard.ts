import type {
  KeyboardRegistrationOptions,
  KeyboardTier,
  KeyDispatchResult,
  KeyHandler,
  KeyInput,
} from "./keyboard.ts";

const disposition = (suppressed: boolean, stopped: boolean): KeyDispatchResult => ({
  nativeDefault: suppressed ? "suppress" : "allow",
  propagation: stopped ? "stop" : "continue",
});

/** Independent keyboard stack; the host supplies semantic samples. */
export class UiKeyboard {
  #disposed = false;
  readonly #handlers: Record<KeyboardTier, { name: string; handler: KeyHandler }[]> = {
    global: [],
    semantic: [],
    transient: [],
  };
  push = (
    name: string,
    handler: KeyHandler,
    options: KeyboardRegistrationOptions = {},
  ): (() => void) => {
    if (this.#disposed) throw new Error("UI keyboard is disposed");
    const handlers = this.#handlers[options.tier ?? "transient"];
    const entry = { name, handler };
    handlers.push(entry);
    return () => {
      const index = handlers.indexOf(entry);
      if (index >= 0) handlers.splice(index, 1);
    };
  };
  dispatch(event: KeyInput): KeyDispatchResult {
    if (this.#disposed) return disposition(false, false);
    let consumed = false;
    let suppressed = false;
    let stopped = false;
    const sample: KeyInput = {
      ...event,
      preventDefault: () => {
        suppressed = true;
        event.preventDefault();
      },
      stopPropagation: () => {
        stopped = true;
        event.stopPropagation?.();
      },
      consume: () => {
        if (!consumed) {
          consumed = true;
          suppressed = true;
          stopped = true;
          event.consume();
        }
      },
    };
    const snapshot = (["transient", "semantic", "global"] as const).flatMap((tier) =>
      [...this.#handlers[tier]].reverse(),
    );
    for (const entry of snapshot) {
      if (!Object.values(this.#handlers).some((handlers) => handlers.includes(entry))) continue;
      if (entry.handler(sample) === true) sample.consume();
      if (consumed || stopped) return disposition(suppressed, true);
    }
    return disposition(suppressed, false);
  }
  dispose(): void {
    this.#disposed = true;
    for (const handlers of Object.values(this.#handlers)) handlers.length = 0;
  }
}
