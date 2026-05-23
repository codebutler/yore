// Models exposed in Butler's picker. `id` is the HuggingFace repo path
// passed to pipeline('text-generation', id, …). The repo must publish
// ONNX weights in onnx/ — the official HuggingFaceTB / onnx-community
// SmolLM2 / Llama-3.2 / Qwen2.5 repos all do. `dtype` chooses the
// quantization the pipeline downloads; q4f16 is the smolest fast option
// on WebGPU. `sizeMb` is a rough first-download estimate.

export const MODELS = [
  { id: 'HuggingFaceTB/SmolLM2-360M-Instruct',  label: 'SmolLM2 360M',  dtype: 'q4f16', sizeMb: 250  },
  { id: 'HuggingFaceTB/SmolLM2-1.7B-Instruct',  label: 'SmolLM2 1.7B',  dtype: 'q4f16', sizeMb: 1100 },
  { id: 'onnx-community/Llama-3.2-1B-Instruct', label: 'Llama 3.2 1B',  dtype: 'q4f16', sizeMb: 880  },
  { id: 'onnx-community/Qwen2.5-0.5B-Instruct', label: 'Qwen 2.5 0.5B', dtype: 'q4f16', sizeMb: 400  },
  { id: 'onnx-community/Qwen2.5-1.5B-Instruct', label: 'Qwen 2.5 1.5B', dtype: 'q4f16', sizeMb: 1000 },
];

export const DEFAULT_MODEL_ID = 'HuggingFaceTB/SmolLM2-360M-Instruct';
export const DEFAULT_SYSTEM_PROMPT =
  'You are Butler, a courteous and concise assistant. Answer succinctly and ask for clarification when the user's request is ambiguous.';

export function modelById(id) {
  return MODELS.find(m => m.id === id) || null;
}
