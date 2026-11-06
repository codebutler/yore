import { webWorkerScope } from "../../../platform/web-worker.ts";
import { serveSynthesisWorker } from "./synthesis-worker-runtime.ts";

serveSynthesisWorker(webWorkerScope());
