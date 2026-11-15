import { parentPort } from "node:worker_threads";

const port = parentPort;
if (!port) throw new Error("Worker probe has no parent port");

port.on("message", (label: string) => {
  port.postMessage(`child answered ${label}`);
});
