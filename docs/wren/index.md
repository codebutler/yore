# Wren

Wren is the scripting language of this desktop. It is small, class-based and
fast: everything is an object, classes have methods and fields, and fibers let
a script pause and resume. You write Wren in three places:

- **Scribe** — an editor and console for scripts. Type a script, press
  **Run**, and see what it prints. The console on the right runs one line at a
  time. See [Scribe help](help://app:scribe).
- **Wrench** — a form designer. You draw a window, then write the Wren that
  runs when its buttons are clicked. See [Wrench help](help://app:wrench) and
  the [Wrench Object Model](help://wren:model:wrench).
- **Droplets** — small Wren apps that live on the desktop. A Wren script
  becomes one with Scribe's **Save as Droplet**; a Wrench project becomes one
  with Wrench's **Make App**, and then opens its forms straight from the Start
  menu with no Wrench window.

Here is a whole script:

```wren
class Greeter {
  construct new(name) { _name = name }
  greet() { "Hello, %(_name)!" }
}

var names = ["Ada", "Grace", "Linus"]
for (name in names) {
  System.print(Greeter.new(name).greet())
}
//> Hello, Ada!
//> Hello, Grace!
//> Hello, Linus!
```

## What's in this section

**[Language Guide](help://wren:guide:syntax)** — the language itself, one
topic per page: [Syntax](help://wren:guide:syntax),
[Variables](help://wren:guide:variables), [Values](help://wren:guide:values),
[Strings](help://wren:guide:strings),
[Method Calls](help://wren:guide:method-calls),
[Control Flow](help://wren:guide:control-flow),
[Classes](help://wren:guide:classes),
[Functions and Closures](help://wren:guide:functions),
[Lists](help://wren:guide:lists), [Maps](help://wren:guide:maps),
[Fibers](help://wren:guide:fibers),
[Error Handling](help://wren:guide:errors) and
[Modules and Imports](help://wren:guide:modules).

**Core Library** — the classes built into the language:
[Object](help://wren:core:Object), [Class](help://wren:core:Class),
[Bool](help://wren:core:Bool), [Null](help://wren:core:Null),
[Num](help://wren:core:Num), [String](help://wren:core:String),
[Sequence](help://wren:core:Sequence), [List](help://wren:core:List),
[Map](help://wren:core:Map), [MapEntry](help://wren:core:MapEntry),
[Range](help://wren:core:Range), [Fn](help://wren:core:Fn),
[Fiber](help://wren:core:Fiber) and [System](help://wren:core:System), plus
the two optional modules [Random](help://wren:core:Random) and
[Meta](help://wren:core:Meta).

**Desktop Library** — what this desktop adds, ready in every script with no
import: files ([Files](help://wren:desktop:Files)), questions and messages
([Dialog](help://wren:desktop:Dialog)), the
[Clipboard](help://wren:desktop:Clipboard), the clock
([Time](help://wren:desktop:Time)), other apps and their windows
([Apps](help://wren:desktop:Apps), [AppWindow](help://wren:desktop:AppWindow) and the
[App Classes](help://wren:desktop-apps)), system events
([Bus](help://wren:desktop:Bus),
[FolderAction](help://wren:desktop:FolderAction)), and helpers
([JSON](help://wren:desktop:JSON), [Ensure](help://wren:desktop:Ensure),
[Runtime](help://wren:desktop:Runtime)).

**[Wrench Object Model](help://wren:model:wrench)** — the forms, controls and
library classes (`Event`, `Printer`, `PrintDocument`, `Program`, `Color`, …) a
Wrench program is written against. They exist only inside a running Wrench
project.

## How this desktop runs Wren

- A script runs top to bottom. `System.print` writes a line to Scribe's
  console (or the droplet's output).
- Calls that wait on you or on the desktop — `Dialog.prompt`, `Time.sleep`,
  `Apps.tell` — pause the script until they finish, then return a value. No
  callbacks needed.
- The Desktop Library is already loaded. Its class names (`Files`, `Apps`,
  `JSON`, …) are taken, and so is a class for each scriptable app (`Text`,
  `Clock`, `Calc`, `Mail`, … — see [App Classes](help://wren:desktop-apps)).
  Pick other names for your own classes.
- A script whose first line starts with `#!/` loses that line: it is read as
  a shebang, the way a Unix script's `#!/usr/bin/env wren` would be.
- `import` reaches only the optional modules `random` and `meta`. There is no
  way to import another script file — see
  [Modules and Imports](help://wren:guide:modules).
- A script that computes for five seconds without pausing is reported as
  **Not Responding**, and you can end it or let it keep going. **Stop** in
  Scribe ends a script at once.

Every example in this section runs. The pages for the language and the core
library are adapted from Wren's own documentation
([license](help://wren:license)); the member lists are read from the VM's
source, so they always match the Wren this desktop ships.
