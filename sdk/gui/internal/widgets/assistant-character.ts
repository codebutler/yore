import { effect, type ReadSignal } from "../../../std/signal.ts";
import { Color } from "../../../std/color.ts";
import { Widget } from "./widget.ts";
import { Box } from "./box.ts";
import { Icon } from "./icon.ts";
import { Text } from "./text.ts";
import { VectorCanvas } from "./vector-canvas.ts";
import { mouthEnvelope } from "./assistant-mouth.ts";
import { CHARACTER_GESTURES, type AssistantGesture } from "./assistant-character-motion.ts";
export type { AssistantGesture } from "./assistant-character-motion.ts";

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
  #waveform: number[] | null = null;
  readonly #face = new Box().w(64).h(64).relative().transformOrigin(0.5, 0.9);
  readonly #icon = new Icon("robot").w(64).h(64).block();
  readonly #mouth = new VectorCanvas()
    .absolute()
    .left(19)
    .top(21)
    .w(25)
    .h(15)
    .flexNone()
    .pointerEnabled(false);
  readonly #zzz = new Text("zZz")
    .absolute()
    .left(46)
    .top(2)
    .font("ui")
    .size(13)
    .letterSpacing(0.1)
    .foreground(Color.foreground.withOpacity(0.8))
    .pointerEnabled(false)
    .hidden();

  /** The character, awake and still. */
  constructor() {
    super("box");
    this.w(64)
      .h(64)
      .relative()
      .flexNone()
      .cursor("pointer")
      .semantics({ label: "Assistant character" });
    this.child(this.#face.child(this.#icon).child(this.#mouth).child(this.#zzz));
    this.waveform(null);
  }

  /** Dozes off (true) or wakes up (false). */
  asleep(value = true): this {
    this.#asleep = value;
    this.#icon.opacity(value ? 0.55 : 1);
    this.#mouth.opacity(value ? 0.55 : 1);
    this.#zzz.hidden(!value);
    return this;
  }

  /** Whether it is asleep. */
  isAsleep(): boolean {
    return this.#asleep;
  }

  /** Follows a signal of whether it is asleep. */
  bindAsleep(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.asleep(value.get())));
  }

  /** Plays a gesture; null stops it. Repeating the gesture restarts it. */
  gesture(value: AssistantGesture | null): this {
    if (value === null) this.#face.stopKeyframes();
    else this.#face.keyframes(CHARACTER_GESTURES[value]);
    return this;
  }

  /** The unsigned byte speech waveform its mouth follows (null: silent). */
  waveform(value: readonly number[] | null): this {
    this.#waveform = value === null ? null : [...value];
    // One pixel of scene padding preserves the outline beyond the mouth's bounds.
    this.#mouth.scene({
      appearance: "plain",
      width: 25,
      height: 15,
      overlay: [],
      content: [
        {
          kind: "path",
          closed: true,
          rings: [mouthEnvelope(value).map(({ x, y }) => ({ x: x + 1, y: y + 1 }))],
          paint: { type: "solid", color: Color.window },
          stroke: { color: Color.accent, width: 1 },
        },
      ],
    });
    return this;
  }

  /** The speech waveform its mouth follows, or null while it is silent. */
  getWaveform(): number[] | null {
    return this.#waveform === null ? null : [...this.#waveform];
  }
}
