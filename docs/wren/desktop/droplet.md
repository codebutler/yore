# Droplet

A droplet is a Wren script in `/Home/Library/Scripts/Droplets/` that the
desktop runs like an app: it is in the Start menu, you can drop files on it,
and it keeps running until you close its console. Scribe's **Save as
Droplet** puts a script there. `Droplet` is what the script's `Main` class
is: it declares the handlers the desktop calls, and each one is optional.
It needs no import.

```wren
class Main is Droplet {
  static onRun() {
    System.print("launched")
  }

  static onOpen(path) {
    System.print("dropped: %(path)")
  }
}

Main.onRun() //> launched
Main.onOpen("/Home/Documents/Notes") //> dropped: /Home/Documents/Notes
```

(A real droplet does not call its own handlers; the last two lines stand in
for the desktop here.)

A droplet's script runs top to bottom first, then the desktop calls the
handler for what happened. A script with no `Main` just runs top to bottom.
A script whose `Main` is not a `Droplet` does not run: its console names the
line and shows it fixed, `class Main is Droplet {`.

Write the handlers as `static` methods. The editor types them from
`Droplet`, so `onOpen`'s `path` is known to be a path without an annotation.

### Droplet.onRun()

Runs each time the droplet is launched from the Start menu, from Filer or
with `Apps.launch`, after its script has run.

### Droplet.onOpen(path)

Runs for each file dropped on the droplet or opened with it; `path` is the
file's path, as a [String](help://wren:core:String). A droplet with no
`onOpen` notes in its console that it ignored the file.

### Droplet.onIdle()

Runs every five seconds while the droplet is running, one call at a time: a
slow `onIdle` is not called again until it returns. Use it for a droplet
that keeps watch, like an AppleScript stay-open applet.

### Droplet.onQuit()

Runs when the droplet quits (its console is closed, or the desktop quits
it), before its script stops.
