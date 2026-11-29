import { webWorkerScope } from "../../../platform/web-worker.ts";
import { serveTransferZipWorker } from "./transfer-zip-worker-runtime.ts";

serveTransferZipWorker(webWorkerScope());
