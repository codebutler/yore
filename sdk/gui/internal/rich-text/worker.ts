import { webWorkerScope } from "../../../platform/web-worker.ts";
import { serveRichEditing } from "./worker-runtime.ts";

serveRichEditing(webWorkerScope());
