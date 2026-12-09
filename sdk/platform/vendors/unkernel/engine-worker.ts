import { createEngineWorker } from "./engine-worker-core.ts";
import type { WorkerRequest } from "./protocol.ts";

const dispatch = createEngineWorker({
  send(message, transfer = []) {
    self.postMessage(message, { transfer });
  },
});

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  void dispatch(event.data);
};

self.onmessageerror = () => {
  self.postMessage({ t: "error", message: "Engine worker could not deserialize message" });
};
