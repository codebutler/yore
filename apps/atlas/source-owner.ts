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
