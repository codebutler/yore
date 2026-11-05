import { webWorkerScope } from "../../platform/web-worker.ts";
import { serveEditorIndentation } from "./editor-indentation-worker-runtime.ts";

serveEditorIndentation(webWorkerScope());
