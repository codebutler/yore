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
    if (revision === 0) throw new EditorInputPending(first.promise);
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
      throw new EditorInputPending(layout.promise);
    });
    queue.dispatch(() => {
      changed = true;
    });
    layout.reject(reason);
    await queue.settled().catch((error) => {
      rejected = true;
      expect(error).toBe(reason);
    });
    expect(rejected).toBe(true);
    expect(changed).toBe(false);
  }
});
