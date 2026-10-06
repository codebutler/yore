// Retained assistant character capability. The renderer owns the sprite,
// animation classes, mouth canvas, and all native descendants.

import { effect, type ReadSignal } from "../../../std/signal.ts";
import { Widget } from "./widget.ts";

/**
 * The desktop assistant's animated character: a 64×64 sprite that plays
 * gestures, dozes off, and moves its mouth to a speaking waveform (Butler).
 *
 * @example
 * ```wren
 * import "gui/pictures" for AssistantCharacter
 * var buddy = AssistantCharacter.new()
 * buddy.gesture("wave")
 * buddy.asleep = true
 * System.print(buddy.asleep) //> true
 * ```
 *
 * @wren-control icon=robot-face-happy size=64x64 min=32x32 event=Click
 * @wren-category Pictures
 */
export class AssistantCharacter extends Widget {
  #asleep = false;
  #gesture: string | null = null;
  #gestureRevision = 0;
  #waveform: readonly number[] | null = null;

  /** The character, awake and still. */
  constructor() {
    super("assistant-character");
    this.w(64).h(64).relative().flexNone().cursor("pointer").ariaLabel("Assistant character");
    this.#commit();
  }

  /** Dozes off (true) or wakes up (false). */
  asleep(value = true): this {
    this.#asleep = value;
    return this.#commit();
  }

  /** Whether it is asleep. */
  isAsleep(): boolean {
    return this.#asleep;
  }

  /** Follows a signal of whether it is asleep (see `asleep`). */
  bindAsleep(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.asleep(value.get())));
  }

  /** Plays a gesture ("wave", "think", …; null: none). Re-applying the
   *  same gesture restarts its animation. */
  gesture(value: string | null): this {
    this.#gesture = value;
    this.#gestureRevision += 1;
    return this.#commit();
  }

  /** The speech waveform its mouth follows, as levels (null: silent). */
  waveform(value: readonly number[] | null): this {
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
