/** Public worker-only compatibility seam for bundled Emscripten engines. */
export { prepareEmscriptenWorker } from "./internal/emscripten-worker-env.ts";
export { createBlobSpanReader, type BlobSpanReader } from "../../platform/blob-span-reader.ts";
