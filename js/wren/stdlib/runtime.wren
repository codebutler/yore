// Runtime metadata. Adapted from wren-console (MIT, see
// LICENSE-wren-console.txt). Reshaped for the pc embedder: NAME is "pc",
// versions reflect what we ship, and modules lists what a program may
// import (RuntimeModules_ is generated with the bootstrap, js/wren/stdlib.ts).

class Runtime {
  static NAME { "pc" }
  static WREN_VERSION { "0.4.0" }
  static VERSION { "0.2.0" }
  static modules { RuntimeModules_.list }
  static hasModule(name) { modules.contains(name) }
  static details {
    return {
      "name": Runtime.NAME,
      "wrenVersion": Runtime.WREN_VERSION,
      "version": Runtime.VERSION,
      "modules": modules
    }
  }
}
