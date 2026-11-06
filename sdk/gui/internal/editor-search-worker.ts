import { webWorkerScope } from "../../platform/web-worker.ts";
import { serveEditorSearch } from "./editor-search-worker-runtime.ts";

serveEditorSearch(webWorkerScope());
