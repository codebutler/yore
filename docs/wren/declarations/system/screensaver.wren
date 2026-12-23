// import "system/screensaver" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// The screen saver: its pool of savers, its idle wait, preview and lock.
class Screensaver {
  // Whether a screen saver has the screen now.
  static active as Bool // read-only

  // Whether locking the screen asks for a password here: where Yore is the
  // computer's own desktop.
  static asksForPassword() as Bool

  // Every screen saver the desktop has, by name, and whether each is in the
  // pool.
  static savers() as List(of SaverInfo)

  // How the screen saver is set up now.
  static getConfig() as SaverConfig

  // Sets how long the desktop waits idle before a saver plays, in seconds, or
  // null for never (remembered).
  static setIdleTimeout()

  // Sets how long the desktop waits idle before a saver plays, in seconds, or
  // null for never (remembered).
  static setIdleTimeout(seconds as Num)

  // Puts the saver `id` in the idle pool or takes it out (remembered).
  static setSaverEnabled(id as String, on as Bool)

  // Whether the screen is locked once a saver has played for a minute
  // (remembered; only where Yore is the computer's own desktop).
  static setSaverLocks(on as Bool)

  // Plays the saver `id` as a preview (any input ends it); false when one is
  // already playing or savers are switched off here.
  static previewSaver(id as String) as Bool

  // Plays the saver `id` now, exactly as the idle timer would.
  static activateSaver(id as String)

  // Locks the screen, where Yore is the computer's own desktop; elsewhere
  // plays a saver from the pool (the Start menu's Lock Screen).
  static lockScreen()

  // Whether the saver `id` may run. One made from a file that may not have
  // been written on this computer is asked about, unless `ask` is false; any
  // other may. The idle wait and Lock Screen never ask: they play another
  // one.
  static allowSaver(id as String) as Bool

  // Whether the saver `id` may run. One made from a file that may not have
  // been written on this computer is asked about, unless `ask` is false; any
  // other may. The idle wait and Lock Screen never ask: they play another
  // one.
  static allowSaver(id as String, ask as Bool) as Bool

  // Fires each time active changes, for as long as the program runs.
  static onActiveChange(fn as Fn(ActiveChangeEvent))
}

// A screen saver the desktop has.
class SaverInfo {
  // Its app id (what `previewSaver` and `activateSaver` take).
  id as String

  // Its name.
  title as String

  // Whether it is in the idle pool.
  enabled as Bool
}

// How the screen saver is set up.
class SaverConfig {
  // Seconds of idle before a saver plays, or null for never.
  timeoutSec as Num or Null

  // Which savers are in the pool, by id (one missing from here is in it).
  enabled as Map(of String, Bool)

  // Whether the screen is locked once a saver has played for a minute, where
  // Yore is the computer's own desktop.
  locks as Bool
}

// What a change of Screensaver.active carries.
class ActiveChangeEvent {
  // The new value.
  value as Bool

  // The value before the change.
  previous as Bool or Null
}
