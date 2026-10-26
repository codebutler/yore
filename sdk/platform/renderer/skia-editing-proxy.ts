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
export interface EditingQueryCall {
  readonly method: EditingQuery;
  readonly args: readonly number[];
}
const preparation = new WeakMap<EditingShape, (calls: readonly EditingQueryCall[]) => void>();
const painting = new WeakMap<EditingShape, () => boolean>();
export function hasDeferredEditingGeometry(shape: EditingShape): boolean {
  return preparation.has(shape);
}
export function prefetchEditingGeometry(
  shape: EditingShape,
  calls: readonly EditingQueryCall[],
): void {
  preparation.get(shape)?.(calls);
}
export function editingPaintReady(shape: EditingShape): boolean {
  return painting.get(shape)?.() ?? true;
}
export const EDITOR_LINE_LIMIT = 16384;
export function hasLongEditorLine(value: string): boolean {
  if (value.length < EDITOR_LINE_LIMIT) return false;
  let from = 0;
  while (from < value.length) {
    const newline = value.indexOf("\n", from);
    const to = newline < 0 ? value.length : newline;
    if (to - from >= EDITOR_LINE_LIMIT) return true;
    from = to + 1;
  }
  return false;
}

/** Geometry-dependent input waits for an exact answer; paint may retain its last content. */
export class EditingGeometryPending {
  constructor(readonly ready: Promise<void>) {}
}
/** A worker exhausted its bounded retries; callers may show an explicit excerpt. */
export class EditingUnavailable extends Error {}
export async function awaitEditingGeometry<T>(
  read: () => T,
  signal?: AbortSignal,
  maxWaits = Infinity,
): Promise<T> {
  let waits = 0;
  for (;;) {
    if (signal?.aborted) throw signal.reason;
    try {
      return read();
    } catch (error) {
      if (!(error instanceof EditingGeometryPending)) throw error;
      if (waits++ >= maxWaits)
        throw new EditingUnavailable("Editor geometry is temporarily unavailable");
      if (!signal) await error.ready;
      else
        await new Promise<void>((resolve, reject) => {
          if (signal.aborted) {
            reject(signal.reason);
            return;
          }
          const abort = () => {
            signal.removeEventListener("abort", abort);
            reject(signal.reason);
          };
          signal.addEventListener("abort", abort, { once: true });
          void error.ready
            .then(resolve, reject)
            .finally(() => signal.removeEventListener("abort", abort));
        });
    }
  }
}

/** One microtask batches all geometry needed by a frame. Failures expire after
 * a bounded backoff and never become synchronous painter exceptions. */
export function editingProxy(
  metrics: Pick<EditingShape, "width" | "height">,
  query: (calls: readonly EditingQueryCall[]) => Promise<readonly EditingQueryResult[]>,
  draw: EditingShape["draw"],
  retire: () => void,
  paintReady = () => true,
): EditingShape {
  type Entry = {
    call: EditingQueryCall;
    value?: EditingQueryResult;
    pending?: EditingGeometryPending;
    resolve(): void;
  };
  const cache = new Map<string, Entry>(),
    queued = new Map<string, Entry>();
  const waiters = new Set<() => void>();
  let disposed = false,
    scheduled = false,
    failures = 0;
  const timers = new Map<ReturnType<typeof setTimeout>, () => void>();
  const flush = async () => {
    scheduled = false;
    const batch = [...queued];
    queued.clear();
    if (disposed) return;
    try {
      const values = await query(batch.map(([, entry]) => entry.call));
      if (values.length !== batch.length || values.some((value) => value === undefined))
        throw new Error("Incomplete editor geometry batch");
      failures = 0;
      batch.forEach(([, entry], i) => {
        entry.value = values[i];
        entry.pending = undefined;
        entry.resolve();
      });
    } catch {
      const retry = () => {
        for (const [key, entry] of batch) {
          if (cache.get(key) === entry) cache.delete(key);
          entry.resolve();
        }
      };
      if (disposed) return retry();
      const timer = setTimeout(
        () => {
          timers.delete(timer);
          retry();
        },
        Math.min(1000, 50 * 2 ** Math.min(failures++, 5)),
      );
      timers.set(timer, retry);
    }
  };
  const read = <K extends EditingQuery>(
    method: K,
    args: readonly number[],
  ): ReturnType<EditingShape[K]> => {
    if (disposed) throw new Error("Editing layout is disposed");
    const key = JSON.stringify([method, args]);
    let entry = cache.get(key);
    if (!entry) {
      let resolve = () => {};
      const pending = new EditingGeometryPending(
        new Promise<void>((r) => {
          resolve = () => {
            waiters.delete(resolve);
            r();
          };
          waiters.add(resolve);
        }),
      );
      entry = { call: { method, args }, pending, resolve };
      cache.set(key, entry);
      queued.set(key, entry);
      if (!scheduled) {
        scheduled = true;
        queueMicrotask(() => {
          void flush();
        });
      }
      while (cache.size > 512) {
        const oldest = cache.keys().next().value!;
        cache.delete(oldest);
      }
    }
    if (entry.pending) throw entry.pending;
    cache.delete(key);
    cache.set(key, entry);
    return entry.value as ReturnType<EditingShape[K]>;
  };
  const shape: EditingShape = {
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
      for (const [timer, retry] of timers) {
        clearTimeout(timer);
        retry();
      }
      timers.clear();
      for (const resolve of waiters) resolve();
      waiters.clear();
      cache.clear();
      queued.clear();
      retire();
    },
  };
  preparation.set(shape, (calls) => {
    for (const { method, args } of calls)
      try {
        read(method, args);
      } catch (error) {
        if (!(error instanceof EditingGeometryPending)) throw error;
      }
  });
  painting.set(shape, paintReady);
  return shape;
}
