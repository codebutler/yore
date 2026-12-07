/**
 * WASI sync-VFS and network bridge primitives for emulator hosts.
 *
 * @wren-hidden
 */

export { getSharedNetProvider } from "./internal/wasi/net-backend.ts";
export { normPath, VfsError } from "./internal/wasi/sync-vfs.ts";
export * from "./internal/wasi/net-bridge.ts";
