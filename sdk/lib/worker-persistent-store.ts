/** Storage available to an Emscripten worker. Browser workers can use IDBFS;
 * native workers use a host-serviced VFS mount for the same guest directory. */
export function workerPersistentStore(): "indexeddb" | "vfs" {
  return typeof indexedDB === "undefined" ? "vfs" : "indexeddb";
}
