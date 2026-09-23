// Runtime metadata. Adapted from wren-console (MIT, see
// LICENSE-wren-console.txt). Reshaped for the pc embedder: NAME is "pc",
// versions reflect what we ship, and capabilities list the actual classes
// loaded into the main module (no module loader here, so this is also the
// authoritative answer to "is JSON available?").

class Runtime {
  static NAME { "pc" }
  static WREN_VERSION { "0.4.0" }
  static VERSION { "0.1.0" }
  static capabilities {
    return ["json", "ensure", "vfs", "dialog", "clipboard", "time", "app", "win", "bus", "folderaction"]
  }
  static hasCapability(c) { capabilities.contains(c) }
  static details {
    return {
      "name": Runtime.NAME,
      "wrenVersion": Runtime.WREN_VERSION,
      "version": Runtime.VERSION,
      "capabilities": capabilities
    }
  }
}
