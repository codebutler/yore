import { expect, test } from "bun:test";
import { armTurnPump } from "./sab-pump.ts";

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 10));

test("SAB pump parks instead of spinning when the fallback owns an async round", async () => {
  const ctrl = new Int32Array(new SharedArrayBuffer(4));
  let closed = false;
  let serving = false;
  let serviceCalls = 0;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });

  const service = async (): Promise<boolean> => {
    serviceCalls++;
    if (serving || Atomics.load(ctrl, 0) !== 1) return false;
    serving = true;
    await held;
    Atomics.store(ctrl, 0, 0);
    Atomics.notify(ctrl, 0);
    serving = false;
    return true;
  };

  expect(armTurnPump(ctrl, 0, 0, service, () => closed)).toBe(true);

  // Model the postMessage fallback claiming a blocking recv immediately
  // before the SAB-native wake callback runs.
  Atomics.store(ctrl, 0, 1);
  const fallbackRound = service();
  Atomics.notify(ctrl, 0);
  await tick();

  // One fallback call plus one pump no-op. The old implementation re-armed
  // against the non-idle value and made thousands of calls in this interval.
  expect(serviceCalls).toBe(2);

  release();
  await fallbackRound;
  await tick();
  closed = true;
  Atomics.notify(ctrl, 0);
});
