import { webWorkerScope } from "../../platform/web-worker.ts";
import { serveEditorSyntax } from "./editor-syntax-worker-runtime.ts";

serveEditorSyntax(webWorkerScope());
