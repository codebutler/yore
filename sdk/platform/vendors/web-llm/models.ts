// The models WebLLM runs in a browser. `id` is the MLC prebuilt-model
// id passed to webLLM(id) (see vendor/web-llm/). The quantization
// suffix (q4f16_1, q4f32_1, etc.) is part of the id; WebLLM resolves
// it against its prebuiltAppConfig.model_list. Browse the catalog at:
//   https://github.com/mlc-ai/web-llm/blob/main/src/config.ts
// `sizeMb` is a rough first-download estimate.
//
// `pkgId` is the model's "files"-kind package in sdk/system/packages/internal/registry.ts:
// the app that opens a model runs ensurePackage(pkgId) (the Setup wizard on
// first use) before, which pre-fills WebLLM's Cache API scopes from the
// pinned upstream manifest — so the load itself never touches the
// network. Adding a model here means adding a registry row + regenerating
// manifests (scripts/build-butler-model-manifests.mjs) + declaring the
// package in apps/butler/manifest.ts.

// Ordered smallest → largest so the picker reads as a clear quality
// ladder. Qwen3 0.6B is the phone-tier minimum; Llama 3.2 3B is the
// desktop default. SmolLM2 1.7B and Phi 3.5 mini were removed — the
// SmolLM2 was the awkward middle (too big for phones, too weak vs.
// the 3B); Phi never produced replies that felt as on-brand as Llama
// at the same ~2 GB tier.
export interface WebLlmModel {
  id: string;
  label: string;
  sizeMb: number;
  vramMb?: number;
  pkgId: string;
}

export const MODELS: readonly WebLlmModel[] = [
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
export const defaultModelId = (phone: boolean): string =>
  phone ? "Qwen3-0.6B-q4f16_1-MLC" : "Llama-3.2-3B-Instruct-q4f16_1-MLC";
