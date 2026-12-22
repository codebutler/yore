// A program's window while it is resized: pulled by an edge, or on its way to
// the whole screen and back. The window shows the size the program has drawn,
// never the one it is still being asked for, so its frame and its picture
// change in the same frame. What the pointer or the animation wants is only
// told to the program.

import type { WindowResizeEdge } from "../../../sdk/platform/renderer/window-resize.ts";

export interface PaceSize {
  readonly width: number;
  readonly height: number;
}

export interface PaceRect extends PaceSize {
  readonly left: number;
  readonly top: number;
}

/** How long a program that draws no other size holds its window back. Then the
 *  window goes ahead without it. */
export const STALL_MS = 1000;
/** How far from the size it was asked for a program's own choice may be: a
 *  terminal draws whole characters. Its window waits for no more than that. */
const CHOICE = 32;
/** How long an animation waits for a picture so little different from the one
 *  there is that the program may not draw it. */
export const ARRIVE_MS = 100;
/** How long a program's own choice of a size must hold before it is taken for
 *  the answer to the last one. */
export const ANSWER_MS = 120;
/** How long the last size may still come after one asked for on the way. */
export const LATE_MS = 1000;

export interface PaceHost {
  /** Where the window is. */
  frame(): PaceRect;
  setFrame(frame: PaceRect): void;
  /** Tells the program the size of its window; `passing`: it goes on. */
  tell(size: PaceSize, passing: boolean): void;
  /** The program has drawn the size its window keeps, or another it chose:
   *  `false` when that is not the one asked for last. */
  done(asked: boolean): void;
  stalled?(): void;
}

const near = (a: PaceSize, b: PaceSize) =>
  Math.abs(a.width - b.width) <= CHOICE && Math.abs(a.height - b.height) <= CHOICE;
const same = (a: PaceSize, b: PaceSize) => a.width === b.width && a.height === b.height;

export class FramePace {
  /** What was asked since the size it has drawn, that one first. */
  readonly #asks: { readonly size: PaceSize; readonly frame: PaceRect }[];
  #edge: WindowResizeEdge | null = null;
  #wanted: PaceRect | null = null;
  #askedAt = 0;
  /** It has drawn since it was asked last. */
  #answered = true;
  /** The window for the picture there is; none until one was drawn. */
  #shown: PaceRect | null = null;
  #ahead = false;
  #stall: ReturnType<typeof setTimeout> | undefined;
  #settle: ReturnType<typeof setTimeout> | undefined;
  ended = false;

  constructor(
    private readonly host: PaceHost,
    private picture: PaceSize,
    /** How much larger the window is than its picture. */
    readonly chrome: PaceSize,
  ) {
    this.#asks = [{ size: picture, frame: host.frame() }];
  }

  /** The edge it is pulled by; null: it is on its way by itself. */
  get edge(): WindowResizeEdge | null {
    return this.#edge;
  }

  /** The size wanted last, as the program was told it. */
  get wanted(): PaceSize | null {
    return this.#wanted && this.#room(this.#wanted);
  }

  /** The window is to be at `wanted`, by `edge` when it is pulled: where it is
   *  until the program has drawn that. */
  ask(wanted: PaceRect, edge: WindowResizeEdge | null): { frame: PaceRect; waiting: boolean } {
    const size = this.#room(wanted);
    this.#edge = edge;
    if (!this.#wanted || !same(this.#room(this.#wanted), size)) {
      this.#asks.push({ size, frame: wanted });
      this.#askedAt = performance.now();
      this.#answered = false;
      this.host.tell(size, true);
      if (!same(size, this.picture) && !this.#ahead)
        this.#stall ??= setTimeout(() => {
          this.#stall = undefined;
          const room = this.wanted;
          if (!room || near(room, this.picture)) return;
          this.#ahead = true;
          this.host.stalled?.();
          if (this.#edge && this.#wanted) this.host.setFrame(this.#wanted);
        }, STALL_MS);
    }
    this.#wanted = wanted;
    const arrived = same(size, this.picture);
    if (arrived || this.#ahead) return { frame: wanted, waiting: false };
    return {
      frame: this.#shown ?? this.host.frame(),
      waiting:
        !this.#answered &&
        performance.now() - this.#askedAt < (near(size, this.picture) ? ARRIVE_MS : STALL_MS),
    };
  }

  /** The program drew again, at the size it had. */
  alive(): void {
    // One that keeps its size says no more than this. While its window is
    // pulled it answers nothing: it may be busy with what it had to draw.
    if (this.ended && this.#settle === undefined) this.#await(true);
  }

  /** The program has drawn a picture of another size. */
  drew(size: PaceSize): void {
    clearTimeout(this.#stall);
    this.#stall = undefined;
    this.#ahead = false;
    this.#answered = true;
    this.picture = size;
    // The ask it answers: that size, or the nearest when it chose its own (a
    // terminal draws whole characters).
    let nearest = -1;
    let least = Infinity;
    this.#asks.forEach((ask, index) => {
      const off = Math.abs(ask.size.width - size.width) + Math.abs(ask.size.height - size.height);
      if (off > least) return;
      least = off;
      nearest = index;
    });
    const answered = this.#asks[nearest];
    if (nearest > 0) this.#asks.splice(0, nearest);
    const width = size.width + this.chrome.width;
    const height = size.height + this.chrome.height;
    if (this.#edge) {
      // The edges that are not pulled stay where they are.
      const at = this.host.frame();
      this.#shown = {
        left: this.#edge.x < 0 ? at.left + at.width - width : at.left,
        top: this.#edge.y < 0 ? at.top + at.height - height : at.top,
        width,
        height,
      };
      this.host.setFrame(this.#shown);
    } else if (answered)
      this.#shown = { left: answered.frame.left, top: answered.frame.top, width, height };
    if (this.ended) this.#await(least === 0);
  }

  /** The window has the size it keeps. */
  end(): void {
    if (this.ended || !this.#wanted) return;
    this.ended = true;
    const size = this.#room(this.#wanted);
    this.host.tell(size, false);
    // One that has drawn nothing since is still to answer, however long.
    if (this.#shown || same(size, this.picture))
      this.#await(this.#asks.some((ask) => same(ask.size, this.picture)));
  }

  /** The window is at `frame` already, and keeps it. */
  settle(frame: PaceRect): void {
    this.#wanted = frame;
    this.end();
  }

  dispose(): void {
    clearTimeout(this.#stall);
    clearTimeout(this.#settle);
  }

  #await(passed: boolean): void {
    clearTimeout(this.#settle);
    if (this.#wanted && same(this.#room(this.#wanted), this.picture)) {
      this.dispose();
      this.host.done(true);
      return;
    }
    this.#settle = setTimeout(
      () => {
        this.dispose();
        this.host.done(false);
      },
      passed ? LATE_MS : ANSWER_MS,
    );
  }

  #room(frame: PaceSize): PaceSize {
    return {
      width: Math.max(1, Math.round(frame.width - this.chrome.width)),
      height: Math.max(1, Math.round(frame.height - this.chrome.height)),
    };
  }
}
