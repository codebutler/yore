// Do SharedArrayBuffer and Atomics.wait/notify carry a 4 MiB frame between
// threads, and what does a frame cost compared with a postMessage copy?
// Lines starting with "time " vary by run; run.mjs records them and leaves
// them out of the comparison.
import { Worker } from "node:worker_threads";

const FRAME = 4 * 1024 * 1024;
const FRAMES = 20;

const pixels = new SharedArrayBuffer(FRAME);
const control = new SharedArrayBuffer(8);
const turn = new Int32Array(control);
const bytes = new Uint8Array(pixels);
const worker = new Worker(new URL("./child.ts", import.meta.url), {
  workerData: { pixels, control },
});

await new Promise<void>((resolve) =>
  worker.once("online", () => {
    resolve();
  }),
);

let ok = 0;
let started = performance.now();
for (let frame = 1; frame <= FRAMES; frame++) {
  Atomics.store(turn, 0, frame);
  Atomics.notify(turn, 0);
  while (Atomics.load(turn, 1) !== frame) Atomics.wait(turn, 1, frame - 1, 5000);
  const value = frame & 255;
  if (bytes[0] === value && bytes[FRAME >> 1] === value && bytes[FRAME - 1] === value) ok++;
}
const sharedMs = (performance.now() - started) / FRAMES;
console.log(`shared: ${String(ok)}/${String(FRAMES)} frames`);
console.log(`time shared-frame-ms ${sharedMs.toFixed(3)}`);

Atomics.store(turn, 0, -1);
Atomics.notify(turn, 0);

const copy = new Uint8Array(FRAME);
let copied = 0;
started = performance.now();
for (let frame = 1; frame <= FRAMES; frame++) {
  copy[0] = frame & 255;
  const answer = await new Promise<number>((resolve) => {
    worker.once("message", (length: number) => {
      resolve(length);
    });
    worker.postMessage(copy);
  });
  if (answer === FRAME) copied++;
}
const copyMs = (performance.now() - started) / FRAMES;
console.log(`copy: ${String(copied)}/${String(FRAMES)} frames`);
console.log(`time copy-frame-ms ${copyMs.toFixed(3)}`);
await worker.terminate();
