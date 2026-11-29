import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transform } from "../../../../../vendor/sucrase/sucrase.mjs";
import { required } from "../../../../std/testing/required.ts";

// Exercise the actual callback bodies without loading packages or starting a
// WASI process. The only injected ports are their existing host dependencies.
const { code } = transform(readFileSync(new URL("./sh-session.ts", import.meta.url), "utf8"), {
  transforms: ["typescript"],
  disableESTransforms: true,
});

function callback(worker: "w" | "worker", bindings: Record<string, unknown>) {
  const pattern = new RegExp(`${worker}\\.onmessage = ([\\s\\S]*?);\\n\\s*${worker}\\.onerror`);
  const expression = required(pattern.exec(code)?.[1], "ash installs its message callback");
  const handler: unknown = runInNewContext(`(${expression})`, { Uint8Array, ...bindings });
  if (typeof handler !== "function") throw new Error("Expected ash callback");
  return (data: unknown) => {
    Reflect.apply(handler, undefined, [new MessageEvent("message", { data })]);
  };
}

for (const worker of ["w", "worker"] as const) {
  test(`${worker} admits current byte/status messages and ignores malformed envelopes`, () => {
    const calls: unknown[][] = [];
    const bytes = new Uint8Array([0, 128, 255]);
    const send = callback(worker, {
      service() {
        calls.push(["service"]);
      },
      servicer: {
        service() {
          calls.push(["service"]);
        },
      },
      observeHostCompletion(value: unknown) {
        calls.push(["observed", value]);
      },
      gatedEmit(value: unknown) {
        calls.push(["stdout", value]);
      },
      emitData(value: Uint8Array) {
        calls.push(["output", value]);
      },
      done(value: number) {
        calls.push(["done", value]);
      },
      worker: {
        terminate() {
          calls.push(["terminate"]);
        },
      },
      enc: new TextEncoder(),
    });
    for (const malformed of [
      null,
      undefined,
      1,
      "go",
      {},
      { t: "other" },
      { t: "out", b: "bytes" },
      { t: "err" },
      { t: "exit", code: "0" },
    ])
      send(malformed);
    expect(calls).toEqual([]);
    send({ t: "go" });
    expect(calls[0]).toEqual(["service"]);
    calls.length = 0;
    send({ t: "out", b: bytes });
    send({ t: "err", b: bytes });
    expect(calls).toEqual([
      [worker === "w" ? "stdout" : "output", bytes],
      ["output", bytes],
    ]);
    expect(calls[0]?.[1]).toBe(bytes);
    calls.length = 0;
    send({ t: "exit", code: 7 });
    if (worker === "w") expect(calls).toEqual([["done", 7]]);
    else {
      const output = calls[0]?.[1];
      if (!(output instanceof Uint8Array)) throw new Error("Expected terminal output bytes");
      expect(new TextDecoder().decode(output)).toBe("\r\n[ash exited 7]\r\n");
      expect(calls.slice(1)).toEqual([["terminate"], ["observed", undefined]]);
    }
  });
}

test("detached host completion reports the exact rejection after immediate invocation", async () => {
  const expression = required(
    /function observeHostCompletion\([\s\S]*?^}/m.exec(code)?.[0],
    "ash observes host completions",
  );
  const failures: unknown[] = [];
  const observe: unknown = runInNewContext(`(${expression})`, {
    console: {
      error(_message: string, error: unknown) {
        failures.push(error);
      },
    },
  });
  if (typeof observe !== "function") throw new Error("Expected completion observer");
  const pending = Promise.withResolvers<undefined>();
  const failure = { reason: "original host failure" };
  let calls = 0;
  const operation = () => {
    calls++;
    return pending.promise;
  };
  Reflect.apply(observe, undefined, [operation()]);
  expect(calls).toBe(1);
  expect(failures).toEqual([]);
  pending.reject(failure);
  await pending.promise.catch(() => {});
  expect(failures).toEqual([failure]);
  expect(failures[0]).toBe(failure);
});
