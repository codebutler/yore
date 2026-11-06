import { parentPort } from "node:worker_threads";
const port = parentPort;
if (!port) throw new Error("worker parent port unavailable");
port.on("message", (message: { readonly type: "ping"; readonly value: number }) => {
  port.postMessage({ type: "pong", value: message.value + 1 });
});
