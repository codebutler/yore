// Does BroadcastChannel deliver across threads? The scriptc docs say the
// global is SC2020 (unimplemented) and node:worker_threads' class works;
// this probes the import.
import { BroadcastChannel, Worker } from "node:worker_threads";

const channel = new BroadcastChannel("yore.probe");
const worker = new Worker(new URL("./child.ts", import.meta.url));

const reply = await new Promise<string>((resolve) => {
  channel.onmessage = (event) => {
    resolve(String((event as MessageEvent).data));
  };
  worker.once("message", () => {
    channel.postMessage("ping");
  });
});
console.log(`main heard: ${reply}`);
channel.close();
await worker.terminate();
