import { BroadcastChannel, parentPort } from "node:worker_threads";

const channel = new BroadcastChannel("yore.probe");
channel.onmessage = (event) => {
  channel.postMessage(`pong for ${String((event as MessageEvent).data)}`);
  channel.close();
};
parentPort!.postMessage("ready");
