import { BroadcastChannel, parentPort } from "node:worker_threads";

const port = parentPort;
if (!port) throw new Error("Worker probe has no parent port");

const channel = new BroadcastChannel("yore.probe");
channel.onmessage = (event) => {
  channel.postMessage(`pong for ${String((event as MessageEvent).data)}`);
  channel.close();
};
port.postMessage("ready");
