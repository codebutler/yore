// Kokoro neural TTS for Butler, via kokoro-js (+ @huggingface/transformers).
// Highest quality. Not offline: fetches the Kokoro-82M ONNX model (~80MB
// q8) + onnxruntime wasm from HuggingFace on first use, cached after.
export { KokoroTTS, TextSplitterStream } from "kokoro-js";
