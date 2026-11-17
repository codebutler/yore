import { expect, test } from "bun:test";
import { workerService, type HostWorker } from "./host-worker.ts";

function delayedWorker() {
  const listeners = new Set<() => void>();
  let finish!: () => void;
  const exited = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let terminations = 0;
  const worker: HostWorker<number, string> = {
    postMessage() {},
    onMessage() {
      return () => {};
    },
    onError() {
      return () => {};
    },
    onExit(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    terminate() {
      terminations++;
      return exited;
    },
  };
  return {
    worker,
    get terminations() {
      return terminations;
    },
    exit() {
      for (const listener of listeners) listener();
      finish();
    },
  };
}

test("unbound worker service refuses; teardown cancels immediately and awaits thread exit", async () => {
  const service = workerService<number, string>("test");
  expect(() => service.create()).toThrow("unavailable: test worker host");
  const raw = delayedWorker();
  const release = service.bind(() => raw.worker);
  const owned = service.create();
  expect(() => service.bind(() => raw.worker)).toThrow("already bound");
  // Reentrant abort handlers must share the one disposal promise.
  let reentrant: Promise<void> | null = null;
  owned.signal.addEventListener("abort", () => {
    reentrant = owned.dispose();
  });
  const disposed = owned.dispose();
  expect(owned.signal.aborted).toBe(true);
  expect(reentrant).toBe(disposed);
  expect(owned.dispose()).toBe(disposed);
  let released = false;
  const closing = release();
  void closing.then(() => {
    released = true;
  });
  expect(release()).toBe(closing);
  expect(() => service.create()).toThrow("unavailable");
  expect(() => service.bind(() => raw.worker)).toThrow("already bound");
  await Promise.resolve();
  expect(raw.terminations).toBe(1);
  expect(released).toBe(false);
  raw.exit();
  await closing;
  expect(released).toBe(true);
  const next = delayedWorker();
  const releaseNext = service.bind(() => next.worker);
  await releaseNext();
});

test("natural worker exit cancels the owning service client", async () => {
  const service = workerService<number, string>("natural exit");
  const raw = delayedWorker();
  const release = service.bind(() => raw.worker);
  const owned = service.create();
  raw.exit();
  expect(owned.signal.aborted).toBe(true);
  await release();
  expect(raw.terminations).toBe(0);
});

test("a failing worker termination still awaits the other owned threads", async () => {
  const service = workerService<number, string>("failed termination");
  const delayed = delayedWorker();
  const failing = delayedWorker();
  failing.worker.terminate = () => Promise.reject(new Error("terminate failed"));
  let creates = 0;
  const release = service.bind(() => (creates++ ? delayed.worker : failing.worker));
  service.create();
  service.create();
  let settled = false;
  const closing = release().then(
    () => {
      settled = true;
      return null;
    },
    (error: unknown) => {
      settled = true;
      return error;
    },
  );
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(settled).toBe(false);
  delayed.exit();
  const failure = await closing;
  if (!(failure instanceof AggregateError)) throw new Error("Expected retirement AggregateError");
  const errors: unknown[] = failure.errors;
  const first = errors[0];
  if (!(first instanceof Error)) throw new Error("Expected worker termination error");
  expect(first.message).toBe("terminate failed");
  expect(service.bound()).toBe(false);
  expect(() => service.bind(() => delayed.worker)).toThrow("already bound");
});
