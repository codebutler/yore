// Virtual filesystem access — wraps js/vfs/index.js through the host
// bridge. read/write are text (String body in/out); readBlob/writeBin
// are binary — they ride Host.callBin, so image / music / movie record
// bytes round-trip raw (a Wren String is a length-counted byte buffer;
// no base64 inflation). writeBin stores a `file` record with a mime
// guessed from the path's extension.
//
// Writes are limited to writable paths (anything under /Home and one
// segment deep into /Neighbors/<peer>/<shared>/…); the JS side throws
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

  static readBlob(path) {
    Ensure.string(path, "path")
    return Host.callBin("vfs.readBlob", path)
  }

  // Wire format: a JSON-encoded path, a newline, then the raw bytes —
  // JSON escapes any newline in the path itself, so the first 0x0A is
  // an unambiguous separator. Returns {path, id} like write.
  static writeBin(path, bytes) {
    Ensure.string(path, "path")
    Ensure.string(bytes, "bytes")
    return JSON.parse(Host.callBin("vfs.writeBin", JSON.stringify(path) + "\n" + bytes))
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
