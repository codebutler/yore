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
    (closing ??= Promise.allSettled([releaseEditors(), stopMagic()]).then((results) => {
      const failures = results.filter((result) => result.status === "rejected");
      if (failures.length)
        throw new AggregateError(
          failures.map((result) => result.reason),
          "App worker teardown failed",
        );
    }));
}
