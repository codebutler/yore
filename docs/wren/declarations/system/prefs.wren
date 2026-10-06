// import "system/prefs" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// Keeps a script's own values between runs: small settings, a high score,
// recent files.
class Prefs {
  // The value stored under key for app, or null when there is none.
  static get(app as String, key as String) as Any

  // Stores value under key for app, replacing what was there.
  static set(app as String, key as String, value as Any)

  // Forgets the value stored under key for app.
  static remove(app as String, key as String)

  // The keys app has stored values under, sorted.
  static keys(app as String) as List(of String)
}
