import { webWorkerScope } from "../../../platform/web-worker.ts";
import { serveTransferZipWorker } from "./transfer-zip-worker-runtime.ts";
import type { TransferZipRequest, TransferZipReply } from "./transfer-zip-contract.ts";

const scope = webWorkerScope<TransferZipRequest, TransferZipReply>();
serveTransferZipWorker({
  onMessage(listener) {
    return scope.onMessage.call(this, listener);
  },
  postMessage() {
    throw new Error("ZIP reply post failed");
  },
});
