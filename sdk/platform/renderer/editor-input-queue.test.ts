import { expect, test } from "bun:test";
import { EditorInputPending, EditorInputQueue } from "./editor-input-queue.ts";

function gate() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

test("available input is synchronous and reentrant input runs after its owner", async () => {
  const queue = new EditorInputQueue();
  const events: string[] = [];
  expect(
    queue.dispatch(() => {
      events.push("first begins");
      expect(queue.dispatch(() => events.push("nested"))).toEqual({ pending: true });
      events.push("first ends");
      return 42;
    }),
  ).toEqual({ pending: false, value: 42 });
  await queue.settled();
  expect(events).toEqual(["first begins", "first ends", "nested"]);
});

test("layout retries retain navigation, typing and clipboard order", async () => {
  const queue = new EditorInputQueue();
  const first = gate(),
    second = gate();
  let revision = 0;
  const events: string[] = [];
  const navigation = () => {
    // Exercise the pending-token retry protocol without changing its non-Error identity.
    // oxlint-disable-next-line typescript/only-throw-error
    if (revision === 0) throw new EditorInputPending(first.promise);
    // Exercise the pending-token retry protocol without changing its non-Error identity.
    // oxlint-disable-next-line typescript/only-throw-error
    if (revision === 1) throw new EditorInputPending(second.promise);
    events.push("navigate");
  };
  expect(queue.dispatch(navigation)).toEqual({ pending: true });
  queue.dispatch(() => events.push("type"));
  queue.dispatch(() => events.push("copy current selection"));
  queue.dispatch(() => events.push("paste"));
  revision = 1;
  first.resolve();
  await Promise.resolve();
  expect(events).toEqual([]);
  revision = 2;
  second.resolve();
  await queue.settled();
  expect(events).toEqual(["navigate", "type", "copy current selection", "paste"]);
  expect(queue.pending).toBe(false);
});

test("closing cancels undelivered actions but awaits the layout lifetime", async () => {
  const queue = new EditorInputQueue();
  const layout = gate();
  let ready = false,
    committed = 0,
    retired = false;
  queue.dispatch(() => {
    // Exercise the pending-token retry protocol without changing its non-Error identity.
    // oxlint-disable-next-line typescript/only-throw-error
    if (!ready) throw new EditorInputPending(layout.promise);
    committed++;
  });
  queue.dispatch(() => committed++);
  queue.dispose();
  const retirement = queue.settled().then(() => {
    retired = true;
  });
  await Promise.resolve();
  expect(retired).toBe(false);
  ready = true;
  layout.resolve();
  await retirement;
  expect(committed).toBe(0);
  expect(() => queue.dispatch(() => {})).toThrow("disposed");
});

test("deferred failures retain identity and stop later edits", async () => {
  for (const reason of [undefined, { layout: "failed" }]) {
    const queue = new EditorInputQueue();
    const layout = gate();
    let changed = false,
      rejected = false;
    queue.dispatch(() => {
      // Exercise the pending-token retry protocol without changing its non-Error identity.
      // oxlint-disable-next-line typescript/only-throw-error
      throw new EditorInputPending(layout.promise);
    });
    queue.dispatch(() => {
      changed = true;
    });
    layout.reject(reason);
    await queue.settled().catch((error: unknown) => {
      rejected = true;
      expect(error).toBe(reason);
    });
    expect(rejected).toBe(true);
    expect(changed).toBe(false);
  }
});

test("queued results read after navigation and before subsequent input", async () => {
  const queue = new EditorInputQueue();
  const ordering = gate();
  let ready = false;
  let selection = 4;
  queue.dispatch(() => {
    // Exercise the pending-token retry protocol without changing its non-Error identity.
    // oxlint-disable-next-line typescript/only-throw-error
    if (!ready) throw new EditorInputPending(ordering.promise);
    selection = 6;
  });
  const copied = queue.result(() => selection);
  queue.dispatch(() => {
    selection = 7;
  });
  ready = true;
  ordering.resolve();
  expect(await copied).toBe(6);
  await queue.settled();
  expect(selection).toBe(7);
});

test("queued results retry only before effects and fail with the original reason", async () => {
  for (const reason of [undefined, { worker: "failed" }]) {
    const queue = new EditorInputQueue();
    const ordering = gate();
    let reads = 0;
    queue.dispatch(() => {
      // Exercise the pending-token retry protocol without changing its non-Error identity.
      // oxlint-disable-next-line typescript/only-throw-error
      throw new EditorInputPending(ordering.promise);
    });
    const result = queue
      .result(() => ++reads)
      .then(
        (value) => ({ ok: true, value }),
        (error: unknown) => ({ ok: false, error }),
      );
    ordering.reject(reason);
    expect(await result).toEqual({ ok: false, error: reason });
    expect(reads).toBe(0);
    await queue.settled().catch((error: unknown) => {
      expect(error).toBe(reason);
    });
  }
});

test("close rejects undelivered results while retirement still awaits active work", async () => {
  const queue = new EditorInputQueue();
  const ordering = gate();
  queue.dispatch(() => {
    // Exercise the pending-token retry protocol without changing its non-Error identity.
    // oxlint-disable-next-line typescript/only-throw-error
    throw new EditorInputPending(ordering.promise);
  });
  const result = queue
    .result(() => "must not read")
    .then(
      (value) => ({ ok: true, value }),
      (error: unknown) => ({ ok: false, error }),
    );
  queue.dispose();
  expect(await result).toMatchObject({ ok: false, error: { name: "AbortError" } });
  let settled = false;
  const retirement = queue.settled().then(() => {
    settled = true;
  });
  await Promise.resolve();
  expect(settled).toBe(false);
  ordering.resolve();
  await retirement;
  expect(settled).toBe(true);
});

test("a result attempt can suspend and a later result failure stops queued edits", async () => {
  const queue = new EditorInputQueue();
  const ordering = gate();
  let ready = false;
  let edits = 0;
  const first = queue.result(() => {
    // Exercise the pending-token retry protocol without changing its non-Error identity.
    // oxlint-disable-next-line typescript/only-throw-error
    if (!ready) throw new EditorInputPending(ordering.promise);
    return 42;
  });
  const failure = { read: "failed" };
  const second = queue
    .result(() => {
      // Preserve the deliberately non-Error failure identity asserted by this oracle.
      // oxlint-disable-next-line typescript/only-throw-error
      throw failure;
    })
    .catch((error: unknown) => error);
  queue.dispatch(() => {
    edits++;
  });
  ready = true;
  ordering.resolve();
  expect(await first).toBe(42);
  expect(await second).toBe(failure);
  expect(edits).toBe(0);
  await queue.settled().catch((error: unknown) => {
    expect(error).toBe(failure);
  });
});
