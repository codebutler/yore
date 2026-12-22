// Renderer-neutral viewport values and subscriptions.

/** How far in from each edge of the viewport the host's own chrome or the
 *  display's shape (a status bar, a notch, rounded corners, a home
 *  indicator) leaves the screen to the desktop, in viewport units. The
 *  desktop draws its wallpaper under it and keeps its windows and bars out. */
export interface SafeAreaInsets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export const NO_SAFE_AREA: SafeAreaInsets = Object.freeze({ top: 0, right: 0, bottom: 0, left: 0 });

/** Finite, non-negative insets (zeros for a host that reports none). */
export function normalizeSafeArea(value: SafeAreaInsets | undefined): SafeAreaInsets {
  if (!value) return NO_SAFE_AREA;
  const side = (n: number) => (Number.isFinite(n) && n > 0 ? n : 0);
  return Object.freeze({
    top: side(value.top),
    right: side(value.right),
    bottom: side(value.bottom),
    left: side(value.left),
  });
}

export function sameSafeArea(a: SafeAreaInsets | undefined, b: SafeAreaInsets | undefined) {
  const x = normalizeSafeArea(a);
  const y = normalizeSafeArea(b);
  return x.top === y.top && x.right === y.right && x.bottom === y.bottom && x.left === y.left;
}

export interface Viewport {
  readonly width: number;
  readonly height: number;
  /** The host's safe area; absent means none. */
  readonly safeArea?: SafeAreaInsets;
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
  /** The host's safe area (zeros for none); a change is heard through
   *  `subscribe`, as a size change is. */
  safeArea(): SafeAreaInsets {
    return normalizeSafeArea(this.#source?.read().safeArea);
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
export function viewportSafeArea(): SafeAreaInsets {
  return shellViewport.safeArea();
}
export function verticalScrollOffset(): number {
  return shellViewport.scrollY();
}
export function onViewportResize(listener: () => void): () => void {
  return shellViewport.subscribe(listener);
}
