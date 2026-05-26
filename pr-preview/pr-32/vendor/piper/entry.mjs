// Piper (VITS) neural TTS for Butler, via @diffusionstudio/vits-web.
// Bundles the JS; at runtime it fetches the ONNX-runtime wasm (cdnjs), the
// piper phonemizer wasm (jsdelivr), and the chosen voice model (~20-60MB,
// HuggingFace) — cached in the browser (OPFS) after first use. So unlike
// SAM/eSpeak, Piper needs network on first run and is not fully offline.
export { predict, download, stored } from "@diffusionstudio/vits-web";
