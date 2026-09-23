# VFS

`VFS` reads and writes files on the desktop's filesystem, the same one Filer
shows. Paths are absolute and start with `/`, like `/Home/Documents/notes.txt`.
It works everywhere the Desktop Library is loaded: Scribe, droplets, and
Wrench programs.

You can read anywhere, but you can only change files under `/Home` (and one
level into a neighbor's shared folder, `/Neighbors/<peer>/<shared>/…`).
Everything else is read-only.

```wren
var path = "/Home/Documents/hello.txt"
if (VFS.exists(path)) System.print(VFS.read(path)) //> Hello from the VFS
```

Every call waits for the filesystem, so the script pauses until the file is
read or written. When a call fails, it aborts the fiber with a message such as
`ENOENT: /Home/Documents/missing.txt`. Run the call in its own fiber to catch
it. `try()` returns the call's result, or the error message if it failed;
the fiber's `error` tells you which (see [Fiber](help://wren:core:Fiber) and
[Errors](help://wren:guide:errors)):

```wren
var fiber = Fiber.new { VFS.read("/Home/Documents/missing.txt") }
var text = fiber.try()
if (fiber.error != null) System.print(fiber.error) //> ENOENT: /Home/Documents/missing.txt
```

A path that is not a [String](help://wren:core:String) aborts with
`Expected 'String' argument for 'path'` before anything is touched.

### VFS.read(path)

Returns the contents of the file at `path` as a
[String](help://wren:core:String). It is meant for text: a `.txt` file, a
note, a `.wren` script. For pictures, music, and other binary files use
`VFS.readBlob` instead.

Aborts with `ENOENT: <path>` if nothing is there.

```wren
var todo = VFS.read("/Home/Documents/todo.txt")
for (line in todo.split("\n")) System.print("- " + line)
//> - water the plants
//> - feed the cat
```

### VFS.write(path, body)

Writes the [String](help://wren:core:String) `body` to `path` as a text file,
and returns a [Map](help://wren:core:Map) with the file's `path` and `id`.

If the file already exists it is replaced in place: it keeps its id, and the
old contents are saved in its version history (the file's **Version History**
can bring them back). The folder it goes in must already exist; make it first
with `VFS.mkdir`.

Writing outside `/Home` aborts with a read-only error such as
`Cannot write /System/x.txt (read-only mount)`.

```wren
var saved = VFS.write("/Home/Documents/log.txt", "ran at %(Time.now)")
System.print(saved["path"]) //> /Home/Documents/log.txt
System.print(VFS.read(saved["path"])) //> ran at 1700000000000
```

Catch the failure when you're not sure the path is writable:

```wren
var fiber = Fiber.new { VFS.write("/System/notes.txt", "hi") }
fiber.try()
if (fiber.error != null) System.print("Could not save.") //> Could not save.
```

### VFS.readBlob(path)

Returns the raw bytes of the file at `path`, as a
[String](help://wren:core:String). A Wren string is a sequence of bytes, so
this works for any file: a picture, a song, a PDF. Use the string's `bytes`
to look at individual bytes, and `count` for the size. Nothing is converted
or encoded on the way.

Aborts with `ENOENT: <path>` if nothing is there.

```wren
var png = VFS.readBlob("/Home/Pictures/cat.png")
System.print(png.bytes[0])            //> 137
System.print(png.bytes.take(4).toList) //> [137, 80, 78, 71]
System.print(png.startsWith("\x89PNG")) //> true
```

### VFS.writeBin(path, bytes)

Writes the [String](help://wren:core:String) `bytes` to `path` as a binary
file, byte for byte, and returns a [Map](help://wren:core:Map) with the
file's `path` and `id`, like `VFS.write`.

The file type comes from the extension: `.png`, `.jpg`, `.gif`, `.webp`,
`.svg`, `.mid`, `.mp3`, `.wav`, `.ogg`, `.mp4`, `.webm` and `.pdf` are
recognized, anything else is stored as generic data. The same rules as
`write` apply: only under `/Home`, and the folder must exist.

Pair it with `VFS.readBlob` to copy a file:

```wren
var saved = VFS.writeBin("/Home/Pictures/copy.png", VFS.readBlob("/Home/Pictures/cat.png"))
System.print(saved["path"]) //> /Home/Pictures/copy.png
System.print(VFS.readBlob("/Home/Pictures/copy.png").count) //> 16
```

To build bytes yourself, write them into a string with `\x` escapes or
`String.fromByte`:

```wren
var bytes = [0, 255, 10, 13].map {|b| String.fromByte(b) }.join()
VFS.writeBin("/Home/Documents/data.bin", bytes)
System.print(VFS.readBlob("/Home/Documents/data.bin").bytes.toList) //> [0, 255, 10, 13]
```

### VFS.list(path)

Returns a [List](help://wren:core:List) of the items in the folder at `path`.
Each item is a [Map](help://wren:core:Map) with four keys:

- `path` — the item's full path.
- `name` — the last part of the path, like `hello.txt`.
- `type` — `folder` for folders; for files, the kind of file, such as `txt`,
  `note`, `image` or `file`.
- `id` — a stable identifier that survives renames.

A folder that is empty or isn't there returns an empty list.

```wren
for (item in VFS.list("/Home/Documents")) {
  System.print("%(item["name"]) (%(item["type"]))")
}
//> hello.txt (txt)
//> todo.txt (txt)
```

To skip folders, filter on the type:

```wren
var files = VFS.list("/Home").where {|item| item["type"] != "folder" }
System.print(files.count) //> 0
```

### VFS.stat(path)

Returns a [Map](help://wren:core:Map) describing the item at `path` — its
`path`, `type` and `id` — or `null` if there is nothing there. It never
aborts for a missing path, so it doubles as a lookup.

```wren
var info = VFS.stat("/Home/Documents")
System.print(info["type"]) //> folder
System.print(VFS.stat("/Home/nowhere")) //> null
```

### VFS.exists(path)

Returns `true` if a file or folder is at `path`, `false` if not.

```wren
System.print(VFS.exists("/Home/Documents/hello.txt")) //> true
System.print(VFS.exists("/Home/Documents/nope.txt")) //> false
```

### VFS.mkdir(path)

Creates a folder at `path` and returns `null`. If a folder is already there
it does nothing, so it is safe to call every time a script starts. It makes
one folder: the folder it goes in must already exist, so create nested
folders one level at a time.

Aborts if a file (not a folder) already has that name, or if `path` is
outside `/Home`.

```wren
VFS.mkdir("/Home/Reports")
VFS.mkdir("/Home/Reports/2026")
System.print(VFS.exists("/Home/Reports/2026")) //> true
```

### VFS.moveToTrash(path)

Moves the file or folder at `path` to the Trash (`/Home/Trash`) and returns
`null`. Nothing is deleted: the user can put it back from the Trash, and its
version history comes with it. Aborts with `ENOENT: <path>` if nothing is
there.

```wren
VFS.write("/Home/Documents/scratch.txt", "temporary")
VFS.moveToTrash("/Home/Documents/scratch.txt")
System.print(VFS.exists("/Home/Documents/scratch.txt")) //> false
```
