// Models exposed in Butler's picker. `id` is the MLC prebuilt-model
// id passed to webLLM(id) (see vendor/web-llm/). The quantization
// suffix (q4f16_1, q4f32_1, etc.) is part of the id; WebLLM resolves
// it against its prebuiltAppConfig.model_list. Browse the catalog at:
//   https://github.com/mlc-ai/web-llm/blob/main/src/config.ts
// `sizeMb` is a rough first-download estimate.
//
// `pkgId` is the model's "files"-kind package in js/packages/registry.js:
// index.js runs ensurePackage(pkgId) (the Setup wizard on first use)
// before loadModel, which pre-fills WebLLM's Cache API scopes from the
// pinned upstream manifest — so the load itself never touches the
// network. Adding a model here means adding a registry row + regenerating
// manifests (scripts/build-butler-model-manifests.mjs) + declaring the
// package in manifest.js.

// Ordered smallest → largest so the picker reads as a clear quality
// ladder. Qwen3 0.6B is the phone-tier minimum; Llama 3.2 3B is the
// desktop default. SmolLM2 1.7B and Phi 3.5 mini were removed — the
// SmolLM2 was the awkward middle (too big for phones, too weak vs.
// the 3B); Phi never produced replies that felt as on-brand as Llama
// at the same ~2 GB tier.
export interface ButlerModel {
  id: string;
  label: string;
  sizeMb: number;
  vramMb?: number;
  pkgId: string;
  nativeTools?: boolean;
}

export const MODELS: ButlerModel[] = [
  { id: "Qwen3-0.6B-q4f16_1-MLC", label: "Qwen 3 0.6B", sizeMb: 400, pkgId: "butler-qwen3-0.6b" },
  {
    id: "Llama-3.2-1B-Instruct-q4f16_1-MLC",
    label: "Llama 3.2 1B",
    sizeMb: 880,
    pkgId: "butler-llama-3.2-1b",
  },
  {
    // Qwen 2.5 3B is a markedly better tool-caller than Llama 3.2 3B at the
    // same ~1.8 GB tier (Qwen's small models top the sub-7B function-calling
    // benchmarks), so it's the recommended pick when tool calling is on.
    id: "Qwen2.5-3B-Instruct-q4f16_1-MLC",
    label: "Qwen 2.5 3B",
    sizeMb: 1750,
    pkgId: "butler-qwen2.5-3b",
  },
  {
    id: "Llama-3.2-3B-Instruct-q4f16_1-MLC",
    label: "Llama 3.2 3B",
    sizeMb: 2200,
    pkgId: "butler-llama-3.2-3b",
  },
  {
    // Qwen 3.5 4B — current-generation (two gens past Qwen 2.5). Best
    // balance for tool calling: only ~0.5 GB more than the 3B tier but a
    // markedly stronger router, and runs on ordinary hardware.
    id: "Qwen3.5-4B-q4f16_1-MLC",
    label: "Qwen 3.5 4B",
    sizeMb: 2400,
    vramMb: 3868,
    pkgId: "butler-qwen3.5-4b",
  },
  {
    // Qwen 3.5 9B — above the ~7B function-calling reliability threshold, so
    // it should drive multi-step tool chains (discover → act) that the ≤4B
    // models can't. Needs a real GPU; large first download.
    id: "Qwen3.5-9B-q4f16_1-MLC",
    label: "Qwen 3.5 9B",
    sizeMb: 5100,
    vramMb: 6433,
    pkgId: "butler-qwen3.5-9b",
  },
];

// Mobile Safari (and Android browsers) cap per-tab GPU memory tightly
// enough that the 2.2 GB Llama 3.2 3B usually can't load — pick a
// phone-friendly default instead. Qwen3 0.6B at ~400 MB is the
// smallest model in the list that still gives coherent chat replies.
//
// iPadOS 13+ reports a Mac UA, so the touch-points check catches it.
function isMobileDevice() {
  if (typeof navigator === "undefined") return false;
  const nav = navigator as unknown as {
    userAgentData?: { mobile?: boolean };
    maxTouchPoints?: number;
  };
  if (nav.userAgentData?.mobile) return true;
  const ua = navigator.userAgent || "";
  if (/iPhone|iPad|iPod|Android/i.test(ua)) return true;
  if (/Macintosh/.test(ua) && (nav.maxTouchPoints ?? 0) > 1) return true;
  return false;
}

export const DEFAULT_MODEL_ID = isMobileDevice()
  ? "Qwen3-0.6B-q4f16_1-MLC"
  : "Llama-3.2-3B-Instruct-q4f16_1-MLC";

export function modelById(id: string) {
  return MODELS.find((m) => m.id === id) || null;
}

// Does this model reliably do NATIVE function calling (structured tool_calls),
// so Butler can skip the custom grammar-constrained decoder and use the
// engine's `tools` API directly? Driven by a per-model `nativeTools:true` flag
// (none set today — sub-7B models need constrained decoding, and WebLLM's
// native FC is WIP + whitelisted). When a capable model is added, set the flag
// on its entry and Butler routes it through runNativeToolTurn. See the
// "Tool-calling strategy seam" note in index.js for how to drop the custom
// decoder entirely once every supported model is native.
export function modelSupportsNativeTools(id: string) {
  return !!modelById(id)?.nativeTools;
}

// Context window (KV-cache tokens) to request when tool calling is on.
// Every MLC prebuilt defaults to 4096, which the tool-schema-laden prompt
// overflows (ContextWindowSizeExceededError). 8192 doubles the KV cache
// (~0.45 GB extra on the 3B) but clears the tool path with headroom; plain
// chat stays on the 4096 default. See llm.js appConfigWithContext.
export const TOOL_CONTEXT_WINDOW = 8192;
