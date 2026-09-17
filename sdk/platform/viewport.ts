/** Renderer-neutral viewport values and subscriptions. */
export interface Viewport {
  readonly width: number;
  readonly height: number;
}
export interface ViewportSource {
  read(): Viewport;
  scrollY(): number;
  subscribe(listener: () => void): () => void;
}

/** An environment can own an independent viewport service. */
export class ViewportService {
  #source: ViewportSource | null = null;
  #generation = 0;
  #stop: (() => void) | null = null;
  readonly #listeners = new Set<() => void>();

  install(source: ViewportSource): () => void {
    this.#stop?.();
    const generation = ++this.#generation;
    this.#source = source;
    this.#stop = source.subscribe(() => {
      if (generation !== this.#generation || this.#source === null) return;
      for (const listener of this.#listeners) listener();
    });
    return () => {
      if (generation !== this.#generation) return;
      this.#stop?.();
      this.#stop = null;
      this.#source = null;
    };
  }
  read(): Viewport {
    const value = this.#source?.read() ?? { width: 0, height: 0 };
    return { width: Math.max(0, value.width), height: Math.max(0, value.height) };
  }
  scrollY(): number {
    return this.#source?.scrollY() ?? 0;
  }
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }
}

// Compatibility facade for existing shell callers. Environment-owned GUI
// services will replace these global call sites during the toolkit migration.
export const shellViewport = new ViewportService();
export function viewport(): Viewport {
  return shellViewport.read();
}
export function verticalScrollOffset(): number {
  return shellViewport.scrollY();
}
export function onViewportResize(listener: () => void): () => void {
  return shellViewport.subscribe(listener);
}
