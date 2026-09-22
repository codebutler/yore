# Scribe

An editor and REPL for Wren scripts in one window — write a script on the
left, run it, and try expressions interactively on the right.

## Using it

- Type your script in the editor pane on the left.
- **Run** executes the editor source against the shared VM (`Ctrl-R`).
- The REPL on the right runs single Wren expressions: type one at the prompt
  and press `Enter`. It shares the same VM as the editor, so values and classes
  you defined are available there too.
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
  Scripting Reference for what each app exposes.
