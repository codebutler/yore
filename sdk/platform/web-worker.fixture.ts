import { webWorkerScope } from "./web-worker.ts";
const scope = webWorkerScope<
  { bytes: Uint8Array<ArrayBuffer> },
  { bytes: Uint8Array<ArrayBuffer> }
>();
scope.onMessage(({ bytes }) => {
  bytes[0] = 42;
  scope.postMessage({ bytes }, [bytes.buffer]);
});
