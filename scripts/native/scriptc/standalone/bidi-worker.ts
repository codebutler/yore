import { nodeWorkerScope } from "../../node-worker.ts";
import { serveEditorBidi } from "../../../../sdk/gui/internal/editor-bidi-worker-runtime.ts";

serveEditorBidi(nodeWorkerScope());
