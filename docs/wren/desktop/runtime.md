# Runtime

`Runtime` describes the Wren environment a script is running in: which
system it is, which versions, and which parts of the Desktop Library are
loaded. It is plain Wren and never pauses the script. It works everywhere the
Desktop Library is loaded: Scribe, droplets, and Wrench programs.

```wren
System.print("%(Runtime.NAME) %(Runtime.VERSION), Wren %(Runtime.WREN_VERSION)") //> pc 0.1.0, Wren 0.4.0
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
System.print(Runtime.VERSION) //> 0.1.0
```

### Runtime.capabilities

A [List](help://wren:core:List) of short names for the parts of the Desktop
Library that are loaded, each the class's name in lower case: `json`,
`ensure` (with [Error](help://wren:desktop:Error) and
[ArgumentError](help://wren:desktop:ArgumentError)), `vfs`, `dialog`,
`clipboard`, `time`, `app`, `win`, `bus` and `folderaction`.

```wren
System.print(Runtime.capabilities) //> [json, ensure, vfs, dialog, clipboard, time, app, win, bus, folderaction]
System.print(Runtime.hasCapability("folderaction")) //> true
```

### Runtime.hasCapability(c)

Returns `true` if the [String](help://wren:core:String) `c` is in
`Runtime.capabilities`.

```wren
System.print(Runtime.hasCapability("vfs")) //> true
System.print(Runtime.hasCapability("sockets")) //> false
```

### Runtime.details

A [Map](help://wren:core:Map) with all of the above in one place: `name`,
`wrenVersion`, `version` and `capabilities`. Handy for logging, or for
[JSON.stringify](help://wren:desktop:JSON).

```wren
var d = Runtime.details
System.print(d["name"]) //> pc
System.print(d["capabilities"].contains("json")) //> true
```
