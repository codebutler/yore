import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { transform } from "../../../vendor/sucrase/sucrase.mjs";
import { required } from "../../std/testing/required.ts";

const source = readFileSync(new URL("./mediapipe.ts", import.meta.url), "utf8")
  .replaceAll("import.meta.url", "moduleUrl")
  .replaceAll("export async function", "async function")
  .replaceAll("export function", "function");
const { code } = transform(source, { transforms: ["typescript"], disableESTransforms: true });

function bootstrap(send: () => Promise<void>, scheduleFailure?: Error) {
  const timers: Array<{ callback: () => void; delay: number }> = [];
  const cancelled: number[] = [];
  const scheduled = Promise.withResolvers<undefined>();
  const warned = Promise.withResolvers<unknown>();
  const controls: {
    start?: (video: object) => Promise<void>;
    stop?: () => void;
  } = {};
  let sends = 0;
  class Segmenter {
    setOptions() {}
    onResults() {}
    initialize() {
      return Promise.resolve();
    }
    send() {
      expect(this).toBeInstanceOf(Segmenter);
      sends++;
      return send();
    }
  }
  const document = {
    createElement: () => ({ src: "", onload: () => {} }),
    head: {
      appendChild: (script: { onload: () => void }) => {
        script.onload();
      },
    },
  };
  const setTimer = (callback: () => void, delay: number) => {
    if (delay === 50 && scheduleFailure) throw scheduleFailure;
    timers.push({ callback, delay });
    if (delay === 50) scheduled.resolve(undefined);
    return timers.length;
  };
  // oxlint-disable-next-line typescript/no-implied-eval -- Exercise the vendor pump with finite supplied timer/script/segmenter ports and no camera or WASM.
  const run = new Function(
    "window",
    "document",
    "setTimeout",
    "clearTimeout",
    "console",
    "controls",
    "moduleUrl",
    `${code}\ncontrols.start = start; controls.stop = stop;`,
  );
  Reflect.apply(run, undefined, [
    { SelfieSegmentation: Segmenter },
    document,
    setTimer,
    (id: number) => {
      cancelled.push(id);
    },
    {
      warn: (_message: string, error: unknown) => {
        warned.resolve(error);
      },
    },
    controls,
    "https://camera.test/sdk/platform/vendors/mediapipe.ts",
  ]);
  return {
    timers,
    cancelled,
    scheduled: scheduled.promise,
    warned: warned.promise,
    sends: () => sends,
    start: () => required(controls.start, "fixture installs start")({ videoWidth: 10 }),
    stop: () => {
      required(controls.stop, "fixture installs stop")();
    },
  };
}

test("the segmentation timer waits for send and retains its segmenter receiver", async () => {
  const gate = Promise.withResolvers<undefined>();
  const pump = bootstrap(() => gate.promise);
  await pump.start();
  expect(pump.timers.map((timer) => timer.delay)).toEqual([0]);
  required(pump.timers[0], "initial pump timer").callback();
  expect(pump.sends()).toBe(1);
  expect(pump.timers).toHaveLength(1);
  gate.resolve(undefined);
  await pump.scheduled;
  expect(pump.timers.map((timer) => timer.delay)).toEqual([0, 50]);
  pump.stop();
  expect(pump.cancelled).toEqual([2]);
});

test("a scheduling failure outside the send catch reaches the camera warning channel", async () => {
  const failure = new Error("original timer failure");
  const pump = bootstrap(() => Promise.resolve(), failure);
  await pump.start();
  required(pump.timers[0], "initial pump timer").callback();
  expect(await pump.warned).toBe(failure);
  pump.stop();
});
