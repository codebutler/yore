import { webWorkerScope } from "../../platform/web-worker.ts";
import { serveEditorBidi } from "./editor-bidi-worker-runtime.ts";

serveEditorBidi(webWorkerScope());
