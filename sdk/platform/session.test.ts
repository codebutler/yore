import { fixturePromise } from "../std/testing/promise.ts";
import { expect, test } from "bun:test";
import { bindSessionHost, createSessionHost, endSession } from "./session.ts";

test("shutdown settles before reset and restart; reentry joins the first action", async () => {
  const calls: string[] = [];
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const host = createSessionHost({
    async stop() {
      calls.push("stop");
      await pending;
    },
    reset() {
      return fixturePromise(() => {
        calls.push("reset");
      });
    },
    restart(action) {
      calls.push(action);
    },
  });
  const first = host.endSession("reset");
  expect(host.endSession("restart")).toBe(first);
  await Promise.resolve();
  expect(calls).toEqual(["stop"]);
  finish();
  await first;
  expect(calls).toEqual(["stop", "reset", "reset"]);
});

test("failed shutdown or reset preserves even undefined failure and prevents restart", async () => {
  for (const phase of ["stop", "reset"]) {
    const calls: string[] = [];
    const host = createSessionHost({
      stop() {
        return fixturePromise(() => {
          calls.push("stop");
          // Retain the original failure value in this propagation/cleanup regression.
          // oxlint-disable-next-line typescript/only-throw-error
          if (phase === "stop") throw undefined;
        });
      },
      reset() {
        return fixturePromise(() => {
          calls.push("reset");
          // Retain the original failure value in this propagation/cleanup regression.
          // oxlint-disable-next-line typescript/only-throw-error
          if (phase === "reset") throw undefined;
        });
      },
      restart() {
        calls.push("restart");
      },
    });
    const result = await host.endSession("reset").then(
      () => "success",
      (error: unknown) => error,
    );
    expect(result).toBeUndefined();
    expect(calls).toEqual(phase === "stop" ? ["stop"] : ["stop", "reset"]);
  }
});

test("a retired binding cannot retire its replacement; unsupported transitions reject", async () => {
  const actions: string[] = [];
  const old = bindSessionHost({
    endSession(action) {
      return fixturePromise(() => {
        actions.push(action);
      });
    },
  });
  old();
  const release = bindSessionHost({
    endSession(action) {
      return fixturePromise(() => {
        actions.push(`new:${action}`);
      });
    },
  });
  try {
    old();
    await endSession("logoff");
    expect(actions).toEqual(["new:logoff"]);
  } finally {
    release();
  }
  {
    expect(endSession("restart")).rejects.toThrow("not available");
    await Promise.resolve();
  }
});
