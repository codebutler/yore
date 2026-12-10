// Shared seek-bar component. Same pattern Amp has used for its track
// progress bar — a thin track with a pointer-driven fill, pointer-capture
// scrubbing, and three lifecycle callbacks so the host can pause/preview/
// commit how it likes.
//
//   const seek = createSeekBar({
//     onScrubStart() { paused = isPlaying; pause(); },
//     onScrub(v)    { renderFrame(v); },                // preview while dragging
//     onScrubEnd(v) { commitFrame(v); if (paused) play(); },
//   });
//   container.child(seek);
//   seek.setMax(frames.length - 1);
//   seek.setValue(currentFrame);  // ignored while user is scrubbing
//
// Values use caller-defined units (frame indexes, seconds, etc.), with a
// default scrub step of 1. setMax(0) disables interaction; we keep no-op clicks silent
// rather than letting them fire onScrub with NaN.
//
// Self-contained: root and fill are retained widgets styled with fluent
// modifiers, so the bar renders identically in light DOM or a window body
// without a stylesheet/adoption path.

import { Style } from "./internal/style.ts";
import { Box } from "./internal/widgets/box.ts";
import { Widget, accentColor as accent, type DragSample } from "./internal/widgets/widget.ts";

export class SeekBar extends Widget {
  private readonly fillElement: Box;
  private max = 0;
  private value = 0;
  private scrubbing = false;
  private readonly step: number;
  private readonly formatValue?: (value: number, max: number) => string;

  constructor(
    { onScrubStart, onScrub, onScrubEnd, ariaLabel = "Seek", step = 1, formatValue } = {} as {
      onScrubStart?: () => void;
      onScrub?: (v: number) => void;
      onScrubEnd?: (v: number) => void;
      ariaLabel?: string;
      /** Scrub increment in the caller's units; defaults to 1. */
      step?: number;
      /** Accessible value text, refreshed during playback and pointer scrubbing. */
      formatValue?: (value: number, max: number) => string;
    },
  ) {
    super("box");
    this.step = Number.isFinite(step) && step > 0 ? step : 1;
    this.formatValue = formatValue;
    this.relative()
      .h(12)
      .border(accent(0.4))
      .paintBackground(accent(0.04))
      .cursor("pointer")
      .ownsTouch()
      .boxBorder();
    this.semantics({
      role: "slider",
      label: ariaLabel,
      orientation: "horizontal",
      valueMin: 0,
      valueMax: 0,
      valueNow: 0,
    });

    this.fillElement = new Box()
      .absolute()
      .top(0)
      .left(0)
      .bottom(0)
      .w("0%")
      .background(accent(0.45))
      .noPointer();
    this.fillElement.parentHover(new Style().background(accent(0.55)));
    this.child(this.fillElement).onDrag((event) => {
      if (event.phase === "start") {
        if (this.max <= 0) return { type: "ignored" };
        this.scrubbing = true;
        this.paintBackground(accent(0.08));
        onScrubStart?.();
        this.updateFromDrag(event);
        onScrub?.(this.value);
        return { type: "prevent-default" };
      }
      if (!this.scrubbing) return { type: "ignored" };
      if (event.phase === "move") {
        this.updateFromDrag(event);
        onScrub?.(this.value);
        return { type: "prevent-default" };
      }
      this.scrubbing = false;
      this.paintBackground(accent(0.04));
      onScrubEnd?.(this.value);
      return { type: "consume" };
    });
    this.syncValue();
  }

  private syncValue(): void {
    const pct = this.max > 0 ? (this.value / this.max) * 100 : 0;
    this.fillElement.w(String(pct) + "%");
    this.semantics({
      valueNow: this.value,
      valueMax: this.max,
      valueText: this.formatValue?.(this.value, this.max),
    });
  }

  private updateFromDrag(event: DragSample): void {
    this.value = this.valueAt(event.clientX, event.bounds.left, event.bounds.width);
    this.syncValue();
  }

  private valueAt(clientX: number, left: number, width: number): number {
    if (!width) return 0;
    const pct = Math.max(0, Math.min(1, (clientX - left) / width));
    return Math.min(this.max, Math.round((pct * this.max) / this.step) * this.step);
  }

  setMax(max: number): this {
    this.max = Number.isFinite(max) ? Math.max(0, max) : 0;
    if (this.value > this.max) this.value = this.max;
    this.syncValue();
    return this;
  }

  /** The value the bar's far end stands for (0: no range, so it takes no clicks). */
  getMax(): number {
    return this.max;
  }

  setValue(value: number): this {
    if (this.scrubbing) return this;
    this.value = Number.isFinite(value) ? Math.max(0, Math.min(this.max, value)) : 0;
    this.syncValue();
    return this;
  }

  getValue(): number {
    return this.value;
  }

  isScrubbing(): boolean {
    return this.scrubbing;
  }
}

export function createSeekBar(options?: ConstructorParameters<typeof SeekBar>[0]): SeekBar {
  return new SeekBar(options);
}
