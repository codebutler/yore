# Text

A plain-text editor — no formatting, just the characters you type.

## Using it

- Type into the editor; what you see is exactly what gets saved.
- Good for notes, code, configuration, and any `.txt` file.
- Text does not open files over 256 MB. Outside a web browser, it also
  does not open files with lines of millions of characters.

- A `.md` or `.html` file has a preview. Pictures it would load from the web
  wait there for **Show Pictures**: loading one tells its site that you opened
  the file. A link in it opens in Surf.

## Files

- Make a new document from the desktop **New** menu, or by launching Text
  from the Start menu.
- New documents start as drafts. They keep themselves around across reloads;
  rename a draft (or pick Save from the title palette) to file it away in your
  Documents folder.
- The title palette (click the filename in the title bar) holds Save, rename,
  recent files, and other document actions.
- When another program changes the file, Text shows it. If you have changes
  that are not saved yet, Text asks whose version to keep.

## Keyboard

- `Tab` indents in the editor and `Shift-Tab` dedents.
- Because `Tab` types into the editor, use **`Escape` then `Tab`** to move
  focus out of it to the next control.

## Sharing

- Text documents can be edited together in real time. Open the share panel
  from the status bar to invite someone with a link; whoever holds the link
  can join.

## Scripting

Text exposes editing verbs (`new`, `insertText`, `content`, `save`) that act
on the frontmost text window — see the [Scripting Reference](help://scripting-ref).
