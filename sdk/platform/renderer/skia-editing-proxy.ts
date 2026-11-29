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
export type EditingQueryResponse =
  | { readonly method: "caret"; readonly value: ReturnType<EditingShape["caret"]> }
  | { readonly method: "ranges"; readonly value: ReturnType<EditingShape["ranges"]> }
  | { readonly method: "hit"; readonly value: ReturnType<EditingShape["hit"]> }
  | { readonly method: "hitRange"; readonly value: ReturnType<EditingShape["hitRange"]> }
  | {
      readonly method: "getLineMetrics";
      readonly value: ReturnType<EditingShape["getLineMetrics"]>;
    }
  | { readonly method: "intrinsic"; readonly value: ReturnType<EditingShape["intrinsic"]> }
  | { readonly method: "placeholders"; readonly value: ReturnType<EditingShape["placeholders"]> };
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
/** A deterministic limit; another attempt with the same input cannot succeed. */
export class EditingCapacity extends EditingUnavailable {}
/** A mismatched worker reply cannot answer the requested geometry. */
export class EditingProtocolError extends EditingUnavailable {}
export class EditingSelectionOverflow extends EditingCapacity {}
export async function awaitEditingGeometry<T>(
  read: () => T,
  signal?: AbortSignal,
  maxWaits = Infinity,
): Promise<T> {
  let waits = 0;
  const deadline = performance.now() + 3000;
  for (;;) {
    if (signal?.aborted) throw signal.reason;
    try {
      return read();
    } catch (error) {
      if (!(error instanceof EditingGeometryPending)) throw error;
      if (waits++ >= maxWaits)
        throw new EditingUnavailable("Editor geometry is temporarily unavailable");
      await new Promise<void>((resolve, reject) => {
        const finish = (error?: unknown) => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", abort);
          // Preserve the original native cancellation or operation failure identity for the owner.
          // oxlint-disable-next-line typescript/prefer-promise-reject-errors
          if (error !== undefined) reject(error);
          else resolve();
        };
        const abort = () => {
          finish(signal?.reason);
        };
        const timer = Number.isFinite(maxWaits)
          ? setTimeout(
              () => {
                finish(new EditingUnavailable("Editor geometry timed out"));
              },
              Math.max(0, deadline - performance.now()),
            )
          : undefined;
        if (signal?.aborted) {
          abort();
          return;
        }
        signal?.addEventListener("abort", abort, { once: true });
        void error.ready.then(
          () => {
            finish();
          },
          (error: unknown) => {
            finish(error);
          },
        );
      });
    }
  }
}

/** Bounded waits belong to rich paragraph fallback, not the plain editor. */
export function awaitRichEditingGeometry<T>(
  read: () => T,
  signal?: AbortSignal,
  maxWaits = 8,
): Promise<T> {
  return awaitEditingGeometry(read, signal, maxWaits);
}

/** One microtask batches frame geometry. Rich callers bound transient failures
 * and replace unavailable paragraphs; plain callers retain retryable paint. */
