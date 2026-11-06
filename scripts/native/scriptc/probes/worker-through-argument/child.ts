import { parentPort } from "node:worker_threads";

parentPort!.on("message", (label: string) => {
  parentPort!.postMessage(`child answered ${label}`);
});
