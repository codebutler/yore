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
// Values are integers (frame indexes, sample counts, etc.). The component
// doesn't know about time units — convert at the boundary if you want
// seconds. setMax(0) disables interaction; we keep no-op clicks silent
// rather than letting them fire onScrub with NaN.
//
// Self-contained: root and fill are retained widgets styled with fluent
// modifiers, so the bar renders identically in light DOM or a window body
// without a stylesheet/adoption path.

import { accent, Box, Widget } from "../../sdk/gui/toolkit.ts";

export class SeekBar extends Widget {
  private readonly fillElement: Box;
  private max = 0;
  private value = 0;
  private scrubbing = false;

  constructor(
    { onScrubStart, onScrub, onScrubEnd, ariaLabel = "Seek" } = {} as {
      onScrubStart?: () => void;
      onScrub?: (v: number) => void;
      onScrubEnd?: (v: number) => void;
      ariaLabel?: string;
    },
  ) {
    super("div");
    this.relative()
      .h(12)
      .border(accent(0.4))
      .bg(accent(0.04))
      .cursor("pointer")
      .touchAction("none")
      .boxBorder();
    this.node.setAttribute("role", "slider");
    this.node.setAttribute("aria-label", ariaLabel);
    this.node.setAttribute("aria-valuemin", "0");
    this.node.setAttribute("aria-valuemax", "0");
    this.node.setAttribute("aria-valuenow", "0");

    this.fillElement = new Box()
      .absolute()
      .top(0)
      .left(0)
      .bottom(0)
      .w("0%")
      .bg(accent(0.45))
      .noPointer();
    this.child(this.fillElement);
    this.onHoverChange((hovered) => this.fillElement.bg(accent(hovered ? 0.55 : 0.45)));

    this.node.addEventListener("pointerdown", (event) => {
      if (this.max <= 0) return;
      event.preventDefault();
      try {
        this.node.setPointerCapture(event.pointerId);
      } catch {}
      this.scrubbing = true;
      this.bg(accent(0.08));
      onScrubStart?.();
      this.value = this.valueAt(event.clientX);
      this.paint();
      onScrub?.(this.value);
    });
    this.node.addEventListener("pointermove", (event) => {
      if (!this.scrubbing) return;
      this.value = this.valueAt(event.clientX);
      this.paint();
      onScrub?.(this.value);
    });
    const release = (event: PointerEvent): void => {
      if (!this.scrubbing) return;
      this.scrubbing = false;
      this.bg(accent(0.04));
      try {
        this.node.releasePointerCapture(event.pointerId);
      } catch {}
      onScrubEnd?.(this.value);
    };
    this.node.addEventListener("pointerup", release);
    this.node.addEventListener("pointercancel", release);
  }

  private paint(): void {
    const pct = this.max > 0 ? (this.value / this.max) * 100 : 0;
    this.fillElement.w(pct + "%");
    this.node.setAttribute("aria-valuenow", String(this.value));
    this.node.setAttribute("aria-valuemax", String(this.max));
  }

  private valueAt(clientX: number): number {
    const rect = this.node.getBoundingClientRect();
    if (!rect.width) return 0;
    const pct = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return Math.round(pct * this.max);
  }

  setMax(max: number): this {
    this.max = Math.max(0, max | 0);
    if (this.value > this.max) this.value = this.max;
    this.paint();
    return this;
  }

  setValue(value: number): this {
    if (this.scrubbing) return this;
    this.value = Math.max(0, Math.min(this.max, value | 0));
    this.paint();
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
