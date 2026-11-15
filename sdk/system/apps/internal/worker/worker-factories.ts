import { transferZipWorkers } from "../../../files/internal/transfer-zip-worker-factory.ts";
import { synthesisWorkers } from "../../../speech/internal/synthesis-worker-factory.ts";
import { bindAppEditorWorkers } from "./editor-worker-factories.ts";
import { magicWorkers } from "../../../files/internal/magic-worker-factory.ts";
import { beginMagicSnifferSession } from "../../../files/internal/magic.ts";
import { webWorker } from "../../../../platform/web-worker.ts";

/** Real nested workers for services reached by an app's imports. Keep the
 * sniffer's drain ahead of host release so accepted file reads can finish. */
export function bindAppWorkers(): () => Promise<void> {
  const releaseEditors = bindAppEditorWorkers();
  let releaseMagic: () => Promise<void>;
  try {
    releaseMagic = magicWorkers.bind(() =>
      webWorker(
        new Worker(new URL("../../../files/internal/magic-worker.ts", import.meta.url), {
          type: "module",
        }),
      ),
    );
  } catch (error) {
    void releaseEditors();
    throw error;
  }
  let releaseSynthesis: () => Promise<void>;
  try {
    releaseSynthesis = synthesisWorkers.bind(() =>
      webWorker(
        new Worker(new URL("../../../speech/internal/synthesis-worker.ts", import.meta.url), {
          type: "module",
        }),
      ),
    );
  } catch (error) {
    void Promise.allSettled([releaseEditors(), releaseMagic()]);
    throw error;
  }
  let releaseTransferZip: () => Promise<void>;
  try {
    releaseTransferZip = transferZipWorkers.bind(() =>
      webWorker(
        new Worker(new URL("../../../files/internal/transfer-zip-worker.ts", import.meta.url), {
          type: "module",
        }),
      ),
    );
  } catch (error) {
    void Promise.allSettled([releaseEditors(), releaseMagic(), releaseSynthesis()]);
    throw error;
  }
  const closeSniffer = beginMagicSnifferSession();
  async function stopMagic(): Promise<void> {
    const failures: unknown[] = [];
    try {
      await closeSniffer();
    } catch (error) {
      failures.push(error);
    }
    try {
      await releaseMagic();
    } catch (error) {
      failures.push(error);
    }
    if (failures.length) throw new AggregateError(failures, "App file sniffer teardown failed");
  }
  let closing: Promise<void> | null = null;
  return () =>
    (closing ??= Promise.allSettled([
      releaseEditors(),
      stopMagic(),
      releaseSynthesis(),
      releaseTransferZip(),
    ]).then((results) => {
      const failures = results.filter((result) => result.status === "rejected");
      if (failures.length)
        throw new AggregateError(
          failures.map((result): unknown => result.reason),
          "App worker teardown failed",
        );
    }));
}
