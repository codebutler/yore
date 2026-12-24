// Thin wrapper over @browser-ai/web-llm's AI-SDK provider: load and unload a
// model, and the engine that answers with it (host.ts asks it, through
// WebLLM's OpenAI-style API). The inference runs in a worker (worker.ts).

import type { webLLM, prebuiltAppConfig } from "../../../../vendor/web-llm/web-llm.mjs";
import { createModuleWorker } from "../../make-worker.ts";
import type { InitProgressReport, MLCEngineConfig, MLCEngineInterface } from "@mlc-ai/web-llm";

// Build an appConfig whose target model record carries a larger
// `overrides.context_window_size`. Every MLC prebuilt in the catalog
// ships a conservative 4096-token window (the wasm is `cs1k` — 1024
// prefill chunk — but the context window itself is a runtime KV-cache
// allocation, not baked in, so it can be raised up to the model's
// native range at the cost of ~linear extra VRAM). 4096 is fine for
// plain chat but the tool path injects the tool JSON schemas into every
// prompt and overflows it fast (ContextWindowSizeExceededError). We bump
// it only when tools are on so plain chat keeps the smaller KV cache.
//
// The knob lives in the model record's `overrides`, NOT on engineConfig
// or as a bare getEngine() arg — the @browser-ai/web-llm provider never
// forwards a chatOpts to reload(), so appConfig is the only override seam.
/** The WebLLM engine, loaded with the first model rather than with the desktop:
 *  importing it runs Emscripten environment detection, which crashes where
 *  there is no document or location (the native desktop). It needs WebGPU,
 *  so a computer without it is told so before anything loads. */
type WebLlm = { webLLM: typeof webLLM; prebuiltAppConfig: typeof prebuiltAppConfig };
let webLlm: Promise<WebLlm> | null = null;
/** Why this computer cannot run a model, or null when it can. */
export function modelUnavailableReason(): string | null {
  return typeof navigator !== "undefined" && "gpu" in navigator
    ? null
    : "the language model needs WebGPU, which this computer does not have";
}

function loadWebLlm(): Promise<WebLlm> {
  const unavailable = modelUnavailableReason();
  if (unavailable) return Promise.reject(new Error(unavailable));
  return (webLlm ??= import("../../../../vendor/web-llm/web-llm.mjs"));
}

function appConfigWithContext(
  prebuiltAppConfig: WebLlm["prebuiltAppConfig"],
  modelId: string,
  contextWindowSize: number,
) {
  const cfg = structuredClone(prebuiltAppConfig);
  const rec = cfg.model_list.find((m) => m.model_id === modelId);
  if (rec) {
    rec.overrides = { ...rec.overrides, context_window_size: contextWindowSize };
  }
  return cfg;
}

let model: ReturnType<typeof webLLM> | null = null;
let loadedModelId: string | null = null;
// Track the context-window override we loaded with so a tools on/off toggle
// (same model id, different KV-cache size) forces a real reload instead of
// loadModel's same-id early-return.
let loadedContextWindow: number | undefined;
// Serialize load/unload so a settings toggle can't dispose an in-flight
// engine out from under a concurrent loadModel.
let lifecycleGate: Promise<void> = Promise.resolve();

function enqueueLifecycle<T>(fn: () => Promise<T>): Promise<T> {
  const run = lifecycleGate.then(fn, fn);
  lifecycleGate = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

// WebLLMLanguageModel (from @browser-ai/web-llm) keeps `engine` and
// `getEngine` typed private — preloading the engine (and unloading it in
// unload() below) via these is nonetheless the supported lifecycle hook. This
// structural view captures exactly the two private members this file reaches
// for, in place of a bare `any` escape hatch.
interface WebLLMInternals {
  engine?: MLCEngineInterface;
  getEngine(
    options: MLCEngineConfig,
    cb: (report: InitProgressReport) => void,
  ): Promise<MLCEngineInterface>;
}
function internals(m: NonNullable<typeof model>): WebLLMInternals {
  return m as unknown as WebLLMInternals;
}

// The raw (WebWorker)MLCEngine behind the AI-SDK provider wrapper. Null until
// loadModel resolves.
export function getRawEngine(): MLCEngineInterface | null {
  return model ? (internals(model).engine ?? null) : null;
}

// Build the WebLLM provider's LanguageModelV2 instance for `modelId`
// and eagerly init its engine: getEngine() builds + caches it on the model
// instance. (createSessionWithProgress is the other option but it DISPOSES
// after warmup.)
let worker: Worker | null = null;

function ensureWorker() {
  if (worker) return worker;
  worker = createModuleWorker(new URL("./worker.ts", import.meta.url));
  worker.addEventListener("error", (e) => {
    console.error("[web-llm] worker error:", e.message, e);
  });
  console.log("[web-llm] inference worker spawned");
  return worker;
}

/**
 * @param {string} modelId
 * @param {(report: InitProgressReport) => void} [onProgress]
 * @param {{ contextWindowSize?: number }} [opts]
 *   contextWindowSize: raise the model's KV-cache context window above the
 *   MLC prebuilt default of 4096 (see appConfigWithContext). Pass this when
 *   tool calling is enabled; omit for plain chat to keep VRAM lower.
 */
export async function loadModel(
  modelId: string,
  onProgress?: (report: InitProgressReport) => void,
  opts: { contextWindowSize?: number } | null = {},
) {
  return enqueueLifecycle(async () => {
    const ctx = opts?.contextWindowSize;
    if (loadedModelId === modelId && model && loadedContextWindow === ctx) return;
    if (model) await unloadUnlocked();
    const cb = onProgress ?? (() => {});
    // Pass a Worker via the provider's `worker` option so generation runs
    // off the main thread — without this, big models freeze the desktop
    // UI during streaming and tool dispatch.
    const { webLLM, prebuiltAppConfig } = await loadWebLlm();
    model = webLLM(modelId, { worker: ensureWorker(), initProgressCallback: cb });
    const m = model; // narrowed non-null right above; kept local across the awaits below
    // getEngine/engine are typed private on WebLLMLanguageModel, but preloading
    // the engine (and unloading it below) is the supported lifecycle hook.
    // getEngine(options) merges `options` into the MLCEngineConfig, so a custom
    // `appConfig` (with the bumped context_window_size override) takes effect.
    const engineOpts = ctx
      ? { appConfig: appConfigWithContext(prebuiltAppConfig, modelId, ctx) }
      : {};
    await internals(m).getEngine(engineOpts, cb);
    loadedModelId = modelId;
    loadedContextWindow = ctx;
  });
}

async function unloadUnlocked() {
  if (!model) return;
  try {
    await internals(model).engine?.unload();
  } catch (e) {
    console.warn("[web-llm] unload error", e);
  }
  model = null;
  loadedModelId = null;
  loadedContextWindow = undefined;
  // Tear down the Worker too — keeping it across model switches risks
  // a stale engine handle inside the worker context.
  if (worker) {
    worker.terminate();
    worker = null;
  }
}

export async function unload() {
  return enqueueLifecycle(() => unloadUnlocked());
}
