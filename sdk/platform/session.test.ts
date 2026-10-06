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
    async reset() {
      calls.push("reset");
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
      async stop() {
        calls.push("stop");
        if (phase === "stop") throw undefined;
      },
      async reset() {
        calls.push("reset");
        if (phase === "reset") throw undefined;
      },
      restart() {
        calls.push("restart");
      },
    });
    const result = await host.endSession("reset").then(
      () => "success",
      (error) => error,
    );
    expect(result).toBeUndefined();
    expect(calls).toEqual(phase === "stop" ? ["stop"] : ["stop", "reset"]);
  }
});

test("a retired binding cannot retire its replacement; unsupported transitions reject", async () => {
  const actions: string[] = [];
  const old = bindSessionHost({
    async endSession(action) {
      actions.push(action);
    },
  });
  old();
  const release = bindSessionHost({
    async endSession(action) {
      actions.push(`new:${action}`);
    },
  });
  try {
    old();
    await endSession("logoff");
    expect(actions).toEqual(["new:logoff"]);
  } finally {
    release();
  }
  await expect(endSession("restart")).rejects.toThrow("not available");
});
