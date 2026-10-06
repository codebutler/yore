# Runtime

`Runtime` describes the Wren environment a script is running in: which
system it is, which versions, and which modules of the Desktop Library a
program may import. It is plain Wren and never pauses the script. It works everywhere the
Desktop Library is loaded: Scribe, droplets, and Wrench programs.

```wren
System.print("%(Runtime.NAME) %(Runtime.VERSION), Wren %(Runtime.WREN_VERSION)") //> pc 0.2.0, Wren 0.4.0
```

A script shared with another Wren system can check `Runtime.NAME` before
using desktop features.

### Runtime.NAME

The name of the system running the script: `"pc"` on this desktop.

```wren
if (Runtime.NAME == "pc") System.print("on the desktop") //> on the desktop
```

### Runtime.WREN_VERSION

The version of the Wren language, as a [String](help://wren:core:String):
`"0.4.0"`.

```wren
System.print(Runtime.WREN_VERSION) //> 0.4.0
```

### Runtime.VERSION

The version of the Desktop Library, as a [String](help://wren:core:String).

```wren
System.print(Runtime.VERSION) //> 0.2.0
```

### Runtime.modules

A [List](help://wren:core:List) of the modules a program may import, sorted:
every module generated from the desktop's TypeScript (named after its
source file's path, like `"system/files"` or `"std/time"`), the hand-written
`"wren/stdlib/folder-action"`, and `"apps"` (the scriptable apps' classes).
`Ensure`, `Error`, `ArgumentError`, `Droplet` and `Runtime` itself need no import
(`JSON` does: `import "std/json" for JSON`).

```wren
System.print(Runtime.modules.contains("system/files")) //> true
```

### Runtime.hasModule(name)

Returns `true` if the [String](help://wren:core:String) `name` is in
`Runtime.modules`: `import name for …` will find it.

```wren
System.print(Runtime.hasModule("system/dialog")) //> true
System.print(Runtime.hasModule("sockets")) //> false
```

### Runtime.details

A [Map](help://wren:core:Map) with all of the above in one place: `name`,
`wrenVersion`, `version` and `modules`. Handy for logging, or for
[JSON.stringify](help://ref:std/json).

```wren
var d = Runtime.details
System.print(d["name"]) //> pc
System.print(d["modules"].contains("std/time")) //> true
```
