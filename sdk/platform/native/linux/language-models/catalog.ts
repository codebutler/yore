// The models Yore runs by itself on Linux: GGUF files of the same models the
// browser offers, for llama.cpp's server. Each is a package
// (sdk/system/packages/internal/registry.ts; the files and where they come
// from: scripts/build-butler-model-manifests.mjs), ordered smallest first.

export interface GgufModel {
  readonly id: string;
  readonly label: string;
  /** The package it comes in, and its file there. */
  readonly package: string;
  readonly file: string;
  readonly bytes: number;
  /** What one token of the conversation takes in memory, in bytes, at 16
   *  bits: layers that remember × 2 × heads kept × size of a head × 2. */
  readonly tokenBytes: number;
}

export const GGUF_MODELS: readonly GgufModel[] = [
  {
    id: "qwen3-0.6b",
    label: "Qwen 3 0.6B",
    package: "butler-gguf-qwen3-0.6b",
    file: "Qwen3-0.6B-Q4_K_M.gguf",
    bytes: 396705472,
    tokenBytes: 114688,
  },
  {
    id: "llama-3.2-1b",
    label: "Llama 3.2 1B",
    package: "butler-gguf-llama-3.2-1b",
    file: "Llama-3.2-1B-Instruct-Q4_K_M.gguf",
    bytes: 807694464,
    tokenBytes: 32768,
  },
  {
    id: "llama-3.2-3b",
    label: "Llama 3.2 3B",
    package: "butler-gguf-llama-3.2-3b",
    file: "Llama-3.2-3B-Instruct-Q4_K_M.gguf",
    bytes: 2019377696,
    tokenBytes: 114688,
  },
  {
    id: "qwen2.5-3b",
    label: "Qwen 2.5 3B",
    package: "butler-gguf-qwen2.5-3b",
    file: "qwen2.5-3b-instruct-q4_k_m.gguf",
    bytes: 2104932768,
    tokenBytes: 36864,
  },
  {
    id: "qwen3.5-4b",
    label: "Qwen 3.5 4B",
    package: "butler-gguf-qwen3.5-4b",
    file: "Qwen3.5-4B-Q4_K_M.gguf",
    bytes: 2740937888,
    tokenBytes: 32768,
  },
  {
    id: "qwen3.5-9b",
    label: "Qwen 3.5 9B",
    package: "butler-gguf-qwen3.5-9b",
    file: "Qwen3.5-9B-Q4_K_M.gguf",
    bytes: 5680522464,
    tokenBytes: 32768,
  },
];

/** The one for a computer that runs the larger ones well, and the one for
 *  any other. */
export const LARGER_DEFAULT = "llama-3.2-3b";
export const SMALL_DEFAULT = "qwen3-0.6b";
