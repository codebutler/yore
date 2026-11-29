// source-owner.ts — who ends a map dataset's streamed source (a street
// disc's worker, street-source.ts). The map engine (map-canvas.ts) holds one
// owner and routes every path a dataset leaves by through it: a new dataset
// shown (an edition switch, each Play beat, Compare's swap), a loaded one
// never shown (its load was superseded), and the engine's own teardown on
// quit. Pure and headless.

/** A source that may hold something to end (a PMTiles source holds nothing). */
export interface OwnedSource {
  dispose?(): void;
}

export interface SourceOwner<S extends OwnedSource> {
  /** `next` is now shown: the source shown before it is ended, unless it is the same one. */
  show(next: S | undefined): void;
  /** A loaded source that will not be shown is ended (never the one shown). */
  discard(source: S | undefined): void;
  /** The engine is gone: the shown source is ended, and any shown or discarded later too. */
  end(): void;
}

export function createSourceOwner<S extends OwnedSource>(): SourceOwner<S> {
  let shown: S | undefined;
  let ended = false;
  return {
    show(next) {
      if (shown && shown !== next) shown.dispose?.();
      shown = next;
      if (ended) this.end();
    },
    discard(source) {
      if (source && (ended || source !== shown)) source.dispose?.();
    },
    end() {
      ended = true;
      shown?.dispose?.();
      shown = undefined;
    },
  };
}

/**
 * Who ends a map's streamed overlays (a history disc's worker,
 * history-source.ts). Overlays are a list per dataset, and a dataset loaded
 * while an overlay is shown reuses its source (data-source.ts
 * `attachOverlays`'s `reuse`), so one source may pass from dataset to
 * dataset: it is ended only when no shown list holds it.
 */
export interface SourceSetOwner<S extends OwnedSource> {
  /** `next` is now the shown list: every source shown before and not in it is ended. */
  show(next: readonly S[]): void;
  /** Loaded sources that will not be shown are ended (never one shown). */
  discard(sources: readonly S[]): void;
  /** The engine is gone: every shown source is ended, and any shown or discarded later too. */
  end(): void;
}

export function createSourceSetOwner<S extends OwnedSource>(): SourceSetOwner<S> {
  let shown = new Set<S>();
  let ended = false;
  return {
    show(next) {
      const keep = new Set(next);
      for (const s of shown) if (!keep.has(s)) s.dispose?.();
      shown = keep;
      if (ended) this.end();
    },
    discard(sources) {
      for (const s of sources) if (ended || !shown.has(s)) s.dispose?.();
    },
    end() {
      ended = true;
      for (const s of shown) s.dispose?.();
      shown = new Set();
    },
  };
}
