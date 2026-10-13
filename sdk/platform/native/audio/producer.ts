/** A finite PCM stream's lifetime. The caller supplies samples and pumps it;
 * SDL owns consumption. Cancellation closes immediately without completing. */
export class PcmProducer {
  private finished = false;
  private closed = false;
  private drainedAt: number | null = null;

  constructor(
    private readonly player: {
      queuedFrames(): number;
      flush(): void;
      close(): void;
    },
    private readonly detach: () => void,
    private readonly now = () => performance.now(),
  ) {}

  finish(): void {
    if (this.closed || this.finished) return;
    this.player.flush();
    this.finished = true;
  }

  /** Returns true exactly once, after closing a naturally completed stream. */
  pump(): boolean {
    if (this.closed || !this.finished) return false;
    if (this.player.queuedFrames()) {
      this.drainedAt = null;
      return false;
    }
    this.drainedAt ??= this.now();
    // SDL's input cursor can precede physical presentation by a device quantum.
    if (this.now() - this.drainedAt < 100) return false;
    this.close();
    return true;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    const failures: unknown[] = [];
    try {
      this.detach();
    } catch (error) {
      failures.push(error);
    }
    try {
      this.player.close();
    } catch (error) {
      failures.push(error);
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, "PCM producer cleanup failed");
  }
}
