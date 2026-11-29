import type { OwnedHostWorker } from "../../../platform/host-worker.ts";
import { hostWorkerEvents } from "../../../platform/host-worker-events.ts";
import type {
  FileDragEntry,
  FileDragExport,
} from "../../../platform/renderer/file-transfer-contract.ts";
import type { TransferZipRequest, TransferZipReply } from "./transfer-zip-contract.ts";
import { transferZipWorkers } from "./transfer-zip-worker-factory.ts";

type Outcome = { readonly file: FileDragExport } | { readonly failure: unknown };

/** One worker per export. Input is cloned, never transferred from the caller;
 * completion includes the owned thread's retirement on every outcome. */
export async function transferZip(
  files: readonly FileDragEntry[],
  spawn: () => OwnedHostWorker<TransferZipRequest, TransferZipReply> = () =>
    transferZipWorkers.create(),
): Promise<FileDragExport> {
  const owned = spawn();
  let removeEvents = () => {};
  const outcome = await new Promise<Outcome>((resolve) => {
    let finished = false;
    const finish = (value: Outcome) => {
      if (finished) return;
      finished = true;
      resolve(value);
    };
    try {
      removeEvents = hostWorkerEvents(
        owned,
        (reply) => {
          finish(
            "file" in reply ? reply : { failure: new Error(reply.error || "Transfer ZIP failed") },
          );
        },
        (failure) => {
          finish({ failure });
        },
      );
      // A host can fail during subscription; never post to that retired owner.
      const wasFinished = () => finished;
      if (!wasFinished()) owned.worker.postMessage(files);
    } catch (failure) {
      finish({ failure });
    }
  });
  const failures: unknown[] = "failure" in outcome ? [outcome.failure] : [];
  try {
    removeEvents();
  } catch (failure) {
    failures.push(failure);
  }
  try {
    await owned.dispose();
  } catch (failure) {
    failures.push(failure);
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length)
    throw new AggregateError(failures, "Transfer ZIP operation and retirement failed");
  if ("failure" in outcome) throw outcome.failure;
  return outcome.file;
}
