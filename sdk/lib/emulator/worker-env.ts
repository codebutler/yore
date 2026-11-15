/** Public worker-only compatibility seam for bundled Emscripten engines. */
export { prepareEmscriptenWorker } from "./internal/emscripten-worker-env.ts";
export { createSynchronousBlobReader } from "../../platform/browser-sync-blob-reader.ts";
