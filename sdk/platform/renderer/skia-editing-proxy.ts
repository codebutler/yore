import type { SkiaParagraphText } from "./skia-paragraph.ts";

export type EditingShape = ReturnType<SkiaParagraphText["editingLayout"]>;
export type EditingQuery =
  | "caret"
  | "ranges"
  | "hit"
  | "hitRange"
  | "getLineMetrics"
  | "intrinsic"
  | "placeholders";
export type EditingQueryResult = ReturnType<EditingShape[EditingQuery]>;

/** Exact geometry is pending on the existing text worker. Input is replayed
 * after this promise settles; provisional glyph coordinates are never used. */
export class EditingGeometryPending {
  constructor(readonly ready: Promise<void>) {}
}

export async function awaitEditingGeometry<T>(read: () => T): Promise<T> {
  for (;;) {
    try {
      return read();
    } catch (error) {
      if (!(error instanceof EditingGeometryPending)) throw error;
      await error.ready;
    }
  }
}

/** Bounded geometry cache for a worker-owned paragraph. The renderer's input
 * queue retries a synchronous query after its exact answer arrives. */
export function editingProxy(
  metrics: Pick<EditingShape, "width" | "height">,
  query: (method: EditingQuery, args: readonly number[]) => Promise<EditingQueryResult>,
  draw: EditingShape["draw"],
  retire: () => void,
): EditingShape {
  const cache = new Map<
    string,
    {
      value?: EditingQueryResult;
      pending?: EditingGeometryPending;
      error?: unknown;
      failed?: boolean;
    }
  >();
  let disposed = false;
  const read = <K extends EditingQuery>(
    method: K,
    args: readonly number[],
  ): ReturnType<EditingShape[K]> => {
    if (disposed) throw new Error("Editing layout is disposed");
    const key = JSON.stringify([method, args]);
    let entry = cache.get(key);
    if (!entry) {
      entry = {};
      cache.set(key, entry);
      const target = entry;
      target.pending = new EditingGeometryPending(
        query(method, args).then(
          (value) => {
            target.value = value;
            target.pending = undefined;
          },
          (error) => {
            target.failed = true;
            target.error = error;
            target.pending = undefined;
          },
        ),
      );
      while (cache.size > 512) cache.delete(cache.keys().next().value!);
    }
    if (entry.pending) throw entry.pending;
    if (entry.failed) throw entry.error;
    cache.delete(key);
    cache.set(key, entry);
    return entry.value as ReturnType<EditingShape[K]>;
  };
  return {
    ...metrics,
    caret: (offset, association = 0, text = false) =>
      read("caret", [offset, association, Number(text)]),
    ranges: (start, end, tight = false) => read("ranges", [start, end, Number(tight)]),
    hit: (x, y) => read("hit", [x, y]),
    hitRange: (x, y) => read("hitRange", [x, y]),
    getLineMetrics: () => read("getLineMetrics", []),
    intrinsic: () => read("intrinsic", []),
    placeholders: () => read("placeholders", []),
    draw: (canvas, x, y) => {
      if (!disposed) draw(canvas, x, y);
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      cache.clear();
      retire();
    },
  };
}
