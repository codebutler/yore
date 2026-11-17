import { expect, test } from "bun:test";
import {
  evaluateWorkerScript,
  workerConcat,
  workerMessage,
  workerRecord,
  workerStack,
  workerText,
} from "./worker-host-values.ts";

test("legacy thrown-property lookup preserves callable and inherited getter receivers", () => {
  const seen: unknown[] = [];
  function thrown() {}
  Object.defineProperty(thrown, "message", {
    get() {
      seen.push(this);
      return "callable";
    },
  });
  const parent = {
    get stack() {
      seen.push(this);
      return "inherited";
    },
  };
  const inherited: unknown = Object.create(parent);
  expect(workerMessage(thrown)).toBe("callable");
  expect(workerStack(inherited)).toBe("inherited");
  expect(seen).toEqual([thrown, inherited]);
  expect(workerMessage(null)).toBeUndefined();
  expect(workerStack(undefined)).toBeUndefined();
  expect(workerMessage(1)).toBeUndefined();
});

test("guest error concatenation and String conversion retain their distinct coercion hints", () => {
  const seen: { receiver: unknown; hint: string }[] = [];
  const value = {
    [Symbol.toPrimitive](hint: string) {
      seen.push({ receiver: this, hint });
      return hint;
    },
  };
  expect(workerConcat("error: ", value)).toBe("error: default");
  expect(workerText(value)).toBe("string");
  expect(seen.map(({ hint }) => hint)).toEqual(["default", "string"]);
  expect(seen.every(({ receiver }) => receiver === value)).toBe(true);
  const failure = { failure: "original conversion" };
  const failing = {
    [Symbol.toPrimitive]() {
      // oxlint-disable-next-line typescript/only-throw-error -- This conversion fixture deliberately throws the exact non-Error identity the adapter must preserve.
      throw failure;
    },
  };
  let observed: unknown;
  try {
    workerConcat("error: ", failing);
  } catch (error) {
    observed = error;
  }
  expect(observed).toBe(failure);
});

test("classic bundle evaluation retains its worker receiver and explicit Node shadows", () => {
  const receiver = {};
  const result = evaluateWorkerScript(
    "return { receiver: this, process, module };",
    ["process", "module"],
    [undefined, undefined],
    receiver,
  );
  if (!workerRecord(result)) throw new Error("Classic fixture returned no object");
  expect(result.receiver).toBe(receiver);
  expect(result.process).toBeUndefined();
  expect(result.module).toBeUndefined();
});
