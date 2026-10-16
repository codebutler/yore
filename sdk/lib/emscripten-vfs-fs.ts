/** Public worker entrypoint for Emscripten's synchronous VFS mount. */
export { createVfsFs, wasiErrno } from "./wasm-fs/internal/emscripten-vfs-fs.ts";
