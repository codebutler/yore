// Retained assistant character capability. The renderer owns the sprite,
// animation classes, mouth canvas, and all native descendants.

import { effect, type ReadSignal } from "../../../std/signal.ts";
import { Widget } from "./widget.ts";

export class AssistantCharacter extends Widget {
  #asleep = false;
  #gesture: string | null = null;
  #gestureRevision = 0;
  #waveform: readonly number[] | null = null;

  constructor() {
    super("assistant-character");
    this.w(64).h(64).relative().flexNone().cursor("pointer").ariaLabel("Assistant character");
    this.#commit();
  }

  asleep(value = true): this {
    this.#asleep = value;
    return this.#commit();
  }

  bindAsleep(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.asleep(value.get())));
  }

  /** Re-applying the same gesture intentionally restarts its animation. */
  gesture(value: string | null): this {
    this.#gesture = value;
    this.#gestureRevision += 1;
    return this.#commit();
  }

  waveform(value: ArrayLike<number> | null): this {
    this.#waveform = value ? Array.from(value) : null;
    return this.#commit();
  }

  #commit(): this {
    return this.content({
      assistantCharacter: {
        asleep: this.#asleep,
        gesture: this.#gesture,
        gestureRevision: this.#gestureRevision,
        waveform: this.#waveform,
      },
    });
  }
}
