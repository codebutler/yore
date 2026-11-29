import { expect, test } from "bun:test";
import { fixturePromise } from "./promise.ts";

test("a promise fixture executes eagerly", async () => {
  const trace: string[] = [];
  const pending = fixturePromise(() => {
    trace.push("body");
    return 42;
  });
  trace.push("returned");
  expect(trace).toEqual(["body", "returned"]);
  expect(await pending).toBe(42);
});

test("a synchronous fixture error becomes a rejection with the same identity", async () => {
  const failure = new Error("fixture failed");
  const pending = fixturePromise(() => {
    throw failure;
  });
  await pending.then(
    () => {
      throw new Error("Expected the fixture to reject");
    },
    (error: unknown) => {
      expect(error).toBe(failure);
    },
  );
});

test("fixtures adopt native promises and thenables through a fresh promise", async () => {
  const native = Promise.resolve(17);
  const adopted = fixturePromise(() => native);
  expect(adopted).not.toBe(native);
  expect(await adopted).toBe(17);
  const thenable: PromiseLike<number> = {
    // oxlint-disable-next-line unicorn/no-thenable -- This fixture intentionally verifies PromiseLike assimilation.
    then: (fulfilled, rejected) => Promise.resolve(23).then(fulfilled, rejected),
  };
  expect(await fixturePromise(() => thenable)).toBe(23);
});

test("fixture microtasks match an eager async body and promise adoption", async () => {
  const trace = async (useFixture: boolean, adopt: boolean) => {
    const events: string[] = [];
    const value = () => {
      events.push("body");
      return adopt ? Promise.resolve(1) : 1;
    };
    const reference = async () => value();
    const pending = useFixture ? fixturePromise(value) : reference();
    events.push("returned");
    queueMicrotask(() => {
      events.push("queued");
    });
    await pending;
    events.push("continued");
    return events;
  };
  expect(await trace(true, false)).toEqual(await trace(false, false));
  expect(await trace(true, true)).toEqual(await trace(false, true));
});