export function editingProxy(
  metrics: Pick<EditingShape, "width" | "height">,
  query: (calls: readonly EditingQueryCall[]) => Promise<readonly EditingQueryResponse[]>,
  draw: EditingShape["draw"],
  retire: () => void,
  paintReady = () => true,
  maxFailures = Infinity,
): EditingShape {
  type Entry = {
    call: EditingQueryCall;
    value?: EditingQueryResponse;
    pending?: EditingGeometryPending;
    unread: boolean;
    resolve(): void;
  };
  const cache = new Map<string, Entry>(),
    queued = new Map<string, Entry>(),
    consumed = new Map<string, Entry>();
  const waiters = new Set<() => void>();
  let disposed = false,
    scheduled = false;
  const failures = new Map<string, number>();
  let unavailable: EditingUnavailable | undefined;
  const isDisposed = () => disposed;
  const timers = new Map<ReturnType<typeof setTimeout>, () => void>();
  const releasePin = (key: string, entry: Entry) => {
    entry.unread = false;
    consumed.delete(key);
    consumed.set(key, entry);
    if (consumed.size > 512) {
      const oldest = consumed.keys().next().value;
      if (oldest === undefined) throw new Error("Editing geometry cache has no eviction candidate");
      const evicted = consumed.get(oldest);
      consumed.delete(oldest);
      if (cache.get(oldest) === evicted) cache.delete(oldest);
    }
  };
  const flush = async () => {
    scheduled = false;
    const batch = [...queued];
    queued.clear();
    if (disposed) return;
    try {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const operation = query(batch.map(([, entry]) => entry.call));
      const values = await (Number.isFinite(maxFailures)
        ? Promise.race([
            operation,
            new Promise<never>((_, reject) => {
              timeout = setTimeout(() => {
                reject(new EditingUnavailable("Editor geometry timed out"));
              }, 500);
            }),
          ]).finally(() => {
            clearTimeout(timeout);
          })
        : operation);
      const receivedValues: readonly (
        | { readonly method: EditingQuery; readonly value: unknown }
        | null
        | undefined
      )[] = values;
      if (values.length !== batch.length)
        throw new EditingProtocolError("Mismatched editor geometry batch");
      for (let i = 0; i < batch.length; i++) {
        const value = receivedValues[i];
        if (
          value == null ||
          value.method !== batch[i]?.[1].call.method ||
          value.value === undefined
        )
          throw new EditingProtocolError("Mismatched editor geometry batch");
      }
      batch.forEach(([key, entry], i) => {
        failures.delete(key);
        entry.value = values[i];
        entry.pending = undefined;
        entry.resolve();
      });
      // Awaiting consumers run in this task's promise jobs. Abandoned paint
      // prefetches lose their pin next task, so they cannot accumulate forever.
      const cleanup = setTimeout(() => {
        timers.delete(cleanup);
        for (const [key, entry] of batch)
          if (cache.get(key) === entry && entry.unread) releasePin(key, entry);
      }, 0);
      timers.set(cleanup, () => {});
    } catch (error) {
      let attempts = 0;
      for (const [key] of batch) {
        const count = (failures.get(key) ?? 0) + 1;
        failures.set(key, count);
        attempts = Math.max(attempts, count);
      }
      while (failures.size > 512) {
        const oldest = failures.keys().next().value;
        if (oldest === undefined)
          throw new Error("Editing failure cache has no eviction candidate");
        failures.delete(oldest);
      }
      if (
        error instanceof EditingCapacity ||
        error instanceof EditingProtocolError ||
        attempts >= maxFailures
      )
        unavailable =
          error instanceof EditingUnavailable
            ? error
            : new EditingUnavailable("Editor geometry is temporarily unavailable", {
                cause: error,
              });
      const retry = () => {
        for (const [key, entry] of batch) {
          if (cache.get(key) === entry) {
            cache.delete(key);
            consumed.delete(key);
          }
          entry.resolve();
        }
      };
      if (isDisposed() || unavailable) {
        retry();
        return;
      }
      const timer = setTimeout(
        () => {
          timers.delete(timer);
          retry();
        },
        Math.min(1000, 50 * 2 ** Math.min(attempts - 1, 5)),
      );
      timers.set(timer, retry);
    }
  };
  const read = (method: EditingQuery, args: readonly number[]): EditingQueryResponse => {
    if (disposed) throw new Error("Editing layout is disposed");
    if (unavailable) throw unavailable;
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
      entry = { call: { method, args }, pending, resolve, unread: true };
      cache.set(key, entry);
      queued.set(key, entry);
      if (!scheduled) {
        scheduled = true;
        queueMicrotask(() => {
          void flush();
        });
      }
    }
    // The matching geometry/input catch recognizes this non-Error pending token and retries.
    // oxlint-disable-next-line typescript/only-throw-error
    if (entry.pending) throw entry.pending;
    releasePin(key, entry);
    // A batch owns its pending/unconsumed answers until each caller reads it.
    // Evicting those answers would make a >512-call batch re-query forever.
    if (!entry.value) throw new EditingProtocolError("Missing editor geometry answer");
    return entry.value;
  };
  const caret = (offset: number, association: -1 | 0 | 1 = 0, text = false) => {
    const answer = read("caret", [offset, association, Number(text)]);
    if (answer.method !== "caret") throw new EditingProtocolError("Expected caret geometry");
    return answer.value;
  };
  const ranges = (start: number, end: number, tight = false) => {
    const answer = read("ranges", [start, end, Number(tight)]);
    if (answer.method !== "ranges") throw new EditingProtocolError("Expected range geometry");
    return answer.value;
  };
  const shape: EditingShape = {
    ...metrics,
    caret,
    ranges,
    hit: (x, y) => {
      const answer = read("hit", [x, y]);
      if (answer.method !== "hit") throw new EditingProtocolError("Expected hit geometry");
      return answer.value;
    },
    hitRange: (x, y) => {
      const answer = read("hitRange", [x, y]);
      if (answer.method !== "hitRange")
        throw new EditingProtocolError("Expected hitRange geometry");
      return answer.value;
    },
    getLineMetrics: () => {
      const answer = read("getLineMetrics", []);
      if (answer.method !== "getLineMetrics")
        throw new EditingProtocolError("Expected getLineMetrics geometry");
      return answer.value;
    },
    intrinsic: () => {
      const answer = read("intrinsic", []);
      if (answer.method !== "intrinsic")
        throw new EditingProtocolError("Expected intrinsic geometry");
      return answer.value;
    },
    placeholders: () => {
      const answer = read("placeholders", []);
      if (answer.method !== "placeholders")
        throw new EditingProtocolError("Expected placeholders geometry");
      return answer.value;
    },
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
      failures.clear();
      cache.clear();
      queued.clear();
      consumed.clear();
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
