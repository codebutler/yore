import type { WorkerScope } from "../../../platform/worker-scope.ts";
import type { TransferZipRequest, TransferZipReply } from "./transfer-zip-contract.ts";
import { encodeTransferZip } from "./transfer-zip-encode.ts";

export function serveTransferZipWorker(
  scope: WorkerScope<TransferZipRequest, TransferZipReply>,
): () => void {
  return scope.onMessage((files) => {
    void encodeTransferZip(files)
      .then(
        (file) => {
          scope.postMessage({ file }, [file.bytes.buffer]);
        },
        (error: unknown) => {
          scope.postMessage({ error: error instanceof Error ? error.message : String(error) });
        },
      )
      .catch((error: unknown) => {
        // A broken reply channel must surface as a worker error, not an
        // unobserved promise rejection that leaves the caller waiting forever.
        queueMicrotask(() => {
          throw error;
        });
      });
  });
}
