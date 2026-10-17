// Re-export surface for apps/butler: the Vercel AI SDK and zod, bundled apart
// from the WebLLM engine (vendor/web-llm) so importing them evaluates no
// Emscripten environment detection. The native desktop has no document and
// no location, and WebLLM's import-time detection crashed Butler there.
export { streamText, generateText, tool, stepCountIs, hasToolCall } from "ai";
export { z } from "zod";
