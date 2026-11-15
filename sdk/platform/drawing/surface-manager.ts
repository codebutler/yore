// Registry, complete-frame publication and readback shared by surface hosts.
import {
  registerSurface,
  unregisterSurface,
  replayPicture,
  type DrawingSurface,
  type PictureCommand,
  type PixelsSpec,
} from "./surfaces.ts";
import type { DrawingAppearance, DrawingSurfaceSize } from "./thread.ts";
import type { SurfaceOperations } from "./queued-surface-host.ts";
export interface ManagedSurface extends DrawingSurface {
  resize(size: DrawingSurfaceSize): void;
  appearance(value: DrawingAppearance): void;
  flush(): boolean;
  dispose(): void;
}
interface Entry {
  readonly surface: ManagedSurface;
  readonly read: () => PixelsSpec | null;
  readonly publish: (() => void) | null;
}
export class SurfaceManager implements SurfaceOperations {
  readonly #entries = new Map<number, Entry>();
  constructor(
    readonly trace?: (line: string) => void,
    readonly tracing: () => boolean = () => true,
  ) {}
  attach(
    id: number,
    surface: ManagedSurface,
    read: () => PixelsSpec | null,
    publish: (() => void) | null = null,
  ): void {
    try {
      if (this.#entries.get(id)?.surface !== surface) this.detachSurface(id);
      this.#entries.set(id, { surface, read, publish });
      registerSurface(id, surface);
    } catch (error) {
      this.#entries.delete(id);
      unregisterSurface(id);
      try {
        surface.dispose();
      } catch (cleanup) {
        throw new AggregateError([error, cleanup], "Surface attachment cleanup failed");
      }
      throw error;
    }
  }
  resizeSurface(id: number, size: DrawingSurfaceSize): void {
    this.#entries.get(id)?.surface.resize(size);
  }
  setSurfaceAppearance(id: number, appearance: DrawingAppearance): void {
    this.#entries.get(id)?.surface.appearance(appearance);
  }
  drawPicture(id: number, frame: number, picture: readonly PictureCommand[]): boolean {
    const entry = this.#entries.get(id);
    if (!entry) return false;
    replayPicture(entry.surface.begin(frame), picture);
    if (!entry.surface.flush()) return false;
    entry.publish?.();
    return true;
  }
  readSurface(id: number): PixelsSpec | null {
    return this.#entries.get(id)?.read() ?? null;
  }
  detachSurface(id: number): void {
    const entry = this.#entries.get(id);
    if (!entry) return;
    this.#entries.delete(id);
    unregisterSurface(id);
    entry.surface.dispose();
  }
  flushSurfaces(): number[] {
    const out: number[] = [];
    const tracing = this.trace !== undefined && this.tracing();
    const started = tracing ? performance.now() : 0;
    for (const [id, entry] of this.#entries) {
      if (!entry.surface.flush()) continue;
      entry.publish?.();
      out.push(id);
    }
    if (this.trace && tracing && out.length)
      this.trace(
        `worker: flushed ${out.join(",")} in ${(performance.now() - started).toFixed(2)} ms`,
      );
    return out;
  }
  dispose(): void {
    const errors: unknown[] = [];
    for (const id of this.#entries.keys()) {
      try {
        this.detachSurface(id);
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, "Drawing surfaces failed to dispose");
  }
}
