import { bindMaskJobScheduler } from "./skia-mask-jobs.ts";
import { browserMaskJobSchedule } from "./browser-mask-job-scheduler.ts";
import { webWorker } from "../web-worker.ts";
import {
  layoutWorkerService,
  textRasterWorkerService,
  richClipboardWorkerService,
} from "./renderer-workers.ts";

/** Browser/Bun composition only. Shared clients retain typed protocol ports. */
export function bindRendererWebWorkers(create: (url: string | URL) => Worker) {
  // All acquisitions below are synchronous. Reject every occupied/retiring
  // protocol before acquiring the mask scheduler or any other protocol.
  if (
    ![layoutWorkerService, textRasterWorkerService, richClipboardWorkerService].every((service) =>
      service.canBind(),
    )
  )
    throw new Error("Renderer worker service is already bound or retiring");
  const releaseMaskScheduler = bindMaskJobScheduler(browserMaskJobSchedule);
  const releaseLayout = layoutWorkerService.bind(() =>
    webWorker(create(new URL("./skia-layout-worker.ts", import.meta.url)), undefined, "callbacks"),
  );
  const releaseRaster = textRasterWorkerService.bind(() =>
    webWorker(
      create(new URL("./skia-text-raster-worker.ts", import.meta.url)),
      undefined,
      "callbacks",
    ),
  );
  const releaseClipboard = richClipboardWorkerService.bind(() =>
    webWorker(
      create(new URL("./rich-clipboard-payload-worker.ts", import.meta.url)),
      undefined,
      "callbacks",
    ),
  );
  return async () => {
    releaseMaskScheduler();
    const results = await Promise.allSettled([
      releaseLayout(),
      releaseRaster(),
      releaseClipboard(),
    ]);
    const errors = results.flatMap((result): unknown[] =>
      result.status === "rejected" ? [result.reason] : [],
    );
    if (errors.length) throw new AggregateError(errors, "Renderer worker teardown failed");
  };
}
