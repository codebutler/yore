# Bus

`Bus` lets a script hear what happens on the desktop — a window opening, a
file being saved — and send messages to other scripts. It works everywhere
the Desktop Library is loaded: Scribe, droplets, and Wrench programs.

You subscribe to a **topic**, a name like `vfs.itemAdded`, with a function.
Each time something is published on that topic, your function is called with
the message's **payload**, usually a [Map](help://wren:core:Map).

```wren
Bus.on("script.greeting", Fn.new {|payload|
  System.print("got %(payload["name"])")
})
Bus.emit("script.greeting", {"name": "Ada"})
System.print("sent")
//> sent
//> got Ada
```

**Handlers run later.** A handler never runs in the middle of your script.
It is queued and runs once the code that is running now has finished — which
is why `sent` prints before `got Ada` above. The same goes for events from
the desktop: they wait until your script is idle, then run one at a time.

Subscriptions last as long as the script's VM: until Scribe's **Reset VM** or
its window closes, or until a droplet quits. A droplet that should react to
events for as long as it runs just subscribes and returns.

**Desktop topics.** The desktop publishes these; any script can subscribe:

- `window.opened` — a window appeared. Payload: `app`, `label` (its title),
  `group`.
- `window.closed` — a window closed. Same payload.
- `window.minimized` — a window was minimized to the taskbar. Same payload.
- `app.changed` — an app started or quit, or opened a window. The payload is
  an empty map; call [App](help://wren:desktop:App) to see what changed.
- `vfs.itemAdded` — a file or folder was created. Payload: `path`, `id`.
  The desktop decides "new" by whether it has seen that item since it
  started, so the first save of an older file can also arrive here.
- `vfs.itemChanged` — a file was saved, changed, renamed or moved. Payload:
  `path`, `id`. A rename or move sends two of these, one for the old path and
  one for the new.
- `vfs.itemRemoved` — a file or folder was moved to the Trash or deleted.
  Payload: `path`, `id`. Moving to the Trash sends one, with the path the
  item left; emptying the Trash later sends another for each item, with its
  path inside `/Home/Trash`.

Putting an item back from the Trash sends `vfs.itemAdded` with the path it
was restored to.

Some apps publish events of their own, such as `mail.received`, `buzz.text`
or `yore.tasks.changed`; the [Scripting Reference](help://scripting-ref) lists
them with their payloads, and any script can subscribe to them by that name.
For watching one folder, [FolderAction](help://wren:desktop:FolderAction) is
simpler.

```wren
Bus.on("yore.tasks.changed", Fn.new {|e| System.print("tasks: %(e["kind"])") })
System.print("listening") //> listening
```

**Your own topics.** Any other name that doesn't start with `yore.` is free
for scripts to use, and every running script shares them. Start yours with
`script.` or your script's name so they don't clash. Payloads travel as JSON,
so send strings, numbers, booleans, `null`, lists and maps; the handler gets
a copy.

### Bus.on(topic, fn)

Calls `fn` with the payload each time something is published on `topic`, and
returns the subscription's id, a [Num](help://wren:core:Num). Keep the id to
stop listening with `Bus.off`. `fn` takes one parameter, the payload.

`topic` must be a [String](help://wren:core:String). A topic starting with
`yore.` belongs to the desktop's internals and aborts with `UNKNOWN_TOPIC`,
unless an app declares it as one of its events (see above).

```wren
Bus.on("window.opened", Fn.new {|w|
  System.print("%(w["app"]) opened %(w["label"])")
})
```

```wren
var err = Fiber.new { Bus.on("yore.window.closed", Fn.new {|w| }) }.try()
System.print(err) //> UNKNOWN_TOPIC: no public topic "yore.window.closed"
```

An error inside a handler is reported like any other script error; the
subscription stays in place.

### Bus.off(id)

Stops the subscription with this id, the number `Bus.on` or `Bus.onAny`
returned. Its function won't be called again. An id that is already stopped
is ignored.

```wren
var id = Bus.on("script.ping", Fn.new {|payload| System.print("ping") })
Bus.off(id)
Bus.emit("script.ping", null)
System.print("quiet") //> quiet
```

### Bus.offAll()

Stops every subscription this script has made, with `Bus.on`, `Bus.onAny`,
or [FolderAction](help://wren:desktop:FolderAction). Subscriptions made by
other scripts are untouched.

```wren
Bus.on("script.a", Fn.new {|payload| System.print("a") })
Bus.on("script.b", Fn.new {|payload| System.print("b") })
Bus.offAll()
Bus.emit("script.a", 1)
System.print("nothing heard") //> nothing heard
```

### Bus.emit(topic, payload)

Publishes `payload` on `topic`, and returns `null` straight away. Every
subscriber gets a copy: in this script, in other scripts, and in apps
listening on that name. Script handlers, this script's included, run later,
once the script that is running has finished its turn. With no subscribers
nothing happens.

Scripts can't publish on the desktop topics listed above or on an app's own
event topics: that aborts with `TOPIC_OWNED`, so a script can't pretend a file
was saved.

```wren
Bus.on("script.progress", Fn.new {|p| System.print("%(p["done"]) of %(p["total"])") })
Bus.emit("script.progress", {"done": 3, "total": 10})
//> 3 of 10
```

```wren
var err = Fiber.new { Bus.emit("vfs.itemAdded", {"path": "/Home/x"}) }.try()
System.print(err.startsWith("TOPIC_OWNED")) //> true
```

### Bus.onAny(fn)

Calls `fn` for every event on the desktop topics listed above, and returns
the subscription's id for `Bus.off`. `fn` takes two parameters: the topic and
the payload. It does not hear script topics or app events; subscribe to
those by name with `Bus.on`. Handy for seeing what the desktop is doing
while you write a script.

```wren
Bus.onAny(Fn.new {|topic, payload|
  System.print("%(topic): %(payload)")
})
```
