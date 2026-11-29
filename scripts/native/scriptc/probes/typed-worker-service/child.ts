import { nodeWorkerScope } from "../../../node-worker.ts";
const scope = nodeWorkerScope<
  { readonly type: "ping"; readonly value: number },
  { readonly type: "pong"; readonly value: number }
>();
scope.onMessage((message) => {
  scope.postMessage({ type: "pong", value: message.value + 1 });
});
