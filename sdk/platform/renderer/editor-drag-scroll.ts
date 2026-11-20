interface Point {
  readonly x: number;
  readonly y: number;
}
interface Bounds {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** One active selection drag owns this work. Hosts scroll, hit-test the new
 * viewport, and invalidate normally; this helper never paints or edits text. */
export class EditorDragScroll<TBounds extends Bounds = Bounds> {
  #point: Point | null = null;
  #cancel: (() => void) | null = null;
  #generation = 0;
  #disposed = false;
  constructor(
    private readonly bounds: () => TBounds,
    private readonly step: (point: Point, dx: number, dy: number) => boolean,
    private readonly schedule: (callback: () => void) => () => void = (callback) => {
      const timer = setTimeout(callback, 16);
      return () => {
        clearTimeout(timer);
      };
    },
  ) {}
  #delta(point: Point) {
    const box = this.bounds();
    const speed = (coordinate: number, min: number, max: number) => {
      const distance =
        coordinate < min ? coordinate - min : coordinate > max ? coordinate - max : 0;
      return distance ? Math.sign(distance) * Math.min(40, Math.max(2, Math.abs(distance) / 3)) : 0;
    };
    return { x: speed(point.x, box.left, box.right), y: speed(point.y, box.top, box.bottom) };
  }
  update(point: Point): void {
    if (this.#disposed) return;
    const delta = this.#delta(point);
    if (!delta.x && !delta.y) {
      this.stop();
      return;
    }
    this.#point = point;
    if (!this.#cancel) this.#arm();
  }
  #arm(): void {
    const generation = this.#generation;
    const canContinue = () =>
      !this.#disposed && generation === this.#generation && this.#point !== null;
    this.#cancel = this.schedule(() => {
      if (this.#disposed || generation !== this.#generation || !this.#point) return;
      this.#cancel = null;
      const delta = this.#delta(this.#point);
      if ((!delta.x && !delta.y) || !this.step(this.#point, delta.x, delta.y)) {
        this.stop();
        return;
      }
      if (canContinue()) this.#arm();
    });
  }
  stop(): void {
    this.#generation++;
    this.#point = null;
    this.#cancel?.();
    this.#cancel = null;
  }
  dispose(): void {
    this.#disposed = true;
    this.stop();
  }
}
