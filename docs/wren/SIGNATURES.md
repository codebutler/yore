# Wren binding signatures

Generated from the binding descriptors by `bun scripts/build-wren-signatures.mjs`;
`bun run typecheck` fails when it is stale. Edit the descriptor, then regenerate —
never this file. Each line is the canonical Wren signature, the host method it
reaches, and its types. See `.claude/rules/wren.md` § Bindings.

## VFS (service)

Reads and writes files on the desktop's filesystem. Writes are limited to /Home and a neighbor's shared folder.

- `static read(_)` → `vfs.read` — `read(path: path) → string`. The text of the file at path.
- `static write(_,_)` → `vfs.write` — `write(path: path, body: string) → {path: path, id: string?}`. Writes body to path as a text file; returns the file's path and id.
- `static readBlob(_)` → `vfs.readBlob` — `readBlob(path: path) → bytes`. The raw bytes of the file at path, as a String.
- `static writeBin(_,_)` → `vfs.writeBin` — `writeBin(path: path, bytes: bytes) → {path: path, id: string?}`. Writes raw bytes to path; returns the file's path and id.
- `static list(_)` → `vfs.list` — `list(path: path) → List<{path: path?, name: string?, type: string?, id: string?}>`. The items in the folder at path.
- `static stat(_)` → `vfs.stat` — `stat(path: path) → {path: path?, type: string?, id: string?}?`. The path, type and id of the item at path, or null if nothing is there.
- `static exists(_)` → `vfs.exists` — `exists(path: path) → bool`. Whether a file or folder is at path.
- `static mkdir(_)` → `vfs.mkdir` — `mkdir(path: path)`. Creates a folder at path.
- `static moveToTrash(_)` → `vfs.moveToTrash` — `moveToTrash(path: path)`. Moves the item at path to the Trash.

## Clipboard (service)

Reads and replaces the text on the system clipboard.

- `static read()` → `clipboard.read` — `read() → string`. The text on the clipboard.
- `static write(_)` → `clipboard.write` — `write(text: string)`. Replaces the clipboard's contents with text.
