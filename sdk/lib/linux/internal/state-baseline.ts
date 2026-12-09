import { workerHost } from "../../../platform/worker-host.ts";
export {
  PRESEEDED_STATE_FORMAT,
  PRESEEDED_STATE_ENCODING,
  parseStateBaselineManifest,
  type LinuxStateBaseSource,
  type LinuxStateBaseline,
} from "../../../system/packages/internal/linux-baseline-manifest.ts";

type BaselineWorkerReply =
  | { type: "progress"; written: number; total: number }
  | { type: "done" }
  | { type: "error"; error: string };

/** Expand an immutable gzip CBHD base directly into the shared state disk.
 * Every host does the decompression and sector replay in a module worker: the
 * SharedArrayBuffer is visible to both sides, so there is no giant return copy
 * and the desktop stays responsive. */
export async function applyLinuxStateBaseline(
  target: Uint8Array,
  overlay: Blob,
  expectedBlockSize: number,
  onProgress?: (written: number, total: number) => void,
): Promise<void> {
  if (!(target.buffer instanceof SharedArrayBuffer)) {
    throw new Error("Linux state baseline requires a shared state disk.");
  }
  const owned = workerHost().createModuleWorker(
    new URL("./state-baseline-worker.ts", import.meta.url),
  );
  const { worker, signal } = owned;
  try {
    await new Promise<void>((resolve, reject) => {
      signal.throwIfAborted();
      signal.addEventListener(
        "abort",
        () => {
          // AbortSignal.reason may be any value; preserve the cancellation reason exactly.
          // oxlint-disable-next-line typescript/prefer-promise-reject-errors
          reject(signal.reason);
        },
        { once: true },
      );
      worker.onmessage = (event: MessageEvent<BaselineWorkerReply>) => {
        if (event.data.type === "progress") {
          onProgress?.(event.data.written, event.data.total);
        } else if (event.data.type === "done") {
          resolve();
        } else {
          reject(new Error(event.data.error));
        }
      };
      worker.onerror = (event) => {
        reject(new Error(event.message || "Linux state baseline worker failed."));
      };
      worker.postMessage({ buffer: target.buffer, overlay, expectedBlockSize });
    });
  } finally {
    await owned.dispose();
  }
}
