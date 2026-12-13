# Wren

Wren is the scripting language of this desktop. It is small, class-based and
fast: everything is an object, classes have methods and fields, and fibers let
a script pause and resume. You write Wren in three places:

- **Scribe** — an editor and console for scripts. Type a script, press
  **Run**, and see what it prints. The console on the right runs one line at a
  time. See [Scribe help](help://app:scribe).
- **Wrench** — a form designer. You draw a window, then write the Wren that
  runs when its buttons are clicked. See [Wrench help](help://app:wrench).
  A designed window is a [Window](help://ref:gui/toolkit:Window) and its controls are the
  toolkit's widgets ([gui/toolkit](help://ref:gui/toolkit)), the same classes
  any script can build a window from.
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

**The desktop's library** — what this desktop adds — is in the
[API Reference](help://ref), which documents every module in Wren and in
TypeScript side by side (switch with **TypeScript | Wren** in the toolbar). A
script imports what it uses, `import "system/files" for Files`: files
([Files](help://ref:system/files)), questions and messages
([Dialog](help://ref:system/dialog)), the
[Clipboard](help://ref:system/clipboard), the clock
([Time](help://ref:std/time)), other apps and their windows
([Apps](help://ref:system/scripting/apps), [AppWindow](help://ref:system/scripting/apps:AppWindow) and the
[App Classes](help://wren:app-classes)), system events
([Bus](help://ref:system/scripting/bus),
[FolderAction](help://ref:wren/stdlib/folder-action:FolderAction)), and helpers
([JSON](help://ref:std/json), [Ensure](help://ref:wren/builtin:Ensure),
[Runtime](help://ref:wren/builtin:Runtime)).

**A Wrench program** is written against the same library: its forms are
[Window](help://ref:gui/toolkit:Window), its controls and menus the toolkit's
[widgets](help://ref:gui/toolkit) and [Menu](help://ref:gui/toolkit:Menu).
What Wrench adds — methods the project file wires to a control's events
(`button1Click(e as PressSample(of Button))`), the designer's own
properties — is in
[Wrench help](help://app:wrench).

## How this desktop runs Wren

- A script runs top to bottom. `System.print` writes a line to Scribe's
  console (or the droplet's output).
- Calls that wait on you or on the desktop — `Dialog.prompt`, `Time.sleep`,
  `Apps.tell` — pause the script until they finish, then return a value. No
  callbacks needed.
- The library is imported, never preloaded: nothing but the core classes,
  `Ensure`, `Error` and `Runtime` is in scope until an `import` brings it in.
  A class for each scriptable app (`Text`, `Clock`, `Calc`, `Mail`, … — see
  [App Classes](help://wren:app-classes)) comes from `import "apps"`.
- A script whose first line starts with `#!/` loses that line: it is read as
  a shebang, the way a Unix script's `#!/usr/bin/env wren` would be.
- `import` reaches the library's modules (every one is listed in the
  [API Reference](help://ref)) and the optional modules `random` and `meta`. There
  is no way to import another script file — see
  [Modules and Imports](help://wren:guide:modules).
- A script that computes for five seconds without pausing is reported as
  **Not Responding**, and you can end it or let it keep going. **Stop** in
  Scribe ends a script at once.

Every example in this section runs. The pages for the language and the core
library are adapted from Wren's own documentation
([license](help://wren:license)); the member lists are read from the VM's
source, so they always match the Wren this desktop ships.
