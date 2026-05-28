// Virtual filesystem access — wraps js/vfs/index.js through the host
// bridge. Text-only for v1: read returns the body as a String, write
// takes a String body. Binary payloads (image bodies, music clips) would
// have to base64 round-trip through Host.call, which is wasteful — see
// js/wren/FUTURE.md for the planned callBin shim. Until then, image /
// music records aren't reachable from scripts.
//
// Writes are limited to writable paths (anything under /Home and one
// segment deep into /Network/<peer>/<shared>/…); the JS side throws
// EROFS otherwise and the fiber aborts.

class VFS {
  static read(path) {
    Ensure.string(path, "path")
    return Host.callJSON("vfs.read", path)
  }

  static write(path, body) {
    Ensure.string(path, "path")
    Ensure.string(body, "body")
    return Host.callJSON("vfs.write", {"path": path, "body": body})
  }

  static list(path) {
    Ensure.string(path, "path")
    return Host.callJSON("vfs.list", path)
  }

  static stat(path) {
    Ensure.string(path, "path")
    return Host.callJSON("vfs.stat", path)
  }

  static exists(path) {
    Ensure.string(path, "path")
    return Host.callJSON("vfs.exists", path)
  }

  static mkdir(path) {
    Ensure.string(path, "path")
    return Host.callJSON("vfs.mkdir", path)
  }

  static moveToTrash(path) {
    Ensure.string(path, "path")
    return Host.callJSON("vfs.moveToTrash", path)
  }
}
