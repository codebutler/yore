# Scribe

An editor and REPL for Wren scripts in one window — write a script on the
left, run it, and try expressions interactively on the right.

## Using it

- Type your script in the editor pane on the left. Syntax errors are marked
  after a short pause, without running your code. Fixing the source clears
  the marks and error gutter.
- **Run** errors take precedence until you edit again. Live checks use fresh
  module state plus the stdlib; they cannot see variables from earlier REPL
  commands or Runs. Imports and foreign bindings are resolved only on Run.
  Live checks do not preflight bytecode capacity limits.
- **Run** executes the editor source against the shared VM (`Ctrl-R`).
- The REPL on the right runs single Wren expressions: type one at the prompt
  and press `Enter`. It shares the same VM as the editor, so values and classes
  you defined are available there too.
- **Stop** ends a running script, including an infinite loop, and resets its VM.
  The next Run starts fresh; other Scribe windows keep their state.
- **Reset VM** clears every defined variable and class to start fresh.
- **Clear** empties the REPL output.
- **Dictionary** toggles a reference panel of available script API.

## Keyboard

- `Tab` indents in the editor and `Shift-Tab` dedents; with a completion
  popup open, `Tab` accepts the highlighted suggestion.
- Because `Tab` types into the editor, use **`Escape` then `Tab`** to move
  focus out of it to the next control.

## Files

- Make a new script from the desktop **New** menu, or by launching Scribe from
  the Start menu. Scripts are saved as `.wren` files in your Documents folder.

## Tips

- The status bar shows the VM state and your cursor's line and column.
- Scripts can drive other apps through their scriptable verbs — see the
  [Scripting Reference](help://scripting-ref) for what each app exposes.

## Learning Wren

The [Wren section](help://wren) of Help covers the language and everything a
script can reach:

- [Language Guide](help://wren:guide:syntax) — syntax, classes, functions,
  fibers, errors, one topic per page. Every example runs in Scribe.
- [Core Library](help://wren:core:Num) — `Num`, `String`, `List`, `Map`,
  `Fiber`, `System` and the rest of the built-in classes.
- [Desktop Library](help://wren:desktop:VFS) — files, dialogs, the
  clipboard, other apps and system events (`VFS`, `Dialog`, `App`, `Bus`, …),
  loaded in every script.
