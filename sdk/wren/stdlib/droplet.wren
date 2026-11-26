// Droplet: what a droplet's Main is (docs/cross-app-scripting.md §17). A
// droplet is a Wren script in `Files.appDataFolder("scripts")`/Droplets that the
// desktop runs like an app; its `class Main is Droplet` gives the handlers
// the runner calls, and each one is optional. Part of the bootstrap, so it
// is in scope with no import. Its statics are declarations: Wren does not
// inherit statics, so the runner calls only the ones Main writes, and the
// editor types Main's from these (an override takes its parameter types).

class Droplet {
  // Runs each time the droplet is launched, after its script has run top to
  // bottom (once per run of the droplet).
  static onRun() {}

  // A file dropped on the droplet, or opened with it: its path.
  static onOpen(path as FilePath) {}

  // Runs every five seconds while the droplet is running, one at a time.
  static onIdle() {}

  // Runs when the droplet quits, before its script stops.
  static onQuit() {}
}
