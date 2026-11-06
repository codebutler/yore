import { webWorkerScope } from "../../../platform/web-worker.ts";
import { serveMagicWorker } from "./magic-worker-runtime.ts";

serveMagicWorker(webWorkerScope());
