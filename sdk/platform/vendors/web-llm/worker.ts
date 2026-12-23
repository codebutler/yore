// WebLLM inference worker. Hosts the MLCEngine off the main thread so
// generation doesn't freeze the desktop UI. The @browser-ai/web-llm
// AI-SDK provider accepts a `worker:` option in its settings; when
// present it routes through WebLLM's WebWorkerMLCEngine machinery,
// which uses this file's WebWorkerMLCEngineHandler to handle the
// postMessage RPC.

import { WebWorkerMLCEngineHandler } from "../../../../vendor/web-llm/web-llm.mjs";

const handler = new WebWorkerMLCEngineHandler();
self.onmessage = (msg) => {
  handler.onmessage(msg);
};
