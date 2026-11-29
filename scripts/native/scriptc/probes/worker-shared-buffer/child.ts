import { parentPort, workerData } from "node:worker_threads";

const port = parentPort;
if (!port) throw new Error("Worker probe has no parent port");

const shared = workerData as { pixels: SharedArrayBuffer; control: SharedArrayBuffer };
const bytes = new Uint8Array(shared.pixels);
const turn = new Int32Array(shared.control);

let seen = 0;
for (;;) {
  Atomics.wait(turn, 0, seen, 5000);
  const frame = Atomics.load(turn, 0);
  if (frame < 0) break;
  if (frame === seen) continue;
  bytes.fill(frame & 255);
  seen = frame;
  Atomics.store(turn, 1, frame);
  Atomics.notify(turn, 1);
}

port.on("message", (frame: Uint8Array) => {
  port.postMessage(frame.length);
});
