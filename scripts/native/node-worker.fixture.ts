import { parentPort } from "node:worker_threads";
import { nodeWorkerScope } from "./node-worker.ts";

export type Request =
  | { readonly type: "bytes"; readonly bytes: Uint8Array<ArrayBuffer> }
  | { readonly type: "close" }
  | { readonly type: "fail" };
export type Response = { readonly bytes: Uint8Array<ArrayBuffer> };
const scope = nodeWorkerScope<Request, Response>();
// A removed listener must not see later messages on the real parent port.
const remove = scope.onMessage(() => {
  throw new Error("removed worker listener ran");
});
remove();
scope.onMessage((request) => {
  if (request.type === "close") {
    parentPort?.close();
    return;
  }
  if (request.type === "fail") throw new Error("node worker fixture failure");
  request.bytes[0] = 42;
  scope.postMessage({ bytes: request.bytes }, [request.bytes.buffer]);
});
