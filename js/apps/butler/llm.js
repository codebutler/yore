// Thin wrapper over @browser-ai/web-llm's AI-SDK provider. The
// `webLLM(modelId)` factory returns a LanguageModelV2-compatible
// instance that Vercel AI SDK's streamText() drives directly — no
// hand-rolled worker / RPC layer needed (WebLLM spawns its own
// Web Worker internally).
//
// We expose load/unload + isLoaded/currentModel + getModel so the
// rest of Butler can keep its current vocabulary; streamReply in
// index.js calls streamText(getModel(), …) when it wants to chat.

import { webLLM } from "../../../vendor/web-llm/web-llm.mjs";
import { createModuleWorker } from "../../make-worker.js";

/** @type {import('../../../vendor/web-llm/web-llm.mjs').webLLM extends (...a:any)=>infer R ? R|null : never} */
let model = null;
let loadedModelId = null;

export function isLoaded() {
  return loadedModelId !== null;
}

export function currentModel() {
  return loadedModelId;
}

export function getModel() {
  return model;
}

// Build the WebLLM provider's LanguageModelV2 instance for `modelId`
// and eagerly init its engine. Eagerness matters for UX: without it,
// the engine init runs lazily during the first streamText() call —
// by which point Butler's status label has already flipped from
// "Loading" to "Thinking", so the user never sees the load progress.
// getEngine() builds + caches the engine on the model instance so the
// subsequent streamText() reuses it. (createSessionWithProgress is
// the other option but it DISPOSES after warmup, breaking streamText
// with "Object has already been disposed".)
let worker = /** @type {Worker|null} */ (null);

function ensureWorker() {
  if (worker) return worker;
  worker = createModuleWorker(new URL("./worker.js", import.meta.url));
  worker.addEventListener("error", (e) => {
    console.error("[butler] worker error:", e.message ?? e, e);
  });
  console.log("[butler] inference worker spawned");
  return worker;
}

export async function loadModel(modelId, onProgress) {
  if (loadedModelId === modelId && model) return;
  if (model) await unload();
  const cb = onProgress ?? (() => {});
  // Pass a Worker via the provider's `worker` option so generation runs
  // off the main thread — without this, big models freeze the desktop
  // UI during streaming and tool dispatch.
  model = webLLM(modelId, { worker: ensureWorker(), initProgressCallback: cb });
  // getEngine/engine are typed private on WebLLMLanguageModel, but preloading
  // the engine (and unloading it below) is the supported lifecycle hook.
  await /** @type {any} */ (model).getEngine({}, cb);
  loadedModelId = modelId;
}

export async function unload() {
  if (!model) return;
  try {
    await /** @type {any} */ (model).engine?.unload?.();
  } catch (e) {
    console.warn("[butler] unload error", e);
  }
  model = null;
  loadedModelId = null;
  // Tear down the Worker too — keeping it across model switches risks
  // a stale engine handle inside the worker context.
  if (worker) {
    worker.terminate();
    worker = null;
  }
}
