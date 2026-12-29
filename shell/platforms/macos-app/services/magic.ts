// The file-type sniffer: libmagic in a worker, started with the first file
// whose name says too little, and ended when the app quits. Bun starts it by
// its URL; in a Bun-built package that URL names the program the build
// compiled in (scripts/native/scriptc/standalone/module-workers.ts).
// Given to an app whose code sniffs files.

import { webWorker } from "../../../../sdk/platform/web-worker.ts";
import { beginMagicSnifferSession } from "../../../../sdk/system/files/internal/magic.ts";
import { magicWorkers } from "../../../../sdk/system/files/internal/magic-worker-factory.ts";
import type { SingleAppBinding } from "../runtime.ts";

const bindMagic: SingleAppBinding = () => {
  // A preloaded test host owns its worker factories for the whole realm
  // (scripts/test-preload.js).
  const release = magicWorkers.bound()
    ? () => Promise.resolve()
    : magicWorkers.bind(() =>
        webWorker(
          new Worker(
            new URL("../../../../sdk/system/files/internal/magic-worker.ts", import.meta.url),
            { type: "module" },
          ),
        ),
      );
  const end = beginMagicSnifferSession();
  return async () => {
    // What was accepted is answered before its worker goes.
    await end();
    await release();
  };
};
export default bindMagic;
