// The desktop's module workers (`workerHost()`): a disc's verify hash, a
// staged disc, AppleTalk, the PDF engine and the other services that start a
// worker of their own. Bun starts each by its URL; in a Bun-built package
// that URL names the program the build compiled in
// (scripts/native/scriptc/standalone/module-workers.ts). Given to an app
// whose code reaches sdk/platform/worker-host.ts; the app's workers end, and
// their teardown is awaited, when it quits.

import { bindSeam } from "../../seams.ts";
import { bindWorkerHost } from "../../../../sdk/platform/worker-host.ts";
import { nativeWorkerHost } from "../../../../sdk/platform/native/worker-host.ts";
import type { SingleAppBinding } from "../runtime.ts";

const bindWorkers: SingleAppBinding = () =>
  bindSeam("bindWorkerHost", () => bindWorkerHost(nativeWorkerHost));
export default bindWorkers;
